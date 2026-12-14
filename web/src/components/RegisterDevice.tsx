import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleHelp, Loader, Plus, Radio, Wifi, X, Zap, type LucideIcon } from 'lucide-react';
import type { Device, DeviceKind } from '../mock/devices';
import { simulateJoin, simulateLookup, type Discovered, type Protocol } from '../mock/pairing';
import './RegisterDevice.css';

const PROTOCOLS: { id: Protocol; icon: LucideIcon; blurb: string; tag?: string }[] = [
  { id: 'Zigbee', icon: Radio, blurb: 'Sensors, bulbs, plugs and thermostats paired through the Zigbee coordinator (Zigbee2MQTT).', tag: 'Recommended' },
  { id: 'Wi-Fi', icon: Wifi, blurb: 'Devices on your network, e.g. Shelly or Tasmota. Needs the IP address or hostname.' },
  { id: 'Matter', icon: Zap, blurb: 'Matter devices, set up with the 11-digit pairing code on the device or box.' },
  { id: 'Z-Wave', icon: CircleHelp, blurb: 'Z-Wave devices through a Z-Wave stick. Inclusion works like Zigbee pairing.' },
];
const KINDS: DeviceKind[] = ['sensor', 'light', 'plug', 'thermostat', 'camera', 'lock', 'speaker', 'tv', 'hub', 'network'];
const STEPS = ['Type', 'Pair', 'Details', 'Done'];
const PERMIT_SECONDS = 120;

