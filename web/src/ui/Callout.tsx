import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, Lightbulb, TriangleAlert } from 'lucide-react';

export type CalloutTone = 'info' | 'tip' | 'ok' | 'warn' | 'bad';

const ICON = { info: Info, tip: Lightbulb, ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert } as const;

/** A highlighted note inside a page: information, a tip, a success, a warning or an error. */
export function Callout({ tone = 'info', title, children, actions, className }: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const Icon = ICON[tone];
  return (
    <div className={`ui-callout ui-callout-${tone} ${className ?? ''}`} role={tone === 'bad' || tone === 'warn' ? 'alert' : 'note'}>
      <Icon size={17} className="ui-callout-icon" aria-hidden />
      <div className="ui-callout-body">
        {title && <div className="ui-callout-title">{title}</div>}
        {children && <div className="ui-callout-text">{children}</div>}
      </div>
      {actions && <div className="ui-callout-actions">{actions}</div>}
    </div>
  );
}
