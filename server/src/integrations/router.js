// Router integration: SNMP v2c polling (uptime, interfaces, throughput) and a syslog receiver for its log.
// No router login is used.
import crypto from 'node:crypto';
import { RouterSnmp, RouterSyslog, lanAddressFor } from '../router.js';
import { SnmpClient, isException } from '../snmp.js';
import {
  FIREWALL_RULE, defaultGateway, firewallCommand, readFirewall, reachable, ruleAllows, udpPortProblem,
} from './routerChecks.js';

const IP = '^(?:\\d{1,3}(?:\\.\\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:.]*)$';
const SYS_DESCR = '1.3.6.1.2.1.1.1.0';
const SYS_NAME = '1.3.6.1.2.1.1.5.0';

const LOG_WINDOW_MS = 10 * 60_000;

/** Setup steps; `here` is this PC's address in the router's network, when it has one. */
function guide(v) {
  const ip = v?.routerIp ?? '192.168.1.1';
  const here = lanAddressFor(ip);
  const port = v?.syslogPort ?? 514;
  return [
    {
      title: 'Find the router',
      body: 'The router is usually this PC\'s *default gateway*, for example `192.168.1.1` or `192.168.0.1`. Home HQ looks '
        + 'it up and checks that it answers. If it suggests another address, press **Use this**, then go on.',
      check: 'router',
    },
    {
      title: 'Turn on SNMP (read-only)',
      body: `Open the router's web interface (\`http://${ip}\`) and log in. Look for **SNMP** (often under *System Tools*, `
        + '*Administration* or *Advanced*).\n\n'
        + '- Turn on the SNMP agent, version **v2c**.\n'
        + '- **Read-only community**: a long random value, not `public`. Press **Use this** below for one, show it with the '
        + 'eye button, and paste the same value into the router.\n'
        + '- **Write community**: change the default `private` to some other random value. Home HQ never writes.\n'
        + '- SNMP from the internet (WAN): **off**.\n\n'
        + 'Save in the router, then press **Check again**. Save here at the end.',
      check: 'snmp',
    },
    {
      title: 'Optional: allow the router log through the Windows Firewall',
      body: 'Only needed for the router log (syslog). Enter the **Syslog UDP port** in the settings below (514 is the '
        + 'standard) and save. Windows drops packets it has no rule for: Home HQ shows whether the rule is there and '
        + 'gives the one command to add it in an **administrator** PowerShell (Start, type *PowerShell*, '
        + '*Run as administrator*).',
      check: 'firewall',
    },
    {
      title: 'Optional: send the router log here',
      body: 'In the router\'s web interface look for **System Log** / **Remote log** / **Syslog server** and enter:\n\n'
        + `- Server IP: \`${here ?? 'this PC\'s address'}\`\n`
        + `- Port: \`${port}\` (if the router has no port field, it uses 514)\n`
        + '- Level: *Information* (Debug sends a line every few seconds)\n\n'
        + 'Save there. Home HQ waits for the first log line and only accepts it from the router\'s address. Tip: give this PC '
        + 'a fixed address in the router (DHCP address reservation), so the log keeps arriving here. With Docker the '
        + 'sender address is rewritten, so the router log only works with `start.ps1`.',
      check: 'syslog',
      watch: 5,
    },
    { title: 'Test and save', body: 'Home HQ asks the router for its name over SNMP. When it works, press **Save** below.', check: 'test' },
  ];
}

const text = (vb) => (vb && !isException(vb) && Buffer.isBuffer(vb.value) ? vb.value.toString('utf8').replace(/\0+$/, '').trim() : null);

/** One SNMP GET of the router's name and description. */
export async function probeSnmp(host, community, { Client = SnmpClient } = {}) {
  const client = new Client({ host, community, timeoutMs: 2500, retries: 1 });
  try {
    const sys = await client.get([SYS_DESCR, SYS_NAME]);
    const details = { sysName: text(sys.get(SYS_NAME)), sysDescr: text(sys.get(SYS_DESCR)) };
    return { ok: true, message: `SNMP answers: ${details.sysName || details.sysDescr || host}.`, details };
  } catch (err) {
    if (err.code === 'ETIMEDOUT') {
      return { ok: false, code: 'timeout', message: `No SNMP answer from ${host}. Is SNMP on, the community right and this PC allowed?` };
    }
    // Windows reports the router's "port unreachable" reply as ECONNRESET on the UDP socket.
    if (err.code === 'ECONNRESET' || err.code === 'ECONNREFUSED') {
      return { ok: false, code: 'closed', message: `${host} rejects SNMP (UDP port 161 is closed): the SNMP agent is off in the router.` };
    }
    return { ok: false, message: `SNMP failed: ${err.message}` };
  }
}

