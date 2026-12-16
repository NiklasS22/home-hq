import { useState, type ComponentType, type ReactNode } from 'react';
import {
  Blinds, Coffee, DoorOpen, Fan, Film, Flame, Lamp, Lightbulb, Lock, Minus, Moon, Plane, Plug, Plus, Power,
  Sofa, Speaker, Sun, Thermometer, Tv, Zap, type LucideProps,
} from 'lucide-react';
import { quickActions, rooms as seedRooms, scenes, type Climate, type QuickAction, type Room, type Scene, type Switch } from './mock';
import { Card } from '../../ui/Card';
import { Callout } from '../../ui';
import './Control.css';

const SCENE_ICON: Record<Scene['icon'], ComponentType<LucideProps>> = {
  sun: Sun, moon: Moon, film: Film, coffee: Coffee, sofa: Sofa, door: DoorOpen,
};
const ACTION_ICON: Record<QuickAction['icon'], ComponentType<LucideProps>> = {
  power: Power, lock: Lock, plane: Plane, flame: Flame,
};
const SWITCH_ICON: Record<Switch['kind'], ComponentType<LucideProps>> = {
  plug: Plug, fan: Fan, tv: Tv, speaker: Speaker,
};
const MODES: Climate['mode'][] = ['heat', 'auto', 'off'];

/** Layout mock-up for controlling the home. Everything here is local state on mock data. */
export function ControlTab() {
  const [rooms, setRooms] = useState<Room[]>(() => structuredClone(seedRooms));
  const [roomFilter, setRoomFilter] = useState('all');
  const [activeScene, setActiveScene] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const patchRoom = (id: string, fn: (r: Room) => Room) => setRooms((rs) => rs.map((r) => (r.id === id ? fn(r) : r)));
  const allLights = rooms.flatMap((r) => r.lights);
  const lightsOn = allLights.filter((l) => l.on).length;
  const climates = rooms.flatMap((r) => (r.climate ? [r.climate] : []));
  const avgTemp = climates.reduce((s, c) => s + c.current, 0) / (climates.length || 1);
  const watts = rooms.flatMap((r) => r.switches).reduce((s, p) => s + (p.on ? p.watts ?? 0 : 0), 0);
  const shown = rooms.filter((r) => roomFilter === 'all' || r.id === roomFilter);

  const runAction = (a: QuickAction) => {
    if (a.id === 'lights-off') setRooms((rs) => rs.map((r) => ({ ...r, lights: r.lights.map((l) => ({ ...l, on: false })) })));
    setFlash(a.id);
    setTimeout(() => setFlash((f) => (f === a.id ? null : f)), 1500);
  };

  return (
    <main className="ctl">
      <Callout tone="warn" title="Preview: not connected to your home yet">
        Rooms, scenes and actions here are examples and only change in this browser. Controlling your home through Home Assistant comes later.
      </Callout>

      <div className="ctl-summary">
        <span className="ctl-stat"><Lightbulb size={16} /><b>{lightsOn}</b> of {allLights.length} lights on</span>
        <span className="ctl-stat"><Thermometer size={16} /><b>{avgTemp.toFixed(1)} °C</b> average</span>
        <span className="ctl-stat"><Zap size={16} /><b>{watts} W</b> on switches</span>
      </div>

      <div className="ctl-top">
        <Card icon={<Sofa size={16} />} title="Scenes" mock>
          <div className="ctl-scenes">
            {scenes.map((s) => {
              const Icon = SCENE_ICON[s.icon];
              return (
                <button key={s.id} className={`ctl-scene ${activeScene === s.id ? 'on' : ''}`} onClick={() => setActiveScene(s.id)} title={s.desc}>
                  <Icon size={20} />
                  <b>{s.name}</b>
                  <span className="muted">{s.desc}</span>
                </button>
              );
            })}
          </div>
        </Card>
        <Card icon={<Zap size={16} />} title="Quick actions" mock>
          <div className="ctl-actions">
            {quickActions.map((a) => {
              const Icon = ACTION_ICON[a.icon];
              return (
                <button key={a.id} className={`ctl-action ${a.tone ?? ''}`} onClick={() => runAction(a)}>
                  <Icon size={18} />
                  <span className="ctl-action-text"><b>{a.name}</b><span className="muted">{flash === a.id ? 'Sent (mock)' : a.desc}</span></span>
                </button>
              );
            })}
          </div>
        </Card>
      </div>

      <nav className="ctl-rooms-nav" aria-label="Rooms">
        {[{ id: 'all', name: 'All rooms' }, ...rooms].map((r) => (
          <button key={r.id} className={`ctl-pill ${roomFilter === r.id ? 'on' : ''}`} onClick={() => setRoomFilter(r.id)}>{r.name}</button>
        ))}
      </nav>

      <div className="ctl-grid">
        {shown.map((r) => <RoomCard key={r.id} room={r} patch={(fn) => patchRoom(r.id, fn)} />)}
      </div>
    </main>
  );
}

