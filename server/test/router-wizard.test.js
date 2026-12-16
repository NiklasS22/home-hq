import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/config/settings.js';
import { IntegrationRegistry } from '../src/integrations/registry.js';
import { randomCommunity, routerIntegration } from '../src/integrations/router.js';
import { firewallCommand, parseProcRoute, parseRoutePrint, ruleAllows, udpPortProblem } from '../src/integrations/routerChecks.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'hq-router-wizard-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.bind(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

/** Fake probes of the PC and network; override per test. */
const fakeSystem = (o = {}) => ({
  platform: 'win32',
  gateway: async () => '192.168.0.1',
  lanAddress: (ip) => (ip.startsWith('192.168.0.') || ip === '127.0.0.1' ? (ip === '127.0.0.1' ? '127.0.0.1' : '192.168.0.23') : null),
  reach: async (ip) => (ip === '192.168.0.1' ? { up: true, port: 80, web: true } : { up: false, reason: 'timeout' }),
  portProblem: async () => null,
  firewall: async () => ({ rules: [], blocks: [], profiles: ['Domain', 'Private', 'Public'] }),
  ...o,
});

const ROUTE_PRINT = `
IPv4 Route Table
===========================================================================
Active Routes:
Network Destination        Netmask          Gateway       Interface  Metric
          0.0.0.0          0.0.0.0      10.0.0.1      10.0.0.50     50
          0.0.0.0          0.0.0.0      192.168.0.1    192.168.0.23     25
===========================================================================
Persistent Routes:
  Network Address          Netmask  Gateway Address  Metric
          0.0.0.0          0.0.0.0      172.16.0.1  Default
`;

test('default gateway is parsed from route print and /proc/net/route', () => {
  assert.equal(parseRoutePrint(ROUTE_PRINT), '192.168.0.1');
  assert.equal(parseRoutePrint('nothing here'), null);
  const proc = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n'
    + 'eth0\t0000A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\n'
    + 'eth0\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\n';
  assert.equal(parseProcRoute(proc), '192.168.0.1');
});

test('router check confirms the router and suggests the default gateway', async () => {
  const router = routerIntegration({ dataDir: await tmp(), system: fakeSystem() });
  const ok = await router.checks.router({ routerIp: '192.168.0.1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.fill, undefined);
  assert.match(ok.message, /192\.168\.0\.23/);
  assert.equal(ok.details.webInterface, 'http://192.168.0.1');

  const wrongNet = await router.checks.router({ routerIp: '192.168.1.1' });
  assert.equal(wrongNet.ok, false);
  assert.deepEqual(wrongNet.fill, { routerIp: '192.168.0.1' });
  assert.match(wrongNet.message, /no address in the network/);

  const silent = await router.checks.router({ routerIp: '192.168.0.254' });
  assert.equal(silent.ok, false);
  assert.match(silent.message, /does not answer/);
  assert.deepEqual(silent.fill, { routerIp: '192.168.0.1' });
});

test('snmp check suggests a community and explains each failure', async () => {
  const probe = async (host, community) => {
    if (community === 'right' || community === 'public') return { ok: true, message: 'SNMP answers: gw.' };
    if (community === 'off') return { ok: false, code: 'closed', message: `${host} rejects SNMP (UDP port 161 is closed): the SNMP agent is off in the router.` };
    return { ok: false, code: 'timeout', message: 'No SNMP answer' };
  };
  const router = routerIntegration({ dataDir: await tmp(), probe, system: fakeSystem() });
  const empty = await router.checks.snmp({ routerIp: '192.168.0.1' });
  assert.equal(empty.ok, false);
  assert.match(empty.fill.snmpCommunity, /^[A-Za-z0-9]{24}$/);
  assert.notEqual(randomCommunity(), randomCommunity());

  assert.equal((await router.checks.snmp({ routerIp: '192.168.0.1', snmpCommunity: 'right' })).ok, true);
  assert.match((await router.checks.snmp({ routerIp: '192.168.0.1', snmpCommunity: 'public' })).message, /well-known default/);
  assert.match((await router.checks.snmp({ routerIp: '192.168.0.1', snmpCommunity: 'wrong' })).message, /case-sensitive/);
  assert.match((await router.checks.snmp({ routerIp: '192.168.0.9', snmpCommunity: 'wrong' })).message, /does not answer at all/);
  assert.match((await router.checks.snmp({ routerIp: '192.168.0.1', snmpCommunity: 'off' })).message, /agent is off/);
});

test('firewall check reads the rule, warns about node.exe blocks and offers one admin command', async () => {
  const v = { routerIp: '192.168.0.1', syslogPort: 514 };
  const rv = { routerIp: '192.168.0.1', port: 514 };
  const rule = { enabled: 'True', direction: 'Inbound', action: 'Allow', protocol: 'UDP', port: '514', remote: '192.168.0.1' };
  assert.equal(ruleAllows([rule], rv), true);
  assert.equal(ruleAllows([{ ...rule, port: '5514' }], rv), false);
  assert.equal(ruleAllows([{ ...rule, remote: '10.0.0.1' }], rv), false);
  assert.equal(ruleAllows([{ ...rule, enabled: 'False' }], rv), false);
  assert.equal(ruleAllows([{ ...rule, remote: 'LocalSubnet' }], rv), true);
  assert.throws(() => firewallCommand({ routerIp: '1.2.3.4; rm', port: 514 }));

  const missing = await routerIntegration({ dataDir: await tmp(), system: fakeSystem() }).checks.firewall(v);
  assert.equal(missing.ok, false);
  assert.match(missing.command, /New-NetFirewallRule .*-Protocol UDP -LocalPort 514 -RemoteAddress 192\.168\.0\.1/);
  assert.match(missing.message, /administrator/);

  const present = await routerIntegration({ dataDir: await tmp(), system: fakeSystem({ firewall: async () => ({ rules: [rule], blocks: [], profiles: ['Private'] }) }) }).checks.firewall(v);
  assert.equal(present.ok, true);

  const blocked = await routerIntegration({ dataDir: await tmp(), system: fakeSystem({ firewall: async () => ({ rules: [rule], blocks: ['node.exe'], profiles: ['Private'] }) }) }).checks.firewall(v);
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /block Node\.js.*node\.exe/);

  const noPort = await routerIntegration({ dataDir: await tmp(), system: fakeSystem() }).checks.firewall({ routerIp: '192.168.0.1' });
  assert.deepEqual(noPort.fill, { syslogPort: 514 });

  const linux = await routerIntegration({ dataDir: await tmp(), system: fakeSystem({ platform: 'linux' }) }).checks.firewall(v);
  assert.equal(linux.ok, true);
});

test('syslog check: save first, port taken, waiting, packets from another address, then arrived', async () => {
  const port = await freePort();
  const v = { routerIp: '127.0.0.1', syslogPort: port, syslogBind: '127.0.0.1' };

  const taken = routerIntegration({ dataDir: await tmp(), system: fakeSystem({ portProblem: async () => 'EADDRINUSE' }) });
  assert.match((await taken.checks.syslog(v)).message, /used by another program/);

  const router = routerIntegration({ dataDir: await tmp(), system: fakeSystem() });
  assert.match((await router.checks.syslog(v)).message, /Save the settings/);
  await router.configure(v);
  await router.start();
  await wait(50);
  const waiting = await router.checks.syslog(v);
  assert.equal(waiting.pending, true);
  assert.match(waiting.message, new RegExp(`127\\.0\\.0\\.1:${port}`));

  router.syslog.onPacket(Buffer.from('<14>hello'), { address: '192.168.0.77' });
  const foreign = await router.checks.syslog(v);
  assert.equal(foreign.ok, false);
  assert.match(foreign.message, /arrive from 192\.168\.0\.77/);

  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.send(Buffer.from('<14>Dec 16 10:00:00 dhcpd: hello'), port, '127.0.0.1', r));
  s.close();
  await wait(50);
  const arrived = await router.checks.syslog(v);
  assert.equal(arrived.ok, true);
  assert.match(arrived.message, /arrives/);
  await router.stop();
});

test('udpPortProblem reports a taken port', async () => {
  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.bind(0, '127.0.0.1', r));
  assert.equal(await udpPortProblem(s.address().port, '127.0.0.1'), 'EADDRINUSE');
  await new Promise((r) => s.close(r));
  assert.equal(await udpPortProblem(await freePort(), '127.0.0.1'), null);
});

