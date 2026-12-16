import { useRef, useState } from 'react';
import { Activity, ArrowDownUp, Clock, Network, Router, ScrollText, Search, Users, Wifi } from 'lucide-react';
import { Card, Loading } from '../../ui/Card';
import { Kpi } from './MonitoringTab';
import { SEV_CHIP, timeOf, useDebounced } from './monitoringShared';
import { ago, usePoll } from '../../lib/usePoll';
import { monitoringApi } from './api';
import { NotConfigured } from '../setup/NotConfigured';
import { SetupButton } from '../setup/SetupLink';
import { useNotConfigured, useSourceIntegration } from '../setup/useSource';
import type { LogLevel, RouterData, RouterInterface, RouterSnmpStatus, TrafficSample } from './types';

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];
const STATUS_DOT: Record<string, string> = { up: 'dot-ok', down: 'dot-bad', lowerLayerDown: 'dot-bad', dormant: 'dot-warn', testing: 'dot-warn' };

function fmtRate(bps: number | null | undefined) {
  if (bps == null) return '–';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gbit/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mbit/s`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(0)} kbit/s`;
  return `${Math.round(bps)} bit/s`;
}

function fmtBytes(n: number | null) {
  if (n == null) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = n;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function fmtDuration(sec: number) {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function RouterSection({ isAdmin }: { isAdmin: boolean | null }) {
  const { data, error } = usePoll(monitoringApi.router, 30_000);
  const snmp = data?.snmp;
  const syslog = data?.syslog;
  const ifaces = snmp?.interfaces ?? [];
  const wan = ifaces.find((i) => i.name === snmp?.wan);
  const snmpOk = !!snmp?.configured && !snmp.error && !!snmp.at;
  const nothing = useNotConfigured('router', !!data && !snmp?.configured && !syslog?.configured);
  const inApp = !!useSourceIntegration('router');

  return (
    <section className="mon-section">
      <h2 className="mon-section-title"><Router size={18} />Router{data && <span className="muted rt-ip mono">{data.routerIp}</span>}</h2>
      {!data ? <Loading error={error} /> : nothing ? (
        <div className="card">
          <NotConfigured source="router" feature="This section">
            {!inApp && (
              <details className="rt-manual">
                <summary>Or set it up by hand on the Home HQ PC</summary>
                <SetupHint what="both" />
              </details>
            )}
          </NotConfigured>
        </div>
      ) : (
        <>
          <div className="kpis">
            <Kpi icon={<Wifi size={18} />} label="Internet"
              value={!snmp?.configured ? '–' : !snmpOk ? 'Unknown' : wan?.status === 'up' ? 'Online' : wan ? 'Offline' : 'Unknown'}
              tone={!snmpOk ? (snmp?.configured ? 'warn' : 'neutral') : wan?.status === 'up' ? 'ok' : 'bad'}
              sub={!snmp?.configured ? 'SNMP not set up' : snmp.error ? snmp.error
                : !wan ? 'WAN interface not found (set ROUTER_WAN_IF)'
                : `${wan.name}${wan.changedAt ? ` · ${wan.status} for ${fmtDuration(((snmp.at ?? wan.changedAt) - wan.changedAt) / 1000)}` : ''}`} />
            <Kpi icon={<ArrowDownUp size={18} />} label="Throughput (WAN)"
              value={snmpOk && wan?.inBps != null ? `↓ ${fmtRate(wan.inBps)}` : '–'} tone="neutral"
              sub={snmpOk && wan?.outBps != null ? `↑ ${fmtRate(wan.outBps)} upload` : snmpOk ? 'Needs two polls' : 'SNMP not available'} />
            <Kpi icon={<Clock size={18} />} label="Router uptime"
              value={snmpOk && snmp.uptimeSec != null ? fmtDuration(snmp.uptimeSec) : '–'} tone="neutral"
              sub={snmpOk ? (snmp.sysDescr || snmp.sysName || 'SNMP') : 'SNMP not available'} />
            <Kpi icon={<Users size={18} />} label="Network clients" value="–" tone="neutral" sub="Not available without router login" />
          </div>
          <div className="rt-grid">
            <TrafficCard snmp={snmp!} />
            <InterfacesCard snmp={snmp!} />
            <RouterLogCard data={data} isAdmin={isAdmin} />
          </div>
        </>
      )}
    </section>
  );
}

function SetupHint({ what }: { what: 'both' | 'snmp' | 'syslog' }) {
  const inApp = !!useSourceIntegration('router');
  if (inApp && what !== 'both') {
    return (
      <div className="rt-setup">
        <b>{what === 'snmp' ? 'Traffic data (SNMP) is not set up.' : 'The router log (syslog) is not set up.'}</b>
        <span className="muted">Turn it on in the router settings of Home HQ; the guide there shows each step.</span>
        <SetupButton source="router" variant="accent" />
      </div>
    );
  }
  return (
    <div className="rt-setup">
      <b>{what === 'both' ? 'Router monitoring is not set up.' : what === 'snmp' ? 'SNMP is not set up.' : 'Router syslog is not set up.'}</b>
      <ol>
        <li>On the Home HQ PC run <code>powershell -ExecutionPolicy Bypass -File .\scripts\setup-router.ps1</code>. It writes the settings to <code>.env</code>, adds a firewall rule and prints the router steps.</li>
        {what !== 'syslog' && <li>Router UI → Erweitert → Systemtools → SNMP-Einstellungen: turn on the SNMP agent, paste the read-only community, keep SNMP for WAN off.</li>}
        {what !== 'snmp' && <li>Router UI → Erweitert → Systemtools → Systemprotokoll → Protokolleinstellungen: send the log to this PC's IP on the port the script shows.</li>}
        <li>Restart Home HQ (<code>.\stop.ps1</code>, then <code>.\start.ps1</code>).</li>
      </ol>
      <span className="muted">No router login is used or stored. Details are in the README under "Router monitoring".</span>
    </div>
  );
}

function TrafficCard({ snmp }: { snmp: RouterSnmpStatus }) {
  const [which, setWhich] = useState<'wan' | 'lan'>('wan');
  const name = which === 'wan' ? snmp.wan : snmp.lan;
  return (
    <Card icon={<Activity size={18} />} title="Traffic, last 24 h" className="rt-traffic"
      meta={snmp.configured && name ? name : undefined}
      actions={snmp.configured && (
        <div className="seg">
          <button aria-pressed={which === 'wan'} onClick={() => setWhich('wan')}>WAN</button>
          <button aria-pressed={which === 'lan'} onClick={() => setWhich('lan')}>LAN</button>
        </div>
      )}>
      {!snmp.configured ? <SetupHint what="snmp" />
        : snmp.history[which].length < 2
          ? <div className="mon-empty">{snmp.error ?? `Collecting data, a point every ${snmp.intervalSec}s…`}</div>
          : <TrafficChart samples={snmp.history[which]} intervalSec={snmp.intervalSec} />}
    </Card>
  );
}

const W = 600; const H = 150;

/** Download and upload lines over 24 h, with a crosshair tooltip. Gaps longer than 3 poll intervals break the lines. */
function TrafficChart({ samples, intervalSec }: { samples: TrafficSample[]; intervalSec: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const now = samples[samples.length - 1][0];
  const t0 = now - 24 * 3600_000;
  const max = Math.max(1, ...samples.map((s) => Math.max(s[1], s[2])));
  const x = (t: number) => ((t - t0) / (now - t0)) * W;
  const y = (v: number) => H - (v / max) * (H - 6);
  const paths = [1, 2].map((k) => {
    let d = ''; let prevT = 0;
    for (const s of samples) {
      if (s[0] < t0) continue;
      d += `${!d || s[0] - prevT > intervalSec * 3000 ? 'M' : 'L'}${x(s[0]).toFixed(1)},${y(s[k]).toFixed(1)}`;
      prevT = s[0];
    }
    return d;
  });
  const last = samples[samples.length - 1];
  const h = hover != null ? samples[hover] : null;

  const onMove = (e: React.MouseEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const t = t0 + ((e.clientX - r.left) / r.width) * (now - t0);
    let best = 0;
    for (let i = 1; i < samples.length; i++) if (Math.abs(samples[i][0] - t) < Math.abs(samples[best][0] - t)) best = i;
    setHover(best);
  };

  return (
    <div className="rt-chart">
      <div className="rt-legend">
        <span><i className="rt-sw rt-down" />Download <b className="mono">{fmtRate(last[1])}</b></span>
        <span><i className="rt-sw rt-up" />Upload <b className="mono">{fmtRate(last[2])}</b></span>
        <span className="spacer" />
        <span className="muted mono">peak {fmtRate(max)}</span>
      </div>
      <div className="rt-plot">
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onMouseMove={onMove} onMouseLeave={() => setHover(null)}
          role="img" aria-label={`WAN traffic over 24 hours, peak ${fmtRate(max)}`}>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} x1={0} x2={W} y1={y(max * f)} y2={y(max * f)} className="rt-grid-line" />)}
          <line x1={0} x2={W} y1={H} y2={H} className="rt-axis" />
          <path d={paths[0]} className="rt-line rt-down" />
          <path d={paths[1]} className="rt-line rt-up" />
          {h && <line x1={x(h[0])} x2={x(h[0])} y1={0} y2={H} className="rt-cross" />}
        </svg>
        {h && (
          <div className="rt-tip" style={{ left: `${Math.min(80, Math.max(0, (x(h[0]) / W) * 100))}%` }}>
            <div className="muted">{timeOf(h[0])}</div>
            <div><i className="rt-sw rt-down" />↓ {fmtRate(h[1])}</div>
            <div><i className="rt-sw rt-up" />↑ {fmtRate(h[2])}</div>
          </div>
        )}
      </div>
      <div className="rt-xaxis muted"><span>24 h ago</span><span>12 h ago</span><span>now</span></div>
    </div>
  );
}

function InterfacesCard({ snmp }: { snmp: RouterSnmpStatus }) {
  const ifaces = (snmp.interfaces ?? []).filter((i) => i.name !== 'lo');
  return (
    <Card icon={<Network size={18} />} title="Interfaces" flush className="rt-ifaces"
      meta={snmp.lastOkAt ? `polled ${ago(new Date(snmp.lastOkAt))}` : undefined}>
      {!snmp.configured ? <SetupHint what="snmp" /> : snmp.error && !ifaces.length ? <div className="mon-empty">{snmp.error}</div>
        : !ifaces.length ? <Loading /> : (
          <table className="mon-table">
            <thead><tr><th>Interface</th><th className="num">↓ In</th><th className="num">↑ Out</th><th className="num">Total in / out</th></tr></thead>
            <tbody>
              {ifaces.map((i) => <IfaceRow key={i.index} i={i} role={i.name === snmp.wan ? 'WAN' : i.name === snmp.lan ? 'LAN' : null} />)}
            </tbody>
          </table>
        )}
    </Card>
  );
}

function IfaceRow({ i, role }: { i: RouterInterface; role: string | null }) {
  return (
    <tr>
      <td>
        <div className="svc-name"><span className={`dot ${STATUS_DOT[i.status] ?? ''}`} />{i.name}{role && <span className="chip chip-info rt-role">{role}</span>}</div>
        <div className="svc-kind muted">
          {[i.status, i.descr && i.descr !== i.name ? i.descr : null, i.speedBps ? fmtRate(i.speedBps).replace('/s', '') : null, `${i.counters}-bit`]
            .filter(Boolean).join(' · ')}
        </div>
      </td>
      <td className="num mono">{fmtRate(i.inBps)}</td>
      <td className="num mono">{fmtRate(i.outBps)}</td>
      <td className="num mono muted">{fmtBytes(i.inBytes)} / {fmtBytes(i.outBytes)}</td>
    </tr>
  );
}

function RouterLogCard({ data, isAdmin }: { data: RouterData; isAdmin: boolean | null }) {
  const s = data.syslog;
  const meta = s.configured
    ? s.error ?? (s.lastPacketAt ? `last line ${ago(new Date(s.lastPacketAt))}` : `waiting on ${s.address}:${s.port}`)
    : undefined;
  return (
    <Card icon={<ScrollText size={18} />} title="Router log" flush className="rt-log" meta={meta}>
      {!s.configured ? <SetupHint what="syslog" />
        : isAdmin == null ? <Loading />
        : !isAdmin ? <div className="mon-empty">Only admins can see the router log.</div>
        : <RouterLog />}
    </Card>
  );
}

function RouterLog() {
  const [filter, setFilter] = useState<'all' | 'security'>('all');
  const [minLevel, setMinLevel] = useState<LogLevel>('info');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 400);
  const params = new URLSearchParams({ level: minLevel, limit: '300', ...(filter === 'security' ? { security: '1' } : {}), ...(dq ? { q: dq } : {}) });
  const { data, error } = usePoll(monitoringApi.routerLog(params), 15_000);
  return (
    <>
      <div className="rt-log-tools log-tools">
        <div className="seg">
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
          <button aria-pressed={filter === 'security'} onClick={() => setFilter('security')}>Security</button>
        </div>
        <select value={minLevel} onChange={(e) => setMinLevel(e.target.value as LogLevel)} aria-label="Minimum level">
          {LEVELS.map((l) => <option key={l} value={l}>{l}+</option>)}
        </select>
        <label className="mon-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" maxLength={200} /></label>
        <span className="spacer" />
        {data && data.matched > data.lines.length && <span className="muted">newest {data.lines.length} of {data.matched}</span>}
      </div>
      <div className="log rt-log-body">
        {!data && <Loading error={error} />}
        {data && data.lines.length === 0 && (
          <div className="mon-empty">
            {data.syslog.received === 0 && !data.syslog.lastPacketAt
              ? `Nothing received yet. Point the router's log server at ${data.syslog.address}:${data.syslog.port}.`
              : 'No matching lines.'}
          </div>
        )}
        {data?.lines.map((l, i) => (
          <div key={i} className={`log-line lv-${l.level}`}>
            <span className="log-time" title={l.ts ? `router clock: ${new Date(l.ts).toLocaleString()}` : undefined}>{timeOf(l.t)}</span>
            <span className="log-lv">{l.level.toUpperCase()}</span>
            <span className="log-src">{l.app ?? 'router'}</span>
            <span className="log-msg">
              {l.sec && <span className={`chip ${SEV_CHIP[l.sec.severity]} rt-sec`} title={l.sec.severity}>{l.sec.title}</span>}
              {l.msg}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
