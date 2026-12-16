// Composition root: builds every dependency once and passes it to the routers that need it.
// See docs/adr/0003-server-core-integrations.md.
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { AgentTracker } from './agents.js';
import { SettingsStore } from './config/settings.js';
import { IntegrationRegistry } from './integrations/registry.js';
import { githubIntegration } from './integrations/github.js';
import { routerIntegration } from './integrations/router.js';
import { zigbeeIntegration } from './integrations/zigbee.js';
import { FirstRunStore } from './firstRun.js';
import { nodeIntegration, nodesIntegration } from './integrations/nodes.js';
import { AgentFiles } from './nodes/agentFiles.js';
import { NodeMetrics } from './nodes/metrics.js';
import { NodeService } from './nodes/service.js';
import { NodeStore } from './nodes/store.js';
import { KeycloakAdmin } from './keycloakAdmin.js';
import { maintenanceRouter } from './maintenance.js';
import { HealthMonitor, httpCheck, linkTargets } from './monitoring.js';
import { DataFiles, Workspace } from './workspace.js';
import { keycloakAuth, requireAccess, requireRole } from './http/auth.js';
import { devicesRouter } from './http/devices.js';
import { errorHandler } from './http/errors.js';
import { filesRouter } from './http/files.js';
import { firstRunRouter } from './http/firstRun.js';
import { githubRouter } from './http/github.js';
import { integrationsRouter, setupRouter } from './http/integrations.js';
import { monitoringRouter } from './http/monitoring.js';
import { agentFilesRouter, nodeAgentRouter } from './http/nodeAgent.js';
import { nodesRouter } from './http/nodes.js';
import { serviceCatalog, servicesRouter } from './http/services.js';

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Scripts only from this origin: an injected <script> or event handler does not run even if markup slips through. */
function securityHeaders(keycloakPublicUrl) {
  // Keycloak's origin is needed for keycloak-js token requests.
  const keycloakOrigin = new URL(keycloakPublicUrl).origin;
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
    `connect-src 'self' ${keycloakOrigin}`, `frame-src ${keycloakOrigin}`, `form-action 'self' ${keycloakOrigin}`,
    "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'",
  ].join('; ');
  return (_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': csp,
    });
    next();
  };
}

/**
 * @param {object} o
 * @param {ReturnType<import('./config/bootstrap.js').loadBootstrap>} o.config
 * @param {Record<string, string>} [o.env] set environment variables, for integration overrides
 * @param {import('express').RequestHandler} [o.authenticate] replaces the Keycloak token check (tests)
 * @param {object} [o.integrations] adapter factories to replace (tests)
 * @param {object} [o.users] replaces the Keycloak user admin client (tests)
 * @param {() => number} [o.now] clock for the node service (tests)
 * @returns {Promise<{ app: import('express').Express, registry: IntegrationRegistry, start: () => Promise<void>, stop: () => Promise<void> }>}
 */
