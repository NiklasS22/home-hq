import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fromGraphql, getReviews, mapLimit, mergeStateOf, requestRebase, resetCaches, swr, toProposal, updateBranch,
} from '../src/github.js';

const SHA = 'c'.repeat(40);
const repo = { full_name: 'owner/home-hq' };
const openPr = (extra = {}) => ({
  number: 5, state: 'open', title: 'T', user: { login: 'owner' }, labels: [],
  head: { ref: 'claude/x', sha: SHA, repo }, base: { ref: 'main', repo }, ...extra,
});

// ---------- fetch mock ----------
const realFetch = globalThis.fetch;
let calls;
let routes;
beforeEach(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  process.env.GITHUB_REPO = 'owner/home-hq';
  process.env.GITHUB_API = 'http://gh.test';
  resetCaches();
  calls = [];
  routes = [];
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url).replace('http://gh.test', '');
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ method: opts.method ?? 'GET', path, body });
    const r = routes.find((x) => x.method === (opts.method ?? 'GET') && x.match.test(path));
    if (!r) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    const out = typeof r.reply === 'function' ? r.reply(body) : r.reply;
    return new Response(JSON.stringify(out ?? {}), { status: r.status ?? 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });
const on = (method, match, reply, status) => routes.push({ method, match, reply, status });

// ---------- merge state ----------
test('merge state mapping from REST fields', () => {
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'clean' })), 'clean');
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'behind' })), 'behind');
  assert.equal(mergeStateOf(openPr({ mergeable: false, mergeable_state: 'dirty' })), 'dirty');
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'blocked' })), 'blocked');
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'unstable' })), 'unstable');
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'has_hooks' })), 'clean');
  assert.equal(mergeStateOf(openPr({ mergeable: null, mergeable_state: 'unknown' })), 'unknown');
  assert.equal(mergeStateOf(openPr({})), 'unknown');
  // Conflicts win over any reported state.
  assert.equal(mergeStateOf(openPr({ mergeable: false, mergeable_state: 'blocked' })), 'dirty');
  // Without required up-to-date branches GitHub says "clean"; viewerCanUpdateBranch still reveals "behind".
  assert.equal(mergeStateOf(openPr({ mergeable: true, mergeable_state: 'clean', can_update_branch: true })), 'behind');
  assert.equal(mergeStateOf(openPr({ state: 'closed', mergeable_state: 'dirty' })), null);
  assert.equal(mergeStateOf(openPr({ merged_at: '2026-01-01T00:00:00Z', mergeable_state: 'clean' })), null);
});