/** A read-only community suggestion: 24 letters and digits. */
export function randomCommunity() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 24) {
    for (const b of crypto.randomBytes(32)) if (b < 248 && out.length < 24) out += chars[b % 62]; // 248 = 4 * 62, no bias
  }
  return out;
}

const ago = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** Default probes of this PC and its network; tests pass fakes. */
export const routerSystem = {
  platform: process.platform,
  gateway: () => defaultGateway(),
  lanAddress: (ip) => lanAddressFor(ip),
  reach: (ip) => reachable(ip),
  portProblem: (port, address) => udpPortProblem(port, address),
  firewall: () => readFirewall(),
};

/** @returns {import('./registry.js').Integration} */
export function routerIntegration({ dataDir, probe = probeSnmp, system = routerSystem }) {
  const build = (v) => ({
    routerIp: v?.routerIp ?? '192.168.1.1',
    syslog: new RouterSyslog({ routerIp: v?.routerIp ?? '192.168.1.1', port: v?.syslogPort ?? 0, bind: v?.syslogBind ?? '', dataDir }),
    snmp: new RouterSnmp({
      routerIp: v?.routerIp ?? '192.168.1.1', community: v?.snmpCommunity ?? '', intervalSec: v?.snmpInterval ?? 60,
      wanIf: v?.wanIf ?? '', dataDir,
    }),
  });
  let live = build(null);
  let started = false;

  async function startLive(l) {
    l.syslog.start().catch((e) => console.error('[router] syslog receiver failed to start:', e.message));
    await l.snmp.start().catch((e) => console.error('[router] SNMP poller failed to start:', e.message));
  }

  return {
    id: 'router',
    name: 'Router',
    description: 'Internet and network status over SNMP, and the router log over syslog.',
    category: 'network',
    schema: {
      fields: [
        { key: 'routerIp', label: 'Router address', type: 'host', required: true, default: '192.168.1.1', placeholder: '192.168.1.1',
          help: 'IP address of the router. Only syslog packets from it are accepted.', pattern: IP, patternHelp: 'must be an IP address' },
        { key: 'snmpCommunity', label: 'SNMP community', type: 'secret',
          help: 'Read-only SNMP v2c community from the router. Empty = SNMP off.' },
        { key: 'snmpInterval', label: 'Poll every (seconds)', type: 'number', min: 30, max: 300, default: 60 },
        { key: 'wanIf', label: 'WAN interface', type: 'text', placeholder: 'ppp0',
          help: 'Interface name used as WAN. Empty = picked automatically.' },
        { key: 'syslogPort', label: 'Syslog UDP port', type: 'number', min: 1, max: 65535, placeholder: '514',
          help: 'Port the router sends its log to. Empty = receiver off.' },
        { key: 'syslogBind', label: 'Listen on', type: 'host', pattern: IP, patternHelp: 'must be an IP address of this PC',
          help: 'Local address for the receiver. Empty = this PC\'s address in the router\'s network.' },
      ],
    },
    guide,
    env: {
      routerIp: 'ROUTER_IP', snmpCommunity: 'ROUTER_SNMP_COMMUNITY', snmpInterval: 'ROUTER_SNMP_INTERVAL', wanIf: 'ROUTER_WAN_IF',
      syslogPort: 'ROUTER_SYSLOG_PORT', syslogBind: 'ROUTER_SYSLOG_BIND',
    },
    get routerIp() { return live.routerIp; },
    /** The current syslog receiver; replaced on reconfigure. */
    get syslog() { return live.syslog; },
    /** The current SNMP poller; replaced on reconfigure. */
    get snmp() { return live.snmp; },
    isConfigured: (v) => Boolean(v.snmpCommunity || v.syslogPort),
    async test(v) {
      if (v.snmpCommunity) {
        const r = await probe(v.routerIp, v.snmpCommunity);
        if (!r.ok || !v.syslogPort) return r;
        return { ...r, message: `${r.message} Syslog (the router log) has its own live check in the setup step "Send the router log here".` };
      }
      if (v.syslogPort) {
        return { ok: true, message: 'Syslog only: save, then the setup step "Send the router log here" shows when the first log line arrives.' };
      }
      return { ok: false, message: 'Enter an SNMP community or a syslog port.' };
    },
    checks: {
      router: (v) => checkRouter(v, system),
      snmp: (v) => checkSnmp(v, system, probe),
      firewall: (v) => checkFirewall(v, system),
      syslog: (v) => checkSyslog(v, system, live),
    },
    status() {
      const snmp = live.snmp.status();
      const sys = live.syslog.status();
      if (snmp.configured && snmp.error) return { status: 'error', message: snmp.error };
      if (sys.configured && sys.error) return { status: 'error', message: sys.error };
      if (snmp.configured && !snmp.lastOkAt) return { status: 'warning', message: 'Waiting for the first SNMP answer…' };
      if (!snmp.configured && sys.configured && !sys.lastPacketAt) return { status: 'warning', message: 'Waiting for the first log line from the router…' };
      return { status: 'ok', message: snmp.sysName ? `Connected to ${snmp.sysName}` : 'Connected' };
    },
    async configure(v) {
      const old = live;
      live = build(v);
      await Promise.all([old.syslog.stop(), old.snmp.stop()]);
      if (started) await startLive(live);
    },
    async start() {
      started = true;
      await startLive(live);
    },
    async stop() {
      started = false;
      await Promise.all([live.syslog.stop(), live.snmp.stop()]);
    },
  };
}

