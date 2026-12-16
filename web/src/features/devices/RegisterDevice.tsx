import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleHelp, Plus, Radio, Wifi, X, Zap, type LucideIcon } from 'lucide-react';
import { devicesApi } from './api';
import type { DeviceKind } from './mock';
import type { PairingData, PairingEvent, ZigbeeStatus } from './types';
import './RegisterDevice.css';

type Protocol = 'Zigbee' | 'Wi-Fi' | 'Matter' | 'Z-Wave';
type Found = { ieee: string; friendlyName: string; vendor?: string; model?: string; description?: string; supported?: boolean; kind?: DeviceKind; existing?: boolean };

const PROTOCOLS: { id: Protocol; icon: LucideIcon; blurb: string; ready: boolean }[] = [
  { id: 'Zigbee', icon: Radio, blurb: 'Sensors, bulbs, plugs and thermostats, paired through your Zigbee coordinator with Zigbee2MQTT.', ready: true },
  { id: 'Wi-Fi', icon: Wifi, blurb: 'Shelly, Tasmota and similar. Coming later, needs Home Assistant connected.', ready: false },
  { id: 'Matter', icon: Zap, blurb: 'Matter and Thread devices with a setup code. Coming later, needs a Matter server.', ready: false },
  { id: 'Z-Wave', icon: CircleHelp, blurb: 'Z-Wave devices through a Z-Wave stick. Coming later, needs Z-Wave JS.', ready: false },
];
const KINDS: DeviceKind[] = ['sensor', 'light', 'plug', 'thermostat', 'camera', 'lock', 'speaker', 'tv', 'hub', 'network'];
const STEPS = ['Type', 'Pair', 'Details', 'Done'];
const PERMIT_SECONDS = 180;

