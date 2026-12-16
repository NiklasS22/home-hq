// Home-server nodes (ADR 0004): one-time pairing codes, enrollment, per-node tokens with rotation and revocation.
// Everything a node sends is untrusted: validated, clipped and never used to grant anything.
import { EventEmitter } from 'node:events';
import {
  newNodeId, newNodeToken, newPairingCode, newPairingId, normalizeCode, sameHash, sha256, tokenNodeId, verificationNumber,
} from './codes.js';
import { RateLimiter, SlidingCount } from './limiter.js';
import { MAX_VERSIONS, agentValues, configState } from './config.js';
import { parseHeartbeat, summaryMetrics } from './metrics.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export const LIMITS = {
  pairingTtlMs: 10 * MIN,
  maxOpenPairings: 3,
  pendingTtlMs: 10 * MIN,
  enrollPerAddress: 5, // per minute
  failuresPerHour: 30,
  pauseMs: 15 * MIN,
  rotateEveryMs: 30 * DAY,
  expireAfterMs: 90 * DAY,
  overlapMs: 10 * MIN,
  minHeartbeatMs: 10_000,
  minRotateMs: MIN,
  maxNodes: 100,
};

export const CAPABILITIES = [
  'metrics.basic', 'metrics.temperature', 'metrics.battery', 'watch.systemd', 'watch.windows-service', 'watch.http-local',
];

const MAX_EVENTS = 50;
const MAX_SECURITY_EVENTS = 200;
const CLOSED_PAIRING_KEEP_MS = 60 * MIN;

/** An error with an HTTP status and a machine-readable code, answered as `{ error, code }`. */
export class NodeError extends Error {
  constructor(status, code, message, retryAfterMs) {
    super(message);
    Object.assign(this, { status, code, retryAfterMs });
  }
}

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

/** Validates the enrollment facts a node reports about itself; throws invalid_request. */
function machineFacts(body) {
  const bad = (field) => new NodeError(400, 'invalid_request', `${field} is missing or not valid`);
  const { hostname, platform, arch, agentVersion, capabilities } = body;
  if (typeof hostname !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(hostname)) throw bad('hostname');
  if (typeof platform !== 'string' || !/^[a-z0-9]{1,16}$/.test(platform)) throw bad('platform');
  if (typeof arch !== 'string' || !/^[a-z0-9_]{1,16}$/.test(arch)) throw bad('arch');
  if (typeof agentVersion !== 'string' || !/^[0-9A-Za-z.+-]{1,32}$/.test(agentVersion)) throw bad('agentVersion');
  if (capabilities != null && (!Array.isArray(capabilities) || capabilities.length > 50)) throw bad('capabilities');
  const caps = [...new Set((capabilities ?? []).filter((c) => CAPABILITIES.includes(c)))].slice(0, 20);
  return { hostname, platform, arch, agentVersion, capabilities: caps };
}