async function checkRouter(v, system) {
  const ip = v.routerIp;
  const [gateway, r] = await Promise.all([system.gateway(), system.reach(ip)]);
  const here = system.lanAddress(ip);
  const other = gateway && gateway !== ip ? gateway : null;
  const fill = other ? { routerIp: other } : undefined;
  const details = { router: ip, thisPc: here ?? 'not in this network', defaultGateway: gateway ?? 'none found' };
  if (!here) {
    return {
      ok: false, fill, details,
      message: `This PC has no address in the network of ${ip}. `
        + (other ? `Its router (default gateway) is ${other}: press Use this.` : 'Connect it to the router\'s network (cable or Wi-Fi) and check again.'),
    };
  }
  if (!r.up) {
    return {
      ok: false, fill, details,
      message: `${ip} does not answer (${r.reason === 'timeout' ? 'no reply' : r.reason}). `
        + (other ? `This PC's default gateway is ${other}, which is usually the router: press Use this.`
          : 'Check the address: on Windows, `ipconfig` shows it as Default Gateway.'),
    };
  }
  return {
    ok: true, fill, details: { ...details, ...(r.web ? { webInterface: `${r.port === 443 ? 'https' : 'http'}://${ip}` } : {}) },
    message: `The router at ${ip} answers; this PC is ${here} in its network.`
      + (other ? ` Note: this PC's default gateway is ${other}, not ${ip}. If ${other} is the router, press Use this.` : ''),
  };
}

async function checkSnmp(v, system, probe) {
  if (!v.snmpCommunity) {
    return {
      ok: false, fill: { snmpCommunity: randomCommunity() },
      message: 'No community yet. Press Use this for a random one, show it with the eye button and paste it into the router\'s '
        + 'read-only community field. Then save in the router and check again.',
    };
  }
  const r = await probe(v.routerIp, v.snmpCommunity);
  if (r.ok) {
    const weak = ['public', 'private'].includes(v.snmpCommunity.toLowerCase());
    return weak ? { ...r, message: `${r.message} But "${v.snmpCommunity}" is a well-known default: use a random community instead.` } : r;
  }
  if (r.code === 'timeout') {
    const reach = await system.reach(v.routerIp);
    return {
      ok: false,
      message: reach.up
        ? `The router answers, but not to SNMP with this community. Check in the router: SNMP agent on, version v2c, the `
          + 'read-only community exactly the same (it is case-sensitive) and saved. Some routers only answer listed '
          + 'managers: then add this PC\'s address there.'
        : `${v.routerIp} does not answer at all. Check the address in the first step.`,
    };
  }
  return { ok: false, message: r.message };
}

