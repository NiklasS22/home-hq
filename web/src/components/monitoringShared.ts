import { useEffect, useState } from 'react';
import type { SecuritySeverity } from '../types';

/** Clock time for today, day and time for older entries. */
export const timeOf = (t: number) => {
  const d = new Date(t);
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], opts)
    : d.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};

export const SEV_CHIP: Record<SecuritySeverity, string> = { low: 'chip-info', medium: 'chip-warn', high: 'chip-bad', critical: 'chip-bad mon-crit' };

export function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
