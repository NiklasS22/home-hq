import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadBootstrap } from '../src/config/bootstrap.js';
import { isPrivateIPv4, localNetworks, parseNetwork, scanNetworks } from '../src/integrations/discovery.js';
import { probeZigbee, zigbeeIntegration } from '../src/integrations/zigbee.js';
import { coordinatorInfo } from '../src/zigbee.js';

/** Stand-in for the WebSocket client: replays `messages` after open, or fails / closes with a code. */
function fakeSocket(messages, { fail = false, closeCode } = {}) {
  return class {
    constructor(url) {
      this.handlers = {};
      FakeLog.urls.push(url);
      setTimeout(() => {
        if (fail) { this.emit('error', {}); this.emit('close', { code: 1006 }); return; }
        this.emit('open', {});
        if (closeCode) return this.emit('close', { code: closeCode });
        for (const m of messages) this.emit('message', { data: JSON.stringify(m) });
      }, 5);
    }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    emit(type, ev) { this.handlers[type]?.(ev); }
    close() {}
  };
}
const FakeLog = { urls: [] };

const PAGE = '<!doctype html><html><head><title>Zigbee2MQTT</title></head><body></body></html>';
const page = (body = PAGE, status = 200) => async () => new Response(body, { status });
const refused = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };

const INFO = {
  version: '2.1.0',
  coordinator: { type: 'zStack3x0', meta: { revision: 20230507 } },
  network: { channel: 15, pan_id: 6754 },
};
const ONLINE = [
  { topic: 'bridge/state', payload: { state: 'online' } },
  { topic: 'bridge/info', payload: INFO },
  { topic: 'bridge/devices', payload: [{ type: 'Coordinator' }, { type: 'EndDevice' }] },
];
const opts = (ws, fetchImpl = page()) => ({ WebSocketImpl: fakeSocket(...ws), fetchImpl, timeoutMs: 300 });

test('zigbee probe: a working bridge passes every check and shows the coordinator', async () => {
  const r = await probeZigbee('http://192.168.1.30:8081', 'sekret-123', opts([ONLINE]));
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map((c) => [c.id, c.ok]), [['frontend', true], ['live', true], ['bridge', true], ['coordinator', true]]);
  assert.deepEqual(r.details, { Zigbee2MQTT: '2.1.0', Coordinator: 'zStack3x0', Firmware: '20230507', Channel: 15, 'PAN ID': 6754, 'Devices paired': 1 });
  assert.match(r.message, /zStack3x0 \(firmware 20230507\) on channel 15/);
  assert.ok(!JSON.stringify(r).includes('sekret-123'));
  assert.equal(FakeLog.urls.at(-1), 'ws://192.168.1.30:8081/api?token=sekret-123');
});

test('zigbee probe: says which step fails, in plain words', async () => {
  const off = await probeZigbee('http://z:8080', '', opts([[], { fail: true }], refused));
  assert.equal(off.ok, false);
  assert.match(off.message, /frontend is off/);
  assert.deepEqual(off.checks.map((c) => c.ok), [false, null, null, null]);

  const wrongPort = await probeZigbee('http://z:8080', '', opts([[], { fail: true }], page('<title>Keycloak</title>')));
  assert.match(wrongPort.message, /not the Zigbee2MQTT page/);

  const badToken = await probeZigbee('http://z:8080', 'wrong', opts([[], { closeCode: 4401 }]));
  assert.match(badToken.message, /refused the token/);
  assert.deepEqual(badToken.checks.map((c) => c.ok), [true, false, null, null]);

  const needsToken = await probeZigbee('http://z:8080', '', opts([[], { closeCode: 4401 }]));
  assert.match(needsToken.message, /asks for a token/);

  const bridgeOff = await probeZigbee('http://z:8080', '', opts([[{ topic: 'bridge/state', payload: 'offline' }, { topic: 'bridge/info', payload: INFO }]]));
  assert.equal(bridgeOff.ok, false);
  assert.match(bridgeOff.message, /bridge reports "offline"/);

  const noStick = await probeZigbee('http://z:8080', '', opts([[{ topic: 'bridge/state', payload: 'online' }, { topic: 'bridge/info', payload: { version: '2.1.0' } }]]));
  assert.match(noStick.message, /did not report a coordinator/);

  const wsBlocked = await probeZigbee('http://z:8080', '', opts([[], { fail: true }]));
  assert.match(wsBlocked.message, /WebSocket/);
});

test('zigbee probe: only http(s)/ws(s) addresses, and a ws address is checked over http', async () => {
  let fetched;
  const r = await probeZigbee('file:///etc/passwd', '', opts([ONLINE], async (u) => { fetched = String(u); return new Response(PAGE); }));
  assert.equal(r.ok, false);
  assert.equal(fetched, undefined);
  await probeZigbee('wss://z.example:8443/api', '', opts([ONLINE], async (u) => { fetched = String(u); return new Response(PAGE); }));
  assert.equal(fetched, 'https://z.example:8443/');
});

test('coordinatorInfo reads Z-Stack and EmberZNet payloads', () => {
  assert.deepEqual(coordinatorInfo(INFO), { type: 'zStack3x0', firmware: '20230507', channel: 15, panId: 6754 });
  assert.deepEqual(coordinatorInfo({ coordinator: { type: 'EmberZNet', meta: { build: '7.4.4.0' } }, config: { advanced: { channel: 20 } } }),
    { type: 'EmberZNet', firmware: '7.4.4.0', channel: 20, panId: null });
  assert.deepEqual(coordinatorInfo(null), { type: null, firmware: null, channel: null, panId: null });
});

