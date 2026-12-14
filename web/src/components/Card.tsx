import type { ReactNode } from 'react';

/** Shared card frame. Every dashboard panel uses this so they look the same. */
export function Card(props: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;      // small grey text on the right of the header (e.g. "5s ago")
  actions?: ReactNode;   // buttons on the far right of the header
  mock?: boolean;        // shows a "Mock data" chip so guesses are visible
  flush?: boolean;       // body without padding
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${props.className ?? ''}`}>
      <header className="card-head">
        <h2 className="card-title">{props.icon}{props.title}</h2>
        {props.mock && <span className="chip chip-warn" title="Placeholder data until a real source is connected">Mock data</span>}
        <span className="spacer" />
        {props.meta && <span className="card-meta">{props.meta}</span>}
        {props.actions}
      </header>
      <div className={`card-body ${props.flush ? 'flush' : ''}`}>{props.children}</div>
    </section>
  );
}

export function Loading({ error }: { error?: string | null }) {
  return <div className="muted" style={{ padding: 16 }}>{error ? `Error: ${error}` : 'Loading…'}</div>;
}
