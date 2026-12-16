// Node enrollment and credentials (ADR 0004): one test per threat this part covers (T1-T4, T6, T9, T11).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadBootstrap } from '../src/config/bootstrap.js';
import { nodesIntegration } from '../src/integrations/nodes.js';
import { clientAddress } from '../src/nodes/limiter.js';
import { normalizeCode } from '../src/nodes/codes.js';
import { maskSecrets } from '../src/monitoring.js';

const MIN = 60_000;
const HUB = 'https://hub.example.ts.net';
let clock = Date.parse('2026-12-16T12:00:00Z');
const tick = (ms) => { clock += ms; };

const fakeAuth = (req, res, next) => {
  const role = req.headers['x-test-role'];
  if (!role) return res.status(401).json({ error: 'missing token' });
  req.user = { id: role, username: role, roles: role === 'admin' ? ['user', 'admin'] : ['user'] };
  next();
};

let base; let server; let built; let dataDir; let agentDir;
// The nodes integration's self-test fetches HUB; send it to this test server instead.
const selfFetch = (url, opts) => fetch(`${base}${new URL(url).pathname}${new URL(url).search}`, opts);

before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-nodes-'));
  agentDir = path.join(dataDir, 'node-agent');
  await fs.mkdir(agentDir);
  await fs.writeFile(path.join(agentDir, 'install.sh'), '#!/bin/sh\nAGENT_SHA256=__HOMEHQ_AGENT_SHA256__\n');
  await fs.writeFile(path.join(agentDir, 'install.ps1'), 'Write-Host install\n');
  await fs.writeFile(path.join(agentDir, 'homehq-node.mjs'), 'console.log("agent")\n');
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', NODE_AGENT_DIR: agentDir });
  built = await createApp({
    config, authenticate: fakeAuth, now: () => clock,
    integrations: { nodes: (o) => nodesIntegration({ ...o, fetchImpl: selfFetch }) },
  });
  await built.registry.startAll();
  server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const saved = await admin('PUT', '/api/integrations/nodes', { values: { publicUrl: HUB } });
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
  return { status: res.status, body: json, text, headers: res.headers };
}
const admin = (method, p, body) => call(method, p, { role: 'admin', body });
const agent = (method, p, { token, body, ip = '100.64.0.1', protocol = '1' } = {}) => call(method, `/api/node-agent${p}`, {
  body,
  headers: { ...(protocol ? { 'Home-HQ-Node-Protocol': protocol } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), 'X-Forwarded-For': ip },
});
const facts = { hostname: 'raspberrypi', platform: 'linux', arch: 'arm64', agentVersion: '1.0.0', capabilities: ['metrics.basic', 'root.shell'] };
let ipCounter = 10;
const freshIp = () => `100.64.1.${ipCounter++}`;
const pair = async () => {
  const r = await admin('POST', '/api/nodes/pairings');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
};
const enroll = (code, ip = freshIp()) => agent('POST', '/enroll', { body: { code, ...facts }, ip });
const heartbeat = (token, ip) => { tick(11_000); return agent('POST', '/heartbeat', { token, body: { agentVersion: '1.0.0' }, ip }); };
async function activeNode() {
  const p = await pair();
  const e = await enroll(p.code);
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.equal((await admin('POST', `/api/nodes/pairings/${p.pairingId}/approve`)).status, 200);
  return { ...e.body, pairingId: p.pairingId };
}

