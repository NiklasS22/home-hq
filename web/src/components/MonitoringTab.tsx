import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity, FileText, Gauge, Lock, Radio, Router, Search, ShieldAlert, Wifi,
} from 'lucide-react';
import { Card, Loading } from './Card';
import { api } from '../auth';
import { ago, usePoll } from '../usePoll';
import { routerLog, wan, type Level, type LogLine } from '../mock/monitoring';
import type {
  HealthData, HealthStatus, LogLevel, LogsData, MonitoredService, SecurityData, SecuritySeverity, ZigbeeEvent, ZigbeeMonitorData,
} from '../types';
import './Monitoring.css';

const HOUR = 3600_000;
const timeOf = (t: number) => {
  const d = new Date(t);
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], opts)
    : d.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};
const mockClock = (minAgo: number) => timeOf(Date.now() - minAgo * 60_000);

const STATUS_DOT: Record<HealthStatus, string> = { up: 'dot-ok', degraded: 'dot-warn', down: 'dot-bad' };
const SEV_CHIP: Record<SecuritySeverity, string> = { low: 'chip-info', medium: 'chip-warn', high: 'chip-bad', critical: 'chip-bad mon-crit' };

export function ToBeIntegrated({ what }: { what: string }) {
  return (
    <div className="tbi">
      <span className="chip chip-warn">To be integrated</span>
      <span className="muted">{what}</span>
    </div>
  );
}

export function MonitoringTab() {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ isAdmin?: boolean }>('/api/me').then((me) => setIsAdmin(!!me.isAdmin)).catch(() => setIsAdmin(false));
  }, []);
  const health = usePoll<HealthData>('/api/monitoring/health', 30_000);
  const zigbee = usePoll<ZigbeeMonitorData>('/api/monitoring/zigbee', 30_000);
  const security = usePoll<SecurityData>(isAdmin ? '/api/monitoring/security' : null, 60_000);

  const services = health.data?.services ?? [];
  const problems = services.filter((s) => s.status !== 'up');
  const sec24 = (security.data?.events ?? []).filter((e) => e.at != null && Date.now() - e.at < 24 * HOUR);
  const secHigh = sec24.filter((e) => e.severity === 'high' || e.severity === 'critical').length;
  const z = zigbee.data?.zigbee;

  return (
    <main className="mon">
      <div className="kpis">
        <Kpi icon={<Activity size={18} />} label="Services up"
          value={health.data ? `${services.length - problems.length}/${services.length}` : '–'}
          tone={!health.data ? 'neutral' : problems.some((p) => p.status === 'down') ? 'bad' : problems.length ? 'warn' : 'ok'}
          sub={!health.data ? (health.error ?? 'Loading…') : problems.length ? problems.map((p) => p.name).join(', ') : 'All healthy'} />
        {isAdmin ? (
          <Kpi icon={<ShieldAlert size={18} />} label="Security events (24h)"
            value={security.data?.available ? String(sec24.length) : '–'} tone={secHigh ? 'bad' : security.data?.available ? 'ok' : 'neutral'}
            sub={security.data?.available ? `${secHigh} high or critical` : security.data?.message ?? security.error ?? 'Loading…'} />
        ) : (
          <Kpi icon={<ShieldAlert size={18} />} label="Security events" value="–" tone="neutral" sub="Visible to admins" />
        )}
        <Kpi icon={<Radio size={18} />} label="Zigbee bridge"
          value={!z ? '–' : !z.configured ? 'Off' : z.connected && z.bridgeOnline ? 'Online' : z.connected ? 'Bridge offline' : 'Unreachable'}
          tone={!z || !z.configured ? 'neutral' : z.connected && z.bridgeOnline ? 'ok' : 'bad'}
          sub={!z ? 'Loading…' : !z.configured ? 'ZIGBEE2MQTT_URL not set' : z.error ?? ([z.version && `v${z.version}`, z.coordinator].filter(Boolean).join(' · ') || 'Connected')} />
        <Kpi icon={<Gauge size={18} />} label="Last check" value={health.data?.checkedAt ? ago(new Date(health.data.checkedAt)) : '–'} tone="neutral"
          sub={health.data ? `every ${health.data.intervalSec}s, history kept 24 h` : 'Waiting for the first check'} />
      </div>

      <div className="mon-grid">
        <HealthCard data={health.data} error={health.error} />
        {isAdmin ? <SecurityCard data={security.data} error={security.error} /> : <AdminOnly title="Security" icon={<ShieldAlert size={18} />} className="mon-sec" pending={isAdmin == null} />}
        {isAdmin ? <LogsCard /> : <AdminOnly title="Service logs" icon={<FileText size={18} />} className="mon-logs" pending={isAdmin == null} />}
        <ZigbeeCard data={zigbee.data} error={zigbee.error} />
      </div>

      <RouterSection />
    </main>
  );
}

