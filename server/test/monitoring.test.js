import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskSecrets } from '../src/monitoring.js';

test('masks tokens and passwords in log lines', () => {
  const out = maskSecrets('Authorization: Bearer abc.def.ghi password=hunter2hunter2 ghp_0123456789abcdefghijABCDEFGHIJ');
  assert.ok(!out.includes('abc.def.ghi'));
  assert.ok(!out.includes('hunter2'));
  assert.ok(!out.includes('ghp_0123'));
});
