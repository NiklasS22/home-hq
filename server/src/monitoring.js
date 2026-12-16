// Monitoring for the dashboard's Monitoring tab: periodic health checks with a 24 h in-memory history,
// tails of the Home HQ log files (start.ps1 setup only) and Keycloak security events parsed from keycloak.log.
import fs from 'node:fs/promises';
import path from 'node:path';

const DAY_MS = 24 * 3600_000;
const STATUS_CODE = { up: 0, degraded: 1, down: 2 };
const CODE_STATUS = ['up', 'degraded', 'down'];
const MAX_LINK_TARGETS = 30;

/** Runs one check per target every `intervalMs` and keeps the last 24 h of results per target. */
export class HealthMonitor {
  /**
   * @param {object} opts
   * @param {() => Promise<{id: string, name: string, kind: string, check: () => Promise<{status: 'up'|'degraded'|'down', ms: number|null, code?: number, error?: string}>}[]>} opts.targets
   * @param {string} opts.dataDir history is saved to DATA_DIR/monitoring-history.json so restarts keep it
   */
  constructor({ targets, dataDir, intervalMs = 60_000 }) {
    this.targets = targets;
    this.file = path.join(dataDir, 'monitoring-history.json');
    this.intervalMs = intervalMs;
    this.state = new Map(); // id -> { name, kind, last, since, samples: [t, statusCode, ms][] }
    this.lastRun = null;
    this.running = false;
  }

  async start() {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      const cutoff = Date.now() - DAY_MS;
      for (const [id, s] of Object.entries(saved.targets ?? {})) {
        if (!Array.isArray(s.samples)) continue;
        this.state.set(id, { ...s, samples: s.samples.filter((x) => Array.isArray(x) && x[0] > cutoff) });
      }
    } catch { /* no history yet */ }
    await this.run();
    setInterval(() => this.run(), this.intervalMs).unref();
    setInterval(() => this.save().catch((e) => console.error('[monitoring] could not save history:', e.message)), 10 * 60_000).unref();
  }

  async run() {
    if (this.running) return;
    this.running = true;
    try {
      const targets = await this.targets();
      const now = Date.now();
      const cutoff = now - DAY_MS;
      const results = await Promise.all(targets.map(async (t) => {
        try { return [t, await t.check()]; } catch (e) { return [t, { status: 'down', ms: null, error: e.message }]; }
      }));
      for (const [t, r] of results) {
        const prev = this.state.get(t.id);
        const s = prev ?? { samples: [] };
        if (!prev || prev.last?.status !== r.status) s.since = now;
        Object.assign(s, { name: t.name, kind: t.kind, last: { ...r, at: now } });
        s.samples.push([now, STATUS_CODE[r.status] ?? 2, r.ms ?? null]);
        while (s.samples.length && s.samples[0][0] < cutoff) s.samples.shift();
        this.state.set(t.id, s);
      }
      const active = new Set(targets.map((t) => t.id));
      for (const id of this.state.keys()) if (!active.has(id)) this.state.delete(id);
      this.lastRun = now;
    } finally {
      this.running = false;
    }
  }

  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify({ savedAt: Date.now(), targets: Object.fromEntries(this.state) }));
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  snapshot() {
    const now = Date.now();
    const services = [...this.state.entries()].map(([id, s]) => {
      const hours = Array.from({ length: 24 }, () => []);
      for (const [t, code] of s.samples) {
        const i = 23 - Math.floor((now - t) / 3600_000);
        if (i >= 0 && i < 24) hours[i].push(code);
      }
      const ok = s.samples.filter((x) => x[1] !== 2).length;
      return {
        id,
        name: s.name,
        kind: s.kind,
        status: s.last?.status ?? 'down',
        ms: s.last?.ms ?? null,
        code: s.last?.code ?? null,
        error: s.last?.error ?? null,
        checkedAt: s.last?.at ?? null,
        since: s.since ?? null,
        uptime24h: s.samples.length ? Math.round((ok / s.samples.length) * 10_000) / 100 : null,
        history: hours.map(bucketStatus),
      };
    });
    return { intervalSec: this.intervalMs / 1000, checkedAt: this.lastRun, services };
  }
}

function bucketStatus(codes) {
  if (!codes.length) return 'none';
  const down = codes.filter((c) => c === 2).length;
  if (down * 2 > codes.length) return 'down';
  return down || codes.some((c) => c === 1) ? 'degraded' : 'up';
}

