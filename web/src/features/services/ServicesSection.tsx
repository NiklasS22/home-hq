import { useMemo, useState, type ComponentType } from 'react';
import {
  Activity, Box, Camera, ChartLine, ExternalLink, Film, Globe, House, KeyRound, MessagesSquare,
  Network, Radio, RefreshCw, Router, Search, Server, Settings, Shield, UserRound, Workflow,
  type LucideProps,
} from 'lucide-react';
import { config } from '../../lib/auth';
import { servicesApi } from './api';
import { usePoll } from '../../lib/usePoll';
import type { Service } from './types';
import './ServicesSection.css';

type Icon = ComponentType<LucideProps>;

const ICONS: Record<string, Icon> = {
  home: House, workflow: Workflow, radio: Radio, messages: MessagesSquare, film: Film, camera: Camera,
  router: Router, shield: Shield, key: KeyRound, box: Box, chart: ChartLine, server: Server,
};

function hostPort(url: string): string {
  try {
    return new URL(url, window.location.origin).host;
  } catch {
    return url;
  }
}

function healthInfo(h: Service['health']): { cls: string; title: string } {
  if (!h) return { cls: '', title: 'not checked' };
  if (h.status === 'up') return { cls: 'dot-ok', title: `reachable, HTTP ${h.code ?? '?'}, ${h.ms} ms` };
  return { cls: 'dot-bad', title: 'unreachable from the server' };
}

function Tile({ item, icon: IconCmp, showHealth = true }: { item: Service; icon?: Icon; showHealth?: boolean }) {
  const Ico = IconCmp ?? ICONS[item.icon ?? ''] ?? Globe;
  const health = healthInfo(item.health);
  return (
    <a className="sv-tile" href={item.url} target="_blank" rel="noreferrer">
      <span className="sv-icon"><Ico size={18} /></span>
      <span className="sv-body">
        <span className="sv-name">
          {item.name}
          {showHealth && <span className={`dot ${health.cls}`} title={health.title} aria-label={health.title} />}
        </span>
        {item.description && <span className="sv-desc">{item.description}</span>}
        <span className="sv-host mono muted">{hostPort(item.url)}</span>
      </span>
      <ExternalLink className="sv-ext" size={14} aria-hidden />
    </a>
  );
}

export function ServicesSection() {
  const { data, error, reload } = usePoll(servicesApi.list, 60_000);
  const [query, setQuery] = useState('');

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = data?.groups ?? [];
    if (!q) return all;
    return all
      .map((g) => ({
        ...g,
        items: g.items.filter((s) =>
          [s.name, s.description ?? '', s.url].some((v) => v.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [data, query]);

  const cfg = config();
  const configLinks: { item: Service; icon: Icon }[] = [
    {
      item: { name: 'Keycloak account', url: `${cfg.keycloakUrl}/realms/${cfg.realm}/account`, description: 'Your profile, password and sessions' },
      icon: UserRound,
    },
    {
      item: { name: 'Keycloak admin', url: `${cfg.keycloakUrl}/admin/master/console/#/${cfg.realm}`, description: `Users and roles in realm ${cfg.realm}` },
      icon: Settings,
    },
    {
      item: { name: 'Dashboard API health', url: '/api/health', description: 'Raw health check of the dashboard API' },
      icon: Activity,
    },
  ];

  return (
    <section className="sv-section" aria-labelledby="sv-title">
      <h2 className="section-title" id="sv-title">
        <Network size={18} aria-hidden />
        Local services
        <span className="spacer" />
        {data?._note && <span className="chip chip-warn" title={data._note}>Placeholders</span>}
        <label className="sv-search">
          <Search size={14} aria-hidden />
          <input
            type="search"
            placeholder="Search services"
            aria-label="Search services"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button className="btn btn-icon" onClick={reload} title="Refresh services" aria-label="Refresh services">
          <RefreshCw size={14} />
        </button>
      </h2>

      {error && <p className="chip chip-bad">Could not load services: {error}</p>}
      {!data && !error && <p className="muted">Loading services…</p>}
      {data && groups.length === 0 && <p className="muted">No services match “{query}”.</p>}

      {groups.map((g) => (
        <div className="sv-group" key={g.name}>
          <h3 className="sv-group-title">{g.name}</h3>
          <div className="sv-grid">
            {g.items.map((s) => <Tile key={s.name + s.url} item={s} />)}
          </div>
        </div>
      ))}

      <p className="sv-footer muted">Edit config/services.json in the file inspector to change these links.</p>

      <div className="sv-group">
        <h3 className="sv-group-title">Configuration</h3>
        <div className="sv-grid">
          {configLinks.map(({ item, icon }) => <Tile key={item.name} item={item} icon={icon} showHealth={false} />)}
        </div>
      </div>
    </section>
  );
}
