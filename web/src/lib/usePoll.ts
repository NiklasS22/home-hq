import { useCallback, useEffect, useRef, useState } from 'react';
import type { Resource } from './http';

/** Load a resource and refresh it every `ms` milliseconds. A `null` resource loads nothing. */
export function usePoll<T>(res: Resource<T> | null, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const alive = useRef(true);
  const key = res?.key ?? null;
  const current = useRef(key);
  // The latest loader for this key; resources are often built inline, so only the key is a dependency.
  const loader = useRef(res);
  useEffect(() => {
    current.current = key;
    loader.current = res;
  });

  const load = useCallback(async () => {
    const r = loader.current;
    if (key == null || !r) return;
    try {
      const d = await r.load();
      if (!alive.current || current.current !== key) return;
      setData(d);
      setError(null);
      setUpdatedAt(new Date());
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
  }, [key]);

  useEffect(() => {
    alive.current = true;
    if (key == null) return;
    load();
    const t = setInterval(load, ms);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load, ms, key]);

  return { data, setData, error, updatedAt, reload: load };
}

export function ago(d: Date | string | null, now = Date.now()): string {
  if (!d) return '–';
  const s = Math.max(0, Math.round((now - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
