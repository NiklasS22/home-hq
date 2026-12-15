import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentOf, isExternal, toProposal } from '../src/github.js';

const base = { repo: { full_name: 'owner/home-hq' }, ref: 'main' };

test('branch prefix names the agent for branches in the repository', () => {
  const pr = { number: 1, user: { login: 'owner' }, head: { ref: 'claude/x', sha: 'a'.repeat(40), repo: { full_name: 'Owner/Home-HQ' } }, base };
  assert.equal(isExternal(pr), false);
  assert.equal(agentOf(pr), 'Claude');
});

test('a fork cannot pose as an agent through its branch name', () => {
  const pr = { number: 2, user: { login: 'stranger' }, head: { ref: 'claude/x', sha: 'b'.repeat(40), repo: { full_name: 'stranger/home-hq' } }, base };
  assert.equal(isExternal(pr), true);
  assert.equal(agentOf(pr), 'stranger');
  const p = toProposal(pr);
  assert.equal(p.external, true);
  assert.equal(p.headSha, 'b'.repeat(40));
});

test('a deleted fork counts as external', () => {
  const pr = { number: 3, user: { login: 'gone' }, head: { ref: 'claude/x', repo: null }, base };
  assert.equal(isExternal(pr), true);
});