test('T4: every node request needs protocol 1, else 426', async () => {
  for (const protocol of [null, '2', 'abc', '10']) {
    const r = await agent('GET', '/ping?nonce=abcdefgh', { protocol });
    assert.equal(r.status, 426);
    assert.equal(r.body.code, 'protocol');
  }
  const ok = await agent('GET', '/ping?nonce=abcdefgh', { protocol: '1.2' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.nonce, 'abcdefgh');
  assert.match(ok.body.hubId, /^hub_/);
  assert.equal(ok.headers.get('home-hq-node-protocol'), '1');
});

test('nodes integration test() reaches this hub through its public URL', async () => {
  const r = await admin('POST', '/api/integrations/nodes/test', { values: {} });
  assert.equal(r.body.ok, true, r.body.message);
  const bad = await admin('PUT', '/api/integrations/nodes', { values: { publicUrl: 'http://192.168.1.5:8088' } });
  assert.equal(bad.status, 400);
  const withPath = await admin('PUT', '/api/integrations/nodes', { values: { publicUrl: `${HUB}/x` } });
  assert.equal(withPath.status, 400);
});

test('pairings: admin only, code format, install commands with checksum, at most 3 open', async () => {
  assert.equal((await call('POST', '/api/nodes/pairings', { role: 'user' })).status, 403);
  const p = await pair();
  assert.match(p.code, /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(Date.parse(p.expiresAt) - clock, 10 * MIN);
  const agentSha = crypto.createHash('sha256').update('console.log("agent")\n').digest('hex');
  const sh = crypto.createHash('sha256').update(`#!/bin/sh\nAGENT_SHA256=${agentSha}\n`).digest('hex');
  assert.ok(p.commands.debian.includes(`echo "${sh}  /tmp/homehq-node.sh" | sha256sum -c -`));
  assert.ok(p.commands.debian.endsWith(`--hub ${HUB} --code ${p.code}`));
  assert.ok(p.commands.windows.includes(`-Hub ${HUB} -Code ${p.code}`));
  const served = await call('GET', '/node/install.sh');
  assert.equal(served.text, `#!/bin/sh\nAGENT_SHA256=${agentSha}\n`, 'placeholder replaced with the agent hash');
  assert.equal(crypto.createHash('sha256').update(served.text).digest('hex'), sh, 'command hash covers the script as served');
  assert.equal((await call('GET', '/node/homehq-node.mjs')).text, 'console.log("agent")\n');
  assert.equal((await call('GET', '/node/package.json')).status, 404);
  assert.equal((await call('GET', '/node/..%2F..%2Fsettings.key')).status, 404);

  await pair(); await pair();
  const fourth = await admin('POST', '/api/nodes/pairings');
  assert.equal(fourth.status, 409);
  assert.equal(fourth.body.code, 'too_many_pairings');
  assert.equal((await admin('GET', `/api/nodes/pairings/${p.pairingId}`)).body.state, 'waiting');
  assert.equal((await admin('DELETE', `/api/nodes/pairings/${p.pairingId}`)).status, 204);
  assert.equal((await admin('GET', `/api/nodes/pairings/${p.pairingId}`)).body.state, 'expired');
  assert.equal((await enroll(p.code)).status, 410);
  tick(11 * MIN); // let the other two expire
});

test('T1/T2: enrollment creates a pending node; the code is single use; approval with a verification number', async () => {
  const p = await pair();
  const e = await enroll(p.code.toLowerCase().replace('-', ' '));
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.match(e.body.nodeId, /^node_[0-9a-z]{26}$/);
  assert.match(e.body.token, new RegExp(`^hhqn_${e.body.nodeId}_[0-9a-z]{52}$`));
  assert.match(e.body.verification, /^\d{6}$/);
  assert.equal(e.body.state, 'pending');

  const st = await admin('GET', `/api/nodes/pairings/${p.pairingId}`);
  assert.equal(st.body.state, 'redeemed');
  assert.equal(st.body.node.verification, e.body.verification);
  assert.equal(st.body.node.hostname, 'raspberrypi');

  assert.equal((await enroll(p.code)).body.code, 'invalid_code', 'single use');

  // Pending: heartbeat only.
  assert.equal((await heartbeat(e.body.token)).body.state, 'pending');
  assert.equal((await agent('GET', '/config', { token: e.body.token })).body.code, 'pending');
  assert.equal((await agent('POST', '/rotate', { token: e.body.token })).body.code, 'pending');

  const approved = await admin('POST', `/api/nodes/pairings/${p.pairingId}/approve`);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.state, 'active');
  assert.deepEqual(approved.body.capabilities, ['metrics.basic'], 'unknown capabilities are dropped');
  assert.equal((await agent('GET', '/config', { token: e.body.token })).status, 200);
  assert.equal((await admin('POST', `/api/nodes/pairings/${p.pairingId}/approve`)).status, 409);
});

test('T1: codes expire after 10 minutes; unapproved pending nodes are deleted after 10 minutes', async () => {
  const p = await pair();
  tick(10 * MIN + 1000);
  const late = await enroll(p.code);
  assert.equal(late.status, 410);
  assert.equal(late.body.code, 'pairing_expired');

  const q = await pair();
  const e = await enroll(q.code);
  tick(10 * MIN + 1000);
  assert.equal((await heartbeat(e.body.token)).status, 401);
  assert.equal((await admin('GET', `/api/nodes/${e.body.nodeId}`)).status, 404);
  assert.equal((await admin('GET', `/api/nodes/pairings/${q.pairingId}`)).body.state, 'expired');
});

test('T2: rejecting a pending node deletes it and its token', async () => {
  const p = await pair();
  const e = await enroll(p.code);
  assert.equal((await admin('DELETE', `/api/nodes/pairings/${p.pairingId}`)).status, 204);
  assert.equal((await admin('GET', `/api/nodes/pairings/${p.pairingId}`)).body.state, 'rejected');
  const r = await heartbeat(e.body.token);
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 'invalid_token');
});

