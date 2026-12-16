import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Circle, CircleCheck, X } from 'lucide-react';
import { Button, ButtonLink, StatusPill } from '../../ui';
import { useIsAdmin } from '../account/useIsAdmin';
import { useSetupStatus } from '../setup/api';
import { setupHref } from '../setup/routes';
import type { SetupItem } from '../setup/types';
import { isDismissed, OPEN_EVENT, setDismissed } from './state';
import './Onboarding.css';

const itemHref = (i: SetupItem) => (i.integration ? setupHref({ view: 'integration', id: i.integration }) : i.href);

/**
 * Next steps after the first sign-in, for admins: opens by itself while something on the setup checklist is not
 * done, until it is dismissed for good; Setup > Overview can open it again.
 */
export function OnboardingChecklist() {
  const isAdmin = useIsAdmin();
  const status = useSetupStatus().data;
  // null until the owner opens or closes it: then it follows the checklist and "Don't show again".
  const [manual, setManual] = useState<boolean | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = manual ?? Boolean(isAdmin && status && !status.preview && !isDismissed() && status.value.items.some((i) => !i.done));
  const setOpen = setManual;

  useEffect(() => {
    const on = () => setManual(true);
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, []);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  if (!status) return null;
  const items = [...status.value.items].sort((a, b) => Number(a.done) - Number(b.done) || Number(b.required) - Number(a.required));
  const done = items.filter((i) => i.done).length;

  const later = () => setOpen(false);
  const never = () => { setDismissed(true); setOpen(false); };

  return (
    <dialog ref={dialog} className="ob" aria-labelledby="ob-title" onClose={later} onCancel={later}>
      <header className="ob-head">
        <h2 id="ob-title">Welcome to Home HQ: next steps</h2>
        <Button variant="ghost" iconOnly aria-label="Close" title="Close" onClick={later}><X size={16} /></Button>
      </header>
      <p className="muted">{done} of {items.length} done. Everything except the account is optional: connect what you use, skip the rest.
        This list is also in <b>Setup → Overview</b>.</p>
      <ol className="ob-list">
        {items.map((i) => {
          const href = itemHref(i);
          return (
            <li key={i.id} className={i.done ? 'done' : ''}>
              <span className="ob-check" aria-label={i.done ? 'Done' : 'Not done'}>{i.done ? <CircleCheck size={18} /> : <Circle size={18} />}</span>
              <div className="ob-text">
                <b>{i.title}</b> {i.required ? <StatusPill tone={i.done ? 'ok' : 'warn'} dot={false}>Needed</StatusPill> : <StatusPill tone="neutral" dot={false}>Optional</StatusPill>}
                <div className="muted">{i.description}</div>
              </div>
              {href && !i.done && <ButtonLink href={href} variant="accent" onClick={later}>Set up<ArrowRight size={15} /></ButtonLink>}
            </li>
          );
        })}
      </ol>
      <footer className="ob-foot">
        <Button variant="ghost" onClick={never}>Don't show again</Button>
        <Button variant="solid" onClick={later}>Later</Button>
      </footer>
    </dialog>
  );
}
