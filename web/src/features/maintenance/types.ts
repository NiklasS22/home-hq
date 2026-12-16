import type { MonitoredService } from '../monitoring/types';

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

export type UpdateStatus = { state: 'running' | 'done' | 'failed'; message: string; from?: string; to?: string; startedAt: string; finishedAt?: string };
export type UpdateInfo = { enabled: boolean; startedAt: string; commit: string | null; branch: string | null; status: UpdateStatus | null; log: string[] };
