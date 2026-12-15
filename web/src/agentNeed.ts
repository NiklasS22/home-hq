import type { Agent } from './types';

/** Idle sessions can still have open reviews. Only explicit completion removes an agent. */
export const isVisibleAgent = (a: Agent) => !a.ended && a.need !== 'done';

/** Waits for the user right now: a permission prompt or a question (demo data: status "blocked"). */
export const needsYou = (a: Agent) =>
  isVisibleAgent(a) && (a.need !== undefined ? a.need === 'permission' || a.need === 'answer' : a.status === 'blocked');

const OPEN_REVIEW = 'hq:open-review';
let pending: number | null = null;

/** Selects pull request `n` in the Feature review card, also when that card mounts later (single layout). */
export function openReview(n: number) {
  pending = n;
  window.dispatchEvent(new CustomEvent<number>(OPEN_REVIEW, { detail: n }));
}

/** The pull request asked for while no Feature review card was listening, once. */
export function takePendingReview(): number | null {
  const n = pending;
  pending = null;
  return n;
}

export function onOpenReview(cb: (n: number) => void) {
  const h = (e: Event) => cb((e as CustomEvent<number>).detail);
  window.addEventListener(OPEN_REVIEW, h);
  return () => window.removeEventListener(OPEN_REVIEW, h);
}