test('registry runs named checks on unsaved values and builds the guide from the values', async () => {
  const dir = await tmp();
  const registry = new IntegrationRegistry({ store: new SettingsStore({ dataDir: dir }), log: () => {} });
  registry.register(routerIntegration({ dataDir: dir, system: fakeSystem() }));
  const detail = await registry.detail('router');
  assert.deepEqual(detail.guide.map((g) => g.check), ['router', 'snmp', 'firewall', 'syslog', 'test']);
  assert.equal(detail.guide.find((g) => g.check === 'syslog').watch, 5);

  assert.equal((await registry.check('router', 'router', { routerIp: '192.168.0.1' })).ok, true);
  const bad = await registry.check('router', 'router', { routerIp: 'not an ip!' });
  assert.equal(bad.ok, false);
  assert.ok(bad.details.fields.routerIp);
  await assert.rejects(registry.check('router', 'nope', {}), (e) => e.status === 404);
  await assert.rejects(registry.check('router', 'toString', {}), (e) => e.status === 404);
});

test('checks route: admin only, unknown check is 404', async () => {
  const { createApp } = await import('../src/app.js');
  const { loadBootstrap } = await import('../src/config/bootstrap.js');
  const dir = await tmp();
  const fakeAuth = (req, res, next) => {
    const role = req.headers['x-test-role'];
    req.user = { id: role, username: role, roles: role === 'admin' ? ['user', 'admin'] : ['user'] };
    next();
  };
  const config = loadBootstrap({ DATA_DIR: dir, WORKSPACE_DIR: dir, PROBE_SERVICES: 'false', PORT: '0' });
  const built = await createApp({ config, env: {}, authenticate: fakeAuth,
    integrations: { router: ({ dataDir }) => routerIntegration({ dataDir, system: fakeSystem() }) } });
  const server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const post = (p, role) => fetch(`http://127.0.0.1:${server.address().port}${p}`, {
    method: 'POST', headers: { 'x-test-role': role, 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: { routerIp: '192.168.0.1' } }),
  });
  try {
    assert.equal((await post('/api/integrations/router/checks/router', 'user')).status, 403);
    const ok = await post('/api/integrations/router/checks/router', 'admin');
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);
    assert.equal((await post('/api/integrations/router/checks/nope', 'admin')).status, 404);
  } finally {
    server.close();
    await built.stop();
  }
});