/** HTTP check: any answer below 500 is up, 5xx is degraded, no answer is down. */
export async function httpCheck(url, timeoutMs = 3000) {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    res.body?.cancel().catch(() => {});
    return { status: res.status >= 500 ? 'degraded' : 'up', code: res.status, ms: Date.now() - started };
  } catch (e) {
    return { status: 'down', ms: null, error: e.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000}s` : 'unreachable' };
  }
}

/** Service links from services.json as check targets, deduplicated by URL. */
export function linkTargets(services) {
  const seen = new Set();
  const out = [];
  for (const g of services?.groups ?? []) {
    for (const item of g.items ?? []) {
      if (!item?.url || item.probe === false || seen.has(item.url) || out.length >= MAX_LINK_TARGETS) continue;
      seen.add(item.url);
      out.push({ id: `link:${item.url}`, name: String(item.name ?? item.url), kind: String(g.name ?? 'Link'), check: () => httpCheck(item.url) });
    }
  }
  return out;
}

// ---------- logs ----------

/** The only files the logs endpoint reads, relative to HOME_HQ_ROOT\.local\logs. */
export const LOG_SOURCES = [
  { id: 'api', label: 'Home HQ API', file: 'api.log', level: 'info' },
  { id: 'api.err', label: 'Home HQ API (stderr)', file: 'api.err.log', level: 'error' },
  { id: 'keycloak', label: 'Keycloak', file: 'keycloak.log', level: 'info' },
  { id: 'keycloak.err', label: 'Keycloak (stderr)', file: 'keycloak.err.log', level: 'error' },
];
export const LEVELS = ['debug', 'info', 'warn', 'error'];
const TAIL_BYTES = 512 * 1024;
const MAX_LINE_CHARS = 2000;
export const MAX_LINES = 500;

const SECRET_KEYS = 'KC_BOOTSTRAP_ADMIN_PASSWORD|KEYCLOAK_ADMIN_PASSWORD|POSTGRES_PASSWORD|HOME_HQ_HOOK_TOKEN|HOME_HQ_USERS_CLIENT_SECRET|GITHUB_TOKEN|ZIGBEE2MQTT_TOKEN|'
  + 'client_secret|access_token|refresh_token|id_token|auth_token|api[_-]?key|password|passwd|pwd|secret|token|credential|authorization|cookie';
const MASKS = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***'],
  [new RegExp(`\\b(${SECRET_KEYS})(["']?\\s*[=:]\\s*)("[^"]*"|'[^']*')`, 'gi'), '$1$2"***"'],
  [new RegExp(`\\b(${SECRET_KEYS})(["']?\\s*[=:]\\s*["']?)[^\\s"',&;]+`, 'gi'), '$1$2***'],
  [/([?&](?:code|state|session_state)=)[^&\s"']+/g, '$1***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '***'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '***'],
  // Home HQ node tokens and pairing codes (ADR 0004).
  [/\bhhqn_[A-Za-z0-9_]+/g, 'hhqn_***'],
  [/\b[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}\b/g, '*****-*****'],
  [/\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g, '***'],
];

/** Replaces anything that looks like a token, password or other secret with ***. */
export function maskSecrets(text) {
  let out = String(text);
  for (const [re, sub] of MASKS) out = out.replace(re, sub);
  return out;
}

/** Reads at most the last `maxBytes` of a file and returns its complete lines. */
export async function readTailLines(file, maxBytes = TAIL_BYTES) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    if (start > 0) lines.shift();
    return { lines: lines.filter((l) => l.trim()), size, truncated: start > 0 };
  } finally {
    await fh.close();
  }
}

const ISO_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s+(DEBUG|INFO|WARN|ERROR)\s+(.*)$/;
// Keycloak (Quarkus) console format, local time without zone: "2026-12-14 19:49:52,102 INFO  [category] (thread) message".
const KC_LINE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d),(\d+)\s+(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\s+(.*)$/;

function normLevel(l) {
  const u = l.toUpperCase();
  if (u === 'TRACE' || u === 'DEBUG') return 'debug';
  if (u === 'WARN' || u === 'WARNING') return 'warn';
  if (u === 'ERROR' || u === 'FATAL') return 'error';
  return 'info';
}

/** Parses log lines into entries; lines without a header (stack traces) continue the previous entry's level and time. */
export function parseLogLines(lines, source, defaultLevel) {
  const out = [];
  let prev = null;
  for (const raw of lines) {
    let t = null; let level = null; let msg = raw;
    let m = ISO_LINE.exec(raw);
    if (m) { t = Date.parse(m[1]); level = normLevel(m[2]); msg = m[3]; }
    else if ((m = KC_LINE.exec(raw))) { t = new Date(`${m[1]}T${m[2]}.${m[3].slice(0, 3)}`).getTime(); level = normLevel(m[4]); msg = m[5]; }
    else if (prev && /^\s/.test(raw)) { t = prev.t; level = prev.level; }
    const entry = { t, source, level: level ?? defaultLevel, msg: maskSecrets(msg.slice(0, MAX_LINE_CHARS)) };
    out.push(entry);
    prev = entry;
  }
  return out;
}

/**
 * Tail of the allowlisted log files plus in-memory sources, filtered by source, minimum level and text.
 * @param {string|null} logsDir HOME_HQ_ROOT\.local\logs, or null when not running via start.ps1
 * @param {{id: string, label: string, entries: {t: number, level: string, msg: string}[]}[]} [extra] in-memory sources (Zigbee2MQTT)
 */
export async function readLogs(logsDir, { sources, minLevel = 'debug', q = '', limit = 300, extra = [] } = {}) {
  const want = (id) => !sources?.length || sources.includes(id);
  const minIdx = Math.max(0, LEVELS.indexOf(minLevel));
  const needle = q.toLowerCase();
  const info = [];
  let all = [];
  let n = 0;
  for (const s of LOG_SOURCES) {
    if (!logsDir) { info.push({ id: s.id, label: s.label, available: false, error: 'not available in this setup' }); continue; }
    if (!want(s.id)) { info.push({ id: s.id, label: s.label, available: true }); continue; }
    try {
      const { lines, size, truncated } = await readTailLines(path.join(logsDir, s.file));
      info.push({ id: s.id, label: s.label, available: true, size, truncated });
      // Lines without a timestamp sort with the last timestamped line before them in the same file.
      let lastT = 0;
      all = all.concat(parseLogLines(lines, s.id, s.level).map((e) => {
        if (e.t != null) lastT = e.t;
        return { ...e, sortT: lastT, n: n++ };
      }));
    } catch (e) {
      info.push({ id: s.id, label: s.label, available: false, error: e.code === 'ENOENT' ? 'file not found' : 'cannot be read' });
    }
  }
  for (const x of extra) {
    info.push({ id: x.id, label: x.label, available: true });
    if (!want(x.id)) continue;
    all = all.concat(x.entries.map((e) => ({
      t: e.t, source: x.id, level: normLevel(e.level), msg: maskSecrets(String(e.msg).slice(0, MAX_LINE_CHARS)), sortT: e.t, n: n++,
    })));
  }
  const filtered = all.filter((e) =>
    LEVELS.indexOf(e.level) >= minIdx && (!needle || `${e.source} ${e.msg}`.toLowerCase().includes(needle)));
  filtered.sort((a, b) => a.sortT - b.sortT || a.n - b.n);
  const lines = filtered.slice(-Math.min(Math.max(1, limit), MAX_LINES)).map(({ n, sortT, ...e }) => e);
  return {
    available: !!logsDir,
    message: logsDir ? undefined
      : 'Log files are only available when Home HQ runs on Windows via start.ps1. With Docker use "docker compose logs api keycloak".',
    sources: info, lines, matched: filtered.length,
  };
}

// ---------- Keycloak security events ----------

const KV = /(\w+)="((?:[^"\\]|\\.)*)"|(\w+)=([^,\s]+)/g;
const TITLES = {
  LOGIN: 'Login', LOGIN_ERROR: 'Failed login', LOGOUT: 'Logout', REGISTER: 'New user registered', REGISTER_ERROR: 'Registration failed',
  UPDATE_PASSWORD: 'Password changed', UPDATE_PASSWORD_ERROR: 'Password change failed', UPDATE_CREDENTIAL: 'Credential changed',
  RESET_PASSWORD: 'Password reset requested', RESET_PASSWORD_ERROR: 'Password reset failed', REMOVE_TOTP: 'OTP removed',
  UPDATE_TOTP: 'OTP set up', DELETE_ACCOUNT: 'Account deleted', IDENTITY_PROVIDER_LOGIN_ERROR: 'External login failed',
  CLIENT_LOGIN_ERROR: 'Client login failed', PERMISSION_TOKEN_ERROR: 'Permission token error',
};
// Token housekeeping, logged on every refresh: not interesting as a security event.
const SKIP = new Set(['CODE_TO_TOKEN', 'REFRESH_TOKEN', 'INTROSPECT_TOKEN', 'USER_INFO_REQUEST', 'TOKEN_EXCHANGE', 'CLIENT_LOGIN']);
const FAILED_LOGIN_BURST = 5;
const BURST_WINDOW_MS = 15 * 60_000;

