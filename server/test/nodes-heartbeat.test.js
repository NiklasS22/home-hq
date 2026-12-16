// Node heartbeat, metrics and pull-based config (ADR 0004): one test per threat this part covers (T6, T8, T9) plus
// health transitions, config versioning and the node:<id> integration.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadBootstrap } from '../src/config/bootstrap.js';
import { HISTORY_POINTS, NodeMetrics, parseHeartbeat } from '../src/nodes/metrics.js';
import { agentValues, configSchema } from '../src/nodes/config.js';
import { validateConfig } from '../../node-agent/homehq-node.mjs';

const MIN = 60_000;
let clock = Date.parse('2026-12-16T12:00:00Z');
const tick = (ms) => { clock += ms; };

const fakeAuth = (req, res, next) => {
  const role = req.headers['x-test-role'];
  if (!role) return res.status(401).json({ error: 'missing token' });
  req.user = { id: role, username: role, roles: role === 'admin' ? ['user', 'admin'] : ['user'] };
  next();
};

let base; let server; let built; let dataDir;

before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-nodes-hb-'));
  const agentDir = path.join(dataDir, 'node-agent');
  await fs.mkdir(agentDir);
  for (const f of ['install.sh', 'install.ps1', 'homehq-node.mjs']) await fs.writeFile(path.join(agentDir, f), 'x\n');
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', NODE_AGENT_DIR: agentDir });
  built = await createApp({ config, authenticate: fakeAuth, now: () => clock });
  await built.registry.startAll();
  server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const saved = await admin('PUT', '/api/integrations/nodes', { values: { publicUrl: 'https://hub.example.ts.net' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
});
after(async () => { server?.close(); await built?.stop(); });

async function call(method, p, { role, body, headers = {} } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { ...(role ? { 'x-test-role': role } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty or text */ }
  return { status: res.status, body: json, headers: res.headers };
}
const admin = (method, p, body) => call(method, p, { role: 'admin', body });
const user = (method, p, body) => call(method, p, { role: 'user', body });
const agent = (method, p, { token, body, ip = '100.64.0.1' } = {}) => call(method, `/api/node-agent${p}`, {
  body, headers: { 'Home-HQ-Node-Protocol': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}), 'X-Forwarded-For': ip },
});

const ALL_CAPS = ['metrics.basic', 'metrics.temperature', 'metrics.battery', 'watch.systemd', 'watch.http-local'];
let ipCounter = 10;
async function enrolled(capabilities = ALL_CAPS) {
  const p = await admin('POST', '/api/nodes/pairings');
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const e = await agent('POST', '/enroll', {
    body: { code: p.body.code, hostname: 'pi', platform: 'linux', arch: 'arm64', agentVersion: '1.0.0', capabilities },
    ip: `100.64.2.${ipCounter++}`,
  });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  return { id: e.body.nodeId, token: e.body.token, pairingId: p.body.pairingId };
}
async function activeNode(capabilities) {
  const n = await enrolled(capabilities);
  assert.equal((await admin('POST', `/api/nodes/pairings/${n.pairingId}/approve`)).status, 200);
  return n;
}
const goodBody = (extra = {}) => ({
  agentVersion: '1.0.0', appliedVersion: null, uptime: 1234,
  metrics: {
    cpu: 12.5, memory: { totalBytes: 8e9, usedBytes: 2e9, percent: 25 }, load: [0.1, 0.2, 0.3],
    disks: [{ mount: '/', totalBytes: 64e9, usedBytes: 32e9, percent: 50 }, { mount: '/boot', totalBytes: 1e9, usedBytes: 9e8, percent: 90 }],
    temperature: 48.2, battery: { percent: 80, charging: true, status: 'Charging' },
  },
  services: [{ kind: 'systemd', name: 'pihole-FTL.service', ok: true, state: 'active' }, { kind: 'http', name: 'http://127.0.0.1:80/', ok: true, status: 200, ms: 4 }],
  ...extra,
});
const beat = (n, body = goodBody(), wait = 11_000) => { tick(wait); return agent('POST', '/heartbeat', { token: n.token, body }); };
const nodeConfig = (n, values) => admin('PUT', `/api/integrations/node:${n.id}`, { values });

