// Whole app against a stubbed API and login, as on a fresh install with nothing set up. For browser checks.
// ?server=new also serves the integrations API from the data below; default: the API answers 404 (older server).
// ?admin=0 signs in as a user without the admin role.
// ?zigbee=connected: Zigbee2MQTT is connected but has no devices yet.
import Keycloak from 'keycloak-js';
import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import '../src/index.css';
import '../src/ui/ui.css';
import App from '../src/App';
import { initAuth } from '../src/lib/auth';

const params = new URLSearchParams(location.search);
const admin = params.get('admin') !== '0';
const newServer = params.get('server') === 'new';

Keycloak.prototype.init = async function init() {
  this.authenticated = true;
  this.token = 'fixture';
  this.subject = 'fixture-user';
  this.tokenParsed = { name: admin ? 'Test Admin' : 'Test User', preferred_username: admin ? 'admin' : 'user' };
  return true;
};
Keycloak.prototype.updateToken = async () => true;
Keycloak.prototype.createAccountUrl = () => '#';
Keycloak.prototype.logout = async () => {};

const integrations = [
  {
    id: 'github', name: 'GitHub', description: 'Pull requests for Feature review and Git flow.', category: 'development',
    status: 'unconfigured', configuredBy: null,
    schema: { fields: [
      { key: 'repo', label: 'Repository', type: 'text', required: true, placeholder: 'owner/name' },
      { key: 'token', label: 'Access token', type: 'secret', required: true },
    ] },
    values: { repo: null, token: { set: false } },
    guide: [{ title: 'Create a token', body: 'Create a fine-grained token.' }, { title: 'Test it', body: 'Click **Test connection**.', check: 'test' }],
  },
  {
    id: 'zigbee2mqtt', name: 'Zigbee2MQTT', description: 'Zigbee devices.', category: 'devices', status: 'unconfigured', configuredBy: null,
    schema: { fields: [{ key: 'url', label: 'Address', type: 'url', required: true }] }, values: { url: null },
  },
  {
    id: 'router', name: 'Router', description: 'Internet status and traffic.', category: 'network', status: 'ok', configuredBy: 'env',
    schema: { fields: [{ key: 'host', label: 'Router address', type: 'host', required: true }] }, values: { host: '192.168.1.1' },
  },
];
const summary = ({ schema: _s, values: _v, guide: _g, ...s }) => s;

const zigbee = params.get('zigbee') === 'connected'
  ? { configured: true, connected: true, bridgeOnline: true, error: null, version: '2.1.0', coordinator: 'zStack3x0', firmware: '20230507', channel: 15 }
  : { configured: false, connected: false, bridgeOnline: false, error: null, version: null, coordinator: null };
const now = Date.now();
const GET = {
  '/api/me': { isAdmin: admin },
  '/api/agents': { source: 'claude-code-hooks', lastEventAt: null, rooms: [], agents: [] },
  '/api/reviews': { source: 'github', canDecide: admin, proposals: [], warning: 'GitHub is not connected yet. Run scripts\\setup-github.ps1 on the server.' },
  '/api/git': { source: 'github', warning: 'GitHub is not connected yet. Run scripts\\setup-github.ps1 on the server.', repo: '', head: { branch: 'main', commit: '' }, stages: [], branches: [], commits: [] },
  '/api/files/tree': { root: 'workspace', files: [{ path: 'README.md', size: 12, mtime: now }] },
  '/api/files/content': { path: 'README.md', content: '# Workspace\n', mtime: now, size: 12 },
  '/api/services': { groups: [] },
  '/api/devices': { zigbee, devices: [], pairing: { enabled: false, endsAt: null } },
  '/api/monitoring/health': { intervalSec: 30, checkedAt: now, services: [] },
  '/api/monitoring/zigbee': { zigbee, events: [] },
  '/api/monitoring/security': { available: false, message: 'No security log in this setup.', events: [] },
  '/api/monitoring/logs': { available: false, message: 'No log files in this setup.', sources: [], lines: [], matched: 0 },
  '/api/monitoring/router': {
    routerIp: '192.168.1.1',
    snmp: { configured: false, intervalSec: 60, error: null, lastOkAt: null, lastPollAt: null, history: { wan: [], lan: [] } },
    syslog: { configured: false, listening: false, error: null, address: null, port: null, routerIp: '192.168.1.1', received: 0, dropped: 0, lastPacketAt: null, stored: 0 },
  },
  '/api/health': { ok: true, startedAt: new Date(now).toISOString() },
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
  const method = (init.method ?? 'GET').toUpperCase();
  const p = url.pathname;
  if (p === '/api/config') return json({ keycloakUrl: 'http://fixture.invalid', realm: 'home', clientId: 'home-dashboard' });
  if (p.startsWith('/api/integrations') || p === '/api/setup/status') {
    if (!newServer) return json({ error: 'Not found' }, 404);
    if (p === '/api/setup/status') {
      const items = [{ id: 'github', title: 'Connect GitHub', description: 'Needed for Feature review.', done: false, required: true, integration: 'github' }];
      return json({ complete: false, items });
    }
    if (p === '/api/integrations') return json(integrations.map(summary));
    const [, , , id, action] = p.split('/');
    const it = integrations.find((i) => i.id === id);
    if (!it) return json({ error: 'Unknown integration' }, 404);
    if (method !== 'GET' && !admin) return json({ error: 'Admins only' }, 403);
    if (action === 'test') return json({ ok: false, message: 'Could not reach GitHub: the token was refused (401).', details: { status: 401 } });
    return json(it);
  }
  if (method === 'GET' && GET[p]) return json(GET[p]);
  return json({ error: `No fixture for ${method} ${p}` }, 404);
};

initAuth().then(() => createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>));