function severity(type) {
  if (type === 'DELETE_ACCOUNT' || type === 'REMOVE_TOTP') return 'high';
  if (type.endsWith('_ERROR') || type.startsWith('UPDATE_') || type.startsWith('RESET_')) return 'medium';
  return 'low';
}

/** Keycloak events from the jboss-logging event listener lines ("[org.keycloak.events] ... type=..."). */
export function parseKeycloakEvents(entries) {
  const events = [];
  for (const e of entries) {
    if (!e.msg.includes('[org.keycloak.events]')) continue;
    const f = {};
    for (const m of e.msg.matchAll(KV)) f[m[1] ?? m[3]] = m[2] ?? m[4];
    const type = f.type;
    if (!type || SKIP.has(type)) continue;
    const who = f.username && f.username !== 'null' ? f.username : f.userId && f.userId !== 'null' ? `user ${f.userId.slice(0, 8)}` : null;
    const detail = [who && `"${who}"`, f.error && f.error.replace(/_/g, ' '), f.clientId && `client ${f.clientId}`, f.realmName && `realm ${f.realmName}`]
      .filter(Boolean).join(' · ');
    events.push({ at: e.t, type, severity: severity(type), title: TITLES[type] ?? type, detail, ip: f.ipAddress ?? null, source: 'Keycloak', user: who });
  }
  return events;
}

