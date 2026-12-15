import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, getReviews, networkReason, resetCaches, updateBranch } from '../src/github.js';

const SHA = 'c'.repeat(40);
const repo = { full_name: 'owner/home-hq' };
const openPr = (extra = {}) => ({
  number: 7, state: 'open', title: 'T', user: { login: 'owner' }, labels: [],
  head: { ref: 'claude/x', sha: SHA, repo }, base: { ref: 'main', repo }, ...extra,
});
const gqlNode = () => ({
  number: 7, url: 'https://github.com/owner/home-hq/pull/7', title: 'Feature', body: 'Does a thing.',
  state: 'OPEN', merged: false, mergedAt: null, closedAt: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
  isDraft: false, author: { login: 'owner' }, mergedBy: null, headRefName: 'claude/feature', headRefOid: SHA, baseRefName: 'main',
  headRepository: { nameWithOwner: 'owner/home-hq' }, baseRepository: { nameWithOwner: 'owner/home-hq' },
  additions: 1, deletions: 0, changedFiles: 1, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', viewerCanUpdateBranch: false,
  labels: { nodes: [] }, comments: { nodes: [] }, commits: { nodes: [] },
});
const listReply = { data: { repository: { open: { nodes: [gqlNode()] }, closed: { nodes: [] } } } };
const oneReply = { data: { repository: { pullRequest: gqlNode() } } };

/** What undici's fetch throws when a reused connection was dropped. */
const socketError = () => new TypeError('fetch failed', {
  cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
});

// Each route answers from its queue in turn and repeats the last entry; an Error entry is thrown like fetch does.
const realFetch = globalThis.fetch;
const realError = console.error;
let calls;
let routes;
let logged;
beforeEach(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  process.env.GITHUB_REPO = 'owner/home-hq';
  process.env.GITHUB_API = 'http://gh.test';
  resetCaches();
  calls = [];
  routes = [];
  logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url).replace('http://gh.test', '');
    const method = opts.method ?? 'GET';
    calls.push({ method, path });
    const r = routes.find((x) => x.method === method && x.match.test(path));
    if (!r) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    const next = r.queue.length > 1 ? r.queue.shift() : r.queue[0];
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});
const on = (method, match, ...queue) => routes.push({ method, match, queue });
const ok = (body) => ({ body });
const count = (method, re) => calls.filter((c) => c.method === method && re.test(c.path)).length;

test('a GraphQL query that hits a dropped connection is retried and GraphQL stays on', async () => {
  on('POST', /^\/graphql$/, socketError(), ok(listReply));
  const r = await getReviews();
  assert.deepEqual(r.proposals.map((p) => p.number), [7]);
  assert.equal(count('POST', /^\/graphql$/), 2);
  assert.match(logged.join('\n'), /retrying: fetch failed \(UND_ERR_SOCKET: other side closed\)/);
  assert.equal(count('GET', /\/pulls\?state=/), 0, 'no REST fallback');
});

test('GETs are retried on 502/503/504 and succeed when GitHub recovers', async () => {
  on('GET', /\/pulls\/7$/, { status: 503, body: { message: 'unavailable' } }, { status: 502 }, ok(openPr()));
  on('PUT', /update-branch$/, { status: 202, body: { message: 'Updating' } });
  on('POST', /^\/graphql$/, ok(oneReply));
  const p = await updateBranch(7, SHA);
  assert.equal(p.number, 7);
  assert.equal(count('GET', /\/pulls\/7$/), 3);
  assert.equal(count('PUT', /update-branch$/), 1);
});

test('a read that keeps failing gives up with the cause and never the token', async () => {
  on('GET', /\/pulls\/7$/, socketError());
  await assert.rejects(updateBranch(7, SHA), (err) => {
    assert.equal(err.status, 502);
    assert.match(err.message, /^GitHub unreachable: fetch failed \(UND_ERR_SOCKET: other side closed\)$/);
    assert.doesNotMatch(err.message + logged.join('\n'), /test-token/);
    return true;
  });
  assert.equal(count('GET', /\/pulls\/7$/), 3);
});

test('writes are never retried: update branch and merge go out once', async () => {
  on('GET', /\/pulls\/7$/, ok(openPr()));
  on('PUT', /update-branch$/, socketError());
  await assert.rejects(updateBranch(7, SHA), { status: 502 });
  assert.equal(count('PUT', /update-branch$/), 1);

  on('PUT', /\/pulls\/7\/merge$/, { status: 502, body: { message: 'Bad Gateway' } });
  await assert.rejects(decide(7, 'approved', '', 'admin', SHA), { status: 502 });
  assert.equal(count('PUT', /\/pulls\/7\/merge$/), 1);
});

test('a successful write refreshes the Git graph too', async () => {
  on('GET', /\/pulls\/7$/, ok(openPr()));
  on('PUT', /\/pulls\/7\/merge$/, ok({ merged: true }));
  on('POST', /^\/graphql$/, ok(oneReply));
  on('GET', /^\/repos\/owner\/home-hq$/, ok({ full_name: 'owner/home-hq', default_branch: 'main' }));
  await decide(7, 'approved', '', 'admin', SHA);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(count('GET', /^\/repos\/owner\/home-hq$/) >= 1, 'git graph reloaded');
});

test('network reasons name the cause chain', () => {
  assert.equal(networkReason(Object.assign(new Error('x'), { name: 'TimeoutError' })), 'timeout');
  assert.equal(networkReason(socketError()), 'fetch failed (UND_ERR_SOCKET: other side closed)');
  const connect = new TypeError('fetch failed', {
    cause: new AggregateError([Object.assign(new Error('connect ETIMEDOUT 140.82.121.6:443'), { code: 'ETIMEDOUT' })]),
  });
  assert.equal(networkReason(connect), 'fetch failed (ETIMEDOUT: connect ETIMEDOUT 140.82.121.6:443)');
  assert.equal(networkReason(new TypeError('fetch failed')), 'fetch failed');
});
