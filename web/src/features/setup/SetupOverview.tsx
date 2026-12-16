import { ArrowRight, CircleCheck, Circle, ListChecks, Plug, Sparkles } from 'lucide-react';
import { Button, ButtonLink, Callout, Card, EmptyState, Loading, StatusPill } from '../../ui';
import { reopenOnboarding } from '../onboarding/state';
import { ServerUpdateNeeded, useIntegrations, useSetupStatus } from './api';
import { PreviewBadge } from './PreviewBadge';
import { setupHref } from './routes';
import { CATEGORY_LABEL, CATEGORY_ORDER, STATUS } from './status';
import type { IntegrationSummary, SetupItem } from './types';

const itemHref = (i: SetupItem) => (i.integration ? setupHref({ view: 'integration', id: i.integration }) : i.href);

/** Landing page of the Setup tab: what is done, what is missing, and every integration at a glance. */
export function SetupOverview() {
  const status = useSetupStatus();
  const integrations = useIntegrations();
  const updateNeeded = status.error instanceof ServerUpdateNeeded || integrations.error instanceof ServerUpdateNeeded;

  if (updateNeeded) {
    return (
      <Card icon={<ListChecks size={18} />} title="Setup">
        <Callout tone="warn" title="Server update needed">
          {new ServerUpdateNeeded().message} Until then, the guides on the left and Maintenance still work.
        </Callout>
      </Card>
    );
  }

  const s = status.data?.value;
  const required = s?.items.filter((i) => i.required) ?? [];
  const doneCount = s?.items.filter((i) => i.done).length ?? 0;
  const preview = status.data?.preview || integrations.data?.preview;

  return (
    <div className="so">
      <Card icon={<ListChecks size={18} />} title={<>Setup checklist{preview && <PreviewBadge />}</>}
        meta={s ? `${doneCount} of ${s.items.length} done` : undefined}
        actions={<Button variant="ghost" icon={<Sparkles size={15} />} onClick={reopenOnboarding} title="Show the next-steps checklist from the first sign-in">Welcome checklist</Button>}>
        {!s ? <Loading error={status.error ? (status.error as Error).message : null} /> : (
          <>
            {s.complete
              ? <Callout tone="ok" title="Home HQ is ready">Everything it needs is set up. The optional items below add more.</Callout>
              : <Callout tone="tip" title="A few things are still missing">
                  Work through the items marked <b>Needed</b> from top to bottom. Each one opens a short guide.
                  {required.length > 0 && ` ${required.filter((i) => i.done).length} of ${required.length} needed items are done.`}
                </Callout>}
            <div className="so-bar" role="progressbar" aria-valuemin={0} aria-valuemax={s.items.length} aria-valuenow={doneCount} aria-label="Setup progress">
              <i style={{ width: `${s.items.length ? (100 * doneCount) / s.items.length : 0}%` }} />
            </div>
            <ol className="so-list">
              {[...s.items].sort((a, b) => Number(a.done) - Number(b.done) || Number(b.required) - Number(a.required)).map((i) => {
                const href = itemHref(i);
                return (
                  <li key={i.id} className={`so-item ${i.done ? 'done' : ''}`}>
                    <span className="so-check" aria-label={i.done ? 'Done' : 'Not done'}>{i.done ? <CircleCheck size={20} /> : <Circle size={20} />}</span>
                    <div className="so-text">
                      <b>{i.title}</b>{' '}
                      {i.required ? <StatusPill tone={i.done ? 'ok' : 'warn'} dot={false}>Needed</StatusPill> : <StatusPill tone="neutral" dot={false}>Optional</StatusPill>}
                      <div className="muted">{i.description}</div>
                    </div>
                    {href && (
                      <ButtonLink href={href} variant={i.done ? 'ghost' : i.required ? 'solid' : 'accent'}>
                        {i.done ? 'Open' : 'Set up'}<ArrowRight size={15} />
                      </ButtonLink>
                    )}
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </Card>

      <Card icon={<Plug size={18} />} title="Integrations" meta="Connections to your devices and services">
        {!integrations.data ? <Loading error={integrations.error ? (integrations.error as Error).message : null} />
          : integrations.data.value.length === 0 ? <EmptyState compact title="No integrations available">This Home HQ server offers none yet.</EmptyState>
          : <IntegrationGrid list={integrations.data.value} />}
      </Card>
    </div>
  );
}

function IntegrationGrid({ list }: { list: IntegrationSummary[] }) {
  const groups = CATEGORY_ORDER.map((c) => [c, list.filter((i) => i.category === c)] as const).filter(([, l]) => l.length);
  return (
    <div className="so-groups">
      {groups.map(([c, items]) => (
        <section key={c}>
          <h3 className="su-group-title">{CATEGORY_LABEL[c]}</h3>
          <div className="so-grid">
            {items.map((i) => {
              const st = STATUS[i.status];
              return (
                <a key={i.id} className="so-tile" href={setupHref({ view: 'integration', id: i.id })}>
                  <span className="so-tile-head"><b>{i.name}</b><StatusPill tone={st.tone}>{st.label}</StatusPill></span>
                  <span className="muted">{i.description}</span>
                  {i.message && <span className={`so-tile-msg ${st.tone}`}>{i.message}</span>}
                  {i.configuredBy === 'env' && <span className="so-tile-env">Set in .env</span>}
                </a>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
