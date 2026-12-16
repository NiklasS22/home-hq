import type { ZigbeeStatus } from '../devices/types';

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
