#!/usr/bin/env node
// Home HQ node agent (ADR 0004): enrolls with a one-time pairing code, sends heartbeats with metrics and pulls its
// declarative config from the hub. Plain ESM for Node.js 18.19+, no npm dependencies. The hub never makes this agent
// run anything: the only programs it starts are the fixed service queries in the "Watch" section.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGENT_VERSION = '1.0.0';
export const PROTOCOL = '1';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

// ---------------------------------------------------------------------------------------------------------------------
// State files
// ---------------------------------------------------------------------------------------------------------------------

export function defaultStateDir(platform = process.platform, env = process.env) {
  if (env.HOMEHQ_NODE_STATE_DIR) return env.HOMEHQ_NODE_STATE_DIR;
  if (platform === 'win32') return path.win32.join(env.ProgramData || 'C:\\ProgramData', 'HomeHQ', 'node');
  // systemd sets STATE_DIRECTORY from the unit's StateDirectory=.
  if (env.STATE_DIRECTORY) return env.STATE_DIRECTORY.split(':')[0];
  return '/var/lib/homehq-node';
}

export function statePaths(dir) {
  return {
    dir,
    credentials: path.join(dir, 'credentials.json'),
    config: path.join(dir, 'config.json'),
  };
}

/** Writes via a temporary file and rename, so a crash never leaves a half-written credential or config. */
export async function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fh = await fsp.open(tmp, 'wx', 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (e) {
      // Windows refuses the rename while a scanner briefly holds the target open.
      if (process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes(e.code) && attempt < 5) {
        await new Promise((r) => setTimeout(r, 100 * (attempt + 1)));
        continue;
      }
      await fsp.rm(tmp, { force: true });
      throw e;
    }
  }
}

export const writeJson = (file, value) => writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);

/** Returns the parsed file, null when it does not exist; throws on unreadable or broken files. */
export async function readJson(file) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hub client
// ---------------------------------------------------------------------------------------------------------------------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const TOKEN = /^hhqn_[A-Za-z0-9_-]{8,300}$/;

