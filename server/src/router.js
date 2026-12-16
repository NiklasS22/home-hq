// Router monitoring without the router's web UI: a syslog receiver for pushed log lines and an SNMP v2c poller
// for uptime, interfaces and throughput.
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SnmpClient, isException } from './snmp.js';

const DAY_MS = 24 * 3600_000;
const MAX_PACKET_BYTES = 4096;
const MAX_MSG_CHARS = 1000;
const MAX_ENTRIES = 2000;
const NEW_DEVICE_LEARNING_MS = DAY_MS;

// ---------- syslog parsing ----------

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const RFC5424 = /^1 (\S+) (\S+) (\S+) (\S+) (\S+) (-|(?:\[(?:[^\]\\]|\\.)*\])+)(?: (.*))?$/s;
const RFC3164_TS = /^([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (.*)$/s;
const ISO_TS = /^(\d{4}-\d\d-\d\d)[T ](\d{1,2}:\d\d:\d\d)(?:\.\d+)?(Z|[+-]\d\d:?\d\d)? +(.*)$/s;
const TAG = /^([A-Za-z0-9_./-]{1,48})(?:\[(\d+)\])?: ?(.*)$/s;
// TP-Link's own log table columns ("PPP Debug ...", "HTTPD Information ...") when they are sent without a syslog tag.
const TPLINK_COLS = /^([A-Z][A-Z0-9_]{1,15})\s+(Emergency|Alert|Critical|Error|Warning|Notice|Information|Info|Debug)\s+(.*)$/is;
const WORD_LEVEL = { emergency: 0, alert: 1, critical: 2, error: 3, warning: 4, notice: 5, information: 6, info: 6, debug: 7 };

/** Maps a syslog severity (0 emergency … 7 debug) to the dashboard's levels. */
export function levelOf(sev) {
  if (sev == null) return 'info';
  if (sev <= 3) return 'error';
  if (sev === 4) return 'warn';
  return sev === 7 ? 'debug' : 'info';
}

/**
 * Lenient parser for RFC 5424, RFC 3164 and TP-Link's variants. Never throws; unknown formats keep the whole text as
 * the message. `ts` is the router's own timestamp when one was found (the router clock may be off, so entries sort
 * by receive time).
 */
export function parseSyslog(text, now = Date.now()) {
  let s = String(text).replace(/[\r\n]+$/, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
  let sev = null; let facility = null;
  const pri = /^<(\d{1,3})>/.exec(s);
  if (pri && Number(pri[1]) <= 191) {
    sev = Number(pri[1]) & 7; facility = Number(pri[1]) >> 3;
    s = s.slice(pri[0].length);
  }
  let ts = null; let host = null; let app = null; let msg = s;
  let m = RFC5424.exec(s);
  if (m) {
    ts = m[1] === '-' ? null : Date.parse(m[1]) || null;
    host = m[2] === '-' ? null : m[2];
    app = m[3] === '-' ? null : m[3];
    msg = (m[7] ?? '').replace(/^\uFEFF/, '');
  } else if ((m = RFC3164_TS.exec(s))) {
    const d = new Date(now);
    const t = new Date(d.getFullYear(), MONTHS[m[1]] ?? d.getMonth(), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
    // RFC 3164 has no year: a date far in the future belongs to last year (around New Year).
    if (t.getTime() - now > 7 * DAY_MS) t.setFullYear(t.getFullYear() - 1);
    ts = t.getTime();
    msg = m[6];
    const parts = /^(\S+) (.*)$/s.exec(msg);
    // "host tag: msg" vs. "tag: msg" (some devices leave out the hostname).
    if (parts && !/:$/.test(parts[1]) && !/\[\d+\]:?$/.test(parts[1])) { host = parts[1]; msg = parts[2]; }
  } else if ((m = ISO_TS.exec(s))) {
    ts = Date.parse(`${m[1]}T${m[2].padStart(8, '0')}${m[3] ?? ''}`) || null;
    msg = m[4];
  }
  const tag = TAG.exec(msg);
  if (tag && !/^\d/.test(tag[1])) { app = app ?? tag[1]; msg = tag[3]; }
  const cols = TPLINK_COLS.exec(msg);
  if (cols) {
    if (!app || /^(kernel|syslog|logger)$/i.test(app)) app = cols[1];
    if (sev == null) sev = WORD_LEVEL[cols[2].toLowerCase()];
    msg = cols[3];
  }
  return { ts, facility, sev, level: levelOf(sev), host, app, msg: msg.trim().slice(0, MAX_MSG_CHARS) };
}

// ---------- security classification ----------

const MAC = /\b([0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{2}(?:-[0-9a-f]{2}){5})\b/i;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const RULES = [
  { type: 'ROUTER_LOGIN_ERROR', severity: 'medium', title: 'Failed router login',
    re: /\b(log ?in|logon|authenticat\w*|password)\b.*\b(fail\w*|error|invalid|incorrect|wrong|denied|locked)\b|\b(fail\w*|invalid|incorrect|wrong)\b.*\b(log ?in|logon|password)\b/i },
  { type: 'ROUTER_LOGIN', severity: 'medium', title: 'Router admin login', re: /\b(log(ged)? ?in|logon)\b.*\b(succe\w*|ok)\b|\b(user|admin)\b.*\blogged in\b|\blogin from\b/i },
  { type: 'ROUTER_LOGOUT', severity: 'low', title: 'Router admin logout', re: /\b(log(ged)? ?out|logoff|session (timeout|expired))\b/i },
  { type: 'ROUTER_ATTACK', severity: 'high', title: 'Attack blocked',
    re: /\b(dos|ddos|flood\w*|attack\w*|port ?scan\w*|scan attack|ping of death|land attack|smurf|teardrop|intrusion|spoof\w*)\b/i },
  { type: 'ROUTER_FIREWALL', severity: 'medium', title: 'Firewall',
    re: /\b(firewall|iptables)\b|\b(drop(ped)?|block(ed)?|denied|reject(ed)?)\b.*\b(SRC=|src|from|packet|connection)\b/i },
  { type: 'ROUTER_WAN_DOWN', severity: 'medium', title: 'Internet connection down',
    re: /\b(wan|ppp\w*|dsl|vdsl|adsl|internet|link)\b.*\b(down|disconnect\w*|terminat\w*|lost|fail\w*)\b|\bLCP (terminated|down)\b|\bconnection terminated\b/i },
  { type: 'ROUTER_WAN_UP', severity: 'low', title: 'Internet connection up',
    re: /\b(wan|ppp\w*|dsl|vdsl|adsl|internet|link)\b.*\b(up|connected|established|showtime)\b|\b(IPCP|LCP) up\b|\blocal +IP address\b/i },
];
const NEW_DEVICE_SOURCE = /\b(dhcp\w*|assoc\w*|join\w*|connected|wlan|wifi|wi-fi|station|sta)\b/i;

/** Security type of a router log entry, or null. Debug lines (e.g. PPP echo chatter) are never flagged. */
export function classify(entry) {
  if (entry.level === 'debug') return null;
  const text = `${entry.app ?? ''} ${entry.msg}`;
  for (const r of RULES) if (r.re.test(text)) return { type: r.type, severity: r.severity, title: r.title };
  return null;
}

const normMac = (m) => m.toLowerCase().replace(/-/g, ':');

/** Receives the router's syslog over UDP and keeps the newest MAX_ENTRIES lines. */
export class RouterSyslog {
  /**
   * @param {object} opts
   * @param {string} opts.routerIp only packets from this address are accepted
   * @param {number} opts.port UDP port
   * @param {string} [opts.bind] local address; empty = this PC's address in the router's subnet
   * @param {string} opts.dataDir entries are saved to DATA_DIR/router-log.json
   */
  constructor({ routerIp, port, bind, dataDir }) {
    Object.assign(this, { routerIp, port, bindAddress: bind || null });
    this.file = path.join(dataDir, 'router-log.json');
    this.entries = [];
    this.knownMacs = new Map(); // mac -> first seen
    this.learningSince = null;
    this.received = 0;
    this.dropped = 0;
    this.lastPacketAt = null;
    this.listening = false;
    this.error = null;
    this.dirty = false;
  }

  get configured() { return !!this.port; }

  async start() {
    if (!this.configured) return;
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (Array.isArray(saved.entries)) this.entries = saved.entries.slice(-MAX_ENTRIES);
      if (saved.knownMacs) this.knownMacs = new Map(Object.entries(saved.knownMacs));
      this.learningSince = saved.learningSince ?? null;
      this.lastPacketAt = saved.lastPacketAt ?? null;
    } catch { /* first start */ }
    if (this.stopped) return;
    const address = this.bindAddress ?? lanAddressFor(this.routerIp) ?? '0.0.0.0';
    this.boundTo = address;
    const sock = dgram.createSocket({ type: address.includes(':') ? 'udp6' : 'udp4', reuseAddr: false });
    sock.on('message', (buf, rinfo) => this.onPacket(buf, rinfo));
    sock.on('error', (e) => {
      this.error = e.code === 'EADDRINUSE' ? `UDP port ${this.port} is already in use` : e.code === 'EADDRNOTAVAIL' ? `${address} is not an address of this PC` : e.message;
      this.listening = false;
      console.error(`[router] syslog receiver: ${this.error}`);
      sock.close();
    });
    sock.bind(this.port, address, () => {
      this.listening = true;
      console.log(`[router] syslog receiver on ${address}:${this.port}, accepting packets from ${this.routerIp} only`);
    });
    this.sock = sock;
    this.saveTimer = setInterval(() => this.save().catch((e) => console.error('[router] could not save the router log:', e.message)), 5 * 60_000).unref();
  }

  /** Closes the socket and saves what was received. */
  async stop() {
    this.stopped = true;
    clearInterval(this.saveTimer);
    const sock = this.sock;
    this.sock = null;
    // Wait for the port to be released, so a reconfigured receiver can bind it again.
    if (sock) await new Promise((resolve) => { try { sock.close(resolve); } catch { resolve(); } });
    this.listening = false;
    if (this.configured) await this.save().catch((e) => console.error('[router] could not save the router log:', e.message));
  }

  onPacket(buf, rinfo) {
    const from = rinfo.address.replace(/^::ffff:/, '');
    if (from !== this.routerIp || buf.length > MAX_PACKET_BYTES) {
      this.dropped++;
      if (from !== this.routerIp) this.lastForeign = { from, at: Date.now() };
      return;
    }
    this.add(buf.toString('utf8'), Date.now());
  }

  /** Parses, classifies and stores one syslog message. */
  add(text, now = Date.now()) {
    const p = parseSyslog(text, now);
    const entry = { t: now, ts: p.ts, level: p.level, app: p.app, msg: p.msg };
    const sec = classify(entry) ?? this.newDevice(entry, now);
    if (sec) entry.sec = sec;
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.received++;
    this.lastPacketAt = now;
    this.dirty = true;
    return entry;
  }

  /** First time a MAC shows up in a DHCP or Wi-Fi line, after a learning day in which every MAC counts as known. */
  newDevice(entry, now) {
    if (entry.level === 'debug') return null;
    const text = `${entry.app ?? ''} ${entry.msg}`;
    const m = MAC.exec(text);
    if (!m || !NEW_DEVICE_SOURCE.test(text)) return null;
    const mac = normMac(m[1]);
    if (this.learningSince == null) this.learningSince = now;
    if (this.knownMacs.has(mac)) return null;
    this.knownMacs.set(mac, now);
    if (this.knownMacs.size > 5000) this.knownMacs.delete(this.knownMacs.keys().next().value);
    if (now - this.learningSince < NEW_DEVICE_LEARNING_MS) return null;
    return { type: 'ROUTER_NEW_DEVICE', severity: 'medium', title: 'New device on the network' };
  }

  async save() {
    if (!this.dirty) return;
    this.dirty = false;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const data = { savedAt: Date.now(), learningSince: this.learningSince, lastPacketAt: this.lastPacketAt,
      knownMacs: Object.fromEntries(this.knownMacs), entries: this.entries };
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(data));
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  status() {
    return {
      configured: this.configured, listening: this.listening, error: this.error,
      address: this.boundTo ?? null, port: this.port || null, routerIp: this.routerIp,
      received: this.received, dropped: this.dropped, lastPacketAt: this.lastPacketAt, stored: this.entries.length,
      lastForeign: this.lastForeign ?? null,
    };
  }

  /** Flagged entries as security events, newest first. `user` only groups failed logins for burst detection. */
  securityEvents() {
    const out = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < 200; i--) {
      const e = this.entries[i];
      if (!e.sec) continue;
      const ip = IPV4.exec(e.msg)?.[0] ?? null;
      out.push({ at: e.t, type: e.sec.type, severity: e.sec.severity,
        title: e.sec.title, detail: e.msg, ip: ip === this.routerIp ? null : ip, source: 'Router', user: ip ? null : 'admin' });
    }
    return out;
  }
}

/** This PC's IPv4 address in the same subnet as `ip`, or null. */
export function lanAddressFor(ip) {
  const target = ipv4ToInt(ip);
  if (target == null) return null;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const addr = ipv4ToInt(a.address); const mask = ipv4ToInt(a.netmask);
      if (addr != null && mask != null && ((addr & mask) >>> 0) === ((target & mask) >>> 0)) return a.address;
    }
  }
  return null;
}

function ipv4ToInt(s) {
  const p = String(s).split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

// ---------- SNMP poller ----------

const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0', sysUpTime: '1.3.6.1.2.1.1.3.0', sysName: '1.3.6.1.2.1.1.5.0',
  ifDescr: '1.3.6.1.2.1.2.2.1.2', ifType: '1.3.6.1.2.1.2.2.1.3', ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8', ifLastChange: '1.3.6.1.2.1.2.2.1.9',
  ifInOctets: '1.3.6.1.2.1.2.2.1.10', ifOutOctets: '1.3.6.1.2.1.2.2.1.16',
  ifName: '1.3.6.1.2.1.31.1.1.1.1', ifHCInOctets: '1.3.6.1.2.1.31.1.1.1.6', ifHCOutOctets: '1.3.6.1.2.1.31.1.1.1.10',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
};
const OPER = ['', 'up', 'down', 'testing', 'unknown', 'dormant', 'notPresent', 'lowerLayerDown'];
const WRAP32 = 2n ** 32n;
// Interface names on Broadcom-based TP-Link VR routers: ppp0/ppp1 (PPPoE), ptm0 (VDSL), atm0 (ADSL), nas/eth WAN, br0 (LAN bridge).
const WAN_NAMES = [/^ppp\d/i, /^pppoe/i, /^wan/i, /^ptm\d/i, /^atm\d/i, /^nas\d/i, /^dsl/i];
const LAN_NAMES = [/^br-?lan$/i, /^br0$/i, /^br\d/i, /^lan/i];

const str = (vb) => (vb && !isException(vb) && Buffer.isBuffer(vb.value) ? vb.value.toString('utf8').replace(/\0+$/, '').trim() : null);
const num = (vb) => (vb && !isException(vb) && typeof vb.value === 'number' ? vb.value : null);
const big = (vb) => (vb && !isException(vb) && (typeof vb.value === 'bigint' || typeof vb.value === 'number') ? BigInt(vb.value) : null);

/** Bytes per second between two counter readings. 32-bit counters may wrap once; a 64-bit drop means a reset. */
export function counterRate(prev, cur, dtSec, is64) {
  if (prev == null || cur == null || !(dtSec > 0)) return null;
  let d = cur - prev;
  if (d < 0n) {
    if (is64) return null;
    d += WRAP32;
  }
  return Number(d) / dtSec;
}

/** Polls the router over SNMP v2c and keeps 24 h of WAN/LAN throughput. */
export class RouterSnmp {
  constructor({ routerIp, community, intervalSec = 60, wanIf = '', dataDir }) {
    this.client = community ? new SnmpClient({ host: routerIp, community }) : null;
    this.routerIp = routerIp;
    this.intervalMs = Math.min(300, Math.max(30, intervalSec || 60)) * 1000;
    this.wanIf = wanIf;
    this.file = path.join(dataDir, 'router-traffic.json');
    this.history = { wan: [], lan: [] }; // [t, inBps, outBps]
    this.prev = null; // { t, uptime, counters: Map(index -> { in, out, is64 }) }
    this.snapshot = null;
    this.error = null;
    this.lastOkAt = null;
    this.lastPollAt = null;
    this.running = false;
  }

  get configured() { return !!this.client; }

  async start() {
    if (!this.configured) return;
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      const cutoff = Date.now() - DAY_MS;
      for (const k of ['wan', 'lan']) this.history[k] = (saved.history?.[k] ?? []).filter((x) => Array.isArray(x) && x[0] > cutoff);
    } catch { /* first start */ }
    this.stopped = false;
    this.started = true;
    await this.poll();
    if (this.stopped) return;
    this.pollTimer = setInterval(() => this.poll(), this.intervalMs).unref();
    this.saveTimer = setInterval(() => this.save().catch((e) => console.error('[router] could not save traffic history:', e.message)), 10 * 60_000).unref();
  }

  /** Stops polling and saves the traffic history. */
  async stop() {
    this.stopped = true;
    clearInterval(this.pollTimer);
    clearInterval(this.saveTimer);
    if (this.started) await this.save().catch((e) => console.error('[router] could not save traffic history:', e.message));
    this.started = false;
  }

  async poll() {
    if (this.running) return;
    this.running = true;
    const now = Date.now();
    this.lastPollAt = now;
    try {
      const sys = await this.client.get([OID.sysDescr, OID.sysUpTime, OID.sysName]);
      const cols = await this.client.walkColumns([OID.ifDescr, OID.ifType, OID.ifSpeed, OID.ifOperStatus, OID.ifLastChange, OID.ifInOctets, OID.ifOutOctets]);
      let xcols = new Map();
      try { xcols = await this.client.walkColumns([OID.ifName, OID.ifHCInOctets, OID.ifHCOutOctets, OID.ifHighSpeed]); } catch { /* no IF-MIB ifXTable */ }
      this.ingest(now, sys, cols, xcols);
      if (this.error) console.log('[router] SNMP answers again');
      this.error = null;
      this.lastOkAt = now;
    } catch (e) {
      if (!this.error) console.error(`[router] SNMP poll failed: ${e.message}`);
      this.error = e.code === 'ETIMEDOUT' ? `No answer from ${this.routerIp}:161. Is the SNMP agent on and the community right?` : e.message;
      this.prev = null;
    } finally {
      this.running = false;
    }
  }

  /** Turns one poll's raw varbinds into the interface list and throughput samples. */
  ingest(now, sys, cols, xcols) {
    const uptime = num(sys.get(OID.sysUpTime));
    const col = (m, oid) => m.get(oid) ?? new Map();
    const descr = col(cols, OID.ifDescr);
    const counters = new Map();
    const ifaces = [];
    const prev = this.prev && uptime != null && this.prev.uptime != null && uptime >= this.prev.uptime ? this.prev : null;
    // The agent's own clock (sysUpTime, 1/100 s) times the counters better than the poll's wall clock.
    const dt = prev ? (uptime > prev.uptime ? (uptime - prev.uptime) / 100 : (now - prev.t) / 1000) : 0;
    for (const idx of descr.keys()) {
      const hcIn = big(col(xcols, OID.ifHCInOctets).get(idx));
      const hcOut = big(col(xcols, OID.ifHCOutOctets).get(idx));
      const is64 = hcIn != null && hcOut != null;
      const inC = is64 ? hcIn : big(col(cols, OID.ifInOctets).get(idx));
      const outC = is64 ? hcOut : big(col(cols, OID.ifOutOctets).get(idx));
      counters.set(idx, { in: inC, out: outC, is64 });
      const p = prev?.counters.get(idx);
      const usable = p && p.is64 === is64;
      const highSpeed = num(col(xcols, OID.ifHighSpeed).get(idx));
      const speed = highSpeed ? highSpeed * 1e6 : num(col(cols, OID.ifSpeed).get(idx));
      let inBps = usable ? counterRate(p.in, inC, dt, is64) : null;
      let outBps = usable ? counterRate(p.out, outC, dt, is64) : null;
      // A rate far above the link speed comes from a counter reset, not traffic.
      const cap = speed ? (speed / 8) * 1.5 : Infinity;
      if (inBps != null && inBps > cap) inBps = null;
      if (outBps != null && outBps > cap) outBps = null;
      const lastChange = num(col(cols, OID.ifLastChange).get(idx));
      ifaces.push({
        index: Number(idx),
        name: str(col(xcols, OID.ifName).get(idx)) || str(descr.get(idx)) || `if${idx}`,
        descr: str(descr.get(idx)),
        type: num(col(cols, OID.ifType).get(idx)),
        status: OPER[num(col(cols, OID.ifOperStatus).get(idx)) ?? 4] || 'unknown',
        speedBps: speed || null,
        // ifLastChange is sysUpTime (1/100 s) at the last status change; 0 = before the agent started.
        changedAt: uptime != null && lastChange != null && lastChange > 0 && lastChange <= uptime ? now - (uptime - lastChange) * 10 : null,
        inBps: inBps == null ? null : Math.round(inBps * 8),
        outBps: outBps == null ? null : Math.round(outBps * 8),
        inBytes: inC == null ? null : Number(inC),
        outBytes: outC == null ? null : Number(outC),
        counters: is64 ? 64 : 32,
      });
    }
    ifaces.sort((a, b) => a.index - b.index);
    const wan = pickInterface(ifaces, this.wanIf, WAN_NAMES);
    const lan = pickInterface(ifaces, '', LAN_NAMES);
    const cutoff = now - DAY_MS;
    for (const [key, i] of [['wan', wan], ['lan', lan]]) {
      if (i && i.inBps != null && i.outBps != null) this.history[key].push([now, i.inBps, i.outBps]);
      while (this.history[key].length && this.history[key][0][0] < cutoff) this.history[key].shift();
    }
    this.prev = { t: now, uptime, counters };
    this.snapshot = {
      at: now,
      sysDescr: str(sys.get(OID.sysDescr)), sysName: str(sys.get(OID.sysName)),
      uptimeSec: uptime == null ? null : Math.floor(uptime / 100),
      wan: wan?.name ?? null, lan: lan?.name ?? null, interfaces: ifaces,
    };
  }

  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify({ savedAt: Date.now(), history: this.history }));
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  status() {
    return {
      configured: this.configured, intervalSec: this.intervalMs / 1000, error: this.error,
      lastOkAt: this.lastOkAt, lastPollAt: this.lastPollAt, ...(this.snapshot ?? {}),
      history: this.history,
    };
  }

  /** WAN state for the health checks: up/down from ifOperStatus, or null without data. */
  wanStatus() {
    if (!this.snapshot || this.error) return null;
    const w = this.snapshot.interfaces.find((i) => i.name === this.snapshot.wan);
    return w ? w.status : null;
  }
}

/** The interface named by `override`, else the first name pattern match that is up, else the first match. */
export function pickInterface(ifaces, override, patterns) {
  if (override) return ifaces.find((i) => i.name === override || i.descr === override) ?? null;
  for (const re of patterns) {
    const matches = ifaces.filter((i) => re.test(i.name) || re.test(i.descr ?? ''));
    const up = matches.find((i) => i.status === 'up');
    if (up || matches.length) return up ?? matches[0];
  }
  return null;
}
