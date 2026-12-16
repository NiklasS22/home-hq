// Router integration: SNMP v2c polling (uptime, interfaces, throughput) and a syslog receiver for its log.
// No router login is used.
import { RouterSnmp, RouterSyslog } from '../router.js';
import { SnmpClient, isException } from '../snmp.js';

const IP = '^(?:\\d{1,3}(?:\\.\\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:.]*)$';
const SYS_DESCR = '1.3.6.1.2.1.1.1.0';
const SYS_NAME = '1.3.6.1.2.1.1.5.0';

const GUIDE = [
  {
    title: 'Find the router\'s address',
    body: 'Usually the gateway of your network, for example `192.168.1.1` or `192.168.0.1`. On Windows, `ipconfig` '
      + 'shows it as *Default Gateway*.',
  },
  {
    title: 'Turn on SNMP (read-only)',
    body: 'In the router\'s web interface look for **SNMP** (often under *System Tools* or *Administration*). Turn on '
      + 'SNMP v2c with a **read-only** community. Use a long random value instead of `public`, and never allow SNMP '
      + 'from the internet (WAN).',
  },
  {
    title: 'Optional: send the router log here',
    body: 'Under **System Log** / **Remote log** enter this PC\'s address and a UDP port (514 is the standard), then '
      + 'enter the same port here. Only packets from the router\'s address are accepted. With Docker the sender '
      + 'address is rewritten, so the syslog receiver only works with `start.ps1`.',
  },
  { title: 'Test the connection', body: 'Home HQ asks the router for its name over SNMP.', check: 'test' },
];

const text = (vb) => (vb && !isException(vb) && Buffer.isBuffer(vb.value) ? vb.value.toString('utf8').replace(/\0+$/, '').trim() : null);

/** One SNMP GET of the router's name and description. */
export async function probeSnmp(host, community, { Client = SnmpClient } = {}) {
  const client = new Client({ host, community, timeoutMs: 2500, retries: 1 });
  try {
    const sys = await client.get([SYS_DESCR, SYS_NAME]);
    const details = { sysName: text(sys.get(SYS_NAME)), sysDescr: text(sys.get(SYS_DESCR)) };
    return { ok: true, message: `SNMP answers: ${details.sysName || details.sysDescr || host}.`, details };
  } catch (err) {
    return {
      ok: false,
      message: err.code === 'ETIMEDOUT'
        ? `No SNMP answer from ${host}. Is SNMP on, the community right and this PC allowed?`
        : `SNMP failed: ${err.message}`,
    };
  }
}

/** @returns {import('./registry.js').Integration} */
export function routerIntegration({ dataDir, probe = probeSnmp }) {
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
    guide: GUIDE,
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
        return { ...r, message: `${r.message} Syslog has no live test: watch Monitoring > Router for the first log line.` };
      }
      if (v.syslogPort) {
        return { ok: true, message: 'Syslog has no live test: save, then watch Monitoring > Router for the first log line.' };
      }
      return { ok: false, message: 'Enter an SNMP community or a syslog port.' };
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
