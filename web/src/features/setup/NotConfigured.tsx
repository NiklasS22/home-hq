import type { ReactNode } from 'react';
import { GitPullRequest, Radio, Router } from 'lucide-react';
import { EmptyState } from '../../ui';
import { useIsAdmin } from '../account/useIsAdmin';
import { SetupButton, useSourceIntegration } from './SetupLink';
import type { Source } from './routes';

const COPY: Record<Source, { icon: ReactNode; title: string; text: string }> = {
  github: {
    icon: <GitPullRequest size={22} />,
    title: 'GitHub is not connected',
    text: 'shows the pull requests and branches of your Home HQ repository on GitHub. Connect GitHub once and it fills in by itself.',
  },
  zigbee: {
    icon: <Radio size={22} />,
    title: 'Zigbee is not connected',
    text: 'shows your Zigbee lights, sensors and plugs through Zigbee2MQTT. Connect it once to see them here and to pair new ones.',
  },
  router: {
    icon: <Router size={22} />,
    title: 'Router monitoring is not set up',
    text: 'shows whether the internet is up, how much traffic flows and what the router logs. Connect your router once to see it here.',
  },
};

/** Empty state for a card whose data source isn't set up: what is missing and a button to the right integration. */
export function NotConfigured({ source, feature, compact, children }: { source: Source; feature: string; compact?: boolean; children?: ReactNode }) {
  const isAdmin = useIsAdmin();
  const c = COPY[source];
  return (
    <EmptyState icon={c.icon} title={c.title} compact={compact}
      actions={<SetupButton source={source} label={isAdmin === false ? 'See what is needed' : 'Set up'} />}>
      <p>{feature} {c.text}</p>
      {isAdmin === false && <p className="muted">Only an admin can connect it. Ask them, or sign in as an admin.</p>}
      {children}
    </EmptyState>
  );
}

/**
 * Whether `source` is not set up. Uses the server's integration status when it has one, otherwise
 * `legacy`, the card's own reading of its endpoint (servers without the integrations API).
 */
export function useNotConfigured(source: Source, legacy: boolean): boolean {
  const integration = useSourceIntegration(source);
  return integration ? integration.status === 'unconfigured' : legacy;
}
