export type Room = { id: string; name: string; theme: 'teal' | 'violet' | 'amber' | 'blue' };
export type Agent = {
  id: string; name: string; room: string; status: 'working' | 'idle' | 'blocked';
  task: string; feature: string;
  /** 0..1, or null when unknown (live Claude Code sessions don't report progress). */
  progress: number | null;
  updated: string;
  /** Live data only: a top-level Claude Code session or one of its subagents. */
  kind?: 'session' | 'subagent';
  parent?: string;
  /** Live data only: what it is doing right now, e.g. "Editing App.tsx". */
  activity?: string;
  ended?: boolean;
};
export type AgentsData = {
  /** 'claude-code-hooks' = live, 'demo' = seed mock data. */
  source?: 'claude-code-hooks' | 'demo';
  lastEventAt?: number | null;
  rooms: Room[]; agents: Agent[]; stats: { completed: number };
};

export type Proposal = {
  id: string; title: string; summary: string; agent: string; branch: string; created: string;
  diff: { files: number; additions: number; deletions: number };
  checks: { name: string; ok: boolean | null }[];
  highlights: string[]; preview: string;
  status: 'pending' | 'approved' | 'changes_requested' | 'rejected';
  decision: { by: string; at: string; comment: string } | null;
  /** GitHub data only. */
  number?: number; url?: string; draft?: boolean; mergeable?: boolean | null; base?: string;
  /** Pending again because of commits newer than the last changes-requested comment. */
  revised?: boolean;
};
export type ReviewsData = {
  /** 'github' = live pull requests, 'demo' = seed mock data. */
  source?: 'github' | 'demo';
  repo?: string;
  /** Present when GitHub is not configured or failed; the UI shows it as a hint. */
  warning?: string;
  /** Whether the signed-in user may approve/reject (realm role "admin"). */
  canDecide?: boolean;
  proposals: Proposal[];
};

export type Branch = {
  name: string; lane: number; color: string; feature?: string; stage?: string;
  /** GitHub data only. */
  merged?: boolean; pr?: number; url?: string;
};
export type Commit = { id: string; branch: string; parents: string[]; msg: string; author: string; at: string; tag?: string; url?: string };
export type GitData = {
  source?: 'github' | 'demo'; warning?: string; url?: string;
  repo: string; head: { branch: string; commit: string }; stages: string[]; branches: Branch[]; commits: Commit[];
  /** Deployed is derived from release tags; `configured: false` when the repo has none yet. */
  deploy?: { configured: boolean };
};

export type Service = { name: string; url: string; description?: string; icon?: string; health?: { status: 'up' | 'down'; code?: number; ms: number } };
export type ServicesData = { _note?: string; groups: { name: string; items: Service[] }[] };

export type FileEntry = { path: string; size: number; mtime: number };

export type ZigbeeStatus = { configured: boolean; connected: boolean; bridgeOnline: boolean; error: string | null; version: string | null; coordinator: string | null };
export type PairingEvent = { at: number; type: 'device_joined' | 'device_interview' | 'device_announce'; data: { friendly_name: string; ieee_address: string; status?: 'started' | 'successful' | 'failed'; supported?: boolean; definition?: { model: string; vendor: string; description: string } | null } };
export type DevicesData = { zigbee: ZigbeeStatus; devices: import('./mock/devices').Device[]; pairing: { enabled: boolean; endsAt: number | null } };
export type PairingData = { zigbee: ZigbeeStatus; enabled: boolean; endsAt: number | null; events: PairingEvent[]; devices: import('./mock/devices').Device[] };

export type HealthStatus = 'up' | 'degraded' | 'down';
export type MonitoredService = {
  id: string; name: string; kind: string; status: HealthStatus;
  /** Response time of the last check; null when the check has no latency (Zigbee2MQTT) or got no answer. */
  ms: number | null; code: number | null; error: string | null;
  /** Epoch ms. `since` is when the current status began (or when checks started). */
  checkedAt: number | null; since: number | null;
  uptime24h: number | null;
  /** 24 hourly buckets, oldest first; 'none' = no checks in that hour. */
  history: (HealthStatus | 'none')[];
};
export type HealthData = { intervalSec: number; checkedAt: number | null; services: MonitoredService[] };

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogEntry = { t: number | null; source: string; level: LogLevel; msg: string };
export type LogsData = {
  /** false when the log files don't exist in this setup (Docker); `message` explains. */
  available: boolean; message?: string;
  sources: { id: string; label: string; available: boolean; error?: string; truncated?: boolean }[];
  lines: LogEntry[]; matched: number;
};

export type SecuritySeverity = 'low' | 'medium' | 'high' | 'critical';
export type SecurityEvent = { at: number | null; type: string; severity: SecuritySeverity; title: string; detail: string; ip: string | null; source: string };
export type SecurityData = { available: boolean; message?: string; events: SecurityEvent[] };

export type ZigbeeEvent = {
  at: number; type: string;
  data: { friendly_name?: string; ieee_address?: string; status?: string; definition?: { model: string; vendor: string } | null };
};
export type ZigbeeMonitorData = { zigbee: ZigbeeStatus; events: ZigbeeEvent[] };
