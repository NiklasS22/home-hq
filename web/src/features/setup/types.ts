import type { FieldSpec } from '../../ui/formModel';

/** Shared API contract with the server (issue #40, "Shared API contract"). */
export type IntegrationCategory = 'core' | 'network' | 'devices' | 'development' | 'nodes';
export type IntegrationStatus = 'unconfigured' | 'ok' | 'warning' | 'error' | 'disabled';

export type IntegrationSummary = {
  id: string;
  name: string;
  description: string;
  category: IntegrationCategory;
  status: IntegrationStatus;
  message?: string;
  /** 'env' = set in the server's .env file: wins over app settings and is read-only here. */
  configuredBy: 'app' | 'env' | null;
};

export type GuideStep = {
  title: string;
  /** Markdown. */
  body: string;
  /** 'test': the step passes when "Test connection" succeeds. Any other value names a live check of the integration. */
  check?: string;
  /** Seconds: while the check is pending, it runs again this often (e.g. "waiting for the first log line"). */
  watch?: number;
  /** The step offers an opt-in search of the local network (`/discover`) that fills in the form. */
  discover?: boolean;
  /** In-app link shown as a button under the step, e.g. `#devices/register`. */
  link?: { label: string; href: string };
};

/** Result of a guide step's live check (`POST /api/integrations/:id/checks/:check`). */
export type CheckResult = {
  ok: boolean;
  message: string;
  /** Not failed, still waiting for something. */
  pending?: boolean;
  details?: unknown;
  /** Suggested form values by field key. */
  fill?: Record<string, unknown>;
  /** One command for the owner to copy and run, e.g. in an administrator PowerShell. */
  command?: string;
};

export type IntegrationDetail = IntegrationSummary & {
  schema: { fields: FieldSpec[] };
  /** Secret fields come as `{ set: boolean }`, never as their value. */
  values: Record<string, unknown>;
  guide?: GuideStep[];
};

/** One step of a connection test; `ok: null` = not tried because an earlier step failed. */
export type TestCheck = { id: string; label: string; ok: boolean | null; message?: string };

export type TestResult = { ok: boolean; message: string; checks?: TestCheck[]; details?: unknown };

/** A network the server may search for an integration; `localhost` is the Home HQ PC itself. */
export type DiscoveryNetwork = { id: string; label: string };
export type DiscoveryHit = { label: string; values: Record<string, unknown> };
export type DiscoveryResult = { found: DiscoveryHit[]; scanned: number; ms: number };

export type SetupItem = {
  id: string;
  title: string;
  description: string;
  done: boolean;
  required: boolean;
  /** Integration id that completes this item. */
  integration?: string;
  /** In-app link (e.g. "#setup/maintenance") when the item isn't an integration. */
  href?: string;
};

export type SetupStatus = { complete: boolean; items: SetupItem[] };