function RoomCard({ room, patch }: { room: Room; patch: (fn: (r: Room) => Room) => void }) {
  const anyOn = room.lights.some((l) => l.on);
  const c = room.climate;
  return (
    <Card
      title={room.name}
      meta={c ? `${c.current.toFixed(1)} °C · ${c.humidity} %` : undefined}
      actions={
        <Toggle
          on={anyOn}
          label={`All ${room.name} lights`}
          onChange={(on) => patch((r) => ({ ...r, lights: r.lights.map((l) => ({ ...l, on })) }))}
        />
      }
    >
      <div className="ctl-room">
        <Section title="Lights">
          {room.lights.map((l) => (
            <div key={l.id} className={`ctl-row ${l.on ? 'lit' : ''}`}>
              <span className="ctl-ico">{l.dimmable ? <Lightbulb size={16} /> : <Lamp size={16} />}</span>
              <span className="ctl-name">{l.name}</span>
              {l.dimmable && (
                <input
                  type="range" min={1} max={100} value={l.brightness} disabled={!l.on} className="ctl-range"
                  aria-label={`${l.name} brightness`}
                  onChange={(e) => patch((r) => ({ ...r, lights: r.lights.map((x) => (x.id === l.id ? { ...x, brightness: +e.target.value } : x)) }))}
                />
              )}
              <span className="ctl-val">{l.on ? (l.dimmable ? `${l.brightness} %` : 'On') : 'Off'}</span>
              <Toggle on={l.on} label={l.name} onChange={(on) => patch((r) => ({ ...r, lights: r.lights.map((x) => (x.id === l.id ? { ...x, on } : x)) }))} />
            </div>
          ))}
        </Section>

        {room.switches.length > 0 && (
          <Section title="Switches">
            {room.switches.map((s) => {
              const Icon = SWITCH_ICON[s.kind];
              return (
                <div key={s.id} className={`ctl-row ${s.on ? 'lit' : ''}`}>
                  <span className="ctl-ico"><Icon size={16} /></span>
                  <span className="ctl-name">{s.name}</span>
                  <span className="ctl-val">{s.on ? (s.watts ? `${s.watts} W` : 'On') : 'Off'}</span>
                  <Toggle on={s.on} label={s.name} onChange={(on) => patch((r) => ({ ...r, switches: r.switches.map((x) => (x.id === s.id ? { ...x, on } : x)) }))} />
                </div>
              );
            })}
          </Section>
        )}

        {c && (
          <Section title="Climate">
            <div className="ctl-climate">
              <div className="ctl-temp">
                <b>{c.current.toFixed(1)}°</b>
                <span className="muted">now</span>
              </div>
              <div className="ctl-target">
                <button className="btn btn-icon" aria-label="Lower target" disabled={c.mode === 'off'}
                  onClick={() => patch((r) => ({ ...r, climate: { ...c, target: Math.max(5, c.target - 0.5) } }))}><Minus size={14} /></button>
                <span className={c.mode === 'off' ? 'muted' : ''}><b>{c.target.toFixed(1)} °C</b><small className="muted">target</small></span>
                <button className="btn btn-icon" aria-label="Raise target" disabled={c.mode === 'off'}
                  onClick={() => patch((r) => ({ ...r, climate: { ...c, target: Math.min(30, c.target + 0.5) } }))}><Plus size={14} /></button>
              </div>
              <div className="ctl-seg" role="group" aria-label="Mode">
                {MODES.map((m) => (
                  <button key={m} className={c.mode === m ? 'on' : ''} onClick={() => patch((r) => ({ ...r, climate: { ...c, mode: m } }))}>{m}</button>
                ))}
              </div>
            </div>
          </Section>
        )}

        {room.covers.length > 0 && (
          <Section title="Blinds">
            {room.covers.map((cv) => (
              <div key={cv.id} className="ctl-row">
                <span className="ctl-ico"><Blinds size={16} /></span>
                <span className="ctl-name">{cv.name}</span>
                <input
                  type="range" min={0} max={100} step={10} value={cv.position} className="ctl-range"
                  aria-label={`${cv.name} position`}
                  onChange={(e) => patch((r) => ({ ...r, covers: r.covers.map((x) => (x.id === cv.id ? { ...x, position: +e.target.value } : x)) }))}
                />
                <span className="ctl-val">{cv.position === 0 ? 'Closed' : cv.position === 100 ? 'Open' : `${cv.position} %`}</span>
              </div>
            ))}
          </Section>
        )}
      </div>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ctl-section">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`ctl-toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}
