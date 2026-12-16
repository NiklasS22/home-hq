// Heartbeat bodies and node metrics (ADR 0004, "Heartbeat, capabilities and metrics"). A node may be compromised, so
// every field is checked on its own: numbers out of range become null, strings are clipped, unknown keys are dropped.
import fs from 'node:fs/promises';
import path from 'node:path';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
export const HISTORY_POINTS = 24 * 60;
const MAX_DISKS = 4;
const MAX_SERVICES = 30; // agent: 20 watched services + 10 HTTP checks

const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\0-\x1f\x7f]/g, '').slice(0, n) : null);
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const obj = (v) => (v != null && typeof v === 'object' && !Array.isArray(v) ? v : null);
const pct = (v) => (num(v, 0, 100) == null ? null : Math.round(v * 10) / 10);
const BYTES = Number.MAX_SAFE_INTEGER;

function memory(v) {
  const m = obj(v);
  return m && { totalBytes: num(m.totalBytes, 0, BYTES), usedBytes: num(m.usedBytes, 0, BYTES), percent: pct(m.percent) };
}

function battery(v) {
  const b = obj(v);
  return b && { percent: pct(b.percent), charging: bool(b.charging), status: clip(b.status, 20) };
}

function service(v) {
  const s = obj(v);
  if (!s || typeof s.name !== 'string') return null;
  if (s.kind === 'http') {
    return { kind: 'http', name: clip(s.name, 200), ok: s.ok === true, status: int(s.status, 100, 599), ms: num(s.ms, 0, 600_000), error: clip(s.error, 200) };
  }
  if (s.kind !== 'systemd' && s.kind !== 'windows-service') return null;
  return { kind: s.kind, name: clip(s.name, 100), ok: s.ok === true, state: clip(s.state, 40), detail: clip(s.detail, 200) };
}

/**
 * Checks a heartbeat body (README "Heartbeat body"). Throws only when the body is not an object; anything else that
 * is wrong is dropped field by field, so one bad reading does not hide the rest.
 */
export function parseHeartbeat(body) {
  const b = obj(body);
  if (!b) throw Object.assign(new Error('body must be a JSON object'), { code: 'invalid_request' });
  const version = clip(b.agentVersion, 32);
  const m = obj(b.metrics) ?? {};
  const load = Array.isArray(m.load) && m.load.length === 3 && m.load.every((x) => num(x, 0, 100_000) != null) ? m.load : null;
  const disks = (Array.isArray(m.disks) ? m.disks : []).slice(0, MAX_DISKS).map(obj).filter(Boolean)
    .map((d) => ({ mount: clip(d.mount, 100) ?? '?', totalBytes: num(d.totalBytes, 0, BYTES), usedBytes: num(d.usedBytes, 0, BYTES), percent: pct(d.percent) }));
  return {
    agentVersion: version && /^[0-9A-Za-z.+-]+$/.test(version) ? version : null,
    appliedVersion: int(b.appliedVersion, 0, 1e9),
    applyError: clip(b.applyError, 500) || null,
    uptime: num(b.uptime, 0, 1e10),
    metrics: {
      cpu: pct(m.cpu),
      memory: memory(m.memory),
      load,
      disks,
      temperature: num(m.temperature, -60, 200),
      battery: battery(m.battery),
    },
    services: (Array.isArray(b.services) ? b.services : []).slice(0, MAX_SERVICES).map(service).filter(Boolean),
  };
}

/** Fullest disk in percent, or null. */
const diskPercent = (disks) => disks.reduce((max, d) => (d.percent != null && (max == null || d.percent > max) ? d.percent : max), null);

/** Short metrics for NodeSummary. */
export function summaryMetrics(latest) {
  const m = latest?.metrics;
  if (!m) return { cpu: null, memory: null, disk: null };
  return {
    cpu: m.cpu, memory: m.memory?.percent ?? null, disk: diskPercent(m.disks),
    ...(m.temperature != null ? { temperature: m.temperature } : {}),
    ...(m.battery ? { battery: { percent: m.battery.percent, charging: m.battery.charging } } : {}),
  };
}

