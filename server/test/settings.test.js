import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore, checkSettingsFile } from '../src/config/settings.js';
import { mergeUpdate, publicValues, validateValues } from '../src/integrations/schema.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'hq-settings-'));

test('secrets are encrypted at rest and decrypt after a reload', async () => {
  const dir = await tmp();
  const store = new SettingsStore({ dataDir: dir });
  await store.load();
  await store.set('github', { repo: 'o/r', token: 'ghp_supersecret' }, ['token']);

  const raw = await fs.readFile(path.join(dir, 'settings.json'), 'utf8');
  assert.ok(!raw.includes('ghp_supersecret'));
  assert.match(raw, /"\$enc": "v1:/);
  assert.equal((await fs.readFile(path.join(dir, 'settings.key'), 'utf8')).length, 44);

  const again = new SettingsStore({ dataDir: dir });
  await again.load();
  assert.deepEqual((await again.get('github')).values, { repo: 'o/r', token: 'ghp_supersecret' });
});

test('a secret moved to another field or integration does not decrypt', async () => {
  const dir = await tmp();
  const store = new SettingsStore({ dataDir: dir });
  await store.set('a', { token: 'x' }, ['token']);
  const file = path.join(dir, 'settings.json');
  const data = JSON.parse(await fs.readFile(file, 'utf8'));
  data.integrations.b = { values: { token: data.integrations.a.values.token } };
  await fs.writeFile(file, JSON.stringify(data));
  const s2 = new SettingsStore({ dataDir: dir });
  await s2.load();
  assert.deepEqual((await s2.get('b')).unreadable, ['token']);
  assert.equal((await s2.get('a')).values.token, 'x');
});

test('a lost key makes secrets unreadable, not the whole file', async () => {
  const dir = await tmp();
  const store = new SettingsStore({ dataDir: dir });
  await store.set('github', { repo: 'o/r', token: 't' }, ['token']);
  await fs.rm(path.join(dir, 'settings.key'));
  const s2 = new SettingsStore({ dataDir: dir });
  await s2.load();
  const got = await s2.get('github');
  assert.equal(got.values.repo, 'o/r');
  assert.deepEqual(got.unreadable, ['token']);
});

test('an invalid settings file is moved aside and the store starts empty', async () => {
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'settings.json'), '{"version":1,"integrations":{"x":{"values":{"a":[1]}}}}');
  const logs = [];
  const store = new SettingsStore({ dataDir: dir, log: (m) => logs.push(m) });
  await store.load();
  assert.equal(store.has('x'), false);
  assert.ok((await fs.readdir(dir)).some((f) => f.startsWith('settings.json.invalid-')));
  assert.match(logs[0], /unusable/);
});

test('concurrent writes are serialised and leave no temp files', async () => {
  const dir = await tmp();
  const store = new SettingsStore({ dataDir: dir });
  await Promise.all(Array.from({ length: 10 }, (_, i) => store.set(`i${i}`, { n: i })));
  const s2 = new SettingsStore({ dataDir: dir });
  await s2.load();
  for (let i = 0; i < 10; i++) assert.equal((await s2.get(`i${i}`)).values.n, i);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  await store.remove('i3');
  assert.equal(store.has('i3'), false);
});

test('checkSettingsFile rejects bad shapes', () => {
  assert.equal(checkSettingsFile({ version: 1, integrations: {} }), null);
  assert.match(checkSettingsFile({ version: 2, integrations: {} }), /version/);
  assert.match(checkSettingsFile({ version: 1, integrations: { 'Bad Id': { values: {} } } }), /bad integration id/);
});

const schema = {
  fields: [
    { key: 'url', label: 'Address', type: 'url', required: true },
    { key: 'token', label: 'Token', type: 'secret' },
    { key: 'n', label: 'Interval', type: 'number', min: 30, max: 300 },
    { key: 'host', label: 'Host', type: 'host' },
    { key: 'mode', label: 'Mode', type: 'select', options: [{ value: 'a', label: 'A' }] },
  ],
};

test('validateValues checks types, ranges and protocols', () => {
  assert.deepEqual(validateValues(schema, { url: ' http://x:8080 ', n: '60', host: '192.168.1.1', mode: 'a' }),
    { url: 'http://x:8080', n: 60, host: '192.168.1.1', mode: 'a' });
  const err = (() => { try { validateValues(schema, { url: 'file:///etc/passwd', n: 5, host: 'a b', mode: 'z' }); } catch (e) { return e; } })();
  assert.equal(err.status, 400);
  assert.deepEqual(Object.keys(err.fields).sort(), ['host', 'mode', 'n', 'url']);
  assert.throws(() => validateValues(schema, {}), /Address is required/);
  assert.throws(() => validateValues(schema, { url: 'http://user:pw@x' }), /user name or password/);
});

test('mergeUpdate keeps omitted keys, clears null and refuses unknown keys', () => {
  assert.deepEqual(mergeUpdate(schema, { url: 'http://a', token: 's' }, { url: 'http://b' }), { url: 'http://b', token: 's' });
  assert.deepEqual(mergeUpdate(schema, { url: 'http://a', token: 's' }, { token: null }), { url: 'http://a' });
  assert.throws(() => mergeUpdate(schema, {}, { evil: 1 }), /unknown field/);
});

test('publicValues never returns a secret', () => {
  assert.deepEqual(publicValues(schema, { url: 'http://a', token: 's' }),
    { url: 'http://a', token: { set: true }, n: null, host: null, mode: null });
});
