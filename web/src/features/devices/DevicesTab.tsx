import { useMemo, useState, type ComponentType } from 'react';
import {
  Battery, BatteryLow, Camera, CircleHelp, Cpu, Lightbulb, Lock, Plug, Radio, Router, Search,
  Speaker, Thermometer, Tv, Wifi, type LucideProps,
} from 'lucide-react';
import { devices as seedDevices, type Device, type DeviceKind } from './mock';
import { devicesApi } from './api';
import { useIsAdmin } from '../account/useIsAdmin';
import { usePoll } from '../../lib/usePoll';
import type { DevicesData } from './types';
import { RegisterDeviceButton } from './RegisterDevice';
import { Button, Callout } from '../../ui';
import { NotConfigured } from '../setup/NotConfigured';
import { useNotConfigured } from '../setup/useSource';
import { SetupButton } from '../setup/SetupLink';
import './Devices.css';

const ICON: Record<DeviceKind, ComponentType<LucideProps>> = {
  light: Lightbulb, sensor: Radio, plug: Plug, thermostat: Thermometer, camera: Camera, lock: Lock,
  speaker: Speaker, tv: Tv, hub: Cpu, network: Router, unknown: CircleHelp,
};
const STATUS: Record<Device['status'], { dot: string; label: string }> = {
  online: { dot: 'dot-ok', label: 'Online' },
  warning: { dot: 'dot-warn', label: 'Attention' },
  offline: { dot: 'dot-bad', label: 'Offline' },
};
const rel = (m: number) => (m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`);

export function DevicesTab() {
  const [q, setQ] = useState('');
  const [room, setRoom] = useState('all');
  const [status, setStatus] = useState<'all' | Device['status']>('all');
  const [groupBy, setGroupBy] = useState<'room' | 'kind' | 'integration'>('room');
  const live = usePoll(devicesApi.list, 5000);
  const zigbee = live.data?.zigbee;
  const missing = useNotConfigured('zigbee', !!zigbee && !zigbee.configured);
  const isLive = !!zigbee?.configured && !missing;
  const [examples, setExamples] = useState(false);
  const devices = useMemo(() => (isLive ? live.data?.devices ?? [] : seedDevices), [isLive, live.data]);
  const isAdmin = !!useIsAdmin();
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const onRegistered = (id: string) => { setNewIds((s) => new Set(s).add(id)); live.reload(); };

  const rooms = useMemo(() => ['all', ...Array.from(new Set(devices.map((d) => d.room))).sort()], [devices]);
  const counts = {
    total: devices.length,
    online: devices.filter((d) => d.status === 'online').length,
    warning: devices.filter((d) => d.status === 'warning').length,
    offline: devices.filter((d) => d.status === 'offline').length,
    lowBattery: devices.filter((d) => (d.battery ?? 100) < 20).length,
  };

  const shown = devices.filter((d) =>
    (room === 'all' || d.room === room) &&
    (status === 'all' || d.status === status) &&
    (!q || `${d.name} ${d.room} ${d.kind} ${d.integration} ${d.ip ?? ''}`.toLowerCase().includes(q.toLowerCase())),
  );
  const groups = useMemo(() => {
    const m = new Map<string, Device[]>();
    for (const d of shown) {
      const k = groupBy === 'kind' ? d.kind : d[groupBy];
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown, groupBy]);

  if (zigbee && missing && !examples) {
    return (
      <main className="dev">
        <div className="card dev-empty">
          <NotConfigured source="zigbee" feature="Devices">
            <Button variant="ghost" onClick={() => setExamples(true)}>Show example devices</Button>
          </NotConfigured>
        </div>
      </main>
    );
  }

  return (
    <main className="dev">
      {missing ? (
        <Callout tone="warn" title="Example devices" actions={<><SetupButton source="zigbee" label="Set up Zigbee" /><Button variant="ghost" onClick={() => setExamples(false)}>Hide examples</Button></>}>
          These are not your devices. Connect Zigbee2MQTT to see your own.
        </Callout>
      ) : <SourceBanner zigbee={zigbee} />}

      <div className="dev-summary">
        <button className={`dev-count ${status === 'all' ? 'on' : ''}`} onClick={() => setStatus('all')}><b>{counts.total}</b> Devices</button>
        <button className={`dev-count ok ${status === 'online' ? 'on' : ''}`} onClick={() => setStatus('online')}><b>{counts.online}</b> Online</button>
        <button className={`dev-count warn ${status === 'warning' ? 'on' : ''}`} onClick={() => setStatus('warning')}><b>{counts.warning}</b> Attention</button>
        <button className={`dev-count bad ${status === 'offline' ? 'on' : ''}`} onClick={() => setStatus('offline')}><b>{counts.offline}</b> Offline</button>
        <span className="dev-count static"><BatteryLow size={16} /><b>{counts.lowBattery}</b> Low battery</span>
        <span className="spacer" />
        <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Room">
          {rooms.map((r) => <option key={r} value={r}>{r === 'all' ? 'All rooms' : r}</option>)}
        </select>
        <div className="seg">
          {(['room', 'kind', 'integration'] as const).map((g) => (
            <button key={g} aria-pressed={groupBy === g} onClick={() => setGroupBy(g)}>{g === 'kind' ? 'Type' : g[0].toUpperCase() + g.slice(1)}</button>
          ))}
        </div>
        <label className="mon-search"><Search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search devices" /></label>
        {isAdmin && isLive && <RegisterDeviceButton zigbee={zigbee} rooms={rooms.filter((r) => r !== 'all' && r !== 'Unassigned')} onRegistered={onRegistered} />}
      </div>

      {groups.length === 0 && <p className="muted">{devices.length === 0 && isLive ? 'No Zigbee devices yet. Use Register device to pair the first one.' : 'No devices match.'}</p>}
      {groups.map(([name, list]) => (
        <section key={name} className="dev-group">
          <h3 className="dev-group-title">{name} <span className="muted">· {list.length}</span></h3>
          <div className="dev-grid">{list.map((d) => <DeviceTile key={d.id} d={d} isNew={newIds.has(d.id)} />)}</div>
        </section>
      ))}
    </main>
  );
}

function DeviceTile({ d, isNew }: { d: Device; isNew?: boolean }) {
  const Ico = ICON[d.kind];
  const st = STATUS[d.status];
  return (
    <article className={`dev-tile dev-${d.status}`} title={d.note}>
      <div className="dev-head">
        <span className="dev-icon"><Ico size={18} /></span>
        <div className="dev-title">
          <b>{d.name}{isNew && <span className="chip chip-info dev-new">New</span>}</b>
          <span className="muted">{d.room} · {d.integration}</span>
        </div>
        <span className="dev-status"><span className={`dot ${st.dot}`} />{st.label}</span>
      </div>
      <div className="dev-state">{d.state}</div>
      {d.note && <div className="dev-note">{d.note}</div>}
      <div className="dev-meta">
        <span title="Last seen">{d.lastSeenMin == null ? 'never seen' : rel(d.lastSeenMin)}</span>
        {d.battery != null && (
          <span className={d.battery < 20 ? 'bad' : ''} title="Battery">
            {d.battery < 20 ? <BatteryLow size={14} /> : <Battery size={14} />}{d.battery} %
          </span>
        )}
        {d.signal != null && <span title="Signal"><Wifi size={14} /><SignalBars v={d.signal} /></span>}
        {d.ip && <span className="mono">{d.ip}</span>}
      </div>
    </article>
  );
}

function SignalBars({ v }: { v: number }) {
  const n = v === 0 ? 0 : Math.ceil(v / 25);
  return (
    <span className="sig" aria-label={`signal ${v}%`}>
      {[1, 2, 3, 4].map((i) => <i key={i} className={i <= n ? 'on' : ''} style={{ height: 3 + i * 2 }} />)}
    </span>
  );
}

function SourceBanner({ zigbee }: { zigbee?: DevicesData['zigbee'] }) {
  if (!zigbee) return null;
  if (!zigbee.configured) return null;
  if (!zigbee.connected) {
    return (
      <div className="dev-src dev-src-bad">
        <span className="chip chip-bad">Zigbee2MQTT offline</span>
        <span className="muted">{zigbee.error ?? 'Connecting…'} Check that Zigbee2MQTT runs and its frontend is enabled.</span>
      </div>
    );
  }
  return (
    <div className="dev-src">
      <span className="chip chip-ok"><span className="dot dot-ok" />Live</span>
      <span className="muted">Zigbee devices from Zigbee2MQTT{zigbee.version ? ` ${zigbee.version}` : ''}{zigbee.coordinator ? ` · coordinator ${zigbee.coordinator}` : ''}{zigbee.bridgeOnline ? '' : ' · bridge reports offline'}</span>
    </div>
  );
}
