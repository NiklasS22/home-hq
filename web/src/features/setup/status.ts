import type { Tone } from '../../ui';
import type { IntegrationCategory, IntegrationStatus } from './types';

/** Plain words for each status, for someone who doesn't remember what the integration does. */
export const STATUS: Record<IntegrationStatus, { tone: Tone; label: string }> = {
  unconfigured: { tone: 'neutral', label: 'Not set up' },
  ok: { tone: 'ok', label: 'Working' },
  warning: { tone: 'warn', label: 'Needs a look' },
  error: { tone: 'bad', label: 'Not working' },
  disabled: { tone: 'neutral', label: 'Turned off' },
};

export const CATEGORY_LABEL: Record<IntegrationCategory, string> = {
  core: 'Home HQ',
  network: 'Network',
  devices: 'Devices',
  development: 'Development',
  nodes: 'Home servers',
};
export const CATEGORY_ORDER: IntegrationCategory[] = ['core', 'network', 'devices', 'development', 'nodes'];
