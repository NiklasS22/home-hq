import type { Proposal } from '../types';

export type Filter = 'pending' | 'open' | 'drafts' | 'all';
type Item = Pick<Proposal, 'id' | 'status' | 'draft' | 'mergeState'>;
const open = (p: Item) => p.status === 'pending' || p.status === 'changes_requested';
export const isDraft = (p: Item) => open(p) && (p.draft === true || p.mergeState === 'draft');

export function reviewLists<T extends Item>(items: T[], filter: Filter, touched: ReadonlySet<string>) {
  const all = items.filter(p => !isDraft(p));
  const drafts = items.filter(isDraft);
  const pending = (p: Item) => p.status === 'pending';
  const keep = filter === 'open' ? open : pending;
  const list = filter === 'drafts' ? drafts : filter === 'all' ? all
    : all.filter(p => keep(p) || touched.has(p.id));
  const counts = {
    pending: all.filter(pending).length, open: all.filter(open).length,
    drafts: drafts.length, all: all.length,
  };
  return { list, counts, recent: list.length || filter === 'drafts' ? [] : all };
}