/** Normalises the hub URL; only https, or http for localhost during development. */
export function parseHubUrl(input) {
  let u;
  try {
    u = new URL(String(input ?? '').trim());
  } catch {
    throw new Error('The hub address must be a full URL such as https://homepc.example.ts.net');
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) {
    throw new Error('The hub address must start with https:// (http:// is only allowed for localhost)');
  }
  if (u.username || u.password) throw new Error('The hub address must not contain a user name or password');
  if (u.search || u.hash) throw new Error('The hub address must not contain ? or #');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export class HubError extends Error {
  constructor(status, code, message, retryAfter = null) {
    super(message);
    this.name = 'HubError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export class NetworkError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NetworkError';
  }
}

function describeFetchError(e, base) {
  const cause = e?.cause;
  const code = cause?.code ?? e?.code;
  const host = new URL(base).host;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `${host} did not answer in time`;
  if (/redirect/i.test(e?.message ?? '') || /redirect/i.test(cause?.message ?? '')) {
    return `${host} answered with a redirect; the agent follows none. Check the hub address.`;
  }
  if (typeof code === 'string' && /CERT|SSL|TLS|SELF_SIGNED/.test(code)) {
    return `The HTTPS certificate of ${host} was not accepted (${code})`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${host} was not found (DNS)`;
  if (code === 'ECONNREFUSED') return `${host} refused the connection`;
  return `${host} is not reachable (${code ?? cause?.message ?? e?.message ?? 'unknown error'})`;
}

const MAX_RESPONSE = 1024 * 1024;

/** Fetch wrapper: protocol header, bearer token, no redirects, JSON in and out, errors as HubError/NetworkError. */
export function createClient({ hubUrl, token = null, fetchImpl = globalThis.fetch, timeoutMs = 15 * SECOND }) {
  const base = parseHubUrl(hubUrl);
  let current = token;
  async function request(method, route, body) {
    const headers = {
      'Home-HQ-Node-Protocol': PROTOCOL,
      Accept: 'application/json',
      'User-Agent': `homehq-node/${AGENT_VERSION}`,
    };
    if (current) headers.Authorization = `Bearer ${current}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    let text;
    try {
      res = await fetchImpl(base + route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) {
      throw new NetworkError(describeFetchError(e, base));
    }
    if (text.length > MAX_RESPONSE) throw new HubError(res.status, 'bad_response', 'The hub answer was too large');
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after'));
      throw new HubError(
        res.status,
        typeof data?.code === 'string' ? data.code : null,
        typeof data?.error === 'string' ? data.error.slice(0, 300) : `The hub answered HTTP ${res.status}`,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      );
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new HubError(res.status, 'bad_response', 'The hub did not answer with JSON. Is the hub address right?');
    }
    return data;
  }
  return {
    base,
    request,
    setToken(t) {
      current = t;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Config (declarative values from the hub, ADR 0004 "Configuration")
// ---------------------------------------------------------------------------------------------------------------------

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];
export const SERVICE_NAME = /^[A-Za-z0-9@._-]{1,100}$/;
const MAX_SERVICES = 20;
const MAX_HTTP_CHECKS = 10;

export const DEFAULT_CONFIG = Object.freeze({
  heartbeatSeconds: null,
  metricsDisk: true,
  metricsTemperature: true,
  metricsBattery: true,
  watchServices: Object.freeze([]),
  httpChecks: Object.freeze([]),
  logLevel: 'info',
});

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Accepts a list or text separated by commas, spaces or new lines (the hub's settings fields are text). */
function listOf(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '');
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  throw 'must be a list';
}

export function checkLocalUrl(v) {
  if (typeof v !== 'string') throw 'must contain addresses';
  let u;
  try {
    u = new URL(v);
  } catch {
    throw `has an invalid address: ${v.slice(0, 100)}`;
  }
  if (!['http:', 'https:'].includes(u.protocol) || !LOCAL_HOSTS.has(u.hostname)) {
    throw `may only check http(s)://localhost or 127.0.0.1, not ${v.slice(0, 100)}`;
  }
  if (u.username || u.password) throw 'must not contain a user name or password';
  return u.href;
}

/**
 * Validates config values from the hub against the fields this agent knows. Unset values (null, '') take the default;
 * an unknown field is an error, so a newer hub setting never silently does nothing.
 */
export function validateConfig(values) {
  const out = { ...DEFAULT_CONFIG };
  if (values == null) return out;
  if (typeof values !== 'object' || Array.isArray(values)) throw new ConfigError('the config values are not an object');
  const errors = [];
  for (const [key, v] of Object.entries(values)) {
    if (v === null || v === undefined || v === '') continue;
    try {
      switch (key) {
        case 'heartbeatSeconds': {
          const n = typeof v === 'string' ? Number(v) : v;
          if (!Number.isInteger(n) || n < 15 || n > 300) throw 'must be a whole number from 15 to 300';
          out[key] = n;
          break;
        }
        case 'metricsDisk':
        case 'metricsTemperature':
        case 'metricsBattery':
          if (typeof v !== 'boolean') throw 'must be true or false';
          out[key] = v;
          break;
        case 'logLevel':
          if (!LOG_LEVELS.includes(v)) throw `must be one of ${LOG_LEVELS.join(', ')}`;
          out[key] = v;
          break;
        case 'watchServices': {
          const names = listOf(v);
          if (names.length > MAX_SERVICES) throw `may list at most ${MAX_SERVICES} services`;
          for (const n of names) if (typeof n !== 'string' || !SERVICE_NAME.test(n)) throw `has an invalid service name: ${String(n).slice(0, 100)}`;
          out[key] = [...new Set(names)];
          break;
        }
        case 'httpChecks': {
          const urls = listOf(v);
          if (urls.length > MAX_HTTP_CHECKS) throw `may list at most ${MAX_HTTP_CHECKS} addresses`;
          out[key] = [...new Set(urls.map(checkLocalUrl))];
          break;
        }
        default:
          throw 'is not a setting this agent version knows (update the agent)';
      }
    } catch (msg) {
      errors.push(`${key.slice(0, 60)} ${msg}`);
    }
  }
  if (errors.length) throw new ConfigError(errors.join('; '));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------------------------------------------------

const round1 = (n) => Math.round(n * 10) / 10;

function cpuTotals(cpus) {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    for (const [k, v] of Object.entries(c.times)) {
      total += v;
      if (k === 'idle') idle += v;
    }
  }
  return { idle, total };
}

/** CPU use in percent since the previous call (the first call measures since boot). */
export function createCpuSampler(cpusFn = os.cpus) {
  let prev = { idle: 0, total: 0 };
  return () => {
    const cur = cpuTotals(cpusFn());
    const idle = cur.idle - prev.idle;
    const total = cur.total - prev.total;
    prev = cur;
    return total > 0 ? round1(Math.min(100, Math.max(0, 100 * (1 - idle / total)))) : null;
  };
}

export async function readMemory({ platform = process.platform, root = '/' } = {}) {
  let total = os.totalmem();
  let available = os.freemem();
  if (platform === 'linux') {
    try {
      const text = await fsp.readFile(path.join(root, 'proc/meminfo'), 'utf8');
      const t = /^MemTotal:\s+(\d+) kB/m.exec(text);
      const a = /^MemAvailable:\s+(\d+) kB/m.exec(text);
      if (t) total = Number(t[1]) * 1024;
      if (a) available = Number(a[1]) * 1024;
    } catch {
      // Falls back to os.freemem(), which counts the page cache as used.
    }
  }
  const used = Math.max(0, total - available);
  return { totalBytes: total, usedBytes: used, percent: total > 0 ? round1((100 * used) / total) : null };
}

const REAL_FS = new Set([
  'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'zfs', 'jfs',
]);
const MAX_DISKS = 4;

/** Up to 4 mounts with real file systems ('/' first on Linux, drive letters on Windows). */
export async function listMounts({ platform = process.platform, root = '/' } = {}) {
  if (platform === 'win32') {
    const drives = [];
    for (let c = 67; c <= 90 && drives.length < MAX_DISKS; c++) {
      const d = `${String.fromCharCode(c)}:\\`;
      if (fs.existsSync(d)) drives.push(d);
    }
    return drives;
  }
  let text;
  try {
    text = await fsp.readFile(path.join(root, 'proc/self/mounts'), 'utf8');
  } catch {
    return ['/'];
  }
  const seen = new Set();
  const mounts = [];
  for (const line of text.split('\n')) {
    const [dev, rawMount, type] = line.split(' ');
    if (!dev || !rawMount || !REAL_FS.has(type)) continue;
    const mount = rawMount.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
    if (mount.startsWith('/boot') || seen.has(dev)) continue;
    seen.add(dev);
    mounts.push(mount);
  }
  mounts.sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : 0));
  return mounts.length ? mounts.slice(0, MAX_DISKS) : ['/'];
}

export async function readDisk(mount, statfs = fsp.statfs) {
  const s = await statfs(mount);
  const total = s.blocks * s.bsize;
  const used = (s.blocks - s.bfree) * s.bsize;
  const avail = s.bavail * s.bsize;
  return { mount, totalBytes: total, usedBytes: used, percent: used + avail > 0 ? round1((100 * used) / (used + avail)) : null };
}

/** Highest thermal zone in °C, or null when the machine exposes none. */
export async function readTemperature(root = '/') {
  const base = path.join(root, 'sys/class/thermal');
  let names;
  try {
    names = await fsp.readdir(base);
  } catch {
    return null;
  }
  let max = null;
  for (const n of names.filter((x) => x.startsWith('thermal_zone'))) {
    try {
      const v = Number((await fsp.readFile(path.join(base, n, 'temp'), 'utf8')).trim()) / 1000;
      if (Number.isFinite(v) && v > -40 && v < 150) max = max === null ? v : Math.max(max, v);
    } catch {
      // Some zones cannot be read without privileges.
    }
  }
  return max === null ? null : round1(max);
}

/** First battery from /sys/class/power_supply, or null. */
export async function readBattery(root = '/') {
  const base = path.join(root, 'sys/class/power_supply');
  let names;
  try {
    names = (await fsp.readdir(base)).sort();
  } catch {
    return null;
  }
  for (const n of names) {
    try {
      const type = (await fsp.readFile(path.join(base, n, 'type'), 'utf8')).trim();
      if (type !== 'Battery') continue;
      const percent = Number((await fsp.readFile(path.join(base, n, 'capacity'), 'utf8')).trim());
      let status = 'unknown';
      try {
        status = (await fsp.readFile(path.join(base, n, 'status'), 'utf8')).trim().toLowerCase();
      } catch {
        // status is optional
      }
      if (!Number.isFinite(percent)) continue;
      return { percent: Math.max(0, Math.min(100, percent)), charging: status === 'charging', status };
    } catch {
      // not a readable battery
    }
  }
  return null;
}

const SYSTEMCTL = ['/usr/bin/systemctl', '/bin/systemctl'];
const findSystemctl = () => SYSTEMCTL.find((p) => fs.existsSync(p)) ?? null;

/** Self-reported capability hints (ADR 0004): the hub only uses them to decide which settings to offer. */
export async function detectCapabilities({ platform = process.platform, root = '/', systemctl = findSystemctl() } = {}) {
  const caps = ['metrics.basic'];
  if (platform === 'linux' && (await readTemperature(root)) !== null) caps.push('metrics.temperature');
  if (platform === 'linux' && (await readBattery(root)) !== null) caps.push('metrics.battery');
  if (platform === 'linux' && systemctl) caps.push('watch.systemd');
  if (platform === 'win32') caps.push('watch.windows-service');
  caps.push('watch.http-local');
  return caps;
}

// ---------------------------------------------------------------------------------------------------------------------
// Watch: services and local HTTP checks
// ---------------------------------------------------------------------------------------------------------------------

/** Runs a program with fixed arguments and no shell; resolves with the exit code instead of throwing. */
export function runFile(file, args, { timeout = 5 * SECOND } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { shell: false, windowsHide: true, timeout, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export async function checkSystemdUnit(name, { run = runFile, systemctl = findSystemctl() } = {}) {
  if (!SERVICE_NAME.test(name)) return { kind: 'systemd', name, ok: false, state: 'invalid' };
  if (!systemctl) return { kind: 'systemd', name, ok: false, state: 'unsupported' };
  // "--" ends the options, so a name such as "-H" is never read as one.
  const r = await run(systemctl, ['show', '--property=LoadState,ActiveState,SubState', '--', name]);
  const props = Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  if (r.code !== 0 && !props.ActiveState) return { kind: 'systemd', name, ok: false, state: 'unknown' };
  if (props.LoadState === 'not-found') return { kind: 'systemd', name, ok: false, state: 'not-found' };
  return { kind: 'systemd', name, ok: props.ActiveState === 'active', state: props.ActiveState || 'unknown', detail: props.SubState || undefined };
}

const SC_STATE = /\b[1-7]\s+(STOPPED|START_PENDING|STOP_PENDING|RUNNING|CONTINUE_PENDING|PAUSE_PENDING|PAUSED)\b/;

export async function checkWindowsService(name, { run = runFile, env = process.env } = {}) {
  if (!SERVICE_NAME.test(name)) return { kind: 'windows-service', name, ok: false, state: 'invalid' };
  const sc = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'sc.exe');
  const r = await run(sc, ['query', name]);
  if (r.code === 1060) return { kind: 'windows-service', name, ok: false, state: 'not-found' };
  // The state keywords are the same in every Windows language; the labels around them are not.
  const m = SC_STATE.exec(r.stdout);
  if (!m) return { kind: 'windows-service', name, ok: false, state: 'unknown' };
  const state = m[1].toLowerCase().replace('_', '-');
  return { kind: 'windows-service', name, ok: state === 'running', state };
}

export async function checkHttp(url, { fetchImpl = globalThis.fetch, timeoutMs = 5 * SECOND } = {}) {
  const started = performance.now();
  try {
    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel().catch(() => {});
    return {
      kind: 'http',
      name: url,
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      ms: Math.round(performance.now() - started),
    };
  } catch (e) {
    const code = e?.cause?.code ?? e?.name ?? 'error';
    return { kind: 'http', name: url, ok: false, error: String(code).slice(0, 60) };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------------------------------------------------

/** Masks node tokens (ADR 0004: tokens never appear in logs). */
export const maskSecrets = (s) => String(s).replace(/hhqn_[A-Za-z0-9_-]+/g, 'hhqn_***');

const MAX_LOG = 1024 * 1024;

export function createLogger({ level = 'info', file = null, stream = process.stderr } = {}) {
  let current = LOG_LEVELS.indexOf(level);
  const write = (lvl, msg) => {
    if (LOG_LEVELS.indexOf(lvl) > current) return;
    const line = `${new Date().toISOString()} ${lvl.padEnd(5)} ${maskSecrets(msg)}\n`;
    stream?.write(line);
    if (!file) return;
    try {
      if (fs.statSync(file, { throwIfNoEntry: false })?.size > MAX_LOG) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch {
      // Logging must never stop the agent.
    }
  };
  return {
    error: (m) => write('error', m),
    warn: (m) => write('warn', m),
    info: (m) => write('info', m),
    debug: (m) => write('debug', m),
    setLevel(l) {
      if (LOG_LEVELS.includes(l)) current = LOG_LEVELS.indexOf(l);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------------------------------------------------

/** Abortable sleep. */
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Delay before retry n (1-based): exponential from 5-10 s up to 2.5-5 min, with jitter. */
export function backoffMs(n, random = Math.random) {
  const base = Math.min(5 * MINUTE, 10 * SECOND * 2 ** Math.max(0, n - 1));
  return Math.round(base / 2 + (random() * base) / 2);
}

export function normalizeCode(code) {
  const c = String(code ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
  if (!/^[0-9A-Z]{10}$/.test(c)) throw new Error('The pairing code must look like ABCDE-FGHJK (10 letters and digits)');
  return `${c.slice(0, 5)}-${c.slice(5)}`;
}

/** The hub accepts at most 63 characters of [A-Za-z0-9.-] as hostname. */
export const neutralHostname = (name = os.hostname()) => name.replace(/[^A-Za-z0-9.-]/g, '-').slice(0, 63) || 'node';

const clampSeconds = (n) => Math.min(300, Math.max(15, Math.round(n)));

function checkCredentials(c) {
  if (!c || typeof c !== 'object' || typeof c.nodeId !== 'string' || !TOKEN.test(c.token ?? '')) return null;
  try {
    return { ...c, hubUrl: parseHubUrl(c.hubUrl) };
  } catch {
    return null;
  }
}

export class Agent {
  /**
   * @param {object} o
   * @param {string} o.stateDir credentials.json and config.json (last known good) live here
   * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [o.sleep] injectable for tests
   */
  constructor({
    stateDir = defaultStateDir(),
    log = createLogger(),
    print = (line) => process.stdout.write(`${line}\n`),
    fetchImpl = globalThis.fetch,
    sleep: sleepFn = sleep,
    random = Math.random,
    platform = process.platform,
    root = '/',
    run = runFile,
    systemctl = platform === 'linux' ? findSystemctl() : null,
    statfs = fsp.statfs,
    cpus = os.cpus,
  } = {}) {
    Object.assign(this, { log, print, fetchImpl, sleep: sleepFn, random, platform, root, run, systemctl, statfs });
    this.paths = statePaths(stateDir);
    this.cpu = createCpuSampler(cpus);
    this.creds = null;
    this.client = null;
    this.config = { ...DEFAULT_CONFIG };
    this.appliedVersion = null;
    this.applyError = null;
    this.failedVersion = null;
    this.failures = 0;
    this.capabilities = null;
    this.mounts = null;
    this.hubHeartbeatSeconds = 30;
    this.notes = new Set();
    this.lastProbe = 0;
  }

  /** Logs a message once per state, so a long outage does not flood the log. */
  once(key, fn) {
    if (this.notes.has(key)) return;
    this.notes.add(key);
    fn();
  }

  async readCredentials() {
    let raw;
    try {
      raw = await readJson(this.paths.credentials);
    } catch (e) {
      this.log.error(`Cannot read ${this.paths.credentials}: ${e.message}`);
      return null;
    }
    if (raw === null) return null;
    const c = checkCredentials(raw);
    if (!c) this.log.error(`${this.paths.credentials} is damaged; run the install command again to re-enroll.`);
    return c;
  }

  useCredentials(c) {
    this.creds = c;
    this.client = createClient({ hubUrl: c.hubUrl, token: c.token, fetchImpl: this.fetchImpl });
  }

  /** Starts from the last config that was applied successfully, before the hub is reachable. */
  async loadLastKnownGood() {
    try {
      const saved = await readJson(this.paths.config);
      if (!saved) return;
      this.applyConfig(saved.version, validateConfig(saved.values));
      this.log.info(`Using the last known good config (version ${saved.version})`);
    } catch (e) {
      this.log.warn(`Ignoring the saved config: ${e.message}`);
    }
  }

  applyConfig(version, config) {
    this.config = config;
    this.appliedVersion = Number.isInteger(version) ? version : null;
    this.log.setLevel(config.logLevel);
  }

  async collect() {
    if (!this.capabilities) this.capabilities = await detectCapabilities({ platform: this.platform, root: this.root, systemctl: this.systemctl });
    const c = this.config;
    const metrics = { cpu: this.cpu(), memory: await readMemory({ platform: this.platform, root: this.root }) };
    if (this.platform !== 'win32') metrics.load = os.loadavg().map((n) => Math.round(n * 100) / 100);
    if (c.metricsDisk) {
      this.mounts ??= await listMounts({ platform: this.platform, root: this.root });
      metrics.disks = [];
      for (const m of this.mounts) {
        try {
          metrics.disks.push(await readDisk(m, this.statfs));
        } catch {
          // A mount hidden by the sandbox (ProtectHome) or removed since start.
        }
      }
    }
    if (c.metricsTemperature && this.platform === 'linux') {
      const t = await readTemperature(this.root);
      if (t !== null) metrics.temperature = t;
    }
    if (c.metricsBattery && this.platform === 'linux') {
      const b = await readBattery(this.root);
      if (b) metrics.battery = b;
    }
    const services = [];
    for (const name of c.watchServices) {
      if (this.platform === 'win32') services.push(await checkWindowsService(name, { run: this.run }));
      else services.push(await checkSystemdUnit(name, { run: this.run, systemctl: this.systemctl }));
    }
    for (const url of c.httpChecks) services.push(await checkHttp(url, { fetchImpl: this.fetchImpl }));
    return { metrics, services };
  }

  async heartbeat() {
    const { metrics, services } = await this.collect();
    const body = {
      agentVersion: AGENT_VERSION,
      appliedVersion: this.appliedVersion,
      uptime: Math.round(os.uptime()),
      metrics,
      services,
    };
    if (this.applyError) body.applyError = this.applyError;
    const res = await this.client.request('POST', '/api/node-agent/heartbeat', body);
    if (Number.isFinite(res.heartbeatSeconds)) this.hubHeartbeatSeconds = clampSeconds(res.heartbeatSeconds);
    return res;
  }

  intervalMs() {
    return clampSeconds(this.config.heartbeatSeconds ?? this.hubHeartbeatSeconds) * SECOND;
  }

  async rotate() {
    const res = await this.client.request('POST', '/api/node-agent/rotate');
    if (!TOKEN.test(res.token ?? '')) throw new HubError(200, 'bad_response', 'The hub sent no valid token');
    const next = { ...this.creds, token: res.token, rotatedAt: new Date().toISOString() };
    // Saved before first use: the hub accepts the old token until the new one is used.
    await writeJson(this.paths.credentials, next);
    this.creds = next;
    this.client.setToken(res.token);
    this.log.info('Rotated the node credential');
  }

  async pullConfig() {
    const res = await this.client.request('GET', '/api/node-agent/config');
    if (!Number.isInteger(res.version)) throw new HubError(200, 'bad_response', 'The hub sent a config without a version');
    try {
      const config = validateConfig(res.values);
      await writeJson(this.paths.config, { version: res.version, values: res.values ?? {}, appliedAt: new Date().toISOString() });
      this.applyConfig(res.version, config);
      this.applyError = null;
      this.failedVersion = null;
      this.log.info(`Applied config version ${res.version}`);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      this.applyError = `Config version ${res.version} was not applied: ${e.message}`.slice(0, 500);
      this.failedVersion = res.version;
      this.log.warn(this.applyError);
    }
  }

  async markRevoked() {
    const next = { ...this.creds, revokedAt: new Date().toISOString() };
    try {
      await writeJson(this.paths.credentials, next);
    } catch (e) {
      this.log.error(`Cannot write ${this.paths.credentials}: ${e.message}`);
    }
    this.creds = next;
  }

  /** One step of the run loop; returns the delay before the next one. */
  async cycle() {
    if (!this.creds || this.creds.revokedAt) {
      const fresh = await this.readCredentials();
      if (!fresh) {
        this.once('unenrolled', () => this.log.warn('Not enrolled with Home HQ yet: run the install command from the dashboard (Setup, Add node).'));
        return MINUTE;
      }
      if (fresh.revokedAt) {
        this.once(`removed:${fresh.revokedAt}`, () => this.log.error('This node was removed from Home HQ. Run the install command from the dashboard again to re-enroll. Checking once an hour.'));
        const wait = this.lastProbe + HOUR - Date.now();
        if (this.creds?.revokedAt && wait > 0) return wait;
        this.lastProbe = Date.now();
      }
      if (fresh.token !== this.creds?.token || fresh.hubUrl !== this.creds?.hubUrl) this.notes.clear();
      this.useCredentials(fresh);
    }
    try {
      const res = await this.heartbeat();
      this.failures = 0;
      this.notes.delete('unreachable');
      if (this.creds.revokedAt) {
        const { revokedAt, ...rest } = this.creds;
        await writeJson(this.paths.credentials, rest);
        this.creds = rest;
        this.log.info('Home HQ accepts this node again');
      }
      if (res.state === 'pending') this.once('pending', () => this.log.info('Waiting for approval in Home HQ'));
      if (res.rotate === true) {
        try {
          await this.rotate();
        } catch (e) {
          if (e instanceof HubError && e.status === 401) throw e;
          this.log.warn(`Credential rotation failed, retrying with the next heartbeat: ${e.message}`);
        }
      }
      const v = res.configVersion;
      if (res.state === 'active' && Number.isInteger(v) && v !== this.appliedVersion && v !== this.failedVersion) await this.pullConfig();
      return this.intervalMs();
    } catch (e) {
      return this.handleError(e);
    }
  }

  async handleError(e) {
    if (e instanceof HubError) {
      if (e.status === 401) {
        if (!this.creds.revokedAt) await this.markRevoked();
        this.once(`removed:${this.creds.revokedAt}`, () => this.log.error('This node was removed from Home HQ. Run the install command from the dashboard again to re-enroll. Checking once an hour.'));
        this.lastProbe = Date.now();
        return HOUR;
      }
      if (e.status === 403 && e.code === 'pending') return this.intervalMs();
      if (e.status === 403) {
        this.once('disabled', () => this.log.warn(`Home HQ refuses this node (${e.code ?? 'forbidden'}): ${e.message}. Checking every 5 minutes.`));
        return 5 * MINUTE;
      }
      if (e.status === 426) {
        this.once('protocol', () => this.log.error(`This agent version does not match the hub: ${e.message}. Run the install command from the dashboard to update it.`));
        return HOUR;
      }
      if (e.status === 429) return Math.max(this.intervalMs(), (e.retryAfter ?? 0) * SECOND);
      this.notes.delete('disabled');
    }
    if (!(e instanceof HubError) && !(e instanceof NetworkError)) this.log.error(`Unexpected error: ${e?.stack ?? e}`);
    this.failures += 1;
    const delay = backoffMs(this.failures, this.random);
    const msg = `Hub not reachable: ${e.message}. Retrying in ${Math.round(delay / SECOND)} s`;
    if (this.failures === 1 || (this.failures & (this.failures - 1)) === 0) this.log.warn(msg);
    else this.log.debug(msg);
    return delay;
  }

  async run({ signal } = {}) {
    this.log.info(`Home HQ node agent ${AGENT_VERSION} starting (state in ${this.paths.dir})`);
    await this.loadLastKnownGood();
    while (!signal?.aborted) {
      let delay;
      try {
        delay = await this.cycle();
      } catch (e) {
        this.log.error(`Unexpected error: ${e?.stack ?? e}`);
        delay = MINUTE;
      }
      await this.sleep(delay, signal);
    }
    this.log.info('Stopped');
  }

  /**
   * Enrolls with a pairing code, prints the verification number and waits for approval. Keeps an existing identity
   * for the same hub unless the hub no longer accepts it.
   */
  async enroll({ hubUrl, code, waitMs = 11 * MINUTE, pollMs = 12 * SECOND } = {}) {
    const hub = parseHubUrl(hubUrl);
    const existing = await this.readCredentials();
    if (existing && !existing.revokedAt && existing.hubUrl === hub) {
      this.useCredentials(existing);
      try {
        const res = await this.heartbeat();
        if (res.state === 'active') {
          this.print(`Already enrolled as ${existing.nodeId}; keeping this identity.`);
          return { status: 'kept', nodeId: existing.nodeId };
        }
        this.print(`Enrolled as ${existing.nodeId}, still waiting for approval in Home HQ.`);
        return await this.waitForApproval({ waitMs, pollMs });
      } catch (e) {
        if (!(e instanceof HubError && e.status === 401)) {
          this.print(`Already enrolled as ${existing.nodeId}; the hub could not confirm it now (${e.message}). Keeping this identity.`);
          return { status: 'kept', nodeId: existing.nodeId };
        }
        this.print('Home HQ no longer knows this node; enrolling again.');
      }
    }
    const pairing = normalizeCode(code);
    const capabilities = await detectCapabilities({ platform: this.platform, root: this.root, systemctl: this.systemctl });
    const client = createClient({ hubUrl: hub, fetchImpl: this.fetchImpl });
    let res;
    try {
      res = await client.request('POST', '/api/node-agent/enroll', {
        code: pairing,
        hostname: neutralHostname(),
        platform: this.platform,
        arch: os.arch(),
        agentVersion: AGENT_VERSION,
        capabilities,
      });
    } catch (e) {
      if (e instanceof HubError && e.code === 'pairing_expired') throw new Error('The pairing code has expired or was already used. Get a new command from the dashboard.');
      if (e instanceof HubError && e.status === 401) throw new Error('The pairing code is not valid. Copy the command from the dashboard again.');
      if (e instanceof HubError && e.code === 'enrollment_paused') throw new Error('Home HQ paused enrollment after too many wrong codes. Wait 15 minutes and get a new command from the dashboard.');
      if (e instanceof HubError && e.code === 'enrollment_disabled') throw new Error('Adding nodes is switched off in Home HQ (Setup, Nodes).');
      throw new Error(`Enrollment failed: ${e.message}`);
    }
    if (typeof res.nodeId !== 'string' || !TOKEN.test(res.token ?? '')) throw new Error('Enrollment failed: the hub sent no node id or token');
    const creds = {
      hubUrl: hub,
      hubId: typeof res.hubId === 'string' ? res.hubId : null,
      nodeId: res.nodeId,
      token: res.token,
      enrolledAt: new Date().toISOString(),
    };
    await writeJson(this.paths.credentials, creds);
    // Config saved for an earlier identity does not belong to this node.
    await fsp.rm(this.paths.config, { force: true });
    if (Number.isFinite(res.heartbeatSeconds)) this.hubHeartbeatSeconds = clampSeconds(res.heartbeatSeconds);
    this.useCredentials(creds);
    this.print('');
    this.print(`  Verification number: ${res.verification}`);
    this.print('');
    this.print('  In Home HQ, check that the dashboard shows the same number, then click Approve.');
    this.print('');
    return this.waitForApproval({ waitMs, pollMs });
  }

  async waitForApproval({ waitMs, pollMs }) {
    const deadline = Date.now() + waitMs;
    this.print('Waiting for approval ...');
    while (Date.now() < deadline) {
      await this.sleep(pollMs);
      try {
        const res = await this.heartbeat();
        if (res.state === 'active') {
          this.print(`Approved. This machine is node ${this.creds.nodeId}.`);
          return { status: 'approved', nodeId: this.creds.nodeId };
        }
      } catch (e) {
        if (e instanceof HubError && (e.status === 401 || e.status === 403) && e.code !== 'pending') {
          await fsp.rm(this.paths.credentials, { force: true });
          throw new Error('Home HQ rejected this node or the approval timed out. Get a new command from the dashboard and run it again.');
        }
        this.log.debug(`Still waiting: ${e.message}`);
      }
    }
    await fsp.rm(this.paths.credentials, { force: true });
    throw new Error('Not approved within 10 minutes. Get a new command from the dashboard and run it again.');
  }

  /** 0 when enrolled and not removed, 3 otherwise. */
  async status() {
    const c = await this.readCredentials();
    if (!c) {
      this.print('Not enrolled.');
      return 3;
    }
    if (c.revokedAt) {
      this.print(`Node ${c.nodeId} was removed from Home HQ at ${c.revokedAt}; run the install command again.`);
      return 3;
    }
    this.print(`Enrolled as ${c.nodeId} with ${c.hubUrl}.`);
    return 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------------------------------

const USAGE = `Home HQ node agent ${AGENT_VERSION}

Usage:
  node homehq-node.mjs enroll --hub <https://hub> --code <ABCDE-FGHJK> [--state-dir <dir>]
  node homehq-node.mjs run [--state-dir <dir>] [--log-file <file>]
  node homehq-node.mjs status [--state-dir <dir>]
  node homehq-node.mjs version

Normally run by install.sh or install.ps1; see node-agent/README.md.`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const m = /^--(hub|code|state-dir|log-file)$/.exec(rest[i]);
    if (!m || i + 1 >= rest.length) throw new Error(`Unknown or incomplete option: ${rest[i]}`);
    opts[m[1]] = rest[++i];
  }
  return { command, opts };
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n\n${USAGE}\n`);
    return 2;
  }
  const { command, opts } = parsed;
  const stateDir = opts['state-dir'] ?? defaultStateDir();
  if (command === 'version') {
    process.stdout.write(`${AGENT_VERSION}\n`);
    return 0;
  }
  if (command === 'status') return new Agent({ stateDir }).status();
  if (command === 'enroll') {
    if (!opts.hub || !opts.code) {
      process.stderr.write(`enroll needs --hub and --code\n\n${USAGE}\n`);
      return 2;
    }
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    try {
      await new Agent({ stateDir, log: createLogger({ level: 'warn' }) }).enroll({ hubUrl: opts.hub, code: opts.code });
      return 0;
    } catch (e) {
      process.stderr.write(`${maskSecrets(e.message)}\n`);
      return 1;
    }
  }
  if (command === 'run') {
    const agent = new Agent({ stateDir, log: createLogger({ file: opts['log-file'] ?? null }) });
    const ac = new AbortController();
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => ac.abort());
    await agent.run({ signal: ac.signal });
    return 0;
  }
  process.stdout.write(`${USAGE}\n`);
  return command ? 2 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
