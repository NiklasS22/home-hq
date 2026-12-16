import { useEffect, useState } from 'react';
import { accountApi } from './api';

let cached: Promise<boolean> | null = null;

/** Whether the signed-in user has the realm role "admin"; null while unknown. Asked once per page load. */
export function useIsAdmin(): boolean | null {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    cached ??= accountApi.me().then((me) => !!me.isAdmin, () => { cached = null; return false; });
    cached.then((v) => { if (alive) setIsAdmin(v); });
    return () => { alive = false; };
  }, []);
  return isAdmin;
}
