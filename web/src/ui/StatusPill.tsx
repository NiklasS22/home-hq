import type { ReactNode } from 'react';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

const CHIP: Record<Tone, string> = { ok: 'chip-ok', warn: 'chip-warn', bad: 'chip-bad', info: 'chip-info', neutral: '' };
const DOT: Record<Tone, string> = { ok: 'dot-ok', warn: 'dot-warn', bad: 'dot-bad', info: 'dot-info', neutral: '' };

/** Small rounded status label with a coloured dot, e.g. "Connected" or "Not set up". */
export function StatusPill({ tone, children, title, dot = true }: { tone: Tone; children: ReactNode; title?: string; dot?: boolean }) {
  return (
    <span className={`chip ui-pill ${CHIP[tone]}`} title={title}>
      {dot && <span className={`dot ${DOT[tone]}`} aria-hidden />}
      {children}
    </span>
  );
}