/** Each new `openRequest` above 0 opens the wizard (link `#devices/register`); `label` replaces the button text. */
export function RegisterDeviceButton({ openRequest = 0, label = 'Register device', ...props }: {
  zigbee?: ZigbeeStatus; rooms: string[]; onRegistered: (ieee: string) => void; openRequest?: number; label?: string;
}) {
  const [open, setOpen] = useState(openRequest > 0);
  const [seen, setSeen] = useState(openRequest);
  if (openRequest !== seen) { setSeen(openRequest); if (openRequest > 0) setOpen(true); }
  return (
    <>
      <button className="btn btn-solid" onClick={() => setOpen(true)}><Plus size={15} />{label}</button>
      {open && createPortal(<Wizard {...props} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Wizard({ zigbee, rooms, onRegistered, onClose }: { zigbee?: ZigbeeStatus; rooms: string[]; onRegistered: (ieee: string) => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [protocol, setProtocol] = useState<Protocol>('Zigbee');
  const [found, setFound] = useState<Found | null>(null);
  const [name, setName] = useState('');
  const [room, setRoom] = useState(rooms[0] ?? '__new');
  const [newRoom, setNewRoom] = useState('');
  const [kind, setKind] = useState<DeviceKind>('sensor');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const ready = !!zigbee?.connected;
  const onFound = useCallback((f: Found) => {
    setFound(f);
    setKind(f.kind ?? 'sensor');
    setName(f.existing || !f.vendor ? f.friendlyName : `${f.vendor} ${(f.description ?? f.model ?? '').split(/[,(]/)[0].trim()}`.trim());
    setStep(2);
  }, []);

  const roomName = room === '__new' ? newRoom.trim() : room;
  async function save() {
    if (!found) return;
    setSaving(true); setError(null);
    try {
      await devicesApi.register(found.ieee, { name: name.trim(), room: roomName, kind });
      onRegistered(found.ieee);
      setStep(3);
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  return (
    <div className="rd-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rd-dialog" role="dialog" aria-modal="true" aria-labelledby="rd-title">
        <header className="rd-head">
          <h2 id="rd-title"><Plus size={18} />Register device</h2>
          <span className="spacer" />
          <button className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>

        <ol className="rd-steps">
          {STEPS.map((s, i) => (
            <li key={s} className={i < step ? 'done' : i === step ? 'on' : ''}>
              <span className="rd-num">{i < step ? <Check size={12} /> : i + 1}</span>{s}
            </li>
          ))}
        </ol>

        <div className="rd-body">
          {step === 0 && (
            <>
              <div className="rd-protocols">
                {PROTOCOLS.map((p) => (
                  <button key={p.id} className={`rd-proto ${protocol === p.id ? 'on' : ''}`} disabled={!p.ready} onClick={() => setProtocol(p.id)}>
                    <span className="rd-proto-icon"><p.icon size={18} /></span>
                    <span className="rd-proto-text">
                      <b>{p.id} {!p.ready && <span className="chip">Later</span>}</b>
                      <span className="muted">{p.blurb}</span>
                    </span>
                  </button>
                ))}
              </div>
              {!ready && <ZigbeeSetupHelp zigbee={zigbee} />}
            </>
          )}
          {step === 1 && <PairZigbee onFound={onFound} />}
          {step === 2 && found && (
            <div className="rd-details">
              <div className={`rd-found ${found.supported === false ? 'rd-found-warn' : ''}`}>
                <Check size={16} />
                <div>
                  <b>{found.vendor ? `${found.vendor} ${found.model ?? ''}` : found.friendlyName}</b>
                  <div className="muted">{found.description ?? 'Unknown model'} · <span className="mono">{found.ieee}</span></div>
                  {found.existing && <div className="muted">This device was already paired. You can rename it and set its room.</div>}
                  {found.supported === false && <div className="rd-warn">Zigbee2MQTT does not support this model yet. It is paired, but may not report data.</div>}
                </div>
              </div>
              <label className="rd-field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={80} /></label>
              <label className="rd-field"><span>Room</span>
                <select value={room} onChange={(e) => setRoom(e.target.value)}>
                  {rooms.map((r) => <option key={r} value={r}>{r}</option>)}
                  <option value="__new">New room…</option>
                </select>
              </label>
              {room === '__new' && <label className="rd-field"><span>New room</span><input value={newRoom} onChange={(e) => setNewRoom(e.target.value)} placeholder="e.g. Kitchen" /></label>}
              <label className="rd-field"><span>Type</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as DeviceKind)}>
                  {KINDS.map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}
                </select>
              </label>
              {error && <p className="rd-error">{error}</p>}
            </div>
          )}
          {step === 3 && (
            <div className="rd-success">
              <span className="rd-success-icon"><Check size={28} /></span>
              <h3>{name} is registered</h3>
              <p className="muted">It is renamed in Zigbee2MQTT{roomName ? ` and shows up in ${roomName}` : ''} with a "New" badge.</p>
            </div>
          )}
        </div>

        <footer className="rd-foot">
          {(step === 1 || step === 2) && <button className="btn" onClick={() => setStep(step - 1)}>Back</button>}
          <span className="spacer" />
          {step === 0 && <button className="btn btn-solid" disabled={!ready || protocol !== 'Zigbee'} onClick={() => setStep(1)}>Next</button>}
          {step === 2 && <button className="btn btn-solid" disabled={!name.trim() || !roomName || saving} onClick={save}>{saving ? 'Saving…' : 'Register'}</button>}
          {step === 3 && <>
            <button className="btn" onClick={() => { setFound(null); setNewRoom(''); setStep(1); }}>Pair another</button>
            <button className="btn btn-solid" onClick={onClose}>Done</button>
          </>}
        </footer>
      </div>
    </div>
  );
}

function ZigbeeSetupHelp({ zigbee }: { zigbee?: ZigbeeStatus }) {
  return (
    <div className="rd-help">
      <b>{zigbee?.configured ? 'Cannot reach Zigbee2MQTT' : 'Zigbee2MQTT is not connected yet'}</b>
      {zigbee?.error && <div className="rd-error">{zigbee.error}</div>}
      <ol className="rd-howto">
        <li>Plug a Zigbee coordinator (USB stick, e.g. Sonoff ZBDongle) into the PC or server and run Zigbee2MQTT.</li>
        <li>Enable its web frontend in Zigbee2MQTT's <span className="mono">configuration.yaml</span> (<span className="mono">frontend: enabled: true</span>, port 8080 clashes with Keycloak, so use e.g. 8099).</li>
        <li>Set <span className="mono">ZIGBEE2MQTT_URL=http://localhost:8099</span> in Home HQ's <span className="mono">.env</span> (plus <span className="mono">ZIGBEE2MQTT_TOKEN</span> if you set an auth token) and restart Home HQ.</li>
      </ol>
    </div>
  );
}

function PairZigbee({ onFound }: { onFound: (f: Found) => void }) {
  const [phase, setPhase] = useState<'idle' | 'listening' | 'joined' | 'expired' | 'failed'>('idle');
  const [left, setLeft] = useState(0);
  const [msg, setMsg] = useState('');
  const since = useRef(0);
  const active = useRef(false);

  const stopJoin = useCallback(() => {
    if (!active.current) return;
    active.current = false;
    devicesApi.permitJoin(0).catch(() => {});
  }, []);
  useEffect(() => stopJoin, [stopJoin]); // close the network when leaving this step

  useEffect(() => {
    if (phase !== 'listening' && phase !== 'joined') return;
    const tick = setInterval(() => setLeft((l) => Math.max(0, l - 1)), 1000);
    const poll = setInterval(async () => {
      try {
        const p = await devicesApi.pairing(since.current);
        const done = handleEvents(p.events, p);
        if (done) { clearInterval(poll); stopJoin(); onFound(done); }
      } catch (e) { setMsg((e as Error).message); }
    }, 1500);
    return () => { clearInterval(tick); clearInterval(poll); };

    function handleEvents(events: PairingEvent[], p: PairingData): Found | null {
      for (const ev of events) {
        const d = ev.data;
        if (ev.type === 'device_joined') { setPhase('joined'); setMsg(`New device ${d.friendly_name} joined, reading its details…`); }
        if (ev.type === 'device_interview' && d.status === 'started') { setPhase('joined'); setMsg(`Interviewing ${d.friendly_name}…`); }
        if (ev.type === 'device_interview' && d.status === 'failed') { setPhase('failed'); setMsg(`Interview of ${d.friendly_name} failed. Keep the device awake (press its button every few seconds) and try again.`); }
        if (ev.type === 'device_interview' && d.status === 'successful') {
          const dev = p.devices.find((x) => x.id === d.ieee_address);
          return { ieee: d.ieee_address, friendlyName: d.friendly_name, vendor: d.definition?.vendor, model: d.definition?.model, description: d.definition?.description, supported: d.supported, kind: dev?.kind };
        }
        if (ev.type === 'device_announce') {
          const dev = p.devices.find((x) => x.id === d.ieee_address);
          if (dev && !events.some((e) => e.type === 'device_joined' && e.data.ieee_address === d.ieee_address)) {
            return { ieee: dev.id, friendlyName: dev.name, vendor: dev.model?.vendor, model: dev.model?.model, description: dev.model?.description, kind: dev.kind, existing: true };
          }
        }
      }
      return null;
    }
  }, [phase, onFound, stopJoin]);

  useEffect(() => { if (left === 0 && phase === 'listening' && active.current) { active.current = false; setPhase('expired'); } }, [left, phase]);

  async function start() {
    setMsg('');
    try {
      const r = await devicesApi.permitJoin(PERMIT_SECONDS);
      since.current = r.now - 1000;
      active.current = true;
      setLeft(r.seconds);
      setPhase('listening');
      setMsg('Waiting for a device to join…');
    } catch (e) { setPhase('failed'); setMsg((e as Error).message); }
  }

  const listening = phase === 'listening' || phase === 'joined';
  return (
    <div className="rd-pair">
      <ol className="rd-howto">
        <li>Put the new device close to the Zigbee coordinator (within a few metres) and power it on.</li>
        <li>Start pairing here. Zigbee2MQTT then accepts new devices for {PERMIT_SECONDS / 60} minutes.</li>
        <li>Reset the device to pairing mode: usually hold its button 5 to 10 seconds until the LED blinks. Bulbs: switch off and on 5 or 6 times. The manual or the Zigbee2MQTT device page has the exact steps.</li>
      </ol>
      {!listening ? (
        <button className="btn btn-accent rd-big" onClick={start}><Radio size={16} />{phase === 'idle' ? 'Start pairing' : 'Try again'}</button>
      ) : (
        <div className="rd-listen">
          <span className="rd-pulse"><Radio size={20} /></span>
          <div>
            <b>{msg}</b>
            <div className="muted">Pairing open for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</div>
          </div>
          <span className="spacer" />
          <button className="btn" onClick={() => { stopJoin(); setPhase('idle'); setMsg(''); }}>Stop</button>
        </div>
      )}
      {phase === 'expired' && <p className="rd-warn">Nothing joined. Check the device is in pairing mode and close to the coordinator, then try again.</p>}
      {phase === 'failed' && <p className="rd-error">{msg}</p>}
    </div>
  );
}