export class NodeService extends EventEmitter {
  /**
   * @param {object} o
   * @param {import('./store.js').NodeStore} o.store
   * @param {{ commands: (hubUrl: string, code: string) => Promise<{ windows: string|null, debian: string|null }> }} o.agentFiles
   * @param {import('./metrics.js').NodeMetrics} o.metrics
   * @param {() => number} [o.now]
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ store, agentFiles, metrics, now = Date.now, log = (m) => console.log(m) }) {
    super();
    Object.assign(this, { store, agentFiles, metrics, now, log });
    /** @type {{ publicUrl: string, enrollmentEnabled: boolean, heartbeatSeconds: number, offlineAfterSeconds: number } | null} */
    this.settings = null;
    this.running = false;
    /** @type {Map<string, object>} pairings live in memory only: a restart cancels open codes */
    this.pairings = new Map();
    this.perAddress = new RateLimiter({ capacity: LIMITS.enrollPerAddress, perMs: MIN, now });
    this.failures = new SlidingCount({ limit: LIMITS.failuresPerHour, windowMs: 60 * MIN, now });
    this.failureAddresses = [];
    this.pausedUntil = 0;
    this.security = [];
    this.lastHeartbeat = new Map();
    this.lastRotate = new Map();
    this.timer = null;
    this.metricsTimer = null;
    this.saveTimer = null;
  }

  get hubId() { return this.store.hubId; }
  get heartbeatSeconds() { return this.settings?.heartbeatSeconds ?? 30; }

  configure(settings) { this.settings = settings; }

  start() {
    this.running = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.sweep().catch((e) => this.log(`[nodes] sweep failed: ${e.message}`)), 30_000);
    this.timer.unref?.();
    clearInterval(this.metricsTimer);
    this.metricsTimer = setInterval(() => this.metrics.save(), 10 * MIN);
    this.metricsTimer.unref?.();
  }

  async stop() {
    this.running = false;
    clearInterval(this.timer);
    clearInterval(this.metricsTimer);
    this.timer = null;
    this.metricsTimer = null;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; await this.store.save(); }
    await this.metrics.save();
  }

  /** Saves soon, for frequent small changes such as lastSeenAt. */
  saveLater() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.store.save().catch(() => {}); }, 60_000);
    this.saveTimer.unref?.();
  }

  securityEvent(type, severity, title, detail, ip = null) {
    this.security.unshift({ at: this.now(), type, severity, title, detail, ip, source: 'Nodes' });
    if (this.security.length > MAX_SECURITY_EVENTS) this.security.length = MAX_SECURITY_EVENTS;
    this.log(`[nodes] ${title}: ${detail}`);
  }

  nodeEvent(node, type, message) {
    node.events = [{ at: this.now(), type, message }, ...(node.events ?? [])].slice(0, MAX_EVENTS);
  }

  find(id) { return this.store.nodes.find((n) => n.id === id) ?? null; }

  getNode(id) {
    const n = this.find(id);
    if (!n) throw new NodeError(404, 'not_found', `no node "${id}"`);
    return n;
  }

  /** Deletes pending nodes nobody approved and forgets closed pairings. Runs every 30 s and before reads. */
  async sweep() {
    const t = this.now();
    const stale = this.store.nodes.filter((n) => n.state === 'pending' && t - n.createdAt > LIMITS.pendingTtlMs);
    for (const n of stale) {
      this.store.data.nodes = this.store.nodes.filter((x) => x !== n);
      const p = this.pairings.get(n.pairingId);
      if (p) Object.assign(p, { state: 'expired', closedAt: t });
      this.securityEvent('NODE_PENDING_EXPIRED', 'low', 'Pending node expired', `${n.hostname} (${n.id}) was not approved within 10 minutes and was deleted`, n.address);
    }
    for (const n of this.store.nodes) {
      if (n.state === 'active' && n.lastSeenAt != null && this.health(n) === 'offline' && !n.offlineNoted) {
        n.offlineNoted = true;
        this.nodeEvent(n, 'offline', `Offline: no heartbeat since ${iso(n.lastSeenAt)}`);
        this.saveLater();
      }
    }
    for (const [id, p] of this.pairings) {
      if (p.state === 'waiting' && t > p.expiresAt) Object.assign(p, { state: 'expired', closedAt: p.expiresAt });
      if (p.closedAt && t - p.closedAt > CLOSED_PAIRING_KEEP_MS) this.pairings.delete(id);
    }
    if (stale.length) await this.store.save();
  }

  paused() { return this.now() < this.pausedUntil; }

  openPairings() {
    const t = this.now();
    return [...this.pairings.values()].filter((p) => p.state === 'waiting' && t <= p.expiresAt);
  }

  // ---------- pairings (dashboard, admin) ----------

  async createPairing(by) {
    await this.sweep();
    if (!this.settings?.publicUrl) {
      throw new NodeError(409, 'not_configured', 'Set the Home HQ address nodes should use under Setup → Nodes first.');
    }
    if (!this.settings.enrollmentEnabled) throw new NodeError(409, 'enrollment_disabled', 'Adding nodes is turned off under Setup → Nodes.');
    if (this.paused()) {
      throw new NodeError(503, 'enrollment_paused', 'Adding nodes is paused after too many wrong pairing codes. Try again later.', this.pausedUntil - this.now());
    }
    if (this.openPairings().length >= LIMITS.maxOpenPairings) {
      throw new NodeError(409, 'too_many_pairings', `At most ${LIMITS.maxOpenPairings} pairing codes can be open. Cancel one or wait until it expires.`);
    }
    if (this.store.nodes.length >= LIMITS.maxNodes) throw new NodeError(409, 'too_many_nodes', `Home HQ manages at most ${LIMITS.maxNodes} nodes.`);
    const { raw, display } = newPairingCode();
    const t = this.now();
    const pairing = { id: newPairingId(), codeHash: sha256(raw), createdAt: t, expiresAt: t + LIMITS.pairingTtlMs, createdBy: by, state: 'waiting', nodeId: null, closedAt: null };
    this.pairings.set(pairing.id, pairing);
    this.log(`[nodes] ${by} created pairing ${pairing.id}`);
    const hub = this.settings.publicUrl.replace(/\/+$/, '');
    return { pairingId: pairing.id, code: display, expiresAt: iso(pairing.expiresAt), commands: await this.agentFiles.commands(hub, display) };
  }

  getPairing(id) {
    const p = this.pairings.get(id);
    if (!p) throw new NodeError(404, 'not_found', `no pairing "${id}"`);
    return p;
  }

  async pairingStatus(id) {
    await this.sweep();
    const p = this.getPairing(id);
    const node = p.nodeId ? this.find(p.nodeId) : null;
    return {
      state: p.state,
      expiresAt: iso(p.expiresAt),
      ...(node ? { node: { id: node.id, hostname: node.hostname, platform: node.platform, arch: node.arch, address: node.address, verification: node.verification } } : {}),
    };
  }

  async approvePairing(id, by) {
    await this.sweep();
    const p = this.getPairing(id);
    const node = p.nodeId ? this.find(p.nodeId) : null;
    if (p.state !== 'redeemed' || !node || node.state !== 'pending') {
      throw new NodeError(409, 'not_pending', p.state === 'waiting' ? 'No machine has used this code yet.' : `This pairing is ${p.state}.`);
    }
    node.state = 'active';
    node.approvedAt = this.now();
    this.nodeEvent(node, 'approved', `Approved by ${by}`);
    Object.assign(p, { state: 'approved', closedAt: this.now() });
    await this.store.save();
    this.securityEvent('NODE_APPROVED', 'low', 'Node approved', `${node.hostname} (${node.id}) approved by ${by}`, node.address);
    this.emit('approved', node);
    return node;
  }

  /** Cancels an open code, or rejects (deletes) the pending node that used it. */
  async cancelPairing(id, by) {
    await this.sweep();
    const p = this.getPairing(id);
    if (p.state === 'approved') throw new NodeError(409, 'approved', 'The node is already approved. Remove it under Nodes instead.');
    if (p.state === 'redeemed') {
      const node = p.nodeId ? this.find(p.nodeId) : null;
      if (node) {
        this.store.data.nodes = this.store.nodes.filter((n) => n !== node);
        await this.store.save();
        this.securityEvent('NODE_REJECTED', 'medium', 'Node rejected', `${node.hostname} (${node.id}) rejected by ${by}`, node.address);
      }
      Object.assign(p, { state: 'rejected', closedAt: this.now() });
      return;
    }
    if (p.state === 'waiting') {
      Object.assign(p, { state: 'expired', closedAt: this.now() });
      this.log(`[nodes] ${by} cancelled pairing ${p.id}`);
    }
  }

  // ---------- enrollment (node, unauthenticated) ----------

  /** Checks run before the body is read: enrollment on, not paused, per-address limit. */
  enrollGate(address) {
    if (!this.settings?.enrollmentEnabled) throw new NodeError(503, 'enrollment_disabled', 'Adding nodes is turned off on this Home HQ.');
    if (this.paused()) {
      throw new NodeError(503, 'enrollment_paused', 'Enrollment is paused after too many failed attempts. Try again later.', this.pausedUntil - this.now());
    }
    const wait = this.perAddress.take(address);
    if (wait) throw new NodeError(429, 'rate_limited', 'Too many enrollment attempts from this address. Wait a minute.', wait);
  }

  /** Counts a failed attempt; the 30th within an hour pauses enrollment and cancels open codes. */
  failed(address) {
    this.failureAddresses = [address, ...this.failureAddresses.filter((a) => a !== address)].slice(0, 5);
    if (!this.failures.add() || this.paused()) return;
    const t = this.now();
    this.pausedUntil = t + LIMITS.pauseMs;
    let cancelled = 0;
    for (const p of this.pairings.values()) {
      if (p.state === 'waiting') { Object.assign(p, { state: 'expired', closedAt: t }); cancelled++; }
    }
    this.securityEvent('NODE_ENROLL_LOCKOUT', 'high', 'Node enrollment paused',
      `${LIMITS.failuresPerHour} failed enrollment attempts within an hour: enrollment paused for 15 minutes, ${cancelled} open pairing code(s) cancelled`,
      this.failureAddresses.join(', ') || null);
  }

  /** Redeems a pairing code and creates a pending node. Call enrollGate() first. */
  async enroll(body, address) {
    try {
      if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new NodeError(400, 'invalid_request', 'body must be a JSON object');
      const code = normalizeCode(body.code);
      if (!code) throw new NodeError(401, 'invalid_code', 'That pairing code is not valid.');
      const facts = machineFacts(body);
      await this.sweep();
      const hash = sha256(code);
      const t = this.now();
      const p = [...this.pairings.values()].find((x) => sameHash(x.codeHash, hash));
      if (!p || (p.state !== 'waiting' && p.state !== 'expired')) throw new NodeError(401, 'invalid_code', 'That pairing code is not valid.');
      if (p.state === 'expired' || t > p.expiresAt) {
        throw new NodeError(410, 'pairing_expired', 'That pairing code has expired. Create a new one in Home HQ under Setup → Nodes.');
      }
      if (this.store.nodes.length >= LIMITS.maxNodes) throw new NodeError(409, 'too_many_nodes', 'This Home HQ cannot take more nodes.');

      // Single use: the code is spent before anything is awaited.
      p.state = 'redeemed';
      const id = newNodeId();
      const { token, hash: tokenHash } = newNodeToken(id);
      p.nodeId = id;
      const node = {
        id, name: facts.hostname, ...facts, state: 'pending', disabled: false,
        createdAt: t, approvedAt: null, pairingId: p.id, verification: verificationNumber(id, p.id),
        address, lastSeenAt: null, tokenHash, tokenIssuedAt: t, prevTokenHash: null, prevTokenUntil: null,
        rotateRequestedAt: null, configVersion: 0, appliedVersion: null, events: [],
      };
      this.nodeEvent(node, 'enrolled', `Enrolled from ${address} with agent ${facts.agentVersion}`);
      this.store.nodes.push(node);
      await this.store.save();
      this.securityEvent('NODE_ENROLLED', 'medium', 'Node waiting for approval', `${node.hostname} (${node.platform}/${node.arch}) used a pairing code`, address);
      return { nodeId: id, token, hubId: this.hubId, verification: node.verification, heartbeatSeconds: this.heartbeatSeconds, state: 'pending' };
    } catch (err) {
      if (err instanceof NodeError && err.status < 500) this.failed(address);
      throw err;
    }
  }

  // ---------- node token ----------

  /**
   * Node for an Authorization header, or throws 401/403. Returns which token matched, for rotation.
   * @returns {{ node: object, usedHash: string }}
   */
  async authenticate(header) {
    const invalid = () => new NodeError(401, 'invalid_token', 'This node is not known to Home HQ. Run the install command again to re-enroll.');
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const id = tokenNodeId(token);
    if (!id) throw invalid();
    await this.sweep();
    const node = this.find(id);
    if (!node) throw invalid();
    const hash = sha256(token);
    const t = this.now();
    let usedHash = null;
    if (sameHash(node.tokenHash, hash)) {
      usedHash = node.tokenHash;
      if (node.prevTokenHash) {
        // First use of the new token ends the overlap.
        node.prevTokenHash = null;
        node.prevTokenUntil = null;
        await this.store.save();
      }
    } else if (node.prevTokenHash && t <= node.prevTokenUntil && sameHash(node.prevTokenHash, hash)) {
      usedHash = node.prevTokenHash;
    }
    if (!usedHash) throw invalid();
    if (node.state === 'active' && t - node.tokenIssuedAt > LIMITS.expireAfterMs) {
      throw new NodeError(401, 'token_expired', 'This node\'s credential expired after 90 days without rotation. Run the install command again to re-enroll.');
    }
    if (node.disabled) throw new NodeError(403, 'node_disabled', 'This node is disabled in Home HQ.');
    return { node, usedHash };
  }

  rotationDue(node) {
    return node.state === 'active' && (node.rotateRequestedAt != null || this.now() - node.tokenIssuedAt >= LIMITS.rotateEveryMs);
  }

  /**
   * Records a heartbeat: hub clock for lastSeenAt, validated metrics and services, apply state of the config.
   * Faster than once per 10 s is refused before anything is stored.
   */
  heartbeat(node, body, address) {
    const t = this.now();
    const last = this.lastHeartbeat.get(node.id);
    if (last != null && t - last < LIMITS.minHeartbeatMs) {
      throw new NodeError(429, 'rate_limited', 'Heartbeats come too fast.', LIMITS.minHeartbeatMs - (t - last));
    }
    let hb;
    try { hb = parseHeartbeat(body); } catch (err) { throw new NodeError(400, 'invalid_request', err.message); }
    this.lastHeartbeat.set(node.id, t);
    if (hb.agentVersion && hb.agentVersion !== node.agentVersion) {
      this.nodeEvent(node, 'agent_version', `Agent ${node.agentVersion ?? '?'} → ${hb.agentVersion}`);
      node.agentVersion = hb.agentVersion;
    }
    if (address !== node.address) {
      this.nodeEvent(node, 'address', `Address ${node.address ?? '?'} → ${address}`);
      node.address = address;
    }
    if (node.offlineNoted) {
      node.offlineNoted = false;
      this.nodeEvent(node, 'online', 'Back online');
    }
    node.lastSeenAt = t;
    if (node.state === 'active') {
      this.applyState(node, hb);
      this.metrics.record(node.id, hb);
    }
    this.saveLater();
    return { state: node.state, configVersion: node.configVersion ?? 0, heartbeatSeconds: this.heartbeatFor(node), rotate: this.rotationDue(node) };
  }

  /** Notes what the agent reports about the config it runs. */
  applyState(node, hb) {
    if (hb.appliedVersion !== (node.appliedVersion ?? null) && hb.appliedVersion != null) {
      this.nodeEvent(node, 'config_applied', `Applied config version ${hb.appliedVersion}`);
    }
    node.appliedVersion = hb.appliedVersion;
    if (hb.applyError) {
      // The agent reports the error for the version it pulled last; it keeps running on the one before.
      const version = node.pulledVersion ?? node.configVersion ?? 0;
      if (hb.applyError !== node.applyError || version !== node.applyErrorVersion) this.nodeEvent(node, 'config_error', hb.applyError);
      node.applyError = hb.applyError;
      node.applyErrorVersion = version;
    } else {
      node.applyError = null;
      node.applyErrorVersion = null;
    }
  }

  /** Heartbeat interval in seconds for this node: its own setting, else the hub's. */
  heartbeatFor(node) {
    return this.desired(node).values.heartbeatSeconds ?? this.heartbeatSeconds;
  }

  /** Issues a new token; the one used for this request stays valid until the new one is used, at most 10 minutes. */
  async rotate(node, usedHash) {
    if (node.state !== 'active') throw new NodeError(403, 'pending', 'This node is waiting for approval in Home HQ.');
    const t = this.now();
    const last = this.lastRotate.get(node.id);
    if (last != null && t - last < LIMITS.minRotateMs) throw new NodeError(429, 'rate_limited', 'Rotated a moment ago.', LIMITS.minRotateMs - (t - last));
    this.lastRotate.set(node.id, t);
    const { token, hash } = newNodeToken(node.id);
    Object.assign(node, { prevTokenHash: usedHash, prevTokenUntil: t + LIMITS.overlapMs, tokenHash: hash, tokenIssuedAt: t, rotateRequestedAt: null });
    this.nodeEvent(node, 'rotated', 'Credential rotated');
    await this.store.save();
    return { token };
  }

  // ---------- nodes (dashboard) ----------

  /**
   * online, late after 3 missed intervals, offline after offlineAfterSeconds; all by the hub's clock. A node with a
   * long interval of its own goes offline only after 4 missed intervals, so it does not skip "late" or flap.
   */
  health(node) {
    if (node.lastSeenAt == null) return 'offline';
    const age = this.now() - node.lastSeenAt;
    const interval = this.heartbeatFor(node) * 1000;
    if (age <= 3 * interval) return 'online';
    return age <= Math.max((this.settings?.offlineAfterSeconds ?? 300) * 1000, 4 * interval) ? 'late' : 'offline';
  }

  state(node) {
    if (node.disabled) return 'disabled';
    if (node.state === 'active' && this.now() - node.tokenIssuedAt > LIMITS.expireAfterMs) return 'expired';
    return node.state;
  }

  summary(node) {
    return {
      id: node.id, name: node.name, hostname: node.hostname, platform: node.platform, arch: node.arch,
      state: this.state(node), health: this.health(node), lastSeenAt: iso(node.lastSeenAt), agentVersion: node.agentVersion,
      configVersion: node.configVersion ?? 0, appliedVersion: node.appliedVersion ?? null, applyError: node.applyError ?? null,
      configState: configState(node), capabilities: node.capabilities,
      metrics: summaryMetrics(this.metrics.latest(node.id)),
    };
  }

  /** @param {{ admin: boolean }} o addresses are shown to admins only */
  detail(node, { admin }) {
    return {
      ...this.summary(node),
      ...(admin ? { address: node.address } : {}),
      ...(node.state === 'pending' ? { verification: node.verification } : {}),
      createdAt: iso(node.createdAt), approvedAt: iso(node.approvedAt), credentialIssuedAt: iso(node.tokenIssuedAt),
      rotationPending: this.rotationDue(node),
      latest: this.latestDetail(node.id),
      services: this.metrics.latest(node.id)?.services ?? [],
      history: this.metrics.history(node.id),
      events: (node.events ?? []).map((e) => ({ ...e, at: iso(e.at), ...(admin ? {} : { message: e.type === 'address' || e.type === 'enrolled' ? e.type : e.message }) })),
    };
  }

  latestDetail(id) {
    const l = this.metrics.latest(id);
    if (!l) return null;
    const m = l.metrics;
    return { at: iso(l.at), uptime: l.uptime, load: m.load, memory: m.memory, disks: m.disks, temperature: m.temperature, battery: m.battery };
  }

  // ---------- config (versioned, pulled by the node) ----------

  /** Latest desired config; version 0 with no values (agent defaults) until the first save. */
  desired(node) {
    return node.config?.versions?.[0] ?? { version: node.configVersion ?? 0, values: {}, savedAt: null };
  }

  /** What GET /api/node-agent/config answers; remembers the version, so an apply error can be matched to it. */
  agentConfig(node) {
    if (node.state !== 'active') throw new NodeError(403, 'pending', 'This node is waiting for approval in Home HQ.');
    const d = this.desired(node);
    if (node.pulledVersion !== d.version) { node.pulledVersion = d.version; this.saveLater(); }
    return { version: d.version, values: agentValues(d.values) };
  }

  /** Stores validated values as a new version; keeps the last 10. */
  async saveConfig(id, values) {
    const node = this.getNode(id);
    if (node.state !== 'active') throw new NodeError(409, 'pending', 'Approve the node first.');
    const version = (node.configVersion ?? 0) + 1;
    const clean = Object.fromEntries(Object.entries(values ?? {}).filter(([, v]) => v != null && v !== ''));
    node.config = { versions: [{ version, savedAt: this.now(), values: clean }, ...(node.config?.versions ?? [])].slice(0, MAX_VERSIONS) };
    node.configVersion = version;
    this.nodeEvent(node, 'config_saved', `Config version ${version} saved`);
    await this.store.save();
    return version;
  }

  /** @returns stored values of one kept version, or throws 404 */
  configVersion(id, version) {
    const node = this.getNode(id);
    const v = (node.config?.versions ?? []).find((x) => x.version === version);
    if (!v) throw new NodeError(404, 'not_found', `Version ${version} is not kept (only the last ${MAX_VERSIONS} are).`);
    return v.values;
  }

  configInfo(id) {
    const node = this.getNode(id);
    return {
      version: node.configVersion ?? 0, appliedVersion: node.appliedVersion ?? null, applyError: node.applyError ?? null,
      state: configState(node),
      versions: (node.config?.versions ?? []).map((v) => ({ version: v.version, savedAt: iso(v.savedAt), values: v.values })),
    };
  }

  async list() {
    await this.sweep();
    return this.store.nodes.map((n) => this.summary(n));
  }

  async update(id, patch, by) {
    const node = this.getNode(id);
    if (patch == null || typeof patch !== 'object' || Array.isArray(patch)) throw new NodeError(400, 'invalid_request', 'body must be an object');
    const unknown = Object.keys(patch).filter((k) => k !== 'name' && k !== 'disabled');
    if (unknown.length) throw new NodeError(400, 'invalid_request', `unknown field ${unknown.join(', ')}`);
    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!name || name.length > 64 || /[\0-\x1f\x7f]/.test(name)) throw new NodeError(400, 'invalid_request', 'name must be 1 to 64 characters');
      node.name = name;
    }
    if (patch.disabled !== undefined) {
      if (typeof patch.disabled !== 'boolean') throw new NodeError(400, 'invalid_request', 'disabled must be true or false');
      if (patch.disabled !== node.disabled) {
        node.disabled = patch.disabled;
        this.nodeEvent(node, patch.disabled ? 'disabled' : 'enabled', `${patch.disabled ? 'Disabled' : 'Enabled'} by ${by}`);
        this.securityEvent(patch.disabled ? 'NODE_DISABLED' : 'NODE_ENABLED', 'low', patch.disabled ? 'Node disabled' : 'Node enabled', `${node.hostname} (${node.id}) by ${by}`);
      }
    }
    await this.store.save();
    return node;
  }

  async requestRotation(id, by) {
    const node = this.getNode(id);
    if (node.state !== 'active') throw new NodeError(409, 'pending', 'Approve the node first.');
    node.rotateRequestedAt = this.now();
    this.nodeEvent(node, 'rotation_requested', `Rotation requested by ${by}`);
    await this.store.save();
    return { rotateRequestedAt: iso(node.rotateRequestedAt) };
  }

  async remove(id, by) {
    const node = this.getNode(id);
    this.store.data.nodes = this.store.nodes.filter((n) => n !== node);
    this.lastHeartbeat.delete(id);
    this.lastRotate.delete(id);
    this.metrics.remove(id);
    await this.store.save();
    this.securityEvent('NODE_REMOVED', 'medium', 'Node removed', `${node.hostname} (${node.id}) removed by ${by}; its credential no longer works`);
    this.emit('removed', id);
  }

  /** Security events for Monitoring → Security, newest first. */
  securityEvents() { return this.security.slice(); }

  /** For the nodes integration's status(). */
  overview() {
    const active = this.store.nodes.filter((n) => n.state === 'active' && !n.disabled);
    return { paused: this.paused(), pausedUntil: iso(this.pausedUntil || null), total: this.store.nodes.length, unhealthy: active.filter((n) => this.health(n) !== 'online').length };
  }
}
