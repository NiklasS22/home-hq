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
  /** Live data only: epoch ms of the last hook event, for ordering. */
  lastEventAt?: number | null;
  ended?: boolean;
  /**
   * Live data only: what the session waits for. permission = a permission prompt, answer = it asked a question,
   * pr = its branch has an open PR awaiting review, done = finished and asked nothing.
   */
  need?: 'permission' | 'answer' | 'pr' | 'done' | null;
  /** One line from the session, untrusted: render as plain text only. */
  needText?: string;
  /** Epoch ms since when it waits (for pr: when the PR was opened). */
  needAt?: number | null;
  /** Pull request number when need is "pr". */
  pr?: number | null;
};
export type AgentsData = {
  /** 'claude-code-hooks' = live, 'demo' = seed mock data. */
  source?: 'claude-code-hooks' | 'demo';
  lastEventAt?: number | null;
  rooms: Room[]; agents: Agent[];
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
  /** Head commit shown in the card; approving merges exactly this commit. */
  headSha?: string;
  /** Opened from a fork, i.e. by someone outside the repository. */
  external?: boolean;
  /** Pending again because of commits newer than the last changes-requested comment. */
  revised?: boolean;
  /** Open PRs only: behind = main moved on without conflicts, dirty = conflicts, unknown = GitHub still computing. */
  mergeState?: MergeState | null;
  /** Labelled needs-rebase: the agent was asked to bring the branch up to date and resolve conflicts. */
  needsRebase?: boolean;
};
export type MergeState = 'clean' | 'behind' | 'dirty' | 'blocked' | 'unstable' | 'draft' | 'unknown';
export type ReviewsData = {
  /** 'github' = live pull requests, 'demo' = seed mock data. */
  source?: 'github' | 'demo';
  repo?: string;
  /** Present when GitHub is not configured or failed; the UI shows it as a hint. */
  warning?: string;
  /** Whether the signed-in user may approve/reject (realm role "admin"). */
  canDecide?: boolean;
  proposals: Proposal[];
  /** The server answered from its last result and is refreshing from GitHub in the background. */
  updating?: boolean;
  refreshedAt?: string;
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
export type SecurityData = { available: boolean; message?: string; events: SecurityEvent[]; sources?: string[] };

export type RouterInterface = {
  index: number; name: string; descr: string | null; type: number | null;
  status: 'up' | 'down' | 'testing' | 'unknown' | 'dormant' | 'notPresent' | 'lowerLayerDown';
  speedBps: number | null;
  /** Epoch ms of the last up/down change, from ifLastChange; null when unknown or before the router started. */
  changedAt: number | null;
  /** Bits per second since the previous poll; null on the first poll or after a counter reset. */
  inBps: number | null; outBps: number | null;
  inBytes: number | null; outBytes: number | null; counters: 32 | 64;
};
/** [epoch ms, in bit/s, out bit/s] */
export type TrafficSample = [number, number, number];
export type RouterSnmpStatus = {
  configured: boolean; intervalSec: number; error: string | null; lastOkAt: number | null; lastPollAt: number | null;
  at?: number; sysDescr?: string | null; sysName?: string | null; uptimeSec?: number | null;
  /** Names of the interfaces used as WAN and LAN. */
  wan?: string | null; lan?: string | null; interfaces?: RouterInterface[];
  history: { wan: TrafficSample[]; lan: TrafficSample[] };
};
export type RouterSyslogStatus = {
  configured: boolean; listening: boolean; error: string | null; address: string | null; port: number | null; routerIp: string;
  received: number; dropped: number; lastPacketAt: number | null; stored: number;
};
export type RouterData = { routerIp: string; snmp: RouterSnmpStatus; syslog: RouterSyslogStatus };
export type RouterLogEntry = {
  /** Receive time (epoch ms); `ts` is the router's own timestamp when the line had one. */
  t: number; ts: number | null; level: LogLevel; app: string | null; msg: string;
  sec?: { type: string; severity: SecuritySeverity; title: string };
};
export type RouterLogData = { syslog: RouterSyslogStatus; lines: RouterLogEntry[]; matched: number };

export type ZigbeeEvent = {
  at: number; type: string;
  data: { friendly_name?: string; ieee_address?: string; status?: string; definition?: { model: string; vendor: string } | null };
};
export type ZigbeeMonitorData = { zigbee: ZigbeeStatus; events: ZigbeeEvent[] };

export type MaintenanceActionId = 'restart' | 'update' | 'rebuild' | 'stop' | 'hooks';
export type MaintenanceState = 'running' | 'done' | 'failed';
export type MaintenanceData = {
  /** false unless Home HQ runs on the Windows PC via start.ps1 (actions are refused then). */
  enabled: boolean;
  actions: { id: MaintenanceActionId; label: string; script: string }[];
  running: { id: MaintenanceActionId; label: string; by: string | null; startedAt: string } | null;
  /** Last action; `output` is the masked tail of its log. */
  last: {
    id: MaintenanceActionId; label: string; by: string | null; state: MaintenanceState; message: string;
    startedAt: string; finishedAt: string | null; output: string[];
  } | null;
  version: {
    commit: string | null; short: string | null; branch: string | null; subject: string | null; date: string | null;
    /** Commits origin/main has that HEAD lacks (and the reverse), as of the last `git fetch`. */
    behind: number | null; ahead: number | null;
    fetchedAt: string | null; fetchError: string | null; fetching: boolean;
  };
  uptime: { apiStartedAt: string; apiSec: number; hostSec: number };
  services: {
    checks: Omit<MonitoredService, 'history'>[];
    zigbee: { configured: boolean };
    syslog: { configured: boolean; listening: boolean; error: string | null; port: number | null; lastPacketAt: number | null };
    snmp: { configured: boolean; error: string | null; lastOkAt: number | null };
  };
  /** Whether the "Home HQ start" logon task exists; null when unknown (not Windows). */
  startAtLogon: boolean | null;
  root: string | null;
  logsDir: string | null;
  users: { configured: boolean };
};

export type AccessLevel = 'none' | 'user' | 'admin';
export type ManagedUser = {
  id: string; username: string; email: string | null; name: string | null; enabled: boolean; createdAt: number | null; level: AccessLevel;
  /** Holds Keycloak user-admin roles (from create-admin.ps1); the dashboard can't lower such an account. */
  keycloakAdmin: boolean;
};
export type UsersData = { configured: boolean; users: ManagedUser[] };
