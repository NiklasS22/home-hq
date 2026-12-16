import assert from 'node:assert/strict';
import test from 'node:test';
import { battery, configInfo, countdown, groupDigits, healthInfo, pct, series, sortNodes, updateAvailable } from './model.ts';

test('percentages accept numbers and objects, and ignore junk from a node', () => {
  assert.equal(pct(42.5), 42.5);
  assert.equal(pct({ percent: 120 }), 100);
  assert.equal(pct({ usedPct: -3 }), 0);
  assert.equal(pct('90'), null);
  assert.equal(pct(null), null);
  assert.equal(pct(Number.NaN), null);
  assert.deepEqual(battery({ level: 80, charging: true }), { percent: 80, charging: true });
  assert.deepEqual(battery(55), { percent: 55, charging: null });
  assert.equal(battery({ charging: true }), null);
});

test('state wins over heartbeat health', () => {
  assert.equal(healthInfo({ state: 'pending', health: 'offline', lastSeenAt: null }).label, 'Waiting for approval');
  assert.equal(healthInfo({ state: 'disabled', health: 'online', lastSeenAt: 'x' }).tone, 'neutral');
  assert.equal(healthInfo({ state: 'expired', health: 'offline', lastSeenAt: 'x' }).tone, 'bad');
  assert.equal(healthInfo({ state: 'active', health: 'online', lastSeenAt: 'x' }).tone, 'ok');
  assert.equal(healthInfo({ state: 'active', health: 'late', lastSeenAt: 'x' }).tone, 'warn');
  assert.equal(healthInfo({ state: 'active', health: 'offline', lastSeenAt: null }).label, 'Never connected');
});

test('config state: error, defaults, applied, pending', () => {
  assert.equal(configInfo({ configVersion: 3, appliedVersion: 2, applyError: 'bad unit' }).label, 'Error');
  assert.equal(configInfo({ configVersion: 0, appliedVersion: null }).label, 'Defaults');
  assert.equal(configInfo({ configVersion: 3, appliedVersion: 3 }).label, 'Applied');
  assert.equal(configInfo({ configVersion: 4, appliedVersion: 3 }).label, 'Pending');
});

test('agent update hint only for a known, different version', () => {
  assert.equal(updateAvailable({ state: 'active', agentVersion: '1.0.0', latestAgentVersion: '1.1.0' }), true);
  assert.equal(updateAvailable({ state: 'active', agentVersion: '1.1.0', latestAgentVersion: '1.1.0' }), false);
  assert.equal(updateAvailable({ state: 'active', agentVersion: '1.0.0' }), false);
  assert.equal(updateAvailable({ state: 'pending', agentVersion: '1.0.0', latestAgentVersion: '1.1.0' }), false);
});

test('countdown and digit grouping', () => {
  assert.equal(countdown(10 * 60_000 + 1000, 1000), '10:00');
  assert.equal(countdown(61_500, 0), '1:02');
  assert.equal(countdown(0, 5000), '0:00');
  assert.equal(groupDigits('123456'), '123 456');
  assert.equal(groupDigits('12a456'), '12a456');
});

test('series skips gaps and sorts by time', () => {
  const h = [
    { at: '2026-12-16T10:02:00Z', cpu: 30, temperature: 999 },
    { at: '2026-12-16T10:00:00Z', cpu: { percent: 10 }, temperature: 51 },
    { at: 'nonsense', cpu: 50 },
    { at: '2026-12-16T10:01:00Z', cpu: null },
  ];
  assert.deepEqual(series(h, 'cpu').map(([, v]) => v), [10, 30]);
  assert.deepEqual(series(h, 'temperature').map(([, v]) => v), [51]);
});

test('nodes needing attention come first', () => {
  const list = [
    { name: 'b', state: 'active', health: 'online' },
    { name: 'a', state: 'active', health: 'online' },
    { name: 'z', state: 'pending', health: 'offline' },
    { name: 'c', state: 'active', health: 'offline' },
    { name: 'd', state: 'disabled', health: 'offline' },
  ];
  assert.deepEqual(sortNodes(list).map((n) => n.name), ['z', 'c', 'a', 'b', 'd']);
});