export async function createApp({ config: cfg, env = {}, authenticate, integrations = {}, users, now }) {
  const startedAt = new Date().toISOString();
  const data = new DataFiles({ dataDir: cfg.dataDir, seedDir: cfg.seedDir });
  const workspace = new Workspace({ dir: cfg.workspaceDir });
  const loadServices = serviceCatalog({ workspace, seedDir: cfg.seedDir });

  const store = new SettingsStore({ dataDir: cfg.dataDir });
  await store.load();
  const registry = new IntegrationRegistry({ store, env });
  registry.register((integrations.github ?? githubIntegration)({}));
  const zigbee = registry.register((integrations.zigbee ?? zigbeeIntegration)({ dataDir: cfg.dataDir }));
  const router = registry.register((integrations.router ?? routerIntegration)({ dataDir: cfg.dataDir }));

  const nodeStore = new NodeStore({ dataDir: cfg.dataDir });
  await nodeStore.load();
  const agentFiles = new AgentFiles({ dir: cfg.nodeAgentDir });
  const nodeMetrics = new NodeMetrics({ dataDir: cfg.dataDir, ...(now ? { now } : {}) });
  await nodeMetrics.load(new Set(nodeStore.nodes.map((n) => n.id)));
  const nodes = new NodeService({ store: nodeStore, agentFiles, metrics: nodeMetrics, ...(now ? { now } : {}) });
  registry.register((integrations.nodes ?? nodesIntegration)({ nodes, defaultUrl: cfg.dashboardUrl }));
  for (const n of nodeStore.nodes) if (n.state === 'active') registry.register(nodeIntegration({ nodes, nodeId: n.id }));
  nodes.on('approved', (n) => registry.add(nodeIntegration({ nodes, nodeId: n.id })).catch((e) => console.error(`[nodes] ${e.message}`)));
  nodes.on('removed', (id) => { if (registry.adapters.has(`node:${id}`)) registry.unregister(`node:${id}`).catch(() => {}); });

  const agentTracker = new AgentTracker(cfg.dataDir);
  await agentTracker.load();

  const keycloakAdmin = users ?? new KeycloakAdmin({ baseUrl: cfg.keycloakInternalUrl, realm: cfg.realm, clientSecret: cfg.usersClientSecret });
  const restartEnabled = !!cfg.homeRoot && process.platform === 'win32';
  const logsDir = cfg.homeRoot ? path.join(cfg.homeRoot, '.local', 'logs') : null;

  const selfHost = !cfg.host || cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host === '::' ? '[::1]' : cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host;
  const health = new HealthMonitor({
    dataDir: cfg.dataDir,
    targets: async () => {
      const targets = [
        { id: 'api', name: 'Home HQ API', kind: 'Dashboard', check: () => httpCheck(`http://${selfHost}:${cfg.port}/api/health`) },
        { id: 'keycloak', name: 'Keycloak', kind: 'Auth', check: () => httpCheck(`${cfg.keycloakInternalUrl}/realms/${cfg.realm}`) },
      ];
      if (zigbee.client.configured) {
        targets.push({
          id: 'zigbee2mqtt', name: 'Zigbee2MQTT', kind: 'Bridge',
          check: async () => {
            const st = zigbee.client.status();
            if (st.connected && st.bridgeOnline) return { status: 'up', ms: null };
            if (st.connected) return { status: 'degraded', ms: null, error: 'connected, but the bridge reports offline' };
            return { status: 'down', ms: null, error: st.error ?? 'not connected' };
          },
        });
      }
      if (router.snmp.configured) {
        targets.push(
          { id: 'router', name: 'Router (SNMP)', kind: 'Network',
            check: async () => (router.snmp.error ? { status: 'down', ms: null, error: router.snmp.error } : { status: 'up', ms: null }) },
          { id: 'wan', name: 'Internet (WAN)', kind: 'Network',
            check: async () => {
              const snmp = router.snmp;
              const st = snmp.wanStatus();
              if (st == null) return { status: 'degraded', ms: null, error: snmp.error ? 'router not answering' : 'WAN interface not found' };
              return st === 'up' ? { status: 'up', ms: null } : { status: 'down', ms: null, error: `WAN interface ${st}` };
            } },
        );
      }
      if (cfg.probeServices) {
        try { targets.push(...linkTargets(await loadServices())); } catch { /* services.json unreadable: skip links */ }
      }
      return targets;
    },
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders(cfg.keycloakPublicUrl));
  // Node routes come before the global body parser: they parse with their own, much smaller limits.
  app.use('/api/node-agent', nodeAgentRouter({ nodes }));
  app.use('/node', agentFilesRouter({ agentFiles }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, startedAt }));

  // Public: the SPA needs to know where Keycloak lives before it can log in.
  app.get('/api/config', (_req, res) => res.json({ keycloakUrl: cfg.keycloakPublicUrl, realm: cfg.realm, clientId: cfg.clientId }));

  // Claude Code hook events (machine-to-machine, authenticated with HOME_HQ_HOOK_TOKEN, not Keycloak).
  app.post('/api/agent-events', (req, res) => {
    if (!cfg.hookToken) return res.status(503).json({ error: 'HOME_HQ_HOOK_TOKEN not configured' });
    if (!safeEqual(req.headers.authorization ?? '', `Bearer ${cfg.hookToken}`)) return res.status(401).json({ error: 'bad hook token' });
    agentTracker.handle(req.body);
    res.json({}); // empty JSON = "no decision" for Claude Code
  });

  // Public until the first admin exists, guarded by the one-time setup code.
  app.use('/api/setup/first-run', firstRunRouter({ store: new FirstRunStore({ dataDir: cfg.dataDir }), users: keycloakAdmin }));

  const auth = authenticate ? { requireAuth: authenticate, issuer: null } : keycloakAuth(cfg);
  app.use('/api', auth.requireAuth, requireAccess);

  app.get('/api/me', (req, res) => res.json({ ...req.user, isAdmin: req.user.roles.includes('admin') }));
  app.use('/api', githubRouter({ demoData: cfg.demoData, data, agentTracker }));
  app.use('/api/services', servicesRouter({ loadServices, probeServices: cfg.probeServices }));
  app.use('/api/files', filesRouter({ workspace }));
  app.use('/api/devices', devicesRouter({ zigbee: () => zigbee.client }));
  app.use('/api/monitoring', monitoringRouter({ health, zigbee: () => zigbee.client, router: () => router, logsDir, nodeEvents: () => nodes.securityEvents() }));
  app.use('/api/nodes', nodesRouter({ nodes, registry }));
  app.use('/api/integrations', integrationsRouter({ registry }));
  app.use('/api/setup', setupRouter({ registry, users: keycloakAdmin }));
  app.use('/api/admin', maintenanceRouter({
    enabled: restartEnabled, root: cfg.homeRoot, logsDir, requireRole, startedAt, keycloak: keycloakAdmin,
    services: () => {
      const ids = new Set(['api', 'keycloak', 'zigbee2mqtt', 'router', 'wan']);
      const snmp = router.snmp.status();
      const syslog = router.syslog.status();
      return {
        checks: health.snapshot().services.filter((s) => ids.has(s.id)).map(({ history, ...s }) => s),
        zigbee: { configured: zigbee.client.configured },
        syslog: { configured: syslog.configured, listening: syslog.listening, error: syslog.error, port: syslog.port, lastPacketAt: syslog.lastPacketAt },
        snmp: { configured: snmp.configured, error: snmp.error, lastOkAt: snmp.lastOkAt },
      };
    },
  }));

  // Optional: serve the built web app (web/dist) from this process, for running without Docker/nginx.
  if (cfg.staticDir) {
    app.use(express.static(cfg.staticDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(cfg.staticDir, 'index.html')));
  }

  app.use(errorHandler());

  return {
    app,
    registry,
    nodes,
    issuer: auth.issuer,
    /** Applies stored settings and starts the integrations, then the health checks. */
    async start() {
      await registry.startAll();
      await health.start();
    },
    async stop() {
      await registry.stopAll();
    },
  };
}
