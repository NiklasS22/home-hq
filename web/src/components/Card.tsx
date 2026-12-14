import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';

/**
 * Extra header control injected by a parent without touching each card, e.g. the panel switcher of the
 * dashboard's single-card layout. Rendered right before the full screen button.
 */
export const CardSwitcher = createContext<ReactNode>(null);

/** Shared card frame. Every dashboard panel uses this so they look the same. */
export function Card(props: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;      // small grey text on the right of the header (e.g. "5s ago")
  actions?: ReactNode;   // buttons on the far right of the header
  mock?: boolean;        // shows a "Mock data" chip so guesses are visible
  flush?: boolean;       // body without padding
  expandable?: boolean;  // adds a full screen toggle (Esc exits); the card gets the class `card-max` while open
  className?: string;
  children: ReactNode;
}) {
  const [maximized, setMaximized] = useState(false);
  const switcher = useContext(CardSwitcher);
  const isMax = !!props.expandable && maximized;

  // Full screen: Esc exits, page behind does not scroll.
  useEffect(() => {
    if (!isMax) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMaximized(false); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [isMax]);

  return (
    <section className={`card ${isMax ? 'card-max' : ''} ${props.className ?? ''}`}>
      <header className="card-head">
        <h2 className="card-title">{props.icon}{props.title}</h2>
        {props.mock && <span className="chip chip-warn" title="Placeholder data until a real source is connected">Mock data</span>}
        <span className="spacer" />
        {props.meta && <span className="card-meta">{props.meta}</span>}
        {props.actions}
        {switcher}
        {props.expandable && (
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={() => setMaximized((m) => !m)}
            title={isMax ? 'Exit full screen (Esc)' : 'Full screen'}
            aria-label={isMax ? 'Exit full screen' : 'Full screen'}
            aria-pressed={isMax}
          >
            {isMax ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}
      </header>
      <div className={`card-body ${props.flush ? 'flush' : ''}`}>{props.children}</div>
    </section>
  );
}

export function Loading({ error }: { error?: string | null }) {
  return <div className="muted" style={{ padding: 16 }}>{error ? `Error: ${error}` : 'Loading…'}</div>;
}