test('T3/T4: a token works only for its own node and only on /api/node-agent', async () => {
  const a = await activeNode();
  const b = await activeNode();
  const secretA = a.token.split('_').pop();
  const forged = [
    `hhqn_${b.nodeId}_${secretA}`, // another node's id with my secret
    `${a.token.slice(0, -1)}${a.token.endsWith('a') ? 'b' : 'a'}`,
    a.token.toUpperCase(),
    'hhqn_garbage',
    '',
  ];
  for (const token of forged) assert.equal((await heartbeat(token)).status, 401, token);
  assert.equal((await call('POST', `/api/node-agent/heartbeat?token=${a.token}`, { headers: { 'Home-HQ-Node-Protocol': '1' } })).status, 401);
  assert.equal((await heartbeat(a.token)).status, 200);
  // With fake auth the dashboard routes need the test header; the real Keycloak check is tested below.
  assert.equal((await call('GET', '/api/nodes', { headers: { Authorization: `Bearer ${a.token}` } })).status, 401);
});

test('T3: a node token is not a Keycloak token', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-nodes-kc-'));
  const config = loadBootstrap({ DATA_DIR: dir, WORKSPACE_DIR: dir, PROBE_SERVICES: 'false', KEYCLOAK_PUBLIC_URL: 'http://127.0.0.1:9' });
  const app = await createApp({ config });
  const s = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  try {
    const token = `hhqn_node_${'a'.repeat(26)}_${'b'.repeat(52)}`;
    for (const p of ['/api/nodes', '/api/me', '/api/integrations']) {
      const r = await fetch(`http://127.0.0.1:${s.address().port}${p}`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(r.status, 401, p);
    }
  } finally { s.close(); await app.stop(); }
});