const gqlNode = (extra = {}) => ({
  number: 7, url: 'https://github.com/owner/home-hq/pull/7', title: 'Feature', body: 'Does a thing.\n\n- one',
  state: 'OPEN', merged: false, mergedAt: null, closedAt: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
  isDraft: false, author: { login: 'owner' }, mergedBy: null, headRefName: 'claude/feature', headRefOid: SHA, baseRefName: 'main',
  headRepository: { nameWithOwner: 'owner/home-hq' }, baseRepository: { nameWithOwner: 'owner/home-hq' },
  additions: 3, deletions: 1, changedFiles: 2, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', viewerCanUpdateBranch: false,
  labels: { nodes: [] }, comments: { nodes: [] },
  commits: { nodes: [{ commit: { committedDate: '2026-12-02T00:00:00Z', statusCheckRollup: { contexts: { nodes: [
    { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' },
  ] } } } }] },
  ...extra,
});

test('GraphQL nodes map to the same proposal fields as REST', () => {
  const parts = fromGraphql(gqlNode({ mergeStateStatus: 'BEHIND' }));
  const p = toProposal(parts.detail, parts);
  assert.equal(p.mergeState, 'behind');
  assert.equal(p.mergeable, true);
  assert.equal(p.headSha, SHA);
  assert.equal(p.agent, 'Claude');
  assert.equal(p.external, false);
  assert.deepEqual(p.checks, [{ name: 'build', ok: true }, { name: 'ci/legacy', ok: null }]);
  assert.equal(p.diff.files, 2);

  const dirty = fromGraphql(gqlNode({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', labels: { nodes: [{ name: 'needs-rebase' }] } }));
  const d = toProposal(dirty.detail, dirty);
  assert.equal(d.mergeState, 'dirty');
  assert.equal(d.needsRebase, true);

  const merged = fromGraphql(gqlNode({ state: 'MERGED', merged: true, mergedAt: '2026-12-03T00:00:00Z', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }));
  const m = toProposal(merged.detail, merged);
  assert.equal(m.status, 'approved');
  assert.equal(m.mergeState, null);
});

test('a fork stays external through the GraphQL mapping', () => {
  const parts = fromGraphql(gqlNode({ headRepository: { nameWithOwner: 'stranger/home-hq' } }));
  assert.equal(toProposal(parts.detail, parts).external, true);
  const gone = fromGraphql(gqlNode({ headRepository: null }));
  assert.equal(toProposal(gone.detail, gone).external, true);
});

// ---------- update branch ----------
test('update branch sends expected_head_sha and returns the refreshed PR', async () => {
  on('GET', /^\/repos\/owner\/home-hq\/pulls\/7$/, openPr({ number: 7 }));
  on('PUT', /^\/repos\/owner\/home-hq\/pulls\/7\/update-branch$/, { message: 'Updating pull request branch.' }, 202);
  on('POST', /^\/graphql$/, { data: { repository: { pullRequest: gqlNode() } } });
  on('GET', /\/pulls\/7\/files/, [{ filename: 'a.js', patch: '+x' }]);
  const p = await updateBranch(7, SHA);
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(put.path, '/repos/owner/home-hq/pulls/7/update-branch');
  assert.deepEqual(put.body, { expected_head_sha: SHA });
  assert.equal(p.number, 7);
  assert.equal(p.preview, '--- a.js\n+x');
});

test('update branch refuses a moved head, a fork and a closed PR without calling GitHub to update', async () => {
  on('GET', /\/pulls\/7$/, openPr({ number: 7, head: { ref: 'claude/x', sha: 'd'.repeat(40), repo } }));
  await assert.rejects(updateBranch(7, SHA), { status: 409, message: /new commits/ });
  routes = [];
  on('GET', /\/pulls\/7$/, openPr({ number: 7, head: { ref: 'claude/x', sha: SHA, repo: { full_name: 'stranger/home-hq' } } }));
  await assert.rejects(updateBranch(7, SHA), { status: 409, message: /fork/ });
  routes = [];
  on('GET', /\/pulls\/7$/, openPr({ number: 7, state: 'closed' }));
  await assert.rejects(updateBranch(7, SHA), { status: 409 });
  await assert.rejects(updateBranch(7, 'nope'), { status: 400 });
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
});

test('update branch maps GitHub 422 (head moved on GitHub) to 409', async () => {
  on('GET', /\/pulls\/7$/, openPr({ number: 7 }));
  on('PUT', /update-branch$/, { message: 'expected head sha didn’t match current head ref.' }, 422);
  await assert.rejects(updateBranch(7, SHA), { status: 409, message: /cannot update branch/ });
});

test('resolve conflicts posts the standard comment and both labels', async () => {
  on('GET', /\/pulls\/7$/, openPr({ number: 7 }));
  on('POST', /\/issues\/7\/comments$/, {});
  on('GET', /\/labels\/changes-requested$/, { name: 'changes-requested' });
  on('POST', /\/labels$/, (b) => b);
  on('POST', /\/issues\/7\/labels$/, []);
  on('POST', /^\/graphql$/, { data: { repository: { pullRequest: gqlNode({ labels: { nodes: [{ name: 'changes-requested' }, { name: 'needs-rebase' }] } }) } } });
  const p = await requestRebase(7, 'admin');
  const c = calls.find((x) => x.path.endsWith('/issues/7/comments'));
  assert.match(c.body.body, /^\*\*Changes requested\*\* by admin via Home HQ:\n\nPlease merge or rebase onto main and resolve the conflicts\.$/);
  assert.equal(calls.find((x) => x.method === 'POST' && x.path === '/repos/owner/home-hq/labels').body.name, 'needs-rebase');
  assert.deepEqual(calls.find((x) => x.path.endsWith('/issues/7/labels')).body, { labels: ['changes-requested', 'needs-rebase'] });
  assert.equal(p.status, 'changes_requested');
  assert.equal(p.needsRebase, true);
});

// ---------- list loading ----------
test('the review list is one GraphQL query plus file previews cached by SHA', async () => {
  on('POST', /^\/graphql$/, { data: { repository: { open: { nodes: [gqlNode()] }, closed: { nodes: [] } } } });
  on('GET', /\/pulls\/7\/files/, [{ filename: 'a.js', patch: '+x' }]);
  const first = await getReviews();
  assert.equal(first.proposals.length, 1);
  assert.equal(first.updating, false);
  assert.equal(calls.length, 2);
});

test('GraphQL failure falls back to REST and one failing PR does not fail the list', async () => {
  on('POST', /^\/graphql$/, { message: 'Resource not accessible' }, 403);
  on('GET', /\/pulls\?state=open/, [openPr({ number: 1 }), openPr({ number: 2 })]);
  on('GET', /\/pulls\?state=closed/, []);
  on('GET', /\/pulls\/1$/, openPr({ number: 1, mergeable: true, mergeable_state: 'behind' }));
  on('GET', /\/pulls\/2$/, { message: 'boom' }, 500);
  const realError = console.error;
  console.error = () => {};
  try {
    const r = await getReviews();
    assert.deepEqual(r.proposals.map((p) => p.number), [1, 2]);
    assert.equal(r.proposals[0].mergeState, 'behind');
    assert.equal(r.proposals[1].mergeState, 'unknown');
  } finally { console.error = realError; }
});

// ---------- helpers ----------
test('swr serves the stale value and shares one refresh', async () => {
  let loads = 0;
  let release;
  const s = swr(async () => { loads++; if (loads > 1) await new Promise((r) => { release = r; }); return loads; }, { freshMs: 0 });
  assert.deepEqual(await s.get(), { value: 1, updating: false, error: null });
  const [a, b] = await Promise.all([s.get(), s.get()]);
  assert.equal(a.value, 1);
  assert.equal(b.value, 1);
  assert.equal(a.updating, true);
  assert.equal(loads, 2);
  release();
  await s.refresh();
  assert.equal((await s.get()).value, 2);
});

test('swr keeps the last good value and warns only after two failed refreshes in a row', async () => {
  let fail = false;
  const s = swr(async () => { if (fail) throw new Error('down'); return 'ok'; }, { freshMs: 60_000, onError: () => {} });
  await s.get();
  fail = true;
  await s.refresh().catch(() => {});
  let r = await s.get();
  assert.equal(r.value, 'ok');
  assert.equal(r.error, null);
  await s.refresh().catch(() => {});
  r = await s.get();
  assert.equal(r.value, 'ok');
  assert.equal(r.error.message, 'down');
  fail = false;
  await s.refresh();
  await s.refresh().catch(() => {});
  assert.equal((await s.get()).error, null);
  fail = true;
  await s.refresh().catch(() => {});
  assert.equal((await s.get()).error, null);
});

test('swr invalidate runs one more refresh after one already in flight', async () => {
  let loads = 0;
  let release;
  const s = swr(async () => { loads++; if (loads === 2) await new Promise((r) => { release = r; }); return loads; }, { freshMs: 60_000 });
  await s.get();
  const running = s.refresh();
  s.invalidate();
  s.invalidate();
  release();
  await running;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(loads, 3);
  assert.equal((await s.get()).value, 3);
});

test('mapLimit keeps order and never runs more than the limit', async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (x) => {
    running++; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, x));
    running--;
    return x * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0]);
  assert.equal(peak, 2);
});