/**
 * Latest heartbeat and a 24 h history at one-minute resolution per node, in memory and saved to
 * DATA_DIR/node-metrics.json like the monitoring history. Points are [minute, cpu, memory, disk, temperature, battery].
 */
export class NodeMetrics {
  /**
   * @param {object} o
   * @param {string} o.dataDir
   * @param {() => number} [o.now]
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ dataDir, now = Date.now, log = (m) => console.error(m) }) {
    this.file = path.join(dataDir, 'node-metrics.json');
    Object.assign(this, { now, log });
    /** @type {Map<string, { latest: object|null, points: number[][], cpuCount: number }>} */
    this.nodes = new Map();
    this.dirty = false;
  }

  async load(knownIds) {
    let saved;
    try { saved = JSON.parse(await fs.readFile(this.file, 'utf8')); } catch { return; }
    const cutoff = this.now() - DAY;
    for (const [id, s] of Object.entries(obj(saved?.nodes) ?? {})) {
      if (!knownIds.has(id) || !Array.isArray(s?.points)) continue;
      const points = s.points.filter((p) => Array.isArray(p) && p.length === 6 && p.every((x) => x === null || Number.isFinite(x)) && p[0] > cutoff)
        .slice(-HISTORY_POINTS);
      // Saved data was written by this hub, but the file sits on disk: take the latest heartbeat through the parser again.
      let latest = null;
      if (obj(s.latest) && Number.isFinite(s.latest.at)) {
        try { latest = { at: s.latest.at, ...parseHeartbeat(s.latest) }; } catch { latest = null; }
      }
      this.nodes.set(id, { latest, points, cpuCount: 1 });
    }
  }

  async save() {
    if (!this.dirty) return;
    this.dirty = false;
    const data = { savedAt: this.now(), nodes: Object.fromEntries([...this.nodes].map(([id, s]) => [id, { latest: s.latest, points: s.points }])) };
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(`${this.file}.tmp`, JSON.stringify(data));
      await fs.rename(`${this.file}.tmp`, this.file);
    } catch (err) {
      this.dirty = true;
      this.log(`[nodes] could not save ${path.basename(this.file)}: ${err.message}`);
    }
  }

  /** Records a parsed heartbeat: replaces the latest one and adds to (or averages into) this minute's point. */
  record(id, hb) {
    const t = this.now();
    const s = this.nodes.get(id) ?? { latest: null, points: [], cpuCount: 0 };
    s.latest = { at: t, ...hb };
    const minute = Math.floor(t / MIN) * MIN;
    const m = hb.metrics;
    const point = [minute, m.cpu, m.memory?.percent ?? null, diskPercent(m.disks), m.temperature, m.battery?.percent ?? null];
    const last = s.points.at(-1);
    if (last && last[0] === minute) {
      // Several heartbeats in one minute: average CPU, keep the newest of the slower-moving values.
      if (m.cpu != null && last[1] != null) {
        s.cpuCount += 1;
        point[1] = Math.round(((last[1] * (s.cpuCount - 1)) + m.cpu) / s.cpuCount * 10) / 10;
      } else s.cpuCount = 1;
      s.points[s.points.length - 1] = point;
    } else {
      s.cpuCount = 1;
      s.points.push(point);
    }
    const cutoff = t - DAY;
    while (s.points.length && (s.points[0][0] <= cutoff || s.points.length > HISTORY_POINTS)) s.points.shift();
    this.nodes.set(id, s);
    this.dirty = true;
  }

  latest(id) { return this.nodes.get(id)?.latest ?? null; }

  history(id) {
    const cutoff = this.now() - DAY;
    return (this.nodes.get(id)?.points ?? []).filter((p) => p[0] > cutoff).map(([at, cpu, memory, disk, temperature, battery]) => ({
      at: new Date(at).toISOString(), cpu, memory, disk, temperature, battery,
    }));
  }

  remove(id) {
    if (this.nodes.delete(id)) this.dirty = true;
  }
}
