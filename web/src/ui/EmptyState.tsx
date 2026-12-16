import type { ReactNode } from 'react';

/**
 * What a card or tab shows when it has nothing to show: what is missing, in plain words, and what to click next.
 * `compact` fits inside a small card body; the default centres itself in the available space.
 */
export function EmptyState({ icon, title, children, actions, compact, className }: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={`ui-empty ${compact ? 'ui-empty-compact' : ''} ${className ?? ''}`} role="status">
      {icon && <span className="ui-empty-icon" aria-hidden>{icon}</span>}
      <strong className="ui-empty-title">{title}</strong>
      {children && <div className="ui-empty-text">{children}</div>}
      {actions && <div className="ui-empty-actions">{actions}</div>}
    </div>
  );
}
