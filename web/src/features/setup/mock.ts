import { secretPresent, toPayload, validate } from '../../ui/formModel';
import type { DiscoveryNetwork, DiscoveryResult, IntegrationDetail, IntegrationSummary, SetupStatus, TestResult } from './types';

/**
 * Preview data for development, used only while the server has no /api/integrations (it answers 404).
 * Changes live in memory until the page reloads; nothing is sent anywhere.
 */
const seed = (): IntegrationDetail[] => [
  {
    id: 'github', name: 'GitHub', category: 'development', status: 'ok', configuredBy: 'env',
    description: 'Pull requests for Feature review and the Git flow card.',
    message: 'Connected to example/home-hq.',
    schema: {
      fields: [
        { key: 'repo', label: 'Repository', type: 'text', required: true, placeholder: 'owner/name',
          help: 'The GitHub repository whose pull requests you review, written as owner/name.' },
        { key: 'token', label: 'Access token', type: 'secret', required: true,
          help: 'A fine-grained personal access token that can only see this one repository.' },
      ],
    },
    values: { repo: 'example/home-hq', token: { set: true } },
    guide: [
      { title: 'Create a token', body: '1. Open **GitHub → Settings → Developer settings → Fine-grained tokens** and click **Generate new token**.\n2. Under *Repository access* choose **Only select repositories** and pick your Home HQ repository.\n3. Give it **Pull requests: Read and write**, **Contents: Read and write** and **Issues: Read and write**.' },
      { title: 'Paste it here and test', body: 'Enter the repository and the token below, then click **Test connection**.', check: 'test' },
    ],
  },
  {
    id: 'zigbee2mqtt', name: 'Zigbee2MQTT', category: 'devices', status: 'unconfigured', configuredBy: null,
    description: 'Your Zigbee devices in the Devices tab, and pairing new ones.',
    schema: {
      fields: [
        { key: 'url', label: 'Zigbee2MQTT address', type: 'url', required: true, placeholder: 'http://192.168.1.30:8080',
          help: 'The address you open in the browser to see the Zigbee2MQTT web page.' },
        { key: 'token', label: 'Frontend token', type: 'secret',
          help: 'Only needed if you set frontend.auth_token in Zigbee2MQTT. Leave empty otherwise.' },
      ],
    },
    values: { url: null, token: { set: false } },
    guide: [
      { title: 'Get a coordinator stick', body: 'A USB or network stick such as the SONOFF **ZBDongle-P** or SMLIGHT **SLZB-06**.' },
      { title: 'Install Zigbee2MQTT', body: 'Run Zigbee2MQTT and Mosquitto, for example with Docker:\n\n```yaml\nservices:\n  zigbee2mqtt:\n    image: ghcr.io/koenkk/zigbee2mqtt\n```' },
      { title: 'Turn on the web frontend', body: 'In Zigbee2MQTT\'s `configuration.yaml`:\n\n```yaml\nfrontend:\n  enabled: true\n```' },
      { title: 'Find it on your network', body: 'Home HQ can look for the Zigbee2MQTT page on the networks you tick.', discover: true },
      { title: 'Connect and test', body: 'Paste the address below and click **Test connection**.', check: 'test' },
      { title: 'Pair your first device', body: 'Open **Devices → Register device**.', link: { label: 'Pair a device', href: '#devices/register' } },
    ],
  },
  {
    id: 'router', name: 'Router', category: 'network', status: 'warning', configuredBy: 'app',
    description: 'Internet status, traffic and the router\'s log in Monitoring.',
    message: 'SNMP answers, but no log lines arrived yet.',
    schema: {
      fields: [
        { key: 'host', label: 'Router address', type: 'host', required: true, placeholder: '192.168.1.1',
          help: 'The IP address you use to open the router\'s settings page.' },
        { key: 'snmpCommunity', label: 'SNMP community', type: 'secret',
          help: 'The read-only "community" you set in the router\'s SNMP settings. Leave empty to skip traffic data.' },
        { key: 'snmpInterval', label: 'Check every (seconds)', type: 'number', min: 30, max: 300, default: 60 },
        { key: 'syslog', label: 'Receive the router\'s log', type: 'boolean', default: true },
        { key: 'syslogPort', label: 'Log port', type: 'number', min: 1, max: 65535, default: 514,
          help: 'Keep 514 unless your router lets you pick another port and 514 is taken.' },
        { key: 'wanInterface', label: 'Internet interface', type: 'select',
          options: [{ value: 'auto', label: 'Find automatically' }, { value: 'eth0', label: 'eth0' }, { value: 'ppp0', label: 'ppp0' }],
          default: 'auto', required: true },
      ],
    },
    values: { host: '192.168.1.1', snmpCommunity: { set: true }, snmpInterval: 60, syslog: true, syslogPort: 514, wanInterface: 'auto' },
    guide: [
      { title: 'Turn on SNMP in the router', body: 'Router settings → **Advanced → System tools → SNMP**: turn the SNMP agent on and set a long random read-only community. Keep SNMP from the internet (WAN) off.' },
      { title: 'Send the log to this PC', body: 'Router settings → **System log → Log settings**: send the log to this PC\'s IP address on port 514.' },
      { title: 'Enter the details and test', body: 'Fill in the address and community below and click **Test connection**.', check: 'test' },
    ],
  },
];

