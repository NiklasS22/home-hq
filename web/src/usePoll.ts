import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './auth';

/** Fetch an API resource and refresh it every `ms` milliseconds. A `null` path fetches nothing. */
export function usePoll<T>(path: string | null, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const alive = useRef(true);
  const current = useRef(path);
  current.current = path;

  const load = useCallback(async () => {
    if (path == null) return;
    try {
      const d = await api<T>(path);
      if (!alive.current || current.current !== path) return;
      setData(d);
      setError(null);
      setUpdatedAt(new Date());
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
  }, [path]);

  useEffect(() => {
    alive.current = true;
    if (path == null) return;
    load();
    const t = setInterval(load, ms);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load, ms]);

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
