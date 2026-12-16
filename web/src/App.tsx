import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Building2, ClipboardCheck, FileCode2, GitBranch, House, KeyRound, LayoutGrid, LogOut, Maximize, Square, UserPlus,
} from 'lucide-react';
import { config, keycloak } from './lib/auth';
import { useIsAdmin } from './features/account/useIsAdmin';
import { agentsApi } from './features/agents/api';
import { usePoll } from './lib/usePoll';
import { needsYou, onOpenReview } from './features/agents/agentNeed';
import { CardSwitcher } from './ui/Card';
import { AgentsCard } from './features/agents/AgentsCard';
import { ReviewCard } from './features/reviews/ReviewCard';
import { FileInspector } from './features/files/FileInspector';
import { GitTracker } from './features/git/GitTracker';
import { ServicesSection } from './features/services/ServicesSection';
import { ControlTab } from './features/control/ControlTab';
import { MonitoringTab } from './features/monitoring/MonitoringTab';
import { DevicesTab } from './features/devices/DevicesTab';
import { SetupTab } from './features/setup/SetupTab';
import { RestartButton } from './features/maintenance/RestartButton';
import { OnboardingChecklist } from './features/onboarding/OnboardingChecklist';

const WorkflowEditor = lazy(() => import('./features/workflows/WorkflowEditor'));
const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'workflows', label: 'Workflows' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'devices', label: 'Devices' },
  { id: 'control', label: 'Control' },
  { id: 'setup', label: 'Setup' },
] as const;
type Tab = (typeof TABS)[number]['id'];
/** The first hash segment picks the tab; the Setup tab uses the rest, e.g. `#setup/integration/github`. */
const tabFromHash = (): Tab => TABS.find((t) => t.id === location.hash.slice(1).split('/')[0])?.id ?? 'dashboard';

/** Dashboard layout: the 2x2 grid, or one big card with a switcher in its header. */
type Layout = 'grid' | 'single';
const PANELS = [
  { id: 'agents', label: 'Agent HQ', icon: Building2, render: () => <AgentsCard /> },
  { id: 'review', label: 'Feature review', icon: ClipboardCheck, render: () => <ReviewCard /> },
  { id: 'files', label: 'File inspector', icon: FileCode2, render: () => <FileInspector /> },
  { id: 'git', label: 'Git flow', icon: GitBranch, render: () => <GitTracker /> },
] as const;
type Panel = (typeof PANELS)[number]['id'];
const LAYOUT_KEY = 'hq.dashboard.layout';
const PANEL_KEY = 'hq.dashboard.panel';

/** useState that survives reloads; falls back when storage is blocked or holds an unknown value. */
function useStored<T extends string>(key: string, allowed: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key);
      return allowed.includes(v as T) ? (v as T) : fallback;
    } catch { return fallback; }
  });
  const set = (v: T) => {
    setValue(v);
    try { localStorage.setItem(key, v); } catch { /* storage blocked */ }
  };
  return [value, set] as const;
}

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [layout, setLayout] = useStored<Layout>(LAYOUT_KEY, ['grid', 'single'], 'grid');
  useEffect(() => {
    if (tabFromHash() !== tab || (tab === 'dashboard' && location.hash.length > 1)) history.replaceState(null, '', tab === 'dashboard' ? '#' : `#${tab}`);
  }, [tab]);
  // In-page links such as <a href="#monitoring"> switch tabs.
  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return (
    <div className="shell">
      <TopBar tab={tab} setTab={setTab} layoutSwitch={tab === 'dashboard' && <LayoutSwitch layout={layout} setLayout={setLayout} />} />
      {tab === 'dashboard' && <Dashboard layout={layout} />}
      {tab === 'workflows' && <Suspense fallback={<div>Loading workflows…</div>}><WorkflowEditor storageKey={'home-hq.workflow.v1.' + keycloak().subject} /></Suspense>}
      {tab === 'monitoring' && <MonitoringTab />}
      {tab === 'devices' && <DevicesTab />}
      {tab === 'control' && <ControlTab />}
      {tab === 'setup' && <SetupTab />}
      <OnboardingChecklist />
    </div>
  );
}

