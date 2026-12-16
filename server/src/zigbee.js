// Zigbee2MQTT bridge: talks to Zigbee2MQTT's frontend WebSocket API (ws://<host>:<port>/api), so no MQTT
// client is needed. Tracks devices, their last state and pairing events, and sends bridge requests
// (permit_join, device/rename). Home HQ's own metadata per device (room, type) lives in DATA_DIR/devices.json.
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_EVENTS = 200;
const MAX_LOGS = 300;

/** Accepts http(s)://host:port, ws(s)://host:port or with /api; returns the WebSocket API URL. */
export function z2mApiUrl(raw, token) {
  if (!raw) return null;
  const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
  u.protocol = u.protocol === 'https:' || u.protocol === 'wss:' ? 'wss:' : 'ws:';
  if (!u.pathname.replace(/\/+$/, '').endsWith('/api')) u.pathname = `${u.pathname.replace(/\/+$/, '')}/api`;
  if (token) u.searchParams.set('token', token);
  return u.toString();
}

/** Coordinator type, firmware and radio channel from a bridge/info payload; unknown parts are null. */
export function coordinatorInfo(info) {
  const c = info?.coordinator ?? {};
  const meta = c.meta ?? {};
  const firmware = meta.revision ?? meta.build ?? (meta.majorrel != null ? `${meta.majorrel}.${meta.minorrel}.${meta.maintrel}` : null);
  return {
    type: typeof c.type === 'string' ? c.type : null,
    firmware: firmware != null ? String(firmware) : null,
    channel: info?.network?.channel ?? info?.config?.advanced?.channel ?? null,
    panId: info?.network?.pan_id ?? null,
  };
}

export class Zigbee2MQTT {
  constructor({ url, token, dataDir }) {
    this.url = z2mApiUrl(url, token);
    this.safeUrl = this.url?.replace(/token=[^&]+/, 'token=***');
    this.metaFile = path.join(dataDir, 'devices.json');
    this.connected = false;
    this.bridgeOnline = false;
    this.lastError = null;
    this.info = null;          // bridge/info (permit_join, permit_join_end, version, coordinator)
    this.devices = [];         // bridge/devices
    this.states = new Map();   // friendly_name -> { payload, at }
    this.availability = new Map(); // friendly_name -> 'online' | 'offline'
    this.events = [];          // { at, type, data } from bridge/event
    this.logs = [];            // { at, level, message } from bridge/logging
    this.timeline = [];        // { at, type, data } connection and bridge state changes, for monitoring
    this.pending = new Map();  // transaction -> { resolve, reject, timer }
    this.meta = {};            // ieee -> { room, kind }
    this.seq = 0;
    this.backoff = 1000;
  }

  get configured() { return !!this.url; }

  async start() {
    try { this.meta = JSON.parse(await fs.readFile(this.metaFile, 'utf8')); } catch { this.meta = {}; }
    if (!this.url) return;
    if (typeof WebSocket === 'undefined') {
      this.lastError = 'This Node.js version has no built-in WebSocket. Use Node 22 or newer.';
      console.error(`[zigbee] ${this.lastError}`);
      return;
    }
    this.connect();
  }