test('T3: rotation on request and every 30 days; old token valid until the new one is used, at most 10 minutes', async () => {
  const n = await activeNode();
  assert.equal((await heartbeat(n.token)).body.rotate, false);
  assert.equal((await call('POST', `/api/nodes/${n.nodeId}/rotate`, { role: 'user' })).status, 403);
  assert.equal((await admin('POST', `/api/nodes/${n.nodeId}/rotate`)).status, 202);
  assert.equal((await heartbeat(n.token)).body.rotate, true);

  const r1 = await agent('POST', '/rotate', { token: n.token });
  assert.equal(r1.status, 200);
  assert.notEqual(r1.body.token, n.token);
  assert.equal((await heartbeat(n.token)).status, 200, 'old token still valid during the overlap');
  assert.equal((await heartbeat(r1.body.token)).body.rotate, false);
  assert.equal((await heartbeat(n.token)).status, 401, 'first use of the new token ends the overlap');

  // Lost response: rotating again with the still-valid old token keeps it valid.
  tick(MIN);
  const r2 = await agent('POST', '/rotate', { token: r1.body.token });
  tick(MIN);
  const r3 = await agent('POST', '/rotate', { token: r1.body.token });
  assert.equal(r3.status, 200);
  assert.equal((await heartbeat(r2.body.token)).status, 401, 'superseded token');
  tick(10 * MIN);
  assert.equal((await heartbeat(r1.body.token)).status, 401, 'overlap ends after 10 minutes');
  assert.equal((await heartbeat(r3.body.token)).status, 200);

  tick(30 * 24 * 60 * MIN);
  assert.equal((await heartbeat(r3.body.token)).body.rotate, true, '30-day schedule');
  tick(60 * 24 * 60 * MIN);
  const expired = await heartbeat(r3.body.token);
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, 'token_expired');
  assert.equal((await admin('GET', `/api/nodes/${n.nodeId}`)).body.state, 'expired');
});

test('T3: disable answers 403 node_disabled, remove revokes at once', async () => {
  const n = await activeNode();
  assert.equal((await call('PATCH', `/api/nodes/${n.nodeId}`, { role: 'user', body: { disabled: true } })).status, 403);
  assert.equal((await admin('PATCH', `/api/nodes/${n.nodeId}`, { disabled: true, name: 'DNS Pi' })).body.state, 'disabled');
  const r = await heartbeat(n.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'node_disabled');
  assert.equal((await admin('PATCH', `/api/nodes/${n.nodeId}`, { disabled: false })).body.name, 'DNS Pi');
  assert.equal((await heartbeat(n.token)).status, 200);
  assert.equal((await admin('PATCH', `/api/nodes/${n.nodeId}`, { tokenHash: 'x' })).status, 400);

  assert.equal((await call('DELETE', `/api/nodes/${n.nodeId}`, { role: 'user' })).status, 403);
  assert.equal((await admin('DELETE', `/api/nodes/${n.nodeId}`)).status, 204);
  const gone = await heartbeat(n.token);
  assert.equal(gone.status, 401);
  assert.equal(gone.body.code, 'invalid_token');
});

