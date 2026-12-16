import type { IntegrationSummary } from './types';

/** Pages inside the Setup tab, addressed by the URL hash, e.g. `#setup/integration/github`. */
export type SetupRoute =
  | { view: 'overview' }
  | { view: 'integration'; id: string }
  | { view: 'guide'; slug: string }
  | { view: 'maintenance' };

export function parseSetupRoute(hash: string): SetupRoute {
  const [tab, view, ...rest] = hash.replace(/^#/, '').split('/');
  const arg = decodeURIComponent(rest.join('/'));
  if (tab !== 'setup') return { view: 'overview' };
  if (view === 'integration' && arg) return { view: 'integration', id: arg };
  if (view === 'guide' && arg) return { view: 'guide', slug: arg };
  if (view === 'maintenance') return { view: 'maintenance' };
  return { view: 'overview' };
}

export function setupHref(r: SetupRoute): string {
  switch (r.view) {
    case 'integration': return `#setup/integration/${encodeURIComponent(r.id)}`;
    case 'guide': return `#setup/guide/${encodeURIComponent(r.slug)}`;
    case 'maintenance': return '#setup/maintenance';
    default: return '#setup';
  }
}

/**
 * Data sources that cards outside the Setup tab depend on, and the integration ids that can serve each,
 * best first. The server names the ids; the extra ones keep the links working if it picks another name.
 */
export const SOURCE_IDS = {
  github: ['github'],
  zigbee: ['zigbee2mqtt', 'zigbee'],
  router: ['router', 'router-snmp', 'router-syslog'],
} as const;
export type Source = keyof typeof SOURCE_IDS;

/** The id of the integration serving `source` in `list`, or null when the server has none. */
export function findIntegration(source: Source, list: IntegrationSummary[] | null | undefined): IntegrationSummary | null {
  for (const id of SOURCE_IDS[source]) {
    const hit = list?.find((i) => i.id === id);
    if (hit) return hit;
  }
  return null;
}

/** For a route id the server doesn't know: the integration of the same source under another id, if any. */
export function resolveAlias(id: string, list: IntegrationSummary[]): IntegrationSummary | null {
  const source = (Object.keys(SOURCE_IDS) as Source[]).find((s) => s === id || (SOURCE_IDS[s] as readonly string[]).includes(id));
  return source ? findIntegration(source, list) : null;
}
