import { useEffect, useMemo, useState, type ComponentType } from 'react';
import {
  Battery, BatteryLow, Camera, CircleHelp, Cpu, Lightbulb, Lock, Plug, Radio, Router, Search,
  Speaker, Thermometer, Tv, Unplug, Wifi, type LucideProps,
} from 'lucide-react';
import { devices as seedDevices, type Device, type DeviceKind } from './mock';
import { devicesApi } from './api';
import { useIsAdmin } from '../account/useIsAdmin';
import { usePoll } from '../../lib/usePoll';
import type { DevicesData } from './types';
import { RegisterDeviceButton } from './RegisterDevice';
import { Button, Callout, EmptyState } from '../../ui';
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
  // `#devices/register` (from the Zigbee setup guide) opens the pairing wizard, also while this tab is open.
  const [registerRequest, setRegisterRequest] = useState(() => (location.hash === '#devices/register' ? 1 : 0));
  useEffect(() => {
    const on = () => {
      if (location.hash !== '#devices/register') return;
      history.replaceState(null, '', '#devices');
      setRegisterRequest((n) => n + 1);
    };
    on();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const rooms = useMemo(() => ['all', ...Array.from(new Set(devices.map((d) => d.room))).sort()], [devices]);
  const roomList = rooms.filter((r) => r !== 'all' && r !== 'Unassigned');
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

  if (isLive && zigbee && !zigbee.connected && devices.length === 0) {
    return (
      <main className="dev">
        <div className="card dev-empty">
          <EmptyState icon={<Unplug size={22} />} title="Zigbee2MQTT does not answer"
            actions={<SetupButton source="zigbee" label="Check the connection" />}>
            <p>{zigbee.error ?? 'Connecting…'}</p>
            <p className="muted">Setup runs the connection test step by step and says what is wrong.</p>
          </EmptyState>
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
        {isAdmin && isLive && <RegisterDeviceButton zigbee={zigbee} rooms={roomList} onRegistered={onRegistered} openRequest={registerRequest} />}
      </div>

      {devices.length === 0 && isLive && zigbee ? (
        <div className="card dev-empty">
          <EmptyState icon={<Radio size={22} />} title="Zigbee is connected. Pair your first device"
            actions={isAdmin ? <Button variant="solid" onClick={() => setRegisterRequest((n) => n + 1)}>Pair a device</Button> : undefined}>
            <p>Zigbee2MQTT{zigbee.version ? ` ${zigbee.version}` : ''} answers{zigbee.coordinator ? ` with coordinator ${zigbee.coordinator}` : ''}, but no devices are paired yet.
              Pairing lets new devices join for three minutes and walks you through naming them.</p>
            {!isAdmin && <p className="muted">Only an admin can pair devices.</p>}
          </EmptyState>
        </div>
      ) : groups.length === 0 && <p className="muted">No devices match.</p>}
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
      <span className="muted">Zigbee devices from Zigbee2MQTT{zigbee.version ? ` ${zigbee.version}` : ''}{zigbee.coordinator ? ` · coordinator ${zigbee.coordinator}${zigbee.firmware ? ` (firmware ${zigbee.firmware})` : ''}` : ''}{zigbee.channel != null ? ` · channel ${zigbee.channel}` : ''}{zigbee.bridgeOnline ? '' : ' · bridge reports offline'}</span>
    </div>
  );
}