test('heartbeat: metrics, services and lastSeenAt from the hub clock reach the summary, detail and history', async () => {
  const n = await activeNode();
  const r = await beat(n, goodBody({ lastSeenAt: '1999-01-01T00:00:00Z' }));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['configVersion', 'heartbeatSeconds', 'rotate', 'state']);
  assert.deepEqual({ state: r.body.state, configVersion: r.body.configVersion, heartbeatSeconds: r.body.heartbeatSeconds }, { state: 'active', configVersion: 0, heartbeatSeconds: 30 });
  const list = await user('GET', '/api/nodes');
  const s = list.body.find((x) => x.id === n.id);
  assert.equal(s.health, 'online');
  assert.equal(s.lastSeenAt, new Date(clock).toISOString());
  assert.deepEqual(s.metrics, { cpu: 12.5, memory: 25, disk: 90, temperature: 48.2, battery: { percent: 80, charging: true } });
  const d = (await user('GET', `/api/nodes/${n.id}`)).body;
  assert.equal(d.latest.uptime, 1234);
  assert.equal(d.latest.disks.length, 2);
  assert.equal(d.services.length, 2);
  assert.equal(d.history.length, 1);
  assert.deepEqual((await user('GET', `/api/nodes/${n.id}/history`)).body.points, d.history);
});

test('T6: a lying node cannot store out-of-range numbers, long strings, markup-only fields or extra keys', async () => {
  const n = await activeNode();
  const evil = {
    agentVersion: '<img src=x>', appliedVersion: -5, applyError: 'e'.repeat(2000), uptime: -1, isAdmin: true,
    metrics: {
      cpu: 1e9, memory: { totalBytes: 'lots', usedBytes: -1, percent: 101 }, load: [1, 2], temperature: 9000,
      disks: Array.from({ length: 10 }, (_, i) => ({ mount: `/m${i}\u0000\n${'x'.repeat(500)}`, percent: i * 50 })),
      battery: { percent: Number.NaN, charging: 'yes', status: 's'.repeat(100) }, extra: { x: 1 },
    },
    services: [
      ...Array.from({ length: 50 }, (_, i) => ({ kind: 'systemd', name: `u${i}`, ok: 'true', state: 's'.repeat(100) })),
      { kind: 'shell', name: 'rm -rf /', ok: true },
    ],
  };
  const r = await beat(n, evil);
  assert.equal(r.status, 200);
  const d = (await admin('GET', `/api/nodes/${n.id}`)).body;
  assert.equal(d.agentVersion, '1.0.0', 'invalid version ignored');
  assert.equal(d.appliedVersion, null);
  assert.equal(d.applyError.length, 500);
  assert.equal(d.latest.uptime, null);
  assert.deepEqual(d.metrics, { cpu: null, memory: null, disk: 100, battery: { percent: null, charging: null } });
  assert.deepEqual(d.latest.memory, { totalBytes: null, usedBytes: null, percent: null });
  assert.equal(d.latest.load, null);
  assert.equal(d.latest.temperature, null);
  assert.equal(d.latest.disks.length, 4);
  assert.ok(d.latest.disks.every((x) => x.mount.length <= 100 && !/[\0\n]/.test(x.mount)));
  assert.deepEqual(d.latest.battery, { percent: null, charging: null, status: 's'.repeat(20) });
  assert.equal(d.services.length, 30);
  assert.ok(d.services.every((x) => x.kind === 'systemd' && x.ok === false && x.state.length <= 40));
  assert.ok(!JSON.stringify(d).includes('isAdmin'));
  assert.ok(!JSON.stringify(d).includes('extra'));

  for (const body of ['[1,2]', '"text"', 'null']) {
    const bad = await (async () => { tick(11_000); return agent('POST', '/heartbeat', { token: n.token, body }); })();
    assert.equal(bad.status, 400, body);
    assert.equal(bad.body.code, 'invalid_request');
  }
});

