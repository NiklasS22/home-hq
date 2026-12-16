import { useEffect, useState } from 'react';
import { CircleCheck, ListChecks, Wrench } from 'lucide-react';
import { Callout, Card, StatusPill } from '../../ui';
import { useIsAdmin } from '../account/useIsAdmin';
import { MaintenancePanel } from '../maintenance/MaintenancePanel';
import { useIntegrations, useSetupStatus } from './api';
import { GUIDE_CATEGORIES, GUIDES, useChecklists } from './guides';
import { GuideView } from './GuidesPanel';
import { IntegrationPanel } from './IntegrationPanel';
import { parseSetupRoute, resolveAlias, setupHref, type SetupRoute } from './routes';
import { SetupOverview } from './SetupOverview';
import { STATUS } from './status';
import './Setup.css';

/** The Setup page shown, kept in the URL hash so "Set up" links elsewhere and the Back button work. */
function useSetupRoute() {
  const [route, setRoute] = useState<SetupRoute>(() => parseSetupRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseSetupRoute(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = (r: SetupRoute) => { location.hash = setupHref(r); };
  return [route, go] as const;
}

export function SetupTab() {
  const [route, go] = useSetupRoute();
  const isAdmin = useIsAdmin();
  const checklists = useChecklists();
  const integrations = useIntegrations().data?.value ?? [];
  const status = useSetupStatus().data?.value;
  const doneCount = status?.items.filter((i) => i.done).length ?? 0;

  // A link may name an integration by another id than this server uses (e.g. "zigbee" for "zigbee2mqtt").
  const unknownId = route.view === 'integration' && integrations.length > 0 && !integrations.some((i) => i.id === route.id) ? route.id : null;
  const alias = unknownId ? resolveAlias(unknownId, integrations) : null;
  useEffect(() => {
    if (alias) history.replaceState(null, '', setupHref({ view: 'integration', id: alias.id }));
  }, [alias]);
  const current: SetupRoute = alias ? { view: 'integration', id: alias.id } : route;

  const guide = current.view === 'guide' ? GUIDES.find((g) => g.slug === current.slug) : undefined;
  const selected = setupHref(current);
  const navItem = (r: SetupRoute) => {
    const href = setupHref(r);
    return { href, on: href === selected, 'aria-current': href === selected ? ('page' as const) : undefined };
  };

  return (
    <main className="su">
      <nav className="su-nav" aria-label="Setup">
        <label className="su-select">
          <span className="muted">Go to</span>
          <select value={selected} onChange={(e) => { location.hash = e.target.value; }}>
            <option value={setupHref({ view: 'overview' })}>Overview ({doneCount}/{status?.items.length ?? '–'} done)</option>
            {integrations.length > 0 && (
              <optgroup label="Integrations">
                {integrations.map((i) => <option key={i.id} value={setupHref({ view: 'integration', id: i.id })}>{i.name}: {STATUS[i.status].label}</option>)}
              </optgroup>
            )}
            {GUIDE_CATEGORIES.map((c) => (
              <optgroup key={c} label={`Guides: ${c}`}>
                {GUIDES.filter((g) => g.category === c).map((g) => <option key={g.slug} value={setupHref({ view: 'guide', slug: g.slug })}>{g.title} ({checklists.count(g)}/{g.ids.length})</option>)}
              </optgroup>
            ))}
            {isAdmin && <option value={setupHref({ view: 'maintenance' })}>Maintenance (admin)</option>}
          </select>
        </label>
        <div className="su-list">
          <div className="su-group">
            {(() => { const n = navItem({ view: 'overview' }); return (
              <a className={`su-item su-item-mt ${n.on ? 'on' : ''}`} href={n.href} aria-current={n['aria-current']}>
                <span className="su-item-title"><ListChecks size={14} />Overview</span>
                <span className={`su-item-progress ${status?.complete ? 'complete' : ''}`}>
                  {status?.complete && <CircleCheck size={14} />}{status ? `${doneCount}/${status.items.length}` : ''}
                </span>
                <span className="su-item-sub muted">What is set up and what is missing</span>
              </a>
            ); })()}
          </div>
          {integrations.length > 0 && (
            <div className="su-group">
              <h3 className="su-group-title">Integrations</h3>
              {integrations.map((i) => {
                const n = navItem({ view: 'integration', id: i.id });
                const st = STATUS[i.status];
                return (
                  <a key={i.id} className={`su-item ${n.on ? 'on' : ''}`} href={n.href} aria-current={n['aria-current']}>
                    <span className="su-item-title">{i.name}</span>
                    <StatusPill tone={st.tone}>{st.label}</StatusPill>
                  </a>
                );
              })}
            </div>
          )}
          {isAdmin && (
            <div className="su-group">
              <h3 className="su-group-title">Admin</h3>
              {(() => { const n = navItem({ view: 'maintenance' }); return (
                <a className={`su-item su-item-mt ${n.on ? 'on' : ''}`} href={n.href} aria-current={n['aria-current']}>
                  <span className="su-item-title"><Wrench size={14} />Maintenance</span>
                  <span className="su-item-sub muted">Status, restart, update, users</span>
                </a>
              ); })()}
            </div>
          )}
          {GUIDE_CATEGORIES.map((c) => (
            <div key={c} className="su-group">
              <h3 className="su-group-title">Guides: {c}</h3>
              {GUIDES.filter((g) => g.category === c).map((g) => {
                const k = checklists.count(g);
                const complete = g.ids.length > 0 && k === g.ids.length;
                const n = navItem({ view: 'guide', slug: g.slug });
                return (
                  <a key={g.slug} className={`su-item ${n.on ? 'on' : ''}`} href={n.href} aria-current={n['aria-current']}>
                    <span className="su-item-title">{g.title}</span>
                    <span className={`su-item-progress ${complete ? 'complete' : ''}`}>
                      {complete ? <CircleCheck size={14} /> : null}{k}/{g.ids.length}
                    </span>
                    <span className="su-bar"><i style={{ width: `${g.ids.length ? (100 * k) / g.ids.length : 0}%` }} /></span>
                  </a>
                );
              })}
            </div>
          ))}
        </div>
      </nav>

      <div className="su-main">
        {current.view === 'overview' && <SetupOverview />}
        {current.view === 'integration' && (
          unknownId && !alias
            ? <NotFound text={`This Home HQ server has no integration called "${unknownId}" yet. It may arrive with a server update.`} />
            : <IntegrationPanel key={current.id} id={current.id} />
        )}
        {current.view === 'guide' && (guide
          ? <GuideView guide={guide} checklists={checklists} openGuide={(slug) => go({ view: 'guide', slug })} />
          : <NotFound text="This guide doesn't exist (any more)." />)}
        {current.view === 'maintenance' && (isAdmin
          ? <MaintenancePanel openGuide={(slug) => go({ view: 'guide', slug })} />
          : <NotFound text={isAdmin == null ? 'Checking your access…' : 'Maintenance is only for admins.'} />)}
      </div>
    </main>
  );
}

function NotFound({ text }: { text: string }) {
  return (
    <Card icon={<ListChecks size={18} />} title="Setup">
      <Callout tone="info" actions={<a className="btn" href={setupHref({ view: 'overview' })}>Back to the overview</a>}>{text}</Callout>
    </Card>
  );
}