function Dashboard({ layout }: { layout: Layout }) {
  const [panel, setPanel] = useStored<Panel>(PANEL_KEY, PANELS.map((p) => p.id), 'agents');
  const current = PANELS.find((p) => p.id === panel) ?? PANELS[0];
  // A PR bubble in Agent HQ opens the Feature review card: switch to it, or scroll to it in the grid.
  useEffect(() => onOpenReview(() => {
    if (layout === 'single') setPanel('review');
    else document.getElementById('panel-review')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }), [layout, setPanel]);

  return (
    <main>
      {layout === 'grid' ? (
        <div className="grid">
          {PANELS.map((p) => <div key={p.id} id={`panel-${p.id}`} className="grid-cell">{p.render()}</div>)}
        </div>
      ) : (
        <div className="dash-single">
          <CardSwitcher.Provider value={<PanelSwitch panel={panel} setPanel={setPanel} />}>
            {/* key: a fresh card per panel, so full screen and scroll state don't leak between panels */}
            <div key={current.id} className="grid-cell">{current.render()}</div>
          </CardSwitcher.Provider>
        </div>
      )}
      <ServicesSection />
    </main>
  );
}

function PanelSwitch({ panel, setPanel }: { panel: Panel; setPanel: (p: Panel) => void }) {
  return (
    <div className="seg seg-panels" role="tablist" aria-label="Dashboard panel">
      {PANELS.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" role="tab" className="seg-btn" aria-selected={panel === id} onClick={() => setPanel(id)} title={label}>
          <Icon size={13} /><span className="seg-label">{label}</span>
        </button>
      ))}
    </div>
  );
}

function LayoutSwitch({ layout, setLayout }: { layout: Layout; setLayout: (l: Layout) => void }) {
  return (
    <div className="seg" role="group" aria-label="Dashboard layout">
      <button type="button" className="seg-btn" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')} title="Grid: all four cards">
        <LayoutGrid size={15} />
      </button>
      <button type="button" className="seg-btn" aria-pressed={layout === 'single'} onClick={() => setLayout('single')} title="Single: one big card with a switcher">
        <Square size={15} />
      </button>
    </div>
  );
}

function TopBar({ tab, setTab, layoutSwitch }: { tab: Tab; setTab: (t: Tab) => void; layoutSwitch?: ReactNode }) {
  const agents = usePoll(agentsApi.list, 10_000);
  const waiting = agents.data?.agents.filter(needsYou).length ?? 0;

  return (
    <header className="topbar">
      <div className="brand"><span className="brand-mark"><House size={17} /></span>Home HQ</div>
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} className="tab" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </nav>
      {layoutSwitch}
      <span className="spacer" />
      {waiting > 0 && (
        <span className="needs-input" role="status" title="Agent sessions waiting for your answer (permission prompt or question)">
          <b>{waiting}</b> Needs input
        </span>
      )}
      <span className="live"><span className={`dot ${agents.error ? 'dot-bad' : 'dot-ok'}`} />{agents.error ? 'OFFLINE' : 'LIVE'}</span>
      <button className="btn btn-icon btn-ghost" title="Full screen" onClick={() => toggleFullscreen()}><Maximize size={16} /></button>
      <UserMenu />
    </header>
  );
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

function UserMenu() {
  const kc = keycloak();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const isAdmin = !!useIsAdmin();
  const p = kc.tokenParsed as { name?: string; preferred_username?: string; email?: string } | undefined;
  const name = p?.name || p?.preferred_username || 'User';
  const initials = name.split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="user-menu" ref={ref}>
      <button className="avatar" title={name} onClick={() => setOpen((o) => !o)}>{initials}</button>
      {open && (
        <div className="user-pop">
          <div className="who"><div><b>{name}</b>{isAdmin && <span className="chip chip-info" style={{ marginLeft: 6 }}>Admin</span>}</div><div className="muted">{p?.email ?? p?.preferred_username}</div></div>
          <a href={kc.createAccountUrl()} target="_blank" rel="noreferrer"><KeyRound size={15} />Account and password</a>
          {isAdmin && (
            <a href={`${config().keycloakUrl}/admin/${config().realm}/console/#/${config().realm}/users`} target="_blank" rel="noreferrer"><UserPlus size={15} />Manage users (Keycloak)</a>
          )}
          {isAdmin && <RestartButton />}
          <button onClick={() => kc.logout({ redirectUri: location.origin })}><LogOut size={15} />Sign out</button>
        </div>
      )}
    </div>
  );
}
