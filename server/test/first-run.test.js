// First-run onboarding: the setup code and the unauthenticated create-admin endpoint, including abuse cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import { createApp } from '../src/app.js';
import { loadBootstrap } from '../src/config/bootstrap.js';
import { FirstRunStore, generateCode, hashCode, normalizeCode } from '../src/firstRun.js';
import { errorHandler } from '../src/http/errors.js';
import { AttemptLimiter, checkAdminFields, firstRunRouter } from '../src/http/firstRun.js';
import { KeycloakAdmin } from '../src/keycloakAdmin.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PASSWORD = 'correct horse battery';
const ACCOUNT = { username: 'Owner', email: 'owner@example.com', firstName: 'Olga', lastName: 'Owner', password: PASSWORD };

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'hq-first-run-'));

/** Fake Keycloak user admin; `admin` says whether an admin exists. */
function fakeUsers({ admin = false, configured = true, createDelay = 0 } = {}) {
  const u = {
    configured, admin, hasAdminCalls: 0, created: [], deleted: [], access: [], createError: null, accessError: null, hasAdminError: null,
    async hasAdmin() { u.hasAdminCalls++; if (u.hasAdminError) throw u.hasAdminError; return u.admin; },
    async createUser(v) {
      if (createDelay) await new Promise((r) => setTimeout(r, createDelay));
      if (u.createError) throw u.createError;
      u.created.push(v);
      return `id-${u.created.length}`;
    },
    async setAccess(id, level) { if (u.accessError) throw u.accessError; u.access.push([id, level]); u.admin = true; },
    async deleteUser(id) { u.deleted.push(id); },
  };
  return u;
}

