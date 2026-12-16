/**
 * Nodes API contract from ADR 0004 (`docs/adr/0004-home-server-nodes.md`, "API sketch").
 * Every string here comes from a node and is untrusted: render it as text only.
 */
export type NodeState = 'pending' | 'active' | 'disabled' | 'expired';
export type NodeHealth = 'online' | 'late' | 'offline';

/** A percentage 0–100. Accepted as a number or `{ percent }`, see `model.ts`. */
export type Percent = number | { percent?: number | null; usedPct?: number | null } | null;
export type Battery = number | { percent?: number | null; level?: number | null; charging?: boolean | null } | null;

export type NodeMetrics = {
  cpu: Percent;
  memory: Percent;
  /** The fullest mount. */
  disk: Percent;
  /** CPU temperature in °C. */
  temperature?: number | null;
  battery?: Battery;
};

export type NodeSummary = {
  id: string;
  name: string;
  hostname?: string;
  platform: string;
  arch: string;
  state: NodeState;
  health: NodeHealth;
  lastSeenAt: string | null;
  agentVersion: string | null;
  configVersion: number;
  appliedVersion: number | null;
  /** The node kept an older config because the latest one failed on it. */
  applyError?: string | null;
  /** Agent version this hub serves; a node on another version gets an update hint. */
  latestAgentVersion?: string | null;
  capabilities: string[];
  metrics: NodeMetrics;
  services?: NodeServiceState[];
};

export type MetricPoint = {
  at: string;
  cpu?: Percent;
  memory?: Percent;
  disk?: Percent;
  temperature?: number | null;
  battery?: Battery;
};

/** A watched systemd unit, Windows service or local HTTP check. */
export type NodeServiceState = {
  name: string;
  kind?: string;
  ok?: boolean | null;
  state?: string | null;
  latencyMs?: number | null;
};

export type NodeEvent = { at: string; type: string; message: string };

export type NodeDetail = NodeSummary & {
  /** Admins only. */
  address?: string | null;
  /** While pending. */
  verification?: string;
  createdAt?: string | null;
  approvedAt?: string | null;
  credentialIssuedAt?: string | null;
  rotationPending?: boolean;
  history: MetricPoint[];
  events: NodeEvent[];
  services: NodeServiceState[];
};

export type InstallCommands = { windows: string | null; debian: string | null };

export type Pairing = { pairingId: string; code: string; expiresAt: string; commands: InstallCommands };

export type PairingState = 'waiting' | 'redeemed' | 'approved' | 'rejected' | 'expired';
export type PairingStatus = {
  state: PairingState;
  expiresAt?: string;
  node?: { id: string; hostname: string; platform: string; arch: string; address?: string | null; verification: string };
};

/** One saved version of a node's desired config (#46). */
export type ConfigVersion = { version: number; savedAt: string; savedBy?: string | null; values: Record<string, unknown> };