test('T9: heartbeats over 32 KB get 413, faster than every 10 s get 429; history stays bounded', async () => {
  const n = await activeNode();
  const big = await beat(n, goodBody({ applyError: 'x'.repeat(33 * 1024) }));
  assert.equal(big.status, 413);
  assert.equal((await beat(n)).status, 200);
  const fast = await beat(n, goodBody(), 5_000);
  assert.equal(fast.status, 429);
  assert.equal(fast.body.code, 'rate_limited');
  assert.ok(Number(fast.headers.get('retry-after')) >= 1);
  assert.equal((await beat(n, goodBody(), 6_000)).status, 200, '10 s after the last accepted one');

  let t = Date.parse('2026-12-01T00:00:00Z');
  const m = new NodeMetrics({ dataDir, now: () => t });
  for (let i = 0; i < HISTORY_POINTS + 500; i++) { m.record('n', parseHeartbeat(goodBody())); t += MIN; }
  assert.ok(m.history('n').length <= HISTORY_POINTS);
  assert.ok(m.nodes.get('n').points.length <= HISTORY_POINTS);
});

test('history: one point per minute, CPU averaged within the minute', () => {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const m = new NodeMetrics({ dataDir, now: () => t });
  m.record('n', parseHeartbeat(goodBody({ metrics: { cpu: 10 } })));
  t += 20_000;
  m.record('n', parseHeartbeat(goodBody({ metrics: { cpu: 30 } })));
  t += 50_000;
  m.record('n', parseHeartbeat(goodBody({ metrics: { cpu: 5 } })));
  const h = m.history('n');
  assert.deepEqual(h.map((p) => p.cpu), [20, 5]);
  assert.equal(h[0].at, '2026-12-01T00:00:00.000Z');
});

test('history is saved and loaded like the monitoring history: 24 h, known nodes, valid points only', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-node-metrics-'));
  let t = Date.parse('2026-12-01T00:00:00Z');
  const m = new NodeMetrics({ dataDir: dir, now: () => t });
  m.record('a', parseHeartbeat(goodBody()));
  m.record('gone', parseHeartbeat(goodBody()));
  t += 2 * MIN;
  m.record('a', parseHeartbeat(goodBody()));
  await m.save();
  const file = JSON.parse(await fs.readFile(path.join(dir, 'node-metrics.json'), 'utf8'));
  file.nodes.a.points.push(['bad'], [t, 'x', 1, 1, 1, 1]);
  await fs.writeFile(path.join(dir, 'node-metrics.json'), JSON.stringify(file));

  t += 24 * 60 * MIN - MIN; // the first point is now older than 24 h
  const loaded = new NodeMetrics({ dataDir: dir, now: () => t });
  await loaded.load(new Set(['a']));
  assert.equal(loaded.history('a').length, 1);
  assert.equal(loaded.latest('a').metrics.cpu, 12.5);
  assert.equal(loaded.latest('gone'), null);
});

