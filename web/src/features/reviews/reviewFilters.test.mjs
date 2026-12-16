import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewLists } from './reviewFilters.ts';

const draft = { id: '1', status: 'pending', draft: true };
const changes = { id: '2', status: 'changes_requested' };
const ready = { id: '3', status: 'pending', draft: false };
const merged = { id: '4', status: 'approved' };
const touched = new Set([draft.id]);
const items = [draft, changes, ready, merged];

test('active drafts are visible only in Drafts, even after a local decision', () => {
  const pending = reviewLists(items, 'pending', touched);
  assert.deepEqual(pending.counts, { pending: 1, open: 2, all: 3, drafts: 1 });
  assert.deepEqual(pending.list, [ready]);
  assert.deepEqual(reviewLists(items, 'open', touched).list, [changes, ready]);
  assert.deepEqual(reviewLists(items, 'all', touched).list, [changes, ready, merged]);
  assert.deepEqual(reviewLists(items, 'drafts', touched).list, [draft]);
});

test('empty Pending never suggests drafts in recent activity', () => {
  const old = { ...changes, mergeState: 'draft' };
  assert.deepEqual(reviewLists([old, draft, merged], 'pending', touched).recent, [merged]);
  assert.deepEqual(reviewLists([draft], 'pending', touched).recent, []);
  assert.deepEqual(reviewLists([merged], 'drafts', touched).recent, []);
});

test('promotion moves a PR into pending on the next poll', () => {
  const promoted = { ...draft, draft: false, mergeState: 'clean' };
  assert.deepEqual(reviewLists([promoted], 'pending', new Set()).list, [promoted]);
  assert.equal(reviewLists([promoted], 'drafts', touched).counts.drafts, 0);
});

test('completed reviews retain history and undo support', () => {
  const closed = { ...draft, status: 'rejected' };
  assert.deepEqual(reviewLists([closed], 'all', touched).list, [closed]);
  assert.deepEqual(reviewLists([merged], 'pending', new Set([merged.id])).list, [merged]);
});