test('discovery: private /24 networks only', () => {
  assert.equal(isPrivateIPv4('192.168.1.5'), true);
  assert.equal(isPrivateIPv4('172.20.0.1'), true);
  assert.equal(isPrivateIPv4('172.32.0.1'), false);
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
  const n = parseNetwork('192.168.1.77/24');
  assert.equal(n.id, '192.168.1.0/24');
  assert.equal(n.hosts.length, 254);
  assert.equal(n.hosts[0], '192.168.1.1');
  assert.throws(() => parseNetwork('192.168.0.0/16'), /too large/);
  assert.throws(() => parseNetwork('8.8.8.0/24'), /not a private/);
  assert.throws(() => parseNetwork('192.168.1.1'), /not a network/);
  assert.throws(() => parseNetwork('192.168.1.0/24; rm'), /not a network/);
});

test('discovery: offers this PC and its private networks', () => {
  const list = localNetworks({
    Ethernet: [{ family: 'IPv4', address: '192.168.1.20', cidr: '192.168.1.20/24', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    Docker: [{ family: 'IPv4', address: '172.17.0.1', cidr: '172.17.0.1/16', internal: false }],
    VPN: [{ family: 'IPv4', address: '100.64.0.2', cidr: '100.64.0.2/10', internal: false }],
    Loopback: [{ family: 'IPv4', address: '127.0.0.1', cidr: '127.0.0.1/8', internal: true }],
  });
  assert.deepEqual(list.map((n) => n.id), ['localhost', '192.168.1.0/24', '172.17.0.0/24']);
});

test('discovery: scans only open ports, bounded, one search at a time', async () => {
  const opened = [];
  const result = await scanNetworks({
    networks: ['localhost', '10.0.0.0/30'],
    ports: [8080, 8081],
    open: async (h, p) => { opened.push(`${h}:${p}`); return h === '10.0.0.2' && p === 8081; },
    identify: async (h, p) => ({ label: `${h}:${p}`, values: { url: `http://${h}:${p}` } }),
  });
  assert.deepEqual(opened.sort(), ['10.0.0.1:8080', '10.0.0.1:8081', '10.0.0.2:8080', '10.0.0.2:8081', '127.0.0.1:8080', '127.0.0.1:8081']);
  assert.deepEqual(result.found, [{ label: '10.0.0.2:8081', values: { url: 'http://10.0.0.2:8081' } }]);
  assert.equal(result.scanned, 3);

  await assert.rejects(scanNetworks({ networks: [], ports: [1], identify: async () => null }), /at least one/);
  await assert.rejects(scanNetworks({ networks: ['a', 'b', 'c'], ports: [1], identify: async () => null }), /at most 2/);

  let release;
  const slow = scanNetworks({ networks: ['localhost'], ports: [1], open: () => new Promise((r) => { release = r; }), identify: async () => null });
  await assert.rejects(scanNetworks({ networks: ['localhost'], ports: [1], identify: async () => null }), (e) => e.status === 409);
  release(false);
  await slow;
});

// API: discovery routes through the registry, admin only.
const fakeAuth = (req, res, next) => {
  const role = req.headers['x-test-role'];
  req.user = { id: role, username: role, roles: role === 'admin' ? ['user', 'admin'] : ['user'] };
  next();
};
let server;
let built;
let base;
before(async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-zigbee-'));
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', PORT: '0' });
  built = await createApp({
    config, authenticate: fakeAuth,
    integrations: {
      zigbee: (o) => zigbeeIntegration({
        ...o,
        networks: () => [{ id: 'localhost', label: 'This PC' }, { id: '192.168.1.0/24', label: '192.168.1.0/24' }],
        scan: async ({ networks, ports }) => {
          for (const n of networks) if (n !== 'localhost') parseNetwork(n);
          return { found: [{ label: 'Zigbee2MQTT at 192.168.1.30:8081', values: { url: 'http://192.168.1.30:8081' } }], scanned: 254, ms: 5, ports };
        },
      }),
    },
  });
  server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await built?.stop(); });

const call = async (method, p, { role = 'admin', body } = {}) => {
  const res = await fetch(`${base}${p}`, {
    method, headers: { 'x-test-role': role, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test('discovery API: admin only, validates networks, returns values for the form', async () => {
  assert.equal((await call('GET', '/api/integrations/zigbee2mqtt/discover', { role: 'user' })).status, 403);
  assert.equal((await call('POST', '/api/integrations/zigbee2mqtt/discover', { role: 'user', body: { networks: ['localhost'] } })).status, 403);
  const opts = await call('GET', '/api/integrations/zigbee2mqtt/discover');
  assert.equal(opts.status, 200);
  assert.equal(opts.body.networks[0].id, 'localhost');
  const bad = await call('POST', '/api/integrations/zigbee2mqtt/discover', { body: { networks: ['8.8.8.0/24'] } });
  assert.equal(bad.status, 400);
  const ok = await call('POST', '/api/integrations/zigbee2mqtt/discover', { body: { networks: ['192.168.1.0/24'] } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.found[0].values, { url: 'http://192.168.1.30:8081' });
  assert.deepEqual(ok.body.ports, [8080, 8081, 8099]);
  assert.equal((await call('GET', '/api/integrations/github/discover')).status, 404);
});

test('detail: the Zigbee guide goes from no stick to the first paired device', async () => {
  const { body } = await call('GET', '/api/integrations/zigbee2mqtt', { role: 'user' });
  assert.deepEqual(body.guide.map((g) => g.check ?? (g.discover ? 'discover' : null)), [null, null, null, 'discover', 'test', null]);
  assert.equal(body.guide.at(-1).link.href, '#devices/register');
  assert.match(body.guide[1].body, /docker compose up/);
});
