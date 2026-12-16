// GitHub "Test connection": names the fine-grained token permissions that are missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubIntegration, TOKEN_LINK, TOKEN_PERMISSIONS } from '../src/integrations/github.js';

const fakeGithub = (forbidden = [], push = true) => async (url) => {
  const p = new URL(url).pathname;
  if (p === '/repos/o/r') return Response.json({ full_name: 'o/r', private: true, default_branch: 'main', permissions: { push } });
  if (forbidden.some((f) => p.includes(f))) return Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 });
  return Response.json([]);
};
const values = { repo: 'o/r', token: 't', api: 'https://api.github.com' };

test('a token with every permission connects cleanly', async () => {
  const r = await githubIntegration({ fetchImpl: fakeGithub() }).test(values);
  assert.deepEqual([r.ok, r.message], [true, 'Connected to o/r.']);
});

test('missing Issues and Checks are named, missing Pull requests fails', async () => {
  const some = await githubIntegration({ fetchImpl: fakeGithub(['/issues', '/check-runs']) }).test(values);
  assert.equal(some.ok, true);
  assert.match(some.message, /missing permissions: Issues, Checks/);
  const pulls = await githubIntegration({ fetchImpl: fakeGithub(['/pulls']) }).test(values);
  assert.equal(pulls.ok, false);
  assert.match(pulls.message, /Pull requests: Read and write/);
  const ro = await githubIntegration({ fetchImpl: fakeGithub([], false) }).test(values);
  assert.match(ro.message, /read-only/);
});

test('the guide links a prefilled token page and lists exactly the permissions it asks for', () => {
  const g = githubIntegration().guide.map((s) => s.body).join('\n');
  assert.ok(g.includes(TOKEN_LINK));
  for (const p of TOKEN_PERMISSIONS) assert.ok(g.includes(`| ${p.name} | ${p.access} |`));
  const q = new URL(TOKEN_LINK).searchParams;
  assert.deepEqual([q.get('contents'), q.get('pull_requests'), q.get('issues'), q.get('checks'), q.get('metadata')], ['write', 'write', 'write', 'read', 'read']);
});
