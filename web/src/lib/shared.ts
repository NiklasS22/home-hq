import { useSyncExternalStore } from 'react';

export type SharedSnapshot<T> = { data: T | null; error: unknown; loadedAt: number | null };
export type Shared<T> = {
  subscribe: (fn: () => void) => () => void;
  snapshot: () => SharedSnapshot<T>;
  /** Loads now, e.g. after a save, and tells every subscriber. */
  refresh: () => Promise<void>;
};

/**
 * One polled value shared by every component that uses it (one request, not one per card).
 * Polling runs only while at least one component is subscribed.
 */
export function shared<T>(load: () => Promise<T>, ms: number): Shared<T> {
  let snap: SharedSnapshot<T> = { data: null, error: null, loadedAt: null };
  const subs = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const emit = () => subs.forEach((fn) => fn());
  const refresh = async () => {
    try {
      snap = { data: await load(), error: null, loadedAt: Date.now() };
    } catch (error) {
      snap = { ...snap, error };
    }
    emit();
  };
  return {
    subscribe(fn) {
      subs.add(fn);
      if (subs.size === 1) {
        refresh();
        timer = setInterval(refresh, ms);
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0) clearInterval(timer);
      };
    },
    snapshot: () => snap,
    refresh,
  };
}

export function useShared<T>(s: Shared<T>): SharedSnapshot<T> {
  return useSyncExternalStore(s.subscribe, s.snapshot);
}
