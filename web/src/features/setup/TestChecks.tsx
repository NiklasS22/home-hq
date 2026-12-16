import { Check, Minus, X } from 'lucide-react';
import type { TestCheck } from './types';

/** The steps of a connection test as a checklist, so the failing one stands out. */
export function TestChecks({ checks }: { checks?: TestCheck[] }) {
  if (!checks?.length) return null;
  return (
    <ul className="si-checks">
      {checks.map((c) => (
        <li key={c.id} className={c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'skip'}>
          {c.ok === true ? <Check size={14} /> : c.ok === false ? <X size={14} /> : <Minus size={14} />}
          <span>{c.label}{c.ok == null && <span className="muted"> (not tried)</span>}</span>
        </li>
      ))}
    </ul>
  );
}