test('health: online, late after 3 missed intervals, offline after offlineAfterSeconds, with events and integration status', async () => {
  const n = await activeNode();
  assert.equal((await beat(n)).status, 200);
  const health = async () => (await user('GET', '/api/nodes')).body.find((x) => x.id === n.id).health;
  const integration = async (id) => (await user('GET', `/api/integrations/${id}`)).body;
  assert.equal(await health(), 'online');
  tick(89_000);
  assert.equal(await health(), 'online');
  tick(2_000);
  assert.equal(await health(), 'late');
  assert.equal((await integration(`node:${n.id}`)).status, 'warning');
  assert.equal((await integration('nodes')).status, 'warning');
  tick(300_000 - 91_000 + 1_000);
  assert.equal(await health(), 'offline');
  assert.equal((await integration(`node:${n.id}`)).status, 'error');
  const events = (await user('GET', `/api/nodes/${n.id}`)).body.events;
  assert.equal(events[0].type, 'offline');
  assert.equal((await beat(n)).status, 200);
  assert.equal(await health(), 'online');
  assert.equal((await user('GET', `/api/nodes/${n.id}`)).body.events[0].type, 'online');

  // A node's own interval decides when it is late.
  assert.equal((await nodeConfig(n, { heartbeatSeconds: 120 })).status, 200);
  const r = await beat(n);
  assert.equal(r.body.heartbeatSeconds, 120);
  tick(300_000);
  assert.equal(await health(), 'online');
  tick(61_000);
  assert.equal(await health(), 'late', 'past offlineAfterSeconds, but a long interval is late first');
  tick(120_000);
  assert.equal(await health(), 'offline', 'after 4 of its intervals');
  await nodeConfig(n, { heartbeatSeconds: null });
});

test('address and agent version changes are node events', async () => {
  const n = await activeNode();
  tick(11_000);
  await agent('POST', '/heartbeat', { token: n.token, body: goodBody({ agentVersion: '1.1.0' }), ip: '100.64.99.1' });
  const events = (await admin('GET', `/api/nodes/${n.id}`)).body.events.map((e) => e.type);
  assert.ok(events.includes('agent_version'));
  assert.ok(events.includes('address'));
});

test('config: 403 while pending, version 0 with defaults until the first save', async () => {
  const pending = await enrolled();
  const hb = await agent('POST', '/heartbeat', { token: pending.token, body: goodBody() });
  assert.equal(hb.body.state, 'pending');
  const c = await agent('GET', '/config', { token: pending.token });
  assert.equal(c.status, 403);
  assert.equal(c.body.code, 'pending');
  assert.equal((await user('GET', '/api/integrations')).body.some((i) => i.id === `node:${pending.id}`), false, 'no integration before approval');
  const d = (await user('GET', `/api/nodes/${pending.id}`)).body;
  assert.deepEqual(d.history, [], 'pending nodes store no metrics');

  const n = await activeNode();
  const first = await agent('GET', '/config', { token: n.token });
  assert.deepEqual(first.body, { version: 0, values: {} });
});