export function RegisterDeviceButton({ rooms, onAdd }: { rooms: string[]; onAdd: (d: Device) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn btn-solid" onClick={() => setOpen(true)}><Plus size={15} />Register device</button>
      {open && createPortal(<Wizard rooms={rooms} onAdd={onAdd} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Wizard({ rooms, onAdd, onClose }: { rooms: string[]; onAdd: (d: Device) => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [protocol, setProtocol] = useState<Protocol>('Zigbee');
  const [found, setFound] = useState<Discovered | null>(null);
  const [name, setName] = useState('');
  const [room, setRoom] = useState(rooms[0] ?? 'Living room');
  const [newRoom, setNewRoom] = useState('');
  const [kind, setKind] = useState<DeviceKind>('sensor');

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  function discovered(d: Discovered) {
    setFound(d);
    setKind(d.kind);
    setName(`${d.vendor} ${d.description.split(/[,(]/)[0].trim().toLowerCase()}`);
    setStep(2);
  }

  const roomName = room === '__new' ? newRoom.trim() : room;
  function finish() {
    if (!found) return;
    onAdd({
      id: `reg-${Date.now()}`, name: name.trim(), kind, room: roomName, integration: protocol, status: 'online',
      state: 'Just paired', lastSeenMin: 0, battery: found.battery, signal: found.signal, ip: found.ip,
      note: `${found.vendor} ${found.model}${found.ieee ? ` · ${found.ieee}` : ''}`,
    });
    setStep(3);
  }

  return (
    <div className="rd-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rd-dialog" role="dialog" aria-modal="true" aria-labelledby="rd-title">
        <header className="rd-head">
          <h2 id="rd-title"><Plus size={18} />Register device</h2>
          <span className="chip chip-warn" title="Pairing is simulated until Zigbee2MQTT is connected">Mock</span>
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
            <div className="rd-protocols">
              {PROTOCOLS.map((p) => (
                <button key={p.id} className={`rd-proto ${protocol === p.id ? 'on' : ''}`} onClick={() => setProtocol(p.id)}>
                  <span className="rd-proto-icon"><p.icon size={18} /></span>
                  <span className="rd-proto-text">
                    <b>{p.id} {p.tag && <span className="chip chip-ok">{p.tag}</span>}</b>
                    <span className="muted">{p.blurb}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {step === 1 && (protocol === 'Zigbee' || protocol === 'Z-Wave'
            ? <PairRadio protocol={protocol} onFound={discovered} />
            : <PairAddress protocol={protocol} onFound={discovered} />)}
          {step === 2 && found && (
            <div className="rd-details">
              <div className="rd-found">
                <Check size={16} />
                <div><b>{found.vendor} {found.model}</b><div className="muted">{found.description}{found.ieee && <> · <span className="mono">{found.ieee}</span></>}{found.ip && <> · <span className="mono">{found.ip}</span></>}</div></div>
              </div>
              <label className="rd-field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
              <label className="rd-field"><span>Room</span>
                <select value={room} onChange={(e) => setRoom(e.target.value)}>
                  {rooms.map((r) => <option key={r} value={r}>{r}</option>)}
                  <option value="__new">New room…</option>
                </select>
              </label>
              {room === '__new' && <label className="rd-field"><span>New room</span><input value={newRoom} onChange={(e) => setNewRoom(e.target.value)} placeholder="e.g. Kids room" /></label>}
              <label className="rd-field"><span>Type</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as DeviceKind)}>
                  {KINDS.map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}
                </select>
              </label>
            </div>
          )}
          {step === 3 && (
            <div className="rd-success">
              <span className="rd-success-icon"><Check size={28} /></span>
              <h3>{name} is registered</h3>
              <p className="muted">It shows up in {roomName} with a "New" badge. With the real integration it would now appear in Home Assistant too.</p>
            </div>
          )}
        </div>

        <footer className="rd-foot">
          {step > 0 && step < 3 && <button className="btn" onClick={() => setStep(step === 2 ? 1 : step - 1)}>Back</button>}
          <span className="spacer" />
          {step === 0 && <button className="btn btn-solid" onClick={() => setStep(1)}>Next</button>}
          {step === 2 && <button className="btn btn-solid" disabled={!name.trim() || !roomName} onClick={finish}>Register</button>}
          {step === 3 && <>
            <button className="btn" onClick={() => { setFound(null); setNewRoom(''); setStep(0); }}>Add another</button>
            <button className="btn btn-solid" onClick={onClose}>Done</button>
          </>}
        </footer>
      </div>
    </div>
  );
}

function PairRadio({ protocol, onFound }: { protocol: Protocol; onFound: (d: Discovered) => void }) {
  const [left, setLeft] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const token = useRef(0);

  useEffect(() => {
    if (left == null || left <= 0) return;
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  useEffect(() => () => { token.current++; }, []);

  function start() {
    const my = ++token.current;
    setLeft(PERMIT_SECONDS);
    setStatus('Listening for new devices…');
    setTimeout(() => { if (token.current === my) setStatus('Device announced itself, interviewing…'); }, 3000);
    simulateJoin(protocol).then((d) => { if (token.current === my) onFound(d); });
  }
  function stop() { token.current++; setLeft(null); setStatus(''); }

  const verb = protocol === 'Zigbee' ? 'pairing' : 'inclusion';
  const listening = left != null && left > 0;
  return (
    <div className="rd-pair">
      <ol className="rd-howto">
        <li>Put the new device close to the {protocol === 'Zigbee' ? 'Zigbee coordinator' : 'Z-Wave stick'} (within a few metres).</li>
        <li>Start {verb} here. The coordinator accepts new devices for {PERMIT_SECONDS / 60} minutes.</li>
        <li>Reset the device: usually hold its button for 5 to 10 seconds until the LED blinks. For bulbs, switch them off and on 5 or 6 times.</li>
      </ol>
      {!listening ? (
        <button className="btn btn-accent rd-big" onClick={start}><Radio size={16} />Start {verb}</button>
      ) : (
        <div className="rd-listen">
          <span className="rd-pulse"><Radio size={20} /></span>
          <div>
            <b>{status}</b>
            <div className="muted">{protocol === 'Zigbee' ? 'permit_join' : 'inclusion'} open for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</div>
          </div>
          <span className="spacer" />
          <button className="btn" onClick={stop}>Stop</button>
        </div>
      )}
      {left === 0 && <p className="rd-warn">Nothing joined. Check the device is reset and close to the coordinator, then try again.</p>}
    </div>
  );
}

function PairAddress({ protocol, onFound }: { protocol: Protocol; onFound: (d: Discovered) => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const isMatter = protocol === 'Matter';
  const valid = isMatter ? /^\d{4}-?\d{3}-?\d{4}$/.test(value.trim()) : value.trim().length > 2;
  return (
    <div className="rd-pair">
      <ol className="rd-howto">
        {isMatter ? <>
          <li>Power on the device and make sure your phone or hub with Thread or Wi-Fi is nearby.</li>
          <li>Enter the 11-digit setup code from the device or its box (format 1234-567-8901).</li>
        </> : <>
          <li>Connect the device to your Wi-Fi with its own app or setup page first.</li>
          <li>Enter its IP address or hostname. The router's client list (Monitoring tab) shows new devices.</li>
        </>}
      </ol>
      <label className="rd-field">
        <span>{isMatter ? 'Setup code' : 'IP address or hostname'}</span>
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={isMatter ? '1234-567-8901' : '192.168.30.40'} className="mono" />
      </label>
      <button className="btn btn-accent rd-big" disabled={!valid || busy} onClick={() => { setBusy(true); simulateLookup(protocol, value.trim()).then(onFound); }}>
        {busy ? <><Loader size={16} className="rd-rot" />{isMatter ? 'Commissioning…' : 'Connecting…'}</> : isMatter ? 'Commission device' : 'Find device'}
      </button>
    </div>
  );
}
