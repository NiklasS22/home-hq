import assert from 'node:assert/strict';
import test from 'node:test';
import { isVisibleAgent, needsYou } from './agentNeed.ts';

test('demo agents stay visible and only blocked ones request input', () => {
  for (const status of ['working', 'idle', 'blocked']) {
    assert.equal(isVisibleAgent({ status }), true);
    assert.equal(needsYou({ status }), status === 'blocked');
  }
});

test('active sessions, quiet sessions and working subagents remain visible', () => {
  const agents = [
    { status: 'working', need: null },
    { status: 'idle', need: null },
    { kind: 'subagent', status: 'working', parent: 'finished' },
  ];
  assert.deepEqual(agents.filter(isVisibleAgent), agents);
  assert.deepEqual(agents.filter(needsYou), []);
});

test('completed turns and ended sessions disappear even with a stale request', () => {
  for (const agent of [
    { status: 'idle', need: 'done' },
    { status: 'idle', ended: true },
    { status: 'blocked', ended: true, need: 'permission' },
  ]) {
    assert.equal(isVisibleAgent(agent), false);
    assert.equal(needsYou(agent), false);
  }
});

test('permission prompts and questions remain visible and counted', () => {
  for (const need of ['permission', 'answer']) {
    const agent = { status: 'blocked', need };
    assert.equal(isVisibleAgent(agent), true);
    assert.equal(needsYou(agent), true);
  }
});

test('an idle session awaiting PR review stays visible without an input alert', () => {
  const agent = { status: 'idle', need: 'pr', pr: 32 };
  assert.equal(isVisibleAgent(agent), true);
  assert.equal(needsYou(agent), false);
});
