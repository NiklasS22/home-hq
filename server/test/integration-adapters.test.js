import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { routerIntegration } from '../src/integrations/router.js';
import { probeZigbee, zigbeeIntegration } from '../src/integrations/zigbee.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'hq-adapters-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.bind(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function send(port, text) {
  const s = dgram.createSocket('udp4');
  await new Promise((r) => s.send(Buffer.from(text), port, '127.0.0.1', r));
  s.close();
}

test('router: reconfigure moves the syslog receiver to the new port at once', async () => {
  const router = routerIntegration({ dataDir: await tmp() });
  const [p1, p2] = [await freePort(), await freePort()];
  await router.configure({ routerIp: '127.0.0.1', syslogPort: p1, syslogBind: '127.0.0.1', snmpInterval: 60 });
  await router.start();
  await wait(50);
  assert.equal(router.syslog.listening, true);
  await send(p1, '<14>Dec 16 10:00:00 dhcpd: first');
  await wait(50);
  assert.equal(router.syslog.entries.length, 1);

  const first = router.syslog;
  await router.configure({ routerIp: '127.0.0.1', syslogPort: p2, syslogBind: '127.0.0.1', snmpInterval: 60 });
  await wait(50);
  assert.notEqual(router.syslog, first);
  assert.equal(first.listening, false);
  assert.equal(router.syslog.port, p2);
  // The saved log carries over to the new receiver.
  assert.equal(router.syslog.entries.length, 1);
  await send(p2, '<14>Dec 16 10:00:01 dhcpd: second');
  await wait(50);
  assert.equal(router.syslog.entries.length, 2);
  assert.equal(router.status().status, 'ok');

  await router.configure(null);
  assert.equal(router.syslog.configured, false);
  await router.stop();
});

test('router: test needs SNMP or syslog and reports SNMP failures', async () => {
  const router = routerIntegration({
    dataDir: await tmp(),
    probe: async (host, community) => (community === 'right'
      ? { ok: true, message: 'SNMP answers: gw.', details: { sysName: 'gw' } }
      : { ok: false, message: `No SNMP answer from ${host}.` }),
  });
  assert.equal((await router.test({ routerIp: '10.0.0.1' })).ok, false);
  assert.equal((await router.test({ routerIp: '10.0.0.1', snmpCommunity: 'wrong' })).ok, false);
  const ok = await router.test({ routerIp: '10.0.0.1', snmpCommunity: 'right', syslogPort: 514 });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /Syslog/);
});

/** Minimal stand-in for the WebSocket client: replays the given messages after open. */
function fakeSocket(messages, { fail = false } = {}) {
  return class {
    constructor(url) {
      this.url = url;
      this.handlers = {};
      FakeLog.urls.push(url);
      setTimeout(() => {
        if (fail) return this.emit('error', {});
        this.emit('open', {});
        for (const m of messages) this.emit('message', { data: JSON.stringify(m) });
      }, 5);
    }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    emit(type, ev) { this.handlers[type]?.(ev); }
    close() {}
  };
}
const FakeLog = { urls: [] };

test('zigbee: probe waits for the bridge state and keeps the token in the WebSocket URL only', async () => {
  const online = fakeSocket([
    { topic: 'bridge/state', payload: { state: 'online' } },
    { topic: 'bridge/info', payload: { version: '2.1.0', coordinator: { type: 'EmberZNet' } } },
  ]);
  const r = await probeZigbee('http://192.168.1.30:8080', 'tok', { WebSocketImpl: online });
  assert.equal(r.ok, true);
  assert.equal(r.details.version, '2.1.0');
  assert.ok(!r.message.includes('tok'));
  assert.equal(FakeLog.urls.at(-1), 'ws://192.168.1.30:8080/api?token=tok');

  const offline = fakeSocket([{ topic: 'bridge/state', payload: 'offline' }, { topic: 'bridge/info', payload: {} }]);
  assert.equal((await probeZigbee('http://z:8080', '', { WebSocketImpl: offline })).ok, false);

  const unreachable = await probeZigbee('http://z:8080', '', { WebSocketImpl: fakeSocket([], { fail: true }) });
  assert.match(unreachable.message, /Cannot reach/);

  assert.equal((await probeZigbee('file:///etc/passwd', '', { WebSocketImpl: online })).ok, false);
});

test('zigbee: an unconfigured adapter keeps an idle client and accepts host:port from the environment', async () => {
  const z = zigbeeIntegration({ dataDir: await tmp(), probe: async () => ({ ok: true, message: 'ok' }) });
  await z.start();
  assert.equal(z.client.configured, false);
  assert.deepEqual(z.normalize({ url: '192.168.1.30:8080' }), { url: 'http://192.168.1.30:8080' });
  assert.equal(z.isConfigured({}), false);
  await z.stop();
});
