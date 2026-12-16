import { api, isNotFound, send } from '../../lib/http';
import { shared, useShared } from '../../lib/shared';
import { previewIntegrations } from './mock';
import type { CheckResult, DiscoveryNetwork, DiscoveryResult, IntegrationDetail, IntegrationSummary, SetupStatus, TestResult } from './types';

/** The server predates the integrations API (it answers 404). Shown as "update needed" outside development. */
export class ServerUpdateNeeded extends Error {
  constructor() {
    super('This part needs a newer Home HQ server. Update Home HQ (Setup → Maintenance → Update), then reload this page.');
  }
}

/** Read result plus whether it is development preview data rather than the server's. */
export type Sourced<T> = { value: T; preview: boolean };

const PREVIEW_ALLOWED = import.meta.env.DEV;
/** Set once the server answered 404 for the integrations API; writes then go to the preview data too. */
let previewMode = false;

async function read<T>(real: () => Promise<T>, preview: () => T): Promise<Sourced<T>> {
  if (previewMode) return { value: preview(), preview: true };
  try {
    return { value: await real(), preview: false };
  } catch (e) {
    if (!isNotFound(e)) throw e;
    if (!PREVIEW_ALLOWED) throw new ServerUpdateNeeded();
    previewMode = true;
    return { value: preview(), preview: true };
  }
}

const write = <T>(real: () => Promise<T>, preview: () => T): Promise<T> =>
  previewMode ? Promise.resolve().then(preview) : real();

const path = (id: string) => `/api/integrations/${encodeURIComponent(id)}`;

export const setupApi = {
  integrations: () => read(() => api<IntegrationSummary[]>('/api/integrations'), previewIntegrations.list),
  integration: (id: string) => read(() => api<IntegrationDetail>(path(id)), () => previewIntegrations.get(id)),
  /** Omitted secret keys keep the stored value; `null` clears it. Admin only. */
  save: (id: string, values: Record<string, unknown>) =>
    write(() => send<IntegrationDetail>('PUT', path(id), { values }), () => previewIntegrations.save(id, values)),
  /** Tests the given (unsaved) values, or the saved ones without `values`. Admin only. */
  test: (id: string, values?: Record<string, unknown>) =>
    write(() => send<TestResult>('POST', `${path(id)}/test`, values ? { values } : {}), () => previewIntegrations.test(id, values)),
  /** Networks the server can search for this integration. Admin only. */
  discoverNetworks: (id: string) =>
    write(() => api<{ networks: DiscoveryNetwork[] }>(`${path(id)}/discover`), previewIntegrations.discoverNetworks),
  /** Searches the chosen networks (at most two, private, /24 or smaller). Admin only. */
  discover: (id: string, networks: string[]) =>
    write(() => send<DiscoveryResult>('POST', `${path(id)}/discover`, { networks }), previewIntegrations.discover),
  /** Runs one guide step's live check on the given (unsaved) values. Admin only. */
  check: (id: string, check: string, values?: Record<string, unknown>) =>
    write(() => send<CheckResult>('POST', `${path(id)}/checks/${encodeURIComponent(check)}`, values ? { values } : {}), () => previewIntegrations.check(id, check, values)),
  remove: (id: string) => write(() => send<IntegrationDetail>('DELETE', path(id)), () => previewIntegrations.remove(id)),
  status: () => read(() => api<SetupStatus>('/api/setup/status'), previewIntegrations.status),
};

/** Integration list and setup checklist, shared by the Setup tab and every card's "Set up" button. */
export const integrationsStore = shared(setupApi.integrations, 60_000);
export const setupStatusStore = shared(setupApi.status, 60_000);

export const useIntegrations = () => useShared(integrationsStore);
export const useSetupStatus = () => useShared(setupStatusStore);

/** After a save or removal: reload the list and the checklist everywhere. */
export const refreshSetup = () => Promise.all([integrationsStore.refresh(), setupStatusStore.refresh()]);