test('T6/T11: node data is validated; addresses are for admins only', async () => {
  const p = await pair();
  for (const bad of [{ hostname: '<script>' }, { hostname: 'a'.repeat(70) }, { platform: 'Linux OS' }, { capabilities: 'all' }]) {
    const r = await agent('POST', '/enroll', { body: { code: p.code, ...facts, ...bad }, ip: freshIp() });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  const e = await enroll(p.code, '100.64.9.9');
  assert.equal(e.status, 201, 'invalid requests did not spend the code');
  await admin('POST', `/api/nodes/pairings/${p.pairingId}/approve`);
  assert.equal((await admin('GET', `/api/nodes/${e.body.nodeId}`)).body.address, '100.64.9.9');
  const asUser = await call('GET', `/api/nodes/${e.body.nodeId}`, { role: 'user' });
  assert.equal(asUser.status, 200);
  assert.equal(asUser.body.address, undefined);
  assert.ok(!JSON.stringify(asUser.body).includes('100.64.9.9'));
  const list = await call('GET', '/api/nodes', { role: 'user' });
  assert.ok(!JSON.stringify(list.body).match(/tokenHash|100\.64\.9\.9/));
  assert.equal(list.body.find((x) => x.id === e.body.nodeId).health, 'offline');
});

test('T9: bodies over 4 KB are refused; heartbeats faster than every 10 s get 429', async () => {
  const big = await agent('POST', '/enroll', { body: { code: 'ABCDE-FGHJK', ...facts, pad: 'x'.repeat(5000) }, ip: freshIp() });
  assert.equal(big.status, 413);
  const n = await activeNode();
  assert.equal((await heartbeat(n.token)).status, 200);
  const fast = await agent('POST', '/heartbeat', { token: n.token, body: {} });
  assert.equal(fast.status, 429);
  assert.ok(Number(fast.headers.get('retry-after')) >= 1);
});

test('T4/T11: tokens and pairing codes stay out of nodes.json and logs', async () => {
  const p = await pair();
  const e = await enroll(p.code);
  const file = await fs.readFile(path.join(dataDir, 'nodes.json'), 'utf8');
  assert.ok(!file.includes(e.body.token));
  assert.ok(!file.includes(e.body.token.split('_').pop()));
  assert.ok(!file.includes(p.code.replace('-', '')));
  const masked = maskSecrets(`enroll code=${p.code} Authorization: ${e.body.token} raw ${e.body.token} ${p.code}`);
  assert.ok(!masked.includes(e.body.token.split('_').pop()));
  assert.ok(!masked.includes(p.code));
  await admin('DELETE', `/api/nodes/pairings/${p.pairingId}`);
});

test('X-Forwarded-For counts only from a loopback proxy, rightmost entry', () => {
  const req = (remoteAddress, xff) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  assert.equal(clientAddress(req('100.64.0.5', '1.2.3.4')), '100.64.0.5');
  assert.equal(clientAddress(req('127.0.0.1', '1.2.3.4, 100.64.0.7')), '100.64.0.7');
  assert.equal(clientAddress(req('::1', '100.64.0.8')), '100.64.0.8');
  assert.equal(clientAddress(req('127.0.0.1', 'not-an-ip')), '127.0.0.1');
  assert.equal(clientAddress(req('127.0.0.1')), '127.0.0.1');
});

test('codes are normalised the Crockford way', () => {
  assert.equal(normalizeCode('abcde-fghjk'), 'ABCDEFGHJK');
  assert.equal(normalizeCode('0oIl1-23456'), '0011123456');
  assert.equal(normalizeCode('ABCDE-FGHJU'), null);
  assert.equal(normalizeCode('ABCD'), null);
  assert.equal(normalizeCode(42), null);
});

test('T1: 5 attempts per minute per address', async () => {
  tick(61 * MIN); // fresh failure window
  const ip = freshIp();
  for (let i = 0; i < 5; i++) assert.equal((await enroll('AAAAA-AAAAA', ip)).status, 401);
  const limited = await enroll('AAAAA-AAAAA', ip);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'rate_limited');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  tick(MIN);
  assert.equal((await enroll('AAAAA-AAAAA', ip)).status, 401);
  tick(61 * MIN);
});

test('T1: 30 failures in an hour pause enrollment, cancel open codes and raise a security event', async () => {
  const open = await pair();
  for (let i = 0; i < 30; i++) {
    const r = await enroll('AAAAA-AAAAA', `100.64.2.${Math.floor(i / 5)}`);
    assert.equal(r.status, 401, `attempt ${i}`);
  }
  const paused = await enroll(open.code, freshIp());
  assert.equal(paused.status, 503);
  assert.equal(paused.body.code, 'enrollment_paused');
  assert.equal((await admin('GET', `/api/nodes/pairings/${open.pairingId}`)).body.state, 'expired');
  assert.equal((await admin('POST', '/api/nodes/pairings')).status, 503);
  assert.equal((await admin('GET', '/api/integrations/nodes')).body.status, 'error');
  const sec = await admin('GET', '/api/monitoring/security');
  const lockout = sec.body.events.find((e) => e.type === 'NODE_ENROLL_LOCKOUT');
  assert.equal(lockout?.severity, 'high');
  assert.ok(sec.body.sources.includes('Nodes'));

  tick(16 * MIN);
  assert.equal((await admin('POST', '/api/nodes/pairings')).status, 201, 'pause ends after 15 minutes');
});
