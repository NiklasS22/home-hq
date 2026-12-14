import { useEffect, useRef, useState } from 'react';
import { House, KeyRound, LogOut, Maximize, UserPlus } from 'lucide-react';
import { api, config, keycloak } from './auth';
import { usePoll } from './usePoll';
import type { AgentsData, ReviewsData } from './types';
import { AgentsCard } from './components/AgentsCard';
import { ReviewCard } from './components/ReviewCard';
import { FileInspector } from './components/FileInspector';
import { GitTracker } from './components/GitTracker';
import { ServicesSection } from './components/ServicesSection';
import { ControlTab } from './components/ControlTab';
import { MonitoringTab } from './components/MonitoringTab';
import { DevicesTab } from './components/DevicesTab';
import { RestartButton } from './components/RestartButton';

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'devices', label: 'Devices' },
  { id: 'control', label: 'Control' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const tabFromHash = (): Tab => TABS.find((t) => `#${t.id}` === location.hash)?.id ?? 'dashboard';

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  useEffect(() => { history.replaceState(null, '', tab === 'dashboard' ? '#' : `#${tab}`); }, [tab]);

  return (
    <div className="shell">
      <TopBar tab={tab} setTab={setTab} />
      {tab === 'dashboard' && <Dashboard />}
      {tab === 'monitoring' && <MonitoringTab />}
      {tab === 'devices' && <DevicesTab />}
      {tab === 'control' && <ControlTab />}
    </div>
  );
}

function Dashboard() {
  return (
    <main>
      <div className="grid">
        <AgentsCard />
        <ReviewCard />
        <FileInspector />
        <GitTracker />
      </div>
      <ServicesSection />
    </main>
  );
}

function TopBar({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  const agents = usePoll<AgentsData>('/api/agents', 10_000);
  const reviews = usePoll<ReviewsData>('/api/reviews', 15_000);
  const active = agents.data?.agents.filter((a) => a.status === 'working').length ?? 0;
  const blocked = agents.data?.agents.filter((a) => a.status === 'blocked').length ?? 0;
  const toReview = reviews.data?.proposals.filter((p) => p.status === 'pending').length ?? 0;

  return (
    <header className="topbar">
      <div className="brand"><span className="brand-mark"><House size={17} /></span>Home HQ</div>
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} className="tab" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </nav>
      <span className="spacer" />
      <div className="stats">
        <span className="stat stat-active"><b>{active}</b> Active</span>
        <span className="stat"><b>{agents.data?.stats.completed ?? 0}</b> Completed</span>
        <span className="stat"><b>{toReview}</b> To review</span>
        <span className="stat stat-attn"><b>{blocked}</b> Attention</span>
      </div>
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
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    api<{ isAdmin?: boolean }>('/api/me').then((me) => setIsAdmin(!!me.isAdmin)).catch(() => setIsAdmin(false));
  }, []);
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
