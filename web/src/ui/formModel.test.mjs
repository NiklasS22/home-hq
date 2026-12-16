import assert from 'node:assert/strict';
import test from 'node:test';
import { initialValues, toPayload, validate, validateField } from './formModel.ts';

const fields = [
  { key: 'url', label: 'URL', type: 'url', required: true },
  { key: 'token', label: 'Token', type: 'secret', required: true },
  { key: 'note', label: 'Note', type: 'secret' },
  { key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, default: 514 },
  { key: 'on', label: 'On', type: 'boolean' },
  { key: 'host', label: 'Host', type: 'host' },
];

test('initial values keep secrets hidden and fill defaults', () => {
  const v = initialValues(fields, { url: 'http://a', token: { set: true } });
  assert.deepEqual(v, { url: 'http://a', token: { set: true }, note: { set: false }, port: 514, on: false, host: '' });
});

test('untouched secrets are left out, cleared ones sent as null, new ones as text', () => {
  const v = { url: ' http://a ', token: { set: true }, note: null, port: '8080', on: true, host: '' };
  assert.deepEqual(toPayload(fields, v), { url: 'http://a', note: null, port: 8080, on: true, host: null });
  assert.equal(toPayload(fields, { ...v, token: 'abc' }).token, 'abc');
  assert.equal('token' in toPayload(fields, { ...v, token: '' }), false);
});

test('required secret counts a stored value as filled in', () => {
  assert.equal(validate(fields, { url: 'http://a', token: { set: true }, port: 1 }).token, undefined);
  assert.ok(validate(fields, { url: 'http://a', token: { set: false } }).token);
  assert.ok(validate(fields, { url: 'http://a', token: '' }).token);
});

test('urls, hosts and numbers get plain-language errors', () => {
  assert.match(validateField(fields[0], 'router.local'), /http/);
  assert.match(validateField(fields[0], 'ftp://x'), /http/);
  assert.equal(validateField(fields[0], 'https://x:8080/p'), null);
  assert.equal(validateField(fields[5], '192.168.0.1'), null);
  assert.equal(validateField(fields[5], 'router.local:161'), null);
  assert.equal(validateField(fields[5], 'fe80::1'), null);
  assert.match(validateField(fields[5], 'http://router'), /without http/);
  assert.match(validateField(fields[3], '70000'), /1 to 65535/);
  assert.match(validateField(fields[3], 'abc'), /number/);
});

test('a changed address asks again for stored secrets', () => {
  const zigbee = [
    { key: 'url', label: 'URL', type: 'url', required: true },
    { key: 'token', label: 'Token', type: 'secret' },
  ];
  const initial = { url: 'http://a:8080', token: { set: true } };
  assert.equal(validate(zigbee, initial, initial).token, undefined);
  assert.match(validate(zigbee, { ...initial, url: 'http://b:8080' }, initial).token, /enter this again/);
  assert.equal(validate(zigbee, { url: 'http://b:8080', token: 'new' }, initial).token, undefined);
  assert.equal(validate(zigbee, { url: 'http://b:8080', token: null }, initial).token, undefined);
});
