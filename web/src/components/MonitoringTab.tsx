import { useMemo, useState, type ReactNode } from 'react';
import {
  Activity, FileText, Gauge, Router, Search, ShieldAlert, Wifi,
} from 'lucide-react';
import { Card } from './Card';
import {
  routerLog, securityEvents, serviceLog, services, wan,
  type Level, type LogLine, type ServiceHealth, type Severity,
} from '../mock/monitoring';
import './Monitoring.css';

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000);
const clock = (minAgo: number) => at(minAgo).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const rel = (minAgo: number) => (minAgo < 1 ? 'just now' : minAgo < 60 ? `${minAgo}m ago` : `${Math.round(minAgo / 60)}h ago`);

const STATUS_DOT: Record<ServiceHealth['status'], string> = { up: 'dot-ok', degraded: 'dot-warn', down: 'dot-bad' };
const SEV_CHIP: Record<Severity, string> = { low: 'chip-info', medium: 'chip-warn', high: 'chip-bad', critical: 'chip-bad mon-crit' };

export function ToBeIntegrated({ what }: { what: string }) {
  return (
    <div className="tbi">
      <span className="chip chip-warn">To be integrated</span>
      <span className="muted">{what}</span>
    </div>
  );
}

export function MonitoringTab() {
  const upCount = services.filter((s) => s.status === 'up').length;
  const problems = services.filter((s) => s.status !== 'up');
  const secHigh = securityEvents.filter((e) => e.severity === 'high' || e.severity === 'critical').length;

  return (
    <main className="mon">
      <ToBeIntegrated what="Everything on this page is mock data. Real health checks, service logs, router syslog and Keycloak events get wired up later." />

      <div className="kpis">
        <Kpi icon={<Activity size={18} />} label="Services up" value={`${upCount}/${services.length}`} tone={problems.length ? 'warn' : 'ok'}
          sub={problems.length ? problems.map((p) => p.name).join(', ') : 'All healthy'} />
        <Kpi icon={<ShieldAlert size={18} />} label="Security events (24h)" value={String(securityEvents.length)} tone={secHigh ? 'bad' : 'ok'}
          sub={`${secHigh} high or critical`} />
        <Kpi icon={<Wifi size={18} />} label="Internet" value={wan.status === 'online' ? 'Online' : 'Offline'} tone="ok"
          sub={`${wan.down} ↓ / ${wan.up} ↑ Mbit/s · ${wan.latencyMs} ms`} />
        <Kpi icon={<Router size={18} />} label="Network clients" value={String(wan.clients)} tone="neutral"
          sub={`WAN up ${wan.uptimeH} h`} />
      </div>

      <div className="mon-grid">
        <HealthCard />
        <SecurityCard />
        <LogCard title="Service logs" icon={<FileText size={18} />} lines={serviceLog} className="mon-logs" />
        <LogCard title="Router logs" icon={<Router size={18} />} lines={routerLog} className="mon-router" />
      </div>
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

function HealthCard() {
  return (
    <Card icon={<Gauge size={18} />} title="Service health" mock meta="checked every 60s" flush className="mon-health">
      <table className="mon-table">
        <thead>
          <tr><th>Service</th><th>Last 24h</th><th className="num">Uptime 7d</th><th className="num">Latency</th><th className="num">Checked</th></tr>
        </thead>
        <tbody>
          {services.map((s) => (
            <tr key={s.name} title={s.note}>
              <td>
                <div className="svc-name"><span className={`dot ${STATUS_DOT[s.status]}`} />{s.name}</div>
                <div className="muted svc-kind">{s.note ?? s.kind}</div>
              </td>
              <td>
                <div className="hbar" aria-label="hourly checks, oldest first">
                  {s.history.map((h, i) => <span key={i} className={`hb hb-${h}`} title={`${24 - i}h ago: ${h}`} />)}
                </div>
              </td>
              <td className="num mono">{s.uptime.toFixed(2)} %</td>
              <td className={`num mono ${s.latencyMs == null ? 'bad' : s.latencyMs > 500 ? 'warn' : ''}`}>{s.latencyMs == null ? '–' : `${s.latencyMs} ms`}</td>
              <td className="num muted">{rel(s.checkedMinAgo)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function SecurityCard() {
  const [filter, setFilter] = useState<'all' | 'important'>('all');
  const list = securityEvents.filter((e) => filter === 'all' || e.severity === 'high' || e.severity === 'critical');
  return (
    <Card icon={<ShieldAlert size={18} />} title="Security" mock flush className="mon-sec"
      actions={
        <div className="seg">
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
          <button aria-pressed={filter === 'important'} onClick={() => setFilter('important')}>High+</button>
        </div>
      }>
      <ul className="sec-list">
        {list.map((e, i) => (
          <li key={i} className={`sec sec-${e.severity}`}>
            <div className="sec-top">
              <span className={`chip ${SEV_CHIP[e.severity]}`}>{e.severity}</span>
              <b>{e.title}</b>
              <span className="spacer" />
              <span className="muted" title={at(e.minAgo).toLocaleString()}>{rel(e.minAgo)}</span>
            </div>
            <div className="sec-detail">{e.detail}</div>
            <div className="muted sec-src">{e.source}{e.ip && <> · <span className="mono">{e.ip}</span></>}</div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const LEVELS: Level[] = ['debug', 'info', 'warn', 'error'];

function LogCard({ title, icon, lines, className }: { title: string; icon: ReactNode; lines: LogLine[]; className?: string }) {
  const sources = useMemo(() => ['all', ...Array.from(new Set(lines.map((l) => l.source))).sort()], [lines]);
  const [source, setSource] = useState('all');
  const [minLevel, setMinLevel] = useState<Level>('info');
  const [q, setQ] = useState('');
  const shown = lines.filter((l) =>
    (source === 'all' || l.source === source) &&
    LEVELS.indexOf(l.level) >= LEVELS.indexOf(minLevel) &&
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
            {LEVELS.map((l) => <option key={l} value={l}>{l}+</option>)}
          </select>
          <label className="mon-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" /></label>
        </div>
      }>
      <div className="log">
        {shown.length === 0 && <div className="muted" style={{ padding: 14 }}>No matching lines.</div>}
        {shown.map((l, i) => (
          <div key={i} className={`log-line lv-${l.level}`}>
            <span className="log-time">{clock(l.minAgo)}</span>
            <span className="log-lv">{l.level.toUpperCase()}</span>
            <span className="log-src">{l.source}</span>
            <span className="log-msg">{l.msg}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