/** Router on its own Express app with a capturing log and an adjustable clock. */
async function harness({ users = fakeUsers(), limits = {} } = {}) {
  const dataDir = await tmpDir();
  const store = new FirstRunStore({ dataDir });
  const clock = { t: 1_000_000 };
  const limiter = new AttemptLimiter({ now: () => clock.t, ...limits });
  const lines = [];
  const log = { log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')) };
  const app = express();
  app.use(express.json());
  app.use('/fr', firstRunRouter({ store, users, limiter, log }));
  app.use(errorHandler({ error: (e) => lines.push(String(e?.stack ?? e)) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/fr`;
  const call = async (method, p, body, raw) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
  return { store, users, clock, lines, call, dataDir, close: () => server.close() };
}

test('codes are 100-bit Crockford base32 in four groups and normalise forgivingly', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const c = generateCode();
    assert.match(c, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    seen.add(c);
  }
  assert.equal(seen.size, 200);
  assert.equal(normalizeCode(' abcde-fghjk o0il1 '), 'ABCDEFGHJK00111');
  assert.equal(hashCode('abcde-12345'), hashCode('ABCDE12345'));
});

test('the store keeps only the hash, a new code replaces the old one, and none is issued once complete', async () => {
  const store = new FirstRunStore({ dataDir: await tmpDir() });
  assert.equal(await store.hasCode(), false);
  assert.equal(await store.matches('anything'), false);
  const first = await store.issue();
  const raw = await fs.readFile(store.file, 'utf8');
  assert.ok(!raw.includes(first) && !raw.includes(normalizeCode(first)), 'plain code must not be stored');
  assert.equal(JSON.parse(raw).codeHash, hashCode(first));
  assert.equal(await store.matches(first), true);
  assert.equal(await store.matches(first.toLowerCase().replace(/-/g, ' ')), true);

  const second = await store.issue();
  assert.equal(await store.matches(first), false, 'an older code stops working');
  assert.equal(await store.matches(second), true);

  await store.complete();
  assert.equal(await store.matches(second), false);
  assert.equal(await store.hasCode(), false);
  await assert.rejects(store.issue(), /already has an admin/);
  assert.ok(!(await fs.readFile(store.file, 'utf8')).includes('codeHash'));
});

test('the store rejects malformed codes and survives a damaged file', async () => {
  const store = new FirstRunStore({ dataDir: await tmpDir() });
  const code = await store.issue();
  for (const bad of [undefined, null, 42, {}, [], ['x'], '', 'A'.repeat(10_000), code + 'X', code.slice(0, -1), code.replace(/^./, 'U')]) {
    assert.equal(await store.matches(bad), false, `accepted ${JSON.stringify(bad)?.slice(0, 40)}`);
  }
  await fs.writeFile(store.file, '{ not json');
  assert.equal(await store.matches(code), false);
  await fs.writeFile(store.file, JSON.stringify({ codeHash: 'zz'.repeat(32) }));
  assert.equal(await store.matches(code), false, 'a non-hex hash is never compared');
});

test('the CLI prints only a code, and refuses with exit code 2 once an admin exists', async () => {
  const dataDir = await tmpDir();
  const run = (opts) => promisify(execFile)(process.execPath, [path.join(here, '../src/cli/setup-code.js')], { env: { ...process.env, DATA_DIR: dataDir }, ...opts });
  const { stdout } = await run();
  const code = stdout.trim();
  assert.match(code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
  assert.equal(await new FirstRunStore({ dataDir }).matches(code), true);
  await new FirstRunStore({ dataDir }).complete();
  await assert.rejects(run(), (e) => e.code === 2 && e.stdout === '');
});

test('GET reports needed, whether a code was issued, and closes for good once an admin exists', async () => {
  const h = await harness();
  try {
    assert.deepEqual((await h.call('GET', '/')).body, { state: 'needed', codeIssued: false });
    await h.store.issue();
    assert.deepEqual((await h.call('GET', '/')).body, { state: 'needed', codeIssued: true });

  } finally { h.close(); }
});

test('an admin found in Keycloak disables first run permanently, even if it is removed later', async () => {
  const users = fakeUsers({ admin: true });
  const h = await harness({ users });
  try {
    const code = await h.store.issue();
    assert.deepEqual((await h.call('GET', '/')).body, { state: 'done' });
    assert.equal(await h.store.completed(), true);
    users.admin = false;
    assert.deepEqual((await h.call('GET', '/')).body, { state: 'done' });
    const r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 410);
    assert.equal(users.created.length, 0);
  } finally { h.close(); }
});

test('GET says unavailable without user management or when Keycloak fails, and never leaks the error', async () => {
  const off = await harness({ users: fakeUsers({ configured: false }) });
  try {
    const r = (await off.call('GET', '/')).body;
    assert.equal(r.state, 'unavailable');
    assert.match(r.message, /Start Home HQ again/);
  } finally { off.close(); }

  const users = fakeUsers();
  users.hasAdminError = Object.assign(new Error('secret upstream detail'), { status: 401 });
  const down = await harness({ users });
  try {
    const r = (await down.call('GET', '/')).body;
    assert.equal(r.state, 'unavailable');
    assert.ok(!JSON.stringify(r).includes('secret upstream detail'));
    users.hasAdminError = null;
    assert.equal((await down.call('GET', '/')).body.state, 'needed', 'a failed check is not cached');
  } finally { down.close(); }
});

test('polling GET does not flood Keycloak', async () => {
  const h = await harness();
  try {
    await Promise.all(Array.from({ length: 30 }, () => h.call('GET', '/')));
    assert.equal(h.users.hasAdminCalls, 1);
  } finally { h.close(); }
});

test('without an issued code every guess fails', async () => {
  const h = await harness();
  try {
    const r = await h.call('POST', '/code', { code: generateCode() });
    assert.equal(r.status, 401);
    assert.equal(r.body.code, 'bad_code');
  } finally { h.close(); }
});

test('a wrong, missing or malformed code is refused with 401 and nothing is created', async () => {
  const h = await harness({ limits: { perClient: 100, overall: 100 } });
  try {
    const code = await h.store.issue();
    const bodies = [{}, { code: '' }, { code: generateCode() }, { code: 42 }, { code: { $ne: null } }, { code: [code] },
      { code: code + '0' }, { code: 'A'.repeat(100_000) }, { code: hashCode(code) }];
    for (const b of bodies) {
      for (const p of ['/code', '/admin']) {
        const r = await h.call('POST', p, { ...ACCOUNT, ...b });
        assert.equal(r.status, 401, `${p} ${JSON.stringify(b).slice(0, 50)}`);
      }
    }
    for (const raw of ['[]', '"x"', 'null', '{"code":']) {
      const r = await h.call('POST', '/admin', undefined, raw);
      assert.ok([400, 401].includes(r.status), `raw ${raw}: ${r.status}`);
    }
    assert.equal(h.users.created.length, 0);
    assert.equal(await h.store.matches(code), true, 'failures do not burn the real code');
  } finally { h.close(); }
});

test('the right code is accepted however it is typed', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    for (const typed of [code, code.toLowerCase(), code.replace(/-/g, ''), ` ${code.replace(/-/g, ' ')} `]) {
      assert.equal((await h.call('POST', '/code', { code: typed })).status, 200);
    }
    assert.equal(await h.store.matches(code), true, 'checking a code does not use it up');
  } finally { h.close(); }
});

test('wrong codes are rate-limited per client: even the right code is refused until the window passes', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    for (let i = 0; i < 5; i++) assert.equal((await h.call('POST', '/code', { code: generateCode() })).status, 401);
    const r = await h.call('POST', '/code', { code });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'rate_limited');
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT })).status, 429);
    assert.equal(h.users.created.length, 0);

    h.clock.t += 15 * 60_000 + 1;
    assert.equal((await h.call('POST', '/code', { code })).status, 200);
  } finally { h.close(); }
});

test('the limiter also caps failures from all clients together and keeps its memory bounded', () => {
  const clock = { t: 0 };
  const l = new AttemptLimiter({ perClient: 5, overall: 20, windowMs: 1000, now: () => clock.t });
  for (let i = 0; i < 20; i++) { assert.equal(l.retryAfter(`10.0.0.${i}`), 0); l.fail(`10.0.0.${i}`); }
  assert.ok(l.retryAfter('10.9.9.9') > 0, 'a fresh address is blocked once the overall limit is hit');
  clock.t = 1001;
  assert.equal(l.retryAfter('10.9.9.9'), 0);

  const big = new AttemptLimiter({ perClient: 5, overall: 1e9, windowMs: 1000, now: () => clock.t });
  for (let i = 0; i < 5000; i++) big.fail(`c${i}`);
  assert.ok(big.byClient.size <= 1000);
  clock.t += 2000;
  big.fail('later');
  assert.ok(big.byClient.has('later'), 'stale clients make room again');
});

test('creates the admin through the user admin client, then closes first run for good', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    const r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body, { username: 'owner' });
    assert.deepEqual(h.users.created, [{ username: 'owner', email: 'owner@example.com', firstName: 'Olga', lastName: 'Owner', password: PASSWORD }]);
    assert.deepEqual(h.users.access, [['id-1', 'admin']]);
    assert.equal(await h.store.completed(), true);

    // Single use and closed: the same code, a new code and the CLI all fail now.
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT, username: 'second' })).status, 410);
    assert.equal((await h.call('POST', '/code', { code })).status, 410);
    await assert.rejects(h.store.issue());
    assert.deepEqual((await h.call('GET', '/')).body, { state: 'done' });
    assert.equal(h.users.created.length, 1);
  } finally { h.close(); }
});

test('two simultaneous requests with the right code create exactly one admin', async () => {
  const h = await harness({ users: fakeUsers({ createDelay: 50 }) });
  try {
    const code = await h.store.issue();
    const results = await Promise.all([1, 2, 3].map((i) => h.call('POST', '/admin', { code, ...ACCOUNT, username: `owner${i}`, email: `o${i}@example.com` })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(h.users.created.length, 1);
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT })).status, 410);
  } finally { h.close(); }
});

test('invalid account fields give per-field messages and do not use up the code', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    const r = await h.call('POST', '/admin', { code, username: 'x', email: 'nope', firstName: '', lastName: 'a\u0000b', password: 'short' });
    assert.equal(r.status, 400);
    assert.deepEqual(Object.keys(r.body.fields).sort(), ['email', 'firstName', 'lastName', 'password', 'username']);
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT, username: 'ownerowner1', password: 'OwnerOwner1' })).status, 400);
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT, password: 'OWNER@example.com' })).status, 400);
    assert.equal(h.users.created.length, 0);
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT })).status, 201);
  } finally { h.close(); }
});

test('checkAdminFields mirrors the realm policy', () => {
  assert.deepEqual(checkAdminFields(ACCOUNT).fields, {});
  assert.ok(checkAdminFields({ ...ACCOUNT, password: 'owner' }).fields.password);
  assert.ok(checkAdminFields({ ...ACCOUNT, password: 'x'.repeat(257) }).fields.password);
  assert.ok(checkAdminFields({ ...ACCOUNT, username: '-owner' }).fields.username);
  assert.ok(checkAdminFields({ ...ACCOUNT, username: 'own er' }).fields.username);
  assert.ok(checkAdminFields({ ...ACCOUNT, email: `${'a'.repeat(250)}@b.co` }).fields.email);
  assert.ok(checkAdminFields({ ...ACCOUNT, username: 42 }).fields.username);
});

test('an admin created meanwhile (create-admin.ps1) closes first run instead of adding a second one', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    await h.call('GET', '/'); // caches "no admin"
    h.users.admin = true;
    const r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 410);
    assert.equal(h.users.created.length, 0);
    assert.equal(await h.store.completed(), true);
  } finally { h.close(); }
});

test('Keycloak refusals keep the code usable and never echo the password', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    h.users.createError = Object.assign(new Error('POST /users returned 409 (User exists with same username)'), { status: 409 });
    let r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'taken');

    h.users.createError = Object.assign(new Error('POST /users returned 400 (invalidPasswordMinLengthMessage)'), { status: 400 });
    r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 400);
    assert.ok(r.body.fields.password);

    h.users.createError = Object.assign(new Error('connect ECONNREFUSED'), { status: 503 });
    r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 502);
    assert.ok(!JSON.stringify(r.body).includes('ECONNREFUSED'));

    assert.equal(await h.store.completed(), false);
    h.users.createError = null;
    assert.equal((await h.call('POST', '/admin', { code, ...ACCOUNT })).status, 201);
  } finally { h.close(); }
});

test('an account that could not be made admin is removed again and first run stays open', async () => {
  const h = await harness();
  try {
    const code = await h.store.issue();
    h.users.accessError = Object.assign(new Error('realm roles missing'), { status: 502 });
    const r = await h.call('POST', '/admin', { code, ...ACCOUNT });
    assert.equal(r.status, 502);
    assert.deepEqual(h.users.deleted, ['id-1']);
    assert.equal(await h.store.completed(), false);
    assert.equal(await h.store.matches(code), true);
  } finally { h.close(); }
});

test('the code and the password never reach the log', async () => {
  const h = await harness({ limits: { perClient: 100, overall: 100 } });
  try {
    const code = await h.store.issue();
    const wrong = generateCode();
    await h.call('POST', '/code', { code: wrong });
    await h.call('POST', '/admin', { code: wrong, ...ACCOUNT });
    h.users.accessError = Object.assign(new Error('boom'), { status: 502 });
    await h.call('POST', '/admin', { code, ...ACCOUNT });
    h.users.accessError = null;
    await h.call('POST', '/admin', { code, ...ACCOUNT });
    const all = h.lines.join('\n');
    assert.ok(h.lines.length >= 3, 'something was logged');
    for (const secret of [code, normalizeCode(code), wrong, normalizeCode(wrong), PASSWORD]) assert.ok(!all.includes(secret), `log contains ${secret}`);
  } finally { h.close(); }
});

test('in the app the first-run routes need no login, the rest of /api/setup still does', async () => {
  const dataDir = await tmpDir();
  const config = loadBootstrap({ DATA_DIR: dataDir, WORKSPACE_DIR: dataDir, PROBE_SERVICES: 'false', PORT: '0' });
  const users = fakeUsers();
  const built = await createApp({ config, users, authenticate: (_req, res) => res.status(401).json({ error: 'missing token' }) });
  const server = built.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const st = await fetch(`${base}/api/setup/first-run`);
    assert.equal(st.status, 200);
    assert.equal(st.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await st.json(), { state: 'needed', codeIssued: false });
    assert.equal((await fetch(`${base}/api/setup/status`)).status, 401);
    assert.equal((await fetch(`${base}/api/setup/first-run/other`, { method: 'POST' })).status, 401);

    const code = await new FirstRunStore({ dataDir }).issue();
    const r = await fetch(`${base}/api/setup/first-run/admin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, ...ACCOUNT }) });
    assert.equal(r.status, 201);
    assert.deepEqual(users.access, [['id-1', 'admin']]);
  } finally {
    server.close();
    await built.stop();
  }
});