  /** Closes the connection and stops reconnecting. */
  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* already closed */ }
  }

  connect() {
    if (this.stopped) return;
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { this.lastError = e.message; return this.retry(); }
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.connected = true; this.lastError = null; this.backoff = 1000;
      this.mark('connected');
      console.log(`[zigbee] connected to ${this.safeUrl}`);
    });
    ws.addEventListener('message', (ev) => {
      try { this.onMessage(JSON.parse(String(ev.data))); } catch { /* ignore malformed */ }
    });
    ws.addEventListener('error', () => { this.lastError = `Cannot reach Zigbee2MQTT at ${this.safeUrl}`; });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      // Zigbee2MQTT closes with 4401 when frontend.auth_token does not match.
      if (ev?.code === 4401) this.lastError = 'Zigbee2MQTT refused the token. Check Frontend token in Setup → Zigbee2MQTT.';
      if (this.connected) { console.log('[zigbee] connection closed'); this.mark('disconnected'); }
      this.connected = false; this.bridgeOnline = false;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Zigbee2MQTT disconnected')); }
      this.pending.clear();
      this.retry();
    });
  }

  retry() {
    if (this.stopped) return;
    this.retryTimer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 30_000);
  }

  onMessage({ topic, payload }) {
    if (typeof topic !== 'string') return;
    if (topic === 'bridge/state') {
      const online = (payload?.state ?? payload) === 'online';
      if (online !== this.bridgeOnline) this.mark(online ? 'bridge_online' : 'bridge_offline');
      this.bridgeOnline = online;
    } else if (topic === 'bridge/logging') {
      this.logs.push({ at: Date.now(), level: String(payload?.level ?? 'info'), message: String(payload?.message ?? '').slice(0, 2000) });
      if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    } else if (topic === 'bridge/info') this.info = payload;
    else if (topic === 'bridge/devices') this.devices = Array.isArray(payload) ? payload : [];
    else if (topic === 'bridge/event') {
      this.events.push({ at: Date.now(), type: payload?.type, data: payload?.data ?? {} });
      if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    } else if (topic.startsWith('bridge/response/')) {
      const t = payload?.transaction;
      const p = t && this.pending.get(t);
      if (p) {
        this.pending.delete(t); clearTimeout(p.timer);
        if (payload.status === 'ok') p.resolve(payload.data);
        else p.reject(new Error(payload.error || 'Zigbee2MQTT request failed'));
      }
    } else if (topic.endsWith('/availability')) {
      const name = topic.slice(0, -'/availability'.length);
      this.availability.set(name, typeof payload === 'object' ? payload?.state : payload);
    } else if (!topic.startsWith('bridge/') && payload && typeof payload === 'object') {
      this.states.set(topic, { payload, at: Date.now() });
    }
  }

  mark(type, data = {}) {
    this.timeline.push({ at: Date.now(), type, data });
    if (this.timeline.length > MAX_EVENTS) this.timeline.splice(0, this.timeline.length - MAX_EVENTS);
  }

  /** Bridge events (device joined/left/interviews) and connection changes, newest first. */
  recentEvents(limit = 100) {
    return [...this.events, ...this.timeline].sort((a, b) => b.at - a.at).slice(0, limit);
  }

  request(name, payload = {}, timeoutMs = 10_000) {
    if (!this.connected || this.ws?.readyState !== 1) return Promise.reject(new Error('Not connected to Zigbee2MQTT'));
    const transaction = `homehq-${Date.now()}-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(transaction); reject(new Error('Zigbee2MQTT did not answer')); }, timeoutMs);
      this.pending.set(transaction, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ topic: `bridge/request/${name}`, payload: { ...payload, transaction } }));
    });
  }

  permitJoin(seconds) { return this.request('permit_join', { time: Math.max(0, Math.min(254, Math.round(seconds))) }); }

  async rename(from, to) {
    if (!to || from === to) return;
    await this.request('device/rename', { from, to, homeassistant_rename: true });
    for (const map of [this.states, this.availability]) {
      if (map.has(from)) { map.set(to, map.get(from)); map.delete(from); }
    }
  }

  async setMeta(ieee, meta) {
    this.meta[ieee] = { ...this.meta[ieee], ...meta };
    await fs.mkdir(path.dirname(this.metaFile), { recursive: true });
    await fs.writeFile(`${this.metaFile}.tmp`, JSON.stringify(this.meta, null, 2));
    await fs.rename(`${this.metaFile}.tmp`, this.metaFile);
  }

  pairing(since = 0) {
    const end = this.info?.permit_join_end;
    return {
      enabled: !!this.info?.permit_join,
      endsAt: typeof end === 'number' ? end : null,
      events: this.events.filter((e) => e.at > since && ['device_joined', 'device_interview', 'device_announce'].includes(e.type)),
    };
  }

  status() {
    const coord = coordinatorInfo(this.info);
    return {
      configured: this.configured,
      connected: this.connected,
      bridgeOnline: this.bridgeOnline,
      error: this.connected ? null : this.lastError,
      version: this.info?.version ?? null,
      coordinator: coord.type,
      firmware: coord.firmware,
      channel: coord.channel,
    };
  }

  /** Devices in the dashboard's shape (see web/src/mock/devices.ts). */
  list() {
    return this.devices.filter((d) => d.type !== 'Coordinator').map((d) => {
      const st = this.states.get(d.friendly_name);
      const p = st?.payload ?? {};
      const meta = this.meta[d.ieee_address] ?? {};
      const avail = this.availability.get(d.friendly_name);
      const lastSeen = typeof p.last_seen === 'number' ? p.last_seen : typeof p.last_seen === 'string' ? Date.parse(p.last_seen) : st?.at;
      const battery = typeof p.battery === 'number' ? Math.round(p.battery) : undefined;
      let status = 'online';
      let note;
      if (d.interviewing) { status = 'warning'; note = 'Interview in progress'; }
      else if (!d.interview_completed) { status = 'warning'; note = 'Interview not completed, try re-pairing'; }
      else if (!d.supported) { status = 'warning'; note = 'Not supported by Zigbee2MQTT yet'; }
      else if (d.disabled) { status = 'offline'; note = 'Disabled in Zigbee2MQTT'; }
      else if (avail === 'offline') { status = 'offline'; note = 'Offline (availability check)'; }
      else if (battery != null && battery < 20) { status = 'warning'; note = 'Battery low'; }
      return {
        id: d.ieee_address,
        name: d.friendly_name,
        kind: meta.kind ?? guessKind(d),
        room: meta.room ?? 'Unassigned',
        integration: 'Zigbee',
        status,
        state: summarize(p) || (st ? 'Reporting' : 'No data yet'),
        lastSeenMin: lastSeen ? Math.max(0, Math.round((Date.now() - lastSeen) / 60_000)) : null,
        battery,
        signal: typeof p.linkquality === 'number' ? Math.round((p.linkquality / 255) * 100) : undefined,
        note: note ?? (d.definition ? `${d.definition.vendor} ${d.definition.model}` : d.model_id),
        model: d.definition ? { vendor: d.definition.vendor, model: d.definition.model, description: d.definition.description } : null,
      };
    });
  }
}

function exposeTypes(d) {
  const out = new Set();
  for (const e of d.definition?.exposes ?? []) { out.add(e.type); if (e.name) out.add(e.name); }
  return out;
}

function guessKind(d) {
  const t = exposeTypes(d);
  if (t.has('light')) return 'light';
  if (t.has('climate')) return 'thermostat';
  if (t.has('lock')) return 'lock';
  if (t.has('switch')) return 'plug';
  return 'sensor';
}

function summarize(p) {
  const parts = [];
  if (p.state === 'ON' || p.state === 'OFF') parts.push(p.state === 'ON' ? 'On' : 'Off');
  if (p.state === 'ON' && typeof p.brightness === 'number') parts.push(`${Math.round((p.brightness / 254) * 100)} %`);
  if (typeof p.power === 'number') parts.push(`${p.power} W`);
  if (typeof p.local_temperature === 'number') parts.push(`${p.local_temperature} °C`);
  else if (typeof p.temperature === 'number') parts.push(`${p.temperature} °C`);
  if (typeof p.humidity === 'number') parts.push(`${Math.round(p.humidity)} %`);
  if (typeof p.current_heating_setpoint === 'number') parts.push(`set ${p.current_heating_setpoint} °C`);
  if (typeof p.contact === 'boolean') parts.push(p.contact ? 'Closed' : 'Open');
  if (typeof p.occupancy === 'boolean') parts.push(p.occupancy ? 'Motion' : 'No motion');
  if (typeof p.water_leak === 'boolean') parts.push(p.water_leak ? 'Leak!' : 'Dry');
  if (typeof p.smoke === 'boolean') parts.push(p.smoke ? 'Smoke!' : 'No smoke');
  if (typeof p.lock_state === 'string') parts.push(p.lock_state);
  if (typeof p.action === 'string' && p.action && !parts.length) parts.push(`Last action: ${p.action}`);
  return parts.join(' · ');
}
