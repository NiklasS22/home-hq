import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { ACTIONS, ActionRunner, VersionInfo, actionCommand, maintenanceRouter } from '../src/maintenance.js';
import { KeycloakAdmin } from '../src/keycloakAdmin.js';

const ROOT = path.resolve('C:/home-hq');
const ME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

const decode = (cmd) => Buffer.from(cmd.args.at(-1), 'base64').toString('utf16le');

test('only allowlisted actions map to a command, always with their fixed arguments', () => {
  assert.deepEqual(Object.keys(ACTIONS).sort(), ['hooks', 'rebuild', 'restart', 'stop', 'update']);
  const cmd = actionCommand('rebuild', ROOT);
  assert.equal(cmd.file, 'cmd.exe');
  assert.deepEqual(cmd.args.slice(0, -1), ['/d', '/c', 'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);
  assert.match(cmd.args.at(-1), /^[A-Za-z0-9+/]+=*$/, 'cmd.exe only sees base64');
  assert.equal(decode(cmd), cmd.script);
  assert.ok(cmd.script.includes(`& '${path.join(ROOT, 'scripts', 'update.ps1')}' -BuildOnly;`));
  assert.ok(actionCommand('stop', ROOT, { logFile: 'C:/logs/m.log' }).script.includes(`& '${path.join(ROOT, 'stop.ps1')}';`));
  assert.ok(actionCommand('hooks', ROOT, { logFile: 'C:/logs/m.log' }).script.includes("Start-Transcript -Path 'C:/logs/m.log'"));
  for (const bad of ['', 'Restart', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '../stop', 'stop;calc', 'stop ', null, undefined, 1, ['stop']]) {
    assert.equal(actionCommand(bad, ROOT), null, `accepted ${String(bad)}`);
  }
});

test('quotes in the checkout path cannot break out of the PowerShell string', () => {
  const cmd = actionCommand('restart', "C:/it's; calc");
  assert.ok(cmd.script.includes(`& '${path.join("C:/it''s; calc", 'scripts', 'update.ps1')}' -NoPull;`));
});

// ---------- HTTP: role checks, allowlist, one action at a time ----------
let server; let base; let logsDir; let spawned; let children; let kcCalls;

function requireRole(role) {
  return (req, res, next) => (req.user?.roles.includes(role) ? next() : res.status(403).json({ error: `requires the "${role}" role` }));
}

before(async () => {
  logsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hq-maint-'));
  spawned = []; children = []; kcCalls = [];
  const spawn = (file, args, opts) => {
    spawned.push({ file, args, opts });
    const c = Object.assign(new EventEmitter(), { unref() {} });
    children.push(c);
    return c;
  };
  const keycloak = {
    configured: true,
    listUsers: async () => { kcCalls.push('list'); return []; },
    setAccess: async (id, level) => { kcCalls.push(['set', id, level]); return { id, username: 'anna', level }; },
  };
  const app = express();
  app.use(express.json());
  // Stand-in for requireAuth: role from a test header.
  app.use((req, _res, next) => {
    const role = req.headers['x-test-role'];
    req.user = { id: ME, username: role === 'admin' ? 'boss' : 'anna', roles: role ? [role] : [] };
    next();
  });
  app.use('/api/admin', maintenanceRouter({
    enabled: true, root: ROOT, logsDir, requireRole, startedAt: new Date().toISOString(), keycloak,
    services: () => ({ checks: [] }),
    runner: new ActionRunner({ root: ROOT, logsDir, spawn, log: () => {} }),
    version: new VersionInfo({ root: ROOT, exec: async () => ({ stdout: '' }) }),
    logonTask: async () => false,
  }));
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message }));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/admin`;
});

after(async () => {
  server?.close();
  await fs.rm(logsDir, { recursive: true, force: true });
});

const call = (method, p, role, body) => fetch(base + p, {
  method,
  headers: { ...(role ? { 'x-test-role': role } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

test('every maintenance route refuses non-admins and starts nothing', async () => {
  const routes = [
    ['GET', '/maintenance'], ['GET', '/update'], ['GET', '/users'],
    ['POST', '/actions/restart'], ['POST', '/actions/stop'], ['POST', '/restart'], ['POST', '/version/check'],
    ['POST', `/users/${OTHER}/access`, { level: 'admin' }],
  ];
  for (const role of ['user', undefined]) {
    for (const [method, p, body] of routes) {
      const res = await call(method, p, role, body);
      assert.equal(res.status, 403, `${method} ${p} as ${role ?? 'no role'}`);
    }
  }
  assert.equal(spawned.length, 0);
  assert.deepEqual(kcCalls, []);
});

test('unknown actions are 404 and spawn nothing', async () => {
  for (const id of ['evil', '__proto__', 'constructor', 'stop%3Bcalc', '..%2Fstop']) {
    const res = await call('POST', `/actions/${id}`, 'admin');
    assert.equal(res.status, 404, id);
  }
  assert.equal(spawned.length, 0);
});

test('an action runs its fixed command whatever the body says, and only one runs at a time', async () => {
  const res = await call('POST', '/actions/hooks', 'admin', { args: ['-Uninstall'], script: 'C:/evil.ps1', file: 'cmd.exe' });
  assert.equal(res.status, 202);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].file, 'cmd.exe');
  assert.deepEqual(spawned[0].args, actionCommand('hooks', ROOT, { logFile: path.join(logsDir, 'maintenance.log') }).args);
  assert.equal(spawned[0].opts.shell, undefined);

  for (const id of ['hooks', 'restart', 'update']) {
    const busy = await call('POST', `/actions/${id}`, 'admin');
    assert.equal(busy.status, 409, id);
  }
  assert.equal((await call('POST', '/restart', 'admin', { pull: true })).status, 409);
  assert.equal(spawned.length, 1);

  const status = await (await call('GET', '/maintenance', 'admin')).json();
  assert.equal(status.running.id, 'hooks');
  assert.equal(status.running.by, 'boss');

  children[0].emit('exit', 0);
  await new Promise((r) => setTimeout(r, 50));
  const after = await (await call('GET', '/maintenance', 'admin')).json();
  assert.equal(after.running, null);
  assert.equal(after.last.id, 'hooks');
  assert.equal(after.last.state, 'done');
});

test('update actions are locked through update.ps1\'s status file', async () => {
  const res = await call('POST', '/actions/rebuild', 'admin');
  assert.equal(res.status, 202);
  assert.deepEqual(spawned.at(-1).args, actionCommand('rebuild', ROOT).args);
  assert.equal(spawned.at(-1).opts.stdio, 'ignore');
  assert.equal((await call('POST', '/actions/hooks', 'admin')).status, 409);
  // update.ps1 finished
  await fs.writeFile(path.join(logsDir, 'update-status.json'),
    JSON.stringify({ state: 'done', message: 'Rebuilt', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }));
  await fs.writeFile(path.join(logsDir, 'update.log'), '**********************\nUsername: PC\\someone\nBuilding\nGITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n');
  const s = await (await call('GET', '/maintenance', 'admin')).json();
  assert.equal(s.running, null);
  assert.equal(s.last.id, 'rebuild');
  assert.equal(s.last.state, 'done');
  assert.ok(s.last.output.some((l) => l.includes('GITHUB_TOKEN=***')));
  assert.ok(!s.last.output.join('\n').includes('ghp_'));
  assert.ok(!s.last.output.some((l) => l.startsWith('Username:') || l.startsWith('***')), 'transcript header hidden');
});

test('an update that stays "Queued" for over 60 s shows as failed and frees the lock', async () => {
  const status = path.join(logsDir, 'update-status.json');
  const old = new Date(Date.now() - 90_000).toISOString();
  await fs.writeFile(path.join(logsDir, 'maintenance-status.json'), JSON.stringify({ id: 'update', kind: 'update', by: 'boss', startedAt: old, state: 'running' }));
  await fs.writeFile(status, JSON.stringify({ state: 'running', message: 'Queued', startedAt: old }));

  const m = await (await call('GET', '/maintenance', 'admin')).json();
  assert.equal(m.running, null);
  assert.equal(m.last.state, 'failed');
  assert.match(m.last.message, /did not start/);
  const u = await (await call('GET', '/update', 'admin')).json();
  assert.equal(u.status.state, 'failed');

  // A fresh "Queued" still counts as running.
  await fs.writeFile(status, JSON.stringify({ state: 'running', message: 'Queued', startedAt: new Date().toISOString() }));
  assert.equal((await call('POST', '/actions/restart', 'admin')).status, 409);
  // A run that is past "Queued" is not cut off at 60 s.
  await fs.writeFile(status, JSON.stringify({ state: 'running', message: 'Building web app', startedAt: old }));
  assert.equal((await call('POST', '/actions/restart', 'admin')).status, 409);

  await fs.writeFile(status, JSON.stringify({ state: 'done', message: 'ok', startedAt: old, finishedAt: old }));
});

test('user access: validates input and never changes your own account', async () => {
  assert.equal((await call('POST', `/users/${ME}/access`, 'admin', { level: 'none' })).status, 400);
  assert.equal((await call('POST', '/users/not-a-uuid/access', 'admin', { level: 'user' })).status, 400);
  assert.equal((await call('POST', `/users/${OTHER}/access`, 'admin', { level: 'realm-admin' })).status, 400);
  assert.deepEqual(kcCalls, []);
  const ok = await call('POST', `/users/${OTHER}/access`, 'admin', { level: 'user' });
  assert.equal(ok.status, 200);
  assert.deepEqual(kcCalls, [['set', OTHER, 'user']]);
});

// ---------- Keycloak admin client against a fake Keycloak ----------
function fakeKeycloak() {
  const svc = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const rm = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const realmRoles = { user: { id: 'r-user', name: 'user' }, admin: { id: 'r-admin', name: 'admin' }, offline_access: { id: 'r-off', name: 'offline_access' } };
  const clientRoles = { 'manage-users': { id: 'c-mu', name: 'manage-users' }, 'view-users': { id: 'c-vu', name: 'view-users' } };
  const state = { realm: new Set(['offline_access']), client: new Set(), calls: [] };
  const payload = Buffer.from(JSON.stringify({ sub: svc })).toString('base64url');
  const json = (body, status = 200) => new Response(body == null ? null : JSON.stringify(body), { status });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname.replace('/admin/realms/home', '');
    const method = init.method ?? 'GET';
    state.calls.push(`${method} ${p}`);
    if (u.pathname.endsWith('/token')) {
      assert.equal(new URLSearchParams(init.body).get('grant_type'), 'client_credentials');
      return json({ access_token: `x.${payload}.y`, expires_in: 300 });
    }
    const body = init.body ? JSON.parse(init.body) : null;
    if (p === `/users/${OTHER}`) return json({ id: OTHER, username: 'anna', enabled: true });
    if (p === `/users/${svc}/role-mappings`) return json({ clientMappings: { 'realm-management': { id: rm, mappings: Object.values(clientRoles) } } });
    if (p === `/users/${OTHER}/role-mappings/realm`) {
      if (method === 'GET') return json([...state.realm].map((n) => realmRoles[n]));
      for (const r of body) method === 'POST' ? state.realm.add(r.name) : state.realm.delete(r.name);
      return json(null, 204);
    }
    if (p === `/users/${OTHER}/role-mappings/realm/available`) return json(Object.values(realmRoles).filter((r) => !state.realm.has(r.name)));
    if (p === `/users/${OTHER}/role-mappings/clients/${rm}`) {
      if (method === 'GET') return json([...state.client].map((n) => clientRoles[n]));
      for (const r of body) method === 'POST' ? state.client.add(r.name) : state.client.delete(r.name);
      return json(null, 204);
    }
    return json({ error: 'not found' }, 404);
  };
  return { state, fetchImpl };
}

test('KeycloakAdmin.setAccess sets the realm roles user and admin', async () => {
  const { state, fetchImpl } = fakeKeycloak();
  const kc = new KeycloakAdmin({ baseUrl: 'http://kc', realm: 'home', clientSecret: 's', fetchImpl });

  assert.equal((await kc.setAccess(OTHER, 'admin')).level, 'admin');
  assert.deepEqual([...state.realm].sort(), ['admin', 'offline_access', 'user']);
  assert.equal((await kc.setAccess(OTHER, 'user')).level, 'user');
  assert.deepEqual([...state.realm].sort(), ['offline_access', 'user']);
  assert.equal((await kc.setAccess(OTHER, 'none')).level, 'none');
  assert.deepEqual([...state.realm], ['offline_access']);
  assert.ok(!state.calls.some((c) => /^(POST|DELETE) .*\/clients\//.test(c)), 'never maps realm-management roles');
  assert.equal(state.calls.filter((c) => c.endsWith('/token')).length, 1, 'token is reused');
});

test('KeycloakAdmin never lowers an account that also manages users in Keycloak', async () => {
  const { state, fetchImpl } = fakeKeycloak();
  state.realm.add('user'); state.realm.add('admin'); state.client.add('manage-users');
  const kc = new KeycloakAdmin({ baseUrl: 'http://kc', realm: 'home', clientSecret: 's', fetchImpl });
  for (const level of ['user', 'none']) {
    await assert.rejects(kc.setAccess(OTHER, level), (e) => e.status === 409 && !e.upstream);
  }
  assert.deepEqual([...state.realm].sort(), ['admin', 'offline_access', 'user']);
  assert.ok(!state.calls.some((c) => c.startsWith('DELETE')));
  assert.equal((await kc.setAccess(OTHER, 'admin')).keycloakAdmin, true);
});

test('KeycloakAdmin is off without a client secret', () => {
  assert.equal(new KeycloakAdmin({ baseUrl: 'http://kc', realm: 'home', clientSecret: '' }).configured, false);
});