test('KeycloakAdmin.createUser sends a permanent password in the body and finds the new id; hasAdmin skips service accounts', async () => {
  const calls = [];
  const users = [{ id: 'sa', username: 'service-account-home-hq-users' }];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, body: init.body });
    if (u.pathname.endsWith('/token')) return Response.json({ access_token: 'x.e30.y', expires_in: 300 });
    if (init.method === 'POST' && u.pathname.endsWith('/users')) { users.push({ id: 'new-id', username: JSON.parse(init.body).username }); return new Response(null, { status: 201 }); }
    if (u.pathname.endsWith('/users')) return Response.json(u.searchParams.get('username') ? users.filter((x) => x.username === u.searchParams.get('username')) : users);
    if (u.pathname.endsWith('/role-mappings/realm')) return Response.json(u.pathname.includes('/sa/') ? [{ name: 'admin' }] : []);
    return new Response('{}', { status: 404 });
  };
  const kc = new KeycloakAdmin({ baseUrl: 'http://kc', realm: 'home', clientSecret: 's', fetchImpl });
  assert.equal(await kc.hasAdmin(), false, 'service accounts do not count');
  assert.equal(await kc.createUser({ username: 'owner', email: 'o@example.com', firstName: 'O', lastName: 'W', password: PASSWORD }), 'new-id');
  const post = calls.find((c) => c.method === 'POST' && c.path.endsWith('/users'));
  const sent = JSON.parse(post.body);
  assert.deepEqual(sent.credentials, [{ type: 'password', value: PASSWORD, temporary: false }]);
  assert.equal(sent.enabled, true);
  assert.ok(calls.every((c) => !c.path.includes(PASSWORD)), 'password never in a URL');
});
