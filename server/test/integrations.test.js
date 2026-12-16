import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { loadBootstrap } from '../src/config/bootstrap.js';
import { githubIntegration } from '../src/integrations/github.js';
import { testFetch } from '../src/integrations/net.js';
import { githubConfigured } from '../src/github.js';

// Fake GitHub: answers /repos/owner/home-hq for the token "good", records every call.
const ghCalls = [];
const ghFetch = async (url, opts) => {
  ghCalls.push({ url: String(url), auth: opts.headers.Authorization });
  if (opts.headers.Authorization !== 'Bearer good') return new Response('{}', { status: 401 });
  if (!String(url).endsWith('/repos/owner/home-hq')) return new Response('{}', { status: 404 });
  return Response.json({ full_name: 'owner/home-hq', private: true, default_branch: 'main', permissions: { push: true } });
};

// Roles come from a test header instead of a Keycloak token.
const fakeAuth = (req, res, next) => {
  const role = req.headers['x-test-role'];
  if (!role) return res.status(401).json({ error: 'missing token' });
  req.user = { id: role, username: role, roles: role === 'none' ? [] : role === 'admin' ? ['user', 'admin'] : ['user'] };
  next();
};

let base;
let server;
let built;
let dataDir;
async function start(env = {}) {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-app-'));
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', PORT: '0' });
  built = await createApp({ config, env, authenticate: fakeAuth, integrations: { github: () => githubIntegration({ fetchImpl: ghFetch }) } });
  await built.registry.startAll();
  server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
}
async function stop() {
  server?.close();
  await built?.stop();
}

