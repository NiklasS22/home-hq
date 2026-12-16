import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';

export type ButtonVariant = 'default' | 'accent' | 'solid' | 'danger' | 'ghost';

type Common = {
  variant?: ButtonVariant;
  /** Leading icon; replaced by a spinner while `busy`. */
  icon?: ReactNode;
  /** Square icon-only button; give it a `title` or `aria-label`. */
  iconOnly?: boolean;
  children?: ReactNode;
};

const classes = (variant: ButtonVariant, iconOnly?: boolean, extra?: string) =>
  ['btn', variant !== 'default' && `btn-${variant}`, iconOnly && 'btn-icon', extra].filter(Boolean).join(' ');

/** The app's button. `busy` disables it and shows a spinner, so a slow request can't be sent twice. */
export function Button({ variant = 'default', icon, iconOnly, busy, className, children, type = 'button', disabled, ...rest }:
  Common & { busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={classes(variant, iconOnly, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <LoaderCircle size={15} className="ui-spin" /> : icon}
      {children}
    </button>
  );
}

/** A link that looks like a button, for navigation such as "Set up" (in-app hash routes or external pages). */
export function ButtonLink({ variant = 'default', icon, iconOnly, className, children, ...rest }: Common & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={classes(variant, iconOnly, className)} {...rest}>{icon}{children}</a>;
}