/** Adds one high event per user (or IP) with FAILED_LOGIN_BURST failed logins of `type` inside BURST_WINDOW_MS. */
export function flagFailedLoginBursts(events, type = 'LOGIN_ERROR') {
  const groups = new Map();
  for (const e of events) {
    if (e.type !== type || e.at == null) continue;
    const key = e.user ?? e.ip ?? '?';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const bursts = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => a.at - b.at);
    let start = 0;
    for (let end = 0; end < list.length; end++) {
      while (list[end].at - list[start].at > BURST_WINDOW_MS) start++;
      if (end - start + 1 >= FAILED_LOGIN_BURST) {
        const ips = [...new Set(list.slice(start, end + 1).map((x) => x.ip).filter(Boolean))];
        bursts.push({ at: list[end].at, type: `${type}_BURST`, severity: 'high', title: 'Repeated failed logins',
          detail: `${end - start + 1} failed logins for ${key.startsWith('user ') ? key : `"${key}"`} within 15 min`, ip: ips.join(', ') || null, source: list[end].source });
        start = end + 1;
      }
    }
  }
  return events.concat(bursts);
}

let eventsCache = { key: '', events: [] };

/** Security events from keycloak.log (start.ps1 setup only), newest first. */
export async function readSecurityEvents(logsDir) {
  if (!logsDir) {
    return { available: false, message: 'Keycloak events are read from .local\\logs\\keycloak.log, which only exists when Home HQ runs via start.ps1.', events: [] };
  }
  const file = path.join(logsDir, 'keycloak.log');
  let st;
  try { st = await fs.stat(file); } catch {
    return { available: false, message: 'keycloak.log not found. Start Home HQ with start.ps1 to collect Keycloak events.', events: [] };
  }
  const key = `${st.size}:${st.mtimeMs}`;
  if (eventsCache.key !== key) {
    const { lines } = await readTailLines(file, 4 * 1024 * 1024);
    const parsed = parseKeycloakEvents(parseLogLines(lines, 'keycloak', 'info'));
    eventsCache = { key, events: flagFailedLoginBursts(parsed).map(({ user, ...e }) => e).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 200) };
  }
  return { available: true, events: eventsCache.events };
}