async function checkFirewall(v, system) {
  const port = v.syslogPort;
  if (!port) return { ok: false, message: 'Enter the Syslog UDP port in the settings below first (514 is the standard).', fill: { syslogPort: 514 } };
  if (system.platform !== 'win32') {
    return { ok: true, message: `Home HQ is not running on Windows, so there is no Windows Firewall rule to add. If this host has a firewall, let UDP port ${port} in from ${v.routerIp}.` };
  }
  const command = firewallCommand({ routerIp: v.routerIp, port });
  let fw;
  try {
    fw = await system.firewall();
  } catch (err) {
    return { ok: false, command, message: `Could not read the Windows Firewall (${err.message}). Add the rule with this command in an administrator PowerShell to be sure.` };
  }
  if (fw.blocks.length) {
    return {
      ok: false,
      message: `These firewall rules block Node.js and win over any allow rule: ${fw.blocks.join(', ')}. Open wf.msc, Inbound Rules, `
        + 'and disable them (Windows creates them when its "allow access" prompt was cancelled).',
    };
  }
  if (!fw.profiles.length) return { ok: true, message: 'The Windows Firewall is turned off, so no rule is needed.' };
  if (ruleAllows(fw.rules, { routerIp: v.routerIp, port })) {
    return { ok: true, message: `The firewall rule "${FIREWALL_RULE}" lets UDP port ${port} in from ${v.routerIp}.` };
  }
  return {
    ok: false, command,
    message: (fw.rules.length
      ? `The firewall rule "${FIREWALL_RULE}" is for another port or address, or it is turned off. `
      : `There is no firewall rule yet, so Windows drops the router's log. `)
      + 'Open PowerShell as administrator (Start, type PowerShell, Run as administrator), paste this command, press Enter, '
      + 'then check again. Home HQ itself never runs with administrator rights.',
  };
}

async function checkSyslog(v, system, live) {
  const port = v.syslogPort;
  if (!port) return { ok: false, message: 'Enter the Syslog UDP port in the settings below and save (514 is the standard).', fill: { syslogPort: 514 } };
  const rx = live.syslog;
  const saved = rx.port === port && rx.routerIp === v.routerIp && (rx.bindAddress ?? '') === (v.syslogBind ?? '');
  if (!saved) {
    const address = v.syslogBind || system.lanAddress(v.routerIp) || '0.0.0.0';
    const problem = await system.portProblem(port, address);
    if (problem) return { ok: false, message: portMessage(problem, port, address) };
    return { ok: false, message: `UDP port ${port} is free. Save the settings below, so Home HQ starts listening on it, then check again.` };
  }
  const st = rx.status();
  if (st.error) return { ok: false, message: st.error.includes('in use') ? portMessage('EADDRINUSE', port) : st.error };
  if (!st.listening) return { ok: false, pending: true, message: 'Starting the receiver…' };
  const now = Date.now();
  if (st.lastPacketAt && now - st.lastPacketAt < LOG_WINDOW_MS) {
    return { ok: true, message: `The router's log arrives: the last line came ${ago(now - st.lastPacketAt)} ago.`, details: { listening: `${st.address}:${port}`, received: st.received } };
  }
  if (st.lastForeign && now - st.lastForeign.at < LOG_WINDOW_MS) {
    return {
      ok: false,
      message: `Log packets arrive from ${st.lastForeign.from}, not from the router address ${v.routerIp}, so they are dropped. `
        + `If ${st.lastForeign.from} is the router, change Router address to it. With Docker every sender looks like the `
        + 'Docker gateway: use start.ps1 for the router log.',
    };
  }
  return {
    ok: false, pending: true, details: { listening: `${st.address}:${port}`, acceptsFrom: v.routerIp },
    message: `Listening on ${st.address}:${port}. Waiting for the router's first log line… In the router, the server IP must be `
      + `${st.address} and the port ${port}; saving the log settings or logging in usually sends a line. Nothing after a few `
      + 'minutes? Check the firewall step.',
  };
}

function portMessage(code, port, address) {
  if (code === 'EADDRINUSE') {
    return `UDP port ${port} is used by another program. Pick another port here (for example 5514) and the same in the router, `
      + 'if the router lets you set the port; otherwise close the other syslog program.';
  }
  if (code === 'EACCES') return `This PC does not allow Home HQ to use UDP port ${port}. Pick a port above 1024, for example 5514.`;
  if (code === 'EADDRNOTAVAIL') return `${address} is not an address of this PC. Clear "Listen on" to use the address in the router's network.`;
  return `UDP port ${port} cannot be used: ${code}.`;
}