function Kpi(props: { icon: ReactNode; label: string; value: string; sub: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }) {
  return (
    <div className={`kpi kpi-${props.tone}`}>
      <span className="kpi-icon">{props.icon}</span>
      <div className="kpi-body">
        <span className="kpi-label">{props.label}</span>
        <span className="kpi-value">{props.value}</span>
        <span className="kpi-sub" title={props.sub}>{props.sub}</span>
      </div>
    </div>
  );
}

function AdminOnly({ title, icon, className, pending }: { title: string; icon: ReactNode; className?: string; pending: boolean }) {
  return (
    <Card icon={icon} title={title} className={className}>
      {pending ? <Loading /> : (
        <div className="mon-empty"><Lock size={18} /><span>Only admins can see this.</span></div>
      )}
    </Card>
  );
}

function latencyClass(s: MonitoredService) {
  if (s.status === 'down') return 'bad';
  return s.ms != null && s.ms > 500 ? 'warn' : '';
}

function HealthCard({ data, error }: { data: HealthData | null; error: string | null }) {
  return (
    <Card icon={<Gauge size={18} />} title="Service health" meta={data ? `checked every ${data.intervalSec}s` : undefined} flush className="mon-health">
      {!data ? <Loading error={error} /> : data.services.length === 0 ? (
        <div className="mon-empty">First check is running…</div>
      ) : (
        <table className="mon-table">
          <thead>
            <tr><th>Service</th><th>Last 24h</th><th className="num">Uptime 24h</th><th className="num">Latency</th><th className="num">Since</th></tr>
          </thead>
          <tbody>
            {data.services.map((s) => (
              <tr key={s.id}>
                <td>
                  <div className="svc-name"><span className={`dot ${STATUS_DOT[s.status]}`} />{s.name}</div>
                  <div className={`svc-kind ${s.error ? 'bad' : 'muted'}`}>{s.error ?? (s.code ? `${s.kind} · HTTP ${s.code}` : s.kind)}</div>
                </td>
                <td>
                  <div className="hbar" aria-label="hourly checks, oldest first">
                    {s.history.map((h, i) => <span key={i} className={`hb hb-${h}`} title={`${24 - i}h ago: ${h === 'none' ? 'no checks' : h}`} />)}
                  </div>
                </td>
                <td className="num mono">{s.uptime24h == null ? '–' : `${s.uptime24h.toFixed(2)} %`}</td>
                <td className={`num mono ${latencyClass(s)}`}>{s.ms == null ? '–' : `${s.ms} ms`}</td>
                <td className="num muted" title={s.since ? `${s.status} since ${new Date(s.since).toLocaleString()}` : undefined}>
                  {s.since ? ago(new Date(s.since)) : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function SecurityCard({ data, error }: { data: SecurityData | null; error: string | null }) {
  const [filter, setFilter] = useState<'all' | 'important'>('all');
  const list = (data?.events ?? []).filter((e) => filter === 'all' || e.severity === 'high' || e.severity === 'critical');
  return (
    <Card icon={<ShieldAlert size={18} />} title="Security" meta="Keycloak events" flush className="mon-sec"
      actions={
        <div className="seg">
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
          <button aria-pressed={filter === 'important'} onClick={() => setFilter('important')}>High+</button>
        </div>
      }>
      {!data ? <Loading error={error} /> : !data.available ? <div className="mon-empty">{data.message}</div> : list.length === 0 ? (
        <div className="mon-empty">No {filter === 'important' ? 'high or critical ' : ''}events in keycloak.log since Keycloak started.</div>
      ) : (
        <ul className="sec-list">
          {list.map((e, i) => (
            <li key={i} className={`sec sec-${e.severity}`}>
              <div className="sec-top">
                <span className={`chip ${SEV_CHIP[e.severity]}`}>{e.severity}</span>
                <b>{e.title}</b>
                <span className="spacer" />
                {e.at != null && <span className="muted" title={new Date(e.at).toLocaleString()}>{ago(new Date(e.at))}</span>}
              </div>
              {e.detail && <div className="sec-detail">{e.detail}</div>}
              <div className="muted sec-src">{e.source}{e.ip && <> · <span className="mono">{e.ip}</span></>}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function LogsCard() {
  const [source, setSource] = useState('all');
  const [minLevel, setMinLevel] = useState<LogLevel>('info');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 400);
  const params = new URLSearchParams({ level: minLevel, limit: '300', ...(source !== 'all' ? { sources: source } : {}), ...(dq ? { q: dq } : {}) });
  const { data, error } = usePoll<LogsData>(`/api/monitoring/logs?${params}`, 15_000);
  const sources = (data?.sources ?? []).filter((s) => s.available);
  const lines = useMemo(() => [...(data?.lines ?? [])].reverse(), [data]);
  return (
    <Card icon={<FileText size={18} />} title="Service logs" flush className="mon-logs"
      meta={data && data.matched > lines.length ? `newest ${lines.length} of ${data.matched}` : undefined}
      actions={
        <div className="log-tools">
          <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
            <option value="all">All sources</option>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <select value={minLevel} onChange={(e) => setMinLevel(e.target.value as LogLevel)} aria-label="Minimum level">
            {LEVELS.map((l) => <option key={l} value={l}>{l}+</option>)}
          </select>
          <label className="mon-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" maxLength={200} /></label>
        </div>
      }>
      <div className="log">
        {!data && <Loading error={error} />}
        {data && !data.available && <div className="mon-empty">{data.message}</div>}
        {data && data.available && lines.length === 0 && <div className="mon-empty">No matching lines.</div>}
        {lines.map((l, i) => (
          <div key={i} className={`log-line lv-${l.level}`}>
            <span className="log-time">{l.t != null ? timeOf(l.t) : '–'}</span>
            <span className="log-lv">{l.level.toUpperCase()}</span>
            <span className="log-src">{l.source}</span>
            <span className="log-msg">{l.msg}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

const ZIGBEE_TITLES: Record<string, string> = {
  device_joined: 'Device joined', device_leave: 'Device left', device_announce: 'Device announced', device_interview: 'Interview',
  connected: 'Connected to Zigbee2MQTT', disconnected: 'Connection to Zigbee2MQTT lost', bridge_online: 'Bridge online', bridge_offline: 'Bridge offline',
};
const ZIGBEE_BAD = new Set(['disconnected', 'bridge_offline', 'device_leave']);

function zigbeeTitle(e: ZigbeeEvent) {
  const base = ZIGBEE_TITLES[e.type] ?? e.type;
  return e.type === 'device_interview' && e.data.status ? `${base} ${e.data.status}` : base;
}

function ZigbeeCard({ data, error }: { data: ZigbeeMonitorData | null; error: string | null }) {
  return (
    <Card icon={<Radio size={18} />} title="Zigbee2MQTT" meta={data?.zigbee.configured ? 'bridge events' : undefined} flush className="mon-zigbee">
      {!data ? <Loading error={error} /> : !data.zigbee.configured ? (
        <div className="mon-empty">Zigbee2MQTT is not connected. Set ZIGBEE2MQTT_URL in .env to see bridge events here.</div>
      ) : data.events.length === 0 ? (
        <div className="mon-empty">No bridge events since the API started.</div>
      ) : (
        <ul className="sec-list">
          {data.events.map((e, i) => {
            const bad = ZIGBEE_BAD.has(e.type) || e.data.status === 'failed';
            const def = e.data.definition;
            return (
              <li key={i} className={`sec ${bad ? 'sec-medium' : ''}`}>
                <div className="sec-top">
                  <b>{zigbeeTitle(e)}</b>
                  <span className="spacer" />
                  <span className="muted" title={new Date(e.at).toLocaleString()}>{ago(new Date(e.at))}</span>
                </div>
                {(e.data.friendly_name || def) && (
                  <div className="sec-detail">{[e.data.friendly_name, def && `${def.vendor} ${def.model}`].filter(Boolean).join(' · ')}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function RouterSection() {
  return (
    <section className="mon-section">
      <h2 className="mon-section-title"><Router size={18} />Router <span className="chip chip-warn">coming soon</span></h2>
      <ToBeIntegrated what="Router stats and syslog are not connected yet. Everything in this section is mock data." />
      <div className="kpis kpis-2">
        <Kpi icon={<Wifi size={18} />} label="Internet" value={wan.status === 'online' ? 'Online' : 'Offline'} tone="neutral"
          sub={`${wan.down} ↓ / ${wan.up} ↑ Mbit/s · ${wan.latencyMs} ms`} />
        <Kpi icon={<Router size={18} />} label="Network clients" value={String(wan.clients)} tone="neutral" sub={`WAN up ${wan.uptimeH} h`} />
      </div>
      <MockLogCard title="Router logs" icon={<Router size={18} />} lines={routerLog} className="mon-router" />
    </section>
  );
}

const MOCK_LEVELS: Level[] = ['debug', 'info', 'warn', 'error'];

function MockLogCard({ title, icon, lines, className }: { title: string; icon: ReactNode; lines: LogLine[]; className?: string }) {
  const sources = useMemo(() => ['all', ...Array.from(new Set(lines.map((l) => l.source))).sort()], [lines]);
  const [source, setSource] = useState('all');
  const [minLevel, setMinLevel] = useState<Level>('info');
  const [q, setQ] = useState('');
  const shown = lines.filter((l) =>
    (source === 'all' || l.source === source) &&
    MOCK_LEVELS.indexOf(l.level) >= MOCK_LEVELS.indexOf(minLevel) &&
    (!q || `${l.source} ${l.msg}`.toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <Card icon={icon} title={title} mock flush className={className}
      actions={
        <div className="log-tools">
          <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
            {sources.map((s) => <option key={s} value={s}>{s === 'all' ? 'All sources' : s}</option>)}
          </select>
          <select value={minLevel} onChange={(e) => setMinLevel(e.target.value as Level)} aria-label="Minimum level">
            {MOCK_LEVELS.map((l) => <option key={l} value={l}>{l}+</option>)}
          </select>
          <label className="mon-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" /></label>
        </div>
      }>
      <div className="log">
        {shown.length === 0 && <div className="mon-empty">No matching lines.</div>}
        {shown.map((l, i) => (
          <div key={i} className={`log-line lv-${l.level}`}>
            <span className="log-time">{mockClock(l.minAgo)}</span>
            <span className="log-lv">{l.level.toUpperCase()}</span>
            <span className="log-src">{l.source}</span>
            <span className="log-msg">{l.msg}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