test('config: every save is a new version the node pulls; lists become arrays the real agent accepts', async () => {
  const n = await activeNode();
  const saved = await nodeConfig(n, { watchServices: 'pihole-FTL.service\nunbound.service, pihole-FTL.service', httpChecks: 'http://127.0.0.1/admin/', logLevel: 'debug' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.values.watchServices, 'pihole-FTL.service\nunbound.service');
  assert.equal((await beat(n)).body.configVersion, 1);
  const c = await agent('GET', '/config', { token: n.token });
  assert.equal(c.body.version, 1);
  assert.deepEqual(c.body.values.watchServices, ['pihole-FTL.service', 'unbound.service']);
  assert.deepEqual(c.body.values.httpChecks, ['http://127.0.0.1/admin/']);
  assert.equal(c.body.values.logLevel, 'debug');
  assert.doesNotThrow(() => validateConfig(c.body.values), 'the agent accepts what the hub sends');
  assert.equal((await nodeConfig(n, { logLevel: 'debug' })).status, 200);
  assert.equal((await beat(n)).body.configVersion, 2, 'a save with the same values is still a new version');

  // Applied, pending and error, as the agent reports them.
  let s = (await user('GET', `/api/nodes/${n.id}/config`)).body;
  assert.equal(s.state, 'pending');
  await agent('GET', '/config', { token: n.token });
  await beat(n, goodBody({ appliedVersion: 2 }));
  s = (await user('GET', `/api/nodes/${n.id}/config`)).body;
  assert.deepEqual([s.version, s.appliedVersion, s.state], [2, 2, 'applied']);
  assert.equal((await user('GET', `/api/integrations/node:${n.id}`)).body.status, 'ok');
  await nodeConfig(n, { logLevel: 'warn' });
  await agent('GET', '/config', { token: n.token });
  await beat(n, goodBody({ appliedVersion: 2, applyError: 'Config version 3 was not applied: x' }));
  s = (await user('GET', `/api/nodes/${n.id}/config`)).body;
  assert.equal(s.state, 'error');
  const st = (await user('GET', `/api/integrations/node:${n.id}`)).body;
  assert.equal(st.status, 'error');
  assert.match(st.message, /version 3/);
  await nodeConfig(n, { logLevel: 'info' });
  assert.equal((await user('GET', `/api/nodes/${n.id}/config`)).body.state, 'pending', 'an older error does not mark a newer version');
});

test('T8: config is data from an allowlist; bad names, remote URLs and unknown keys are refused', async () => {
  const n = await activeNode();
  const bad = [
    [{ watchServices: 'ssh; rm -rf /' }, 'watchServices'],
    [{ watchServices: '-H' }, null],
    [{ watchServices: Array.from({ length: 21 }, (_, i) => `u${i}`).join('\n') }, 'watchServices'],
    [{ httpChecks: 'http://192.168.1.1/' }, 'httpChecks'],
    [{ httpChecks: 'file:///etc/passwd' }, 'httpChecks'],
    [{ httpChecks: 'http://user:pw@localhost/' }, 'httpChecks'],
    [{ heartbeatSeconds: 5 }, 'heartbeatSeconds'],
    [{ heartbeatSeconds: 30.5 }, 'heartbeatSeconds'],
    [{ logLevel: 'trace' }, 'logLevel'],
    [{ command: 'reboot' }, null],
    [{ hubUrl: 'https://evil.example' }, null],
  ];
  for (const [values, field] of bad) {
    const r = await nodeConfig(n, values);
    if (values.watchServices === '-H') {
      // A leading dash is a valid unit name for the pattern; the agent passes it after "--" to systemctl.
      assert.equal(r.status, 200);
      continue;
    }
    assert.equal(r.status, 400, JSON.stringify(values));
    if (field) assert.ok(r.body.fields?.[field], `${JSON.stringify(values)} -> ${JSON.stringify(r.body)}`);
  }
  // Only admins write; the node itself has no route to change its config.
  assert.equal((await user('PUT', `/api/integrations/node:${n.id}`, { values: { logLevel: 'debug' } })).status, 403);
  assert.equal((await agent('PUT', '/config', { token: n.token, body: { values: { logLevel: 'debug' } } })).status, 404);
  assert.equal((await agent('POST', '/config', { token: n.token, body: { values: { logLevel: 'debug' } } })).status, 404);
});

test('T8: fields follow capabilities; a capability grants nothing beyond offering a field', async () => {
  const minimal = await activeNode(['metrics.basic', 'root.shell']);
  const d = (await admin('GET', `/api/integrations/node:${minimal.id}`)).body;
  assert.deepEqual(d.schema.fields.map((f) => f.key), ['heartbeatSeconds', 'metricsDisk', 'logLevel']);
  assert.equal((await nodeConfig(minimal, { watchServices: 'ssh.service' })).status, 400);
  const win = configSchema(['watch.windows-service']).fields.find((f) => f.key === 'watchServices');
  assert.match(win.label, /Windows/);
  assert.deepEqual(agentValues({ watchServices: 'a\nb', logLevel: 'info', heartbeatSeconds: null }), { watchServices: ['a', 'b'], logLevel: 'info' });
});

test('config: the last 10 versions are kept and restorable as a new version; reset saves the defaults', async () => {
  const n = await activeNode();
  for (let i = 1; i <= 11; i++) assert.equal((await nodeConfig(n, { heartbeatSeconds: 20 + i })).status, 200);
  let s = (await user('GET', `/api/nodes/${n.id}/config`)).body;
  assert.equal(s.version, 11);
  assert.deepEqual(s.versions.map((v) => v.version), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.equal(s.versions[0].values.heartbeatSeconds, 31);

  assert.equal((await user('POST', `/api/nodes/${n.id}/config/restore`, { version: 3 })).status, 403);
  assert.equal((await admin('POST', `/api/nodes/${n.id}/config/restore`, { version: 1 })).status, 404);
  assert.equal((await admin('POST', `/api/nodes/${n.id}/config/restore`, { version: '3' })).status, 400);
  const r = await admin('POST', `/api/nodes/${n.id}/config/restore`, { version: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.version, 12);
  assert.equal(r.body.versions[0].values.heartbeatSeconds, 23);
  assert.equal((await agent('GET', '/config', { token: n.token })).body.values.heartbeatSeconds, 23);

  const reset = await admin('DELETE', `/api/integrations/node:${n.id}`);
  assert.equal(reset.status, 200);
  s = (await user('GET', `/api/nodes/${n.id}/config`)).body;
  assert.equal(s.version, 13);
  assert.equal((await agent('GET', '/config', { token: n.token })).body.values.heartbeatSeconds, undefined);
});

test('node:<id> integration: added on approval, test() reports online and version, removed with the node, not a setup step', async () => {
  const n = await activeNode();
  const list = (await user('GET', '/api/integrations')).body;
  const i = list.find((x) => x.id === `node:${n.id}`);
  assert.equal(i.category, 'nodes');
  assert.equal(i.name, 'pi');
  assert.equal((await user('GET', '/api/setup/status')).body.items.some((x) => x.id.startsWith('node:')), false);

  const off = (await admin('POST', `/api/integrations/node:${n.id}/test`, { values: { logLevel: 'warn' } })).body;
  assert.equal(off.ok, false);
  assert.match(off.message, /offline/);
  await beat(n);
  const on = (await admin('POST', `/api/integrations/node:${n.id}/test`, { values: {} })).body;
  assert.equal(on.ok, true);
  assert.equal(on.details.health, 'online');
  const invalidTest = (await admin('POST', `/api/integrations/node:${n.id}/test`, { values: { httpChecks: 'http://example.com/' } })).body;
  assert.equal(invalidTest.ok, false);
  assert.equal((await user('GET', '/api/nodes/' + n.id + '/config')).body.version, 0, 'test saves nothing');

  await admin('PATCH', `/api/nodes/${n.id}`, { name: 'dns-pi' });
  assert.equal((await user('GET', `/api/integrations/node:${n.id}`)).body.name, 'dns-pi');
  await admin('PATCH', `/api/nodes/${n.id}`, { disabled: true });
  assert.equal((await user('GET', `/api/integrations/node:${n.id}`)).body.status, 'disabled');

  assert.equal((await admin('DELETE', `/api/nodes/${n.id}`)).status, 204);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await user('GET', `/api/integrations/node:${n.id}`)).status, 404);
  assert.equal((await user('GET', `/api/nodes/${n.id}/history`)).status, 404);
  assert.equal(built.nodes.metrics.latest(n.id), null);
});

test('node integrations come back after a restart, with config versions and metrics', async () => {
  const n = await activeNode();
  await nodeConfig(n, { logLevel: 'warn' });
  await beat(n);
  await built.nodes.stop();
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', NODE_AGENT_DIR: path.join(dataDir, 'node-agent') });
  const again = await createApp({ config, authenticate: fakeAuth, now: () => clock });
  await again.registry.startAll();
  try {
    const d = await again.registry.detail(`node:${n.id}`);
    assert.equal(d.values.logLevel, 'warn');
    assert.equal(again.nodes.metrics.latest(n.id).metrics.cpu, 12.5);
  } finally {
    await again.stop();
    built.nodes.start();
  }
});