let store = seed();

const summary = ({ schema: _s, values: _v, guide: _g, ...s }: IntegrationDetail): IntegrationSummary => s;
const copy = <T>(v: T): T => structuredClone(v);
const find = (id: string) => {
  const d = store.find((x) => x.id === id);
  if (!d) throw new Error(`No integration "${id}" in the preview data.`);
  return d;
};

export const previewIntegrations = {
  list: (): IntegrationSummary[] => store.map(summary),
  get: (id: string): IntegrationDetail => copy(find(id)),
  save(id: string, values: Record<string, unknown>): IntegrationDetail {
    const d = find(id);
    if (d.configuredBy === 'env') throw new Error('Set in .env on the server; change it there.');
    const next = { ...d.values };
    for (const [k, v] of Object.entries(values)) {
      const f = d.schema.fields.find((x) => x.key === k);
      if (!f) continue;
      next[k] = f.type === 'secret' ? { set: v !== null && v !== '' } : v;
    }
    const errors = validate(d.schema.fields, next);
    if (Object.keys(errors).length) throw new Error(`Check these fields: ${Object.keys(errors).join(', ')}.`);
    Object.assign(d, { values: next, status: 'ok', configuredBy: 'app', message: 'Saved in the preview. Nothing was contacted.' });
    return copy(d);
  },
  test(id: string, values?: Record<string, unknown>): TestResult {
    const d = find(id);
    const merged = { ...d.values };
    for (const [k, v] of Object.entries(values ?? {})) merged[k] = d.schema.fields.find((f) => f.key === k)?.type === 'secret' ? (v === null ? { set: false } : v) : v;
    const missing = d.schema.fields.filter((f) => f.required && (f.type === 'secret' ? !secretPresent(merged[f.key]) : merged[f.key] == null || merged[f.key] === ''));
    return missing.length
      ? { ok: false, message: `Preview: fill in ${missing.map((f) => f.label).join(', ')} first.` }
      : { ok: true, message: 'Preview: the values look right. Nothing was contacted.', details: { checked: toPayload(d.schema.fields, merged) } };
  },
  discoverNetworks: (): { networks: DiscoveryNetwork[] } => ({
    networks: [{ id: 'localhost', label: 'This PC (localhost)' }, { id: '192.168.1.0/24', label: '192.168.1.0/24 (Ethernet, preview)' }],
  }),
  discover: (): DiscoveryResult => ({
    found: [{ label: 'Zigbee2MQTT at 192.168.1.30:8081 (preview)', values: { url: 'http://192.168.1.30:8081' } }], scanned: 255, ms: 900,
  }),
  remove(id: string): IntegrationDetail {
    const d = find(id);
    const fresh = seed().find((x) => x.id === id)!;
    Object.assign(d, {
      status: 'unconfigured', configuredBy: null, message: undefined,
      values: Object.fromEntries(fresh.schema.fields.map((f) => [f.key, f.type === 'secret' ? { set: false } : null])),
    });
    return copy(d);
  },
  status(): SetupStatus {
    const done = (id: string) => store.some((x) => x.id === id && x.status !== 'unconfigured');
    const items: SetupStatus['items'] = [
      { id: 'admin', title: 'Admin account', description: 'Someone who can change settings and approve changes.', done: true, required: true },
      { id: 'github', title: 'Connect GitHub', description: 'Needed for Feature review and Git flow.', done: done('github'), required: true, integration: 'github' },
      { id: 'zigbee', title: 'Connect Zigbee devices', description: 'Shows your lights, sensors and plugs in Devices.', done: done('zigbee2mqtt'), required: false, integration: 'zigbee2mqtt' },
      { id: 'router', title: 'Watch the router', description: 'Internet status and traffic in Monitoring.', done: done('router'), required: false, integration: 'router' },
      { id: 'hooks', title: 'Show Claude Code sessions', description: 'Live agent sessions in Agent HQ. Install the hooks from Maintenance.', done: false, required: false, href: '#setup/maintenance' },
    ];
    return { complete: items.every((i) => i.done || !i.required), items };
  },
};
