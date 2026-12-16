import { useIntegrations } from './api';
import { findIntegration, type Source } from './routes';
import type { IntegrationSummary } from './types';

/**
 * The server's integration for `source`; null while unknown, on an older server or with preview data,
 * so cards fall back to what their own endpoint says.
 */
export function useSourceIntegration(source: Source): IntegrationSummary | null {
  const { data } = useIntegrations();
  return data && !data.preview ? findIntegration(source, data.value) : null;
}

/**
 * Whether `source` is not set up. Uses the server's integration status when it has one, otherwise
 * `legacy`, the card's own reading of its endpoint (servers without the integrations API).
 */
export function useNotConfigured(source: Source, legacy: boolean): boolean {
  const integration = useSourceIntegration(source);
  return integration ? integration.status === 'unconfigured' : legacy;
}
