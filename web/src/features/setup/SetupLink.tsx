import { Settings2 } from 'lucide-react';
import { ButtonLink, type ButtonVariant } from '../../ui';
import { useIntegrations } from './api';
import { findIntegration, setupHref, SOURCE_IDS, type Source } from './routes';
import type { IntegrationSummary } from './types';

/** "Set up" button that opens the Setup tab at the integration serving `source`. */
export function SetupButton({ source, label = 'Set up', variant = 'solid' }: { source: Source; label?: string; variant?: ButtonVariant }) {
  const { data } = useIntegrations();
  const id = findIntegration(source, data?.value)?.id ?? SOURCE_IDS[source][0];
  return <ButtonLink variant={variant} href={setupHref({ view: 'integration', id })} icon={<Settings2 size={15} />}>{label}</ButtonLink>;
}

/**
 * The server's integration for `source`; null while unknown, on an older server or with preview data,
 * so cards fall back to what their own endpoint says.
 */
export function useSourceIntegration(source: Source): IntegrationSummary | null {
  const { data } = useIntegrations();
  return data && !data.preview ? findIntegration(source, data.value) : null;
}