const call = async (method, p, { role = 'admin', body } = {}) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { ...(role ? { 'x-test-role': role } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(() => start());
after(() => stop());

test('lists the integrations with the contract fields', async () => {
  const { status, body } = await call('GET', '/api/integrations', { role: 'user' });
  assert.equal(status, 200);
  assert.deepEqual(body.map((i) => i.id).sort(), ['github', 'nodes', 'router', 'zigbee2mqtt']);
  for (const i of body) {
    assert.deepEqual(Object.keys(i).filter((k) => k !== 'message').sort(), ['category', 'configuredBy', 'description', 'id', 'name', 'status']);
    assert.equal(i.status, 'unconfigured');
    assert.equal(i.configuredBy, null);
  }
});

test('needs a login, access and the admin role for writes', async () => {
  assert.equal((await call('GET', '/api/integrations', { role: null })).status, 401);
  assert.equal((await call('GET', '/api/integrations', { role: 'none' })).status, 403);
  assert.equal((await call('PUT', '/api/integrations/github', { role: 'user', body: { values: {} } })).status, 403);
  assert.equal((await call('POST', '/api/integrations/github/test', { role: 'user', body: {} })).status, 403);
  assert.equal((await call('DELETE', '/api/integrations/github', { role: 'user' })).status, 403);
  assert.equal((await call('GET', '/api/integrations/nope', { role: 'user' })).status, 404);
});

test('detail has schema, guide and write-only secrets', async () => {
  const { body } = await call('GET', '/api/integrations/github');
  assert.deepEqual(body.schema.fields.map((f) => f.key), ['repo', 'token', 'api']);
  assert.ok(body.schema.fields.every((f) => !('pattern' in f)));
  assert.deepEqual(body.values, { repo: null, token: { set: false }, api: 'https://api.github.com' });
  assert.ok(body.guide.some((g) => g.check === 'test'));
});

test('test checks unsaved values without saving them', async () => {
  const bad = await call('POST', '/api/integrations/github/test', { body: { values: { repo: 'owner/home-hq', token: 'wrong' } } });
  assert.equal(bad.body.ok, false);
  assert.match(bad.body.message, /token/);
  const good = await call('POST', '/api/integrations/github/test', { body: { values: { repo: 'owner/home-hq', token: 'good' } } });
  assert.equal(good.body.ok, true);
  assert.equal(good.body.details.repository, 'owner/home-hq');
  const invalid = await call('POST', '/api/integrations/github/test', { body: { values: { repo: 'not a repo', token: 'x' } } });
  assert.equal(invalid.body.ok, false);
  assert.ok(invalid.body.details.fields.repo);
  assert.equal((await call('GET', '/api/integrations/github')).body.configuredBy, null);
});

test('save applies at once, keeps omitted secrets, never returns them, and reset turns it off', async () => {
  const saved = await call('PUT', '/api/integrations/github', { body: { values: { repo: 'owner/home-hq', token: 'good' } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.configuredBy, 'app');
  assert.deepEqual(saved.body.values.token, { set: true });
  assert.ok(!JSON.stringify(saved.body).includes('good'));
  assert.equal(githubConfigured(), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await call('GET', '/api/integrations/github')).body.status, 'ok');

  // Omitted secret stays; the stored file holds it encrypted only.
  await call('PUT', '/api/integrations/github', { body: { values: { repo: 'owner/home-hq' } } });
  const raw = await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8');
  assert.ok(!raw.includes('"good"'));
  assert.deepEqual((await call('GET', '/api/integrations/github')).body.values.token, { set: true });

  // A stored token is not sent to a new address.
  const moved = await call('PUT', '/api/integrations/github', { body: { values: { api: 'http://evil.test' } } });
  assert.equal(moved.status, 400);
  assert.ok(moved.body.fields.token);
  const movedTest = await call('POST', '/api/integrations/github/test', { body: { values: { api: 'http://evil.test' } } });
  assert.equal(movedTest.body.ok, false);
  assert.ok(!ghCalls.some((c) => c.url.startsWith('http://evil.test')));

  const setup = await call('GET', '/api/setup/status');
  assert.equal(setup.body.items.find((i) => i.id === 'github').done, true);

  const cleared = await call('PUT', '/api/integrations/github', { body: { values: { token: null } } });
  assert.equal(cleared.status, 400);

  const reset = await call('DELETE', '/api/integrations/github');
  assert.equal(reset.body.status, 'unconfigured');
  assert.equal(reset.body.configuredBy, null);
  assert.equal(githubConfigured(), false);
});

test('validation errors come back per field', async () => {
  const r = await call('PUT', '/api/integrations/router', { body: { values: { routerIp: 'not an ip!', snmpInterval: 5 } } });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.body.fields).sort(), ['routerIp', 'snmpInterval']);
  const unknown = await call('PUT', '/api/integrations/router', { body: { values: { evil: 1 } } });
  assert.equal(unknown.status, 400);
  const zigbee = await call('PUT', '/api/integrations/zigbee2mqtt', { body: { values: { url: 'file:///etc/passwd' } } });
  assert.equal(zigbee.status, 400);
});

test('setup status lists the admin account and the optional integrations', async () => {
  const { body } = await call('GET', '/api/setup/status');
  assert.equal(body.complete, true);
  const admin = body.items.find((i) => i.id === 'admin');
  assert.deepEqual([admin.required, admin.done], [true, true]);
  for (const id of ['github', 'nodes', 'router', 'zigbee2mqtt']) {
    const item = body.items.find((i) => i.id === id);
    assert.equal(item.required, false);
    assert.equal(item.integration, id);
  }
  const asUser = await call('GET', '/api/setup/status', { role: 'user' });
  assert.equal(asUser.body.complete, false);
});

test('environment variables win, show configuredBy env and are read-only', async () => {
  await stop();
  await start({ GITHUB_REPO: 'owner/home-hq', GITHUB_TOKEN: 'good', ZIGBEE2MQTT_URL: '127.0.0.1:1' });
  try {
    const list = (await call('GET', '/api/integrations')).body;
    assert.equal(list.find((i) => i.id === 'github').configuredBy, 'env');
    assert.equal(githubConfigured(), true);
    const z = (await call('GET', '/api/integrations/zigbee2mqtt')).body;
    assert.equal(z.configuredBy, 'env');
    assert.equal(z.values.url, 'http://127.0.0.1:1');
    assert.equal((await call('PUT', '/api/integrations/github', { body: { values: { repo: 'a/b' } } })).status, 409);
    assert.equal((await call('DELETE', '/api/integrations/github')).status, 409);
  } finally {
    await stop();
    await start();
  }
});

test('testFetch follows same-origin redirects only and keeps headers at home', async () => {
  const seen = [];
  const fake = async (url, opts) => {
    seen.push({ url: String(url), auth: opts.headers.Authorization, redirect: opts.redirect });
    if (String(url) === 'http://a.test/start') return new Response(null, { status: 302, headers: { location: '/next' } });
    if (String(url) === 'http://a.test/next') return new Response(null, { status: 302, headers: { location: 'http://b.test/steal' } });
    return new Response('{}');
  };
  await assert.rejects(testFetch('http://a.test/start', { headers: { Authorization: 'x' }, fetchImpl: fake }), /b\.test.*not followed/);
  assert.deepEqual(seen.map((s) => s.url), ['http://a.test/start', 'http://a.test/next']);
  assert.ok(seen.every((s) => s.redirect === 'manual'));
  await assert.rejects(testFetch('file:///etc/passwd', { fetchImpl: fake }), /Only http\/https/);
  await assert.rejects(testFetch('gopher://x', { fetchImpl: fake }), /Only/);
});

test('integrations can be added and removed at runtime, with node-style ids', async () => {
  let stopped = false;
  const node = {
    id: 'node:pi-1', name: 'Pi', description: 'A node', category: 'nodes',
    schema: { fields: [{ key: 'label', label: 'Label', type: 'text', required: true }] },
    isConfigured: (v) => Boolean(v.label), status: () => ({ status: 'ok' }),
    test: async () => ({ ok: true, message: 'ok' }), configure: async () => {}, start: async () => {}, stop: async () => { stopped = true; },
  };
  built.registry.register(node);
  const saved = await call('PUT', `/api/integrations/${encodeURIComponent('node:pi-1')}`, { body: { values: { label: 'Kitchen' } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.status, 'ok');
  await built.registry.unregister('node:pi-1', { forget: true });
  assert.equal(stopped, true);
  assert.equal((await call('GET', `/api/integrations/${encodeURIComponent('node:pi-1')}`)).status, 404);
  assert.ok(!(await fs.readFile(path.join(dataDir, 'settings.json'), 'utf8')).includes('node:pi-1'));
});
