// Monitoring: health checks for every user; logs, security events and the router log for admins.
import express from 'express';
import {
  LEVELS, LOG_SOURCES, MAX_LINES, flagFailedLoginBursts, maskSecrets, readLogs, readSecurityEvents,
} from '../monitoring.js';
import { requireRole } from './auth.js';

/**
 * @param {object} deps
 * @param {import('../monitoring.js').HealthMonitor} deps.health
 * @param {() => import('../zigbee.js').Zigbee2MQTT} deps.zigbee current client
 * @param {() => { routerIp: string, syslog: import('../router.js').RouterSyslog, snmp: import('../router.js').RouterSnmp }} deps.router
 * @param {string|null} deps.logsDir
 */
export function monitoringRouter({ health, zigbee, router, logsDir, nodeEvents = () => [] }) {
  const r = express.Router();

  r.get('/health', (_req, res) => res.json(health.snapshot()));

  r.get('/zigbee', (_req, res) => {
    const z = zigbee();
    res.json({ zigbee: z.status(), events: z.configured ? z.recentEvents(100) : [] });
  });

  r.get('/logs', requireRole('admin'), async (req, res, next) => {
    try {
      const z = zigbee();
      const { syslog } = router();
      const known = new Set([...LOG_SOURCES.map((s) => s.id), 'zigbee2mqtt', 'router']);
      const sources = String(req.query.sources ?? '').split(',').filter((s) => known.has(s));
      const minLevel = LEVELS.includes(req.query.level) ? req.query.level : 'info';
      const q = String(req.query.q ?? '').slice(0, 200);
      const limit = Math.min(Number(req.query.limit) || 300, MAX_LINES);
      const extra = [];
      if (z.configured) {
        extra.push({ id: 'zigbee2mqtt', label: 'Zigbee2MQTT', entries: z.logs.map((l) => ({ t: l.at, level: l.level, msg: l.message })) });
      }
      if (syslog.configured) {
        extra.push({ id: 'router', label: 'Router', entries: syslog.entries.map((e) => ({ t: e.t, level: e.level, msg: e.app ? `${e.app}: ${e.msg}` : e.msg })) });
      }
      res.json(await readLogs(logsDir, { sources, minLevel, q, limit, extra }));
    } catch (e) { next(e); }
  });

  r.get('/security', requireRole('admin'), async (_req, res, next) => {
    try {
      const { syslog } = router();
      const kc = await readSecurityEvents(logsDir);
      const nodes = nodeEvents().map((e) => ({ ...e, detail: maskSecrets(e.detail) }));
      if (!syslog.configured && !nodes.length) return res.json({ ...kc, sources: ['Keycloak'] });
      const routerEvents = syslog.configured
        ? flagFailedLoginBursts(syslog.securityEvents(), 'ROUTER_LOGIN_ERROR').map(({ user, ...e }) => ({ ...e, detail: maskSecrets(e.detail) }))
        : [];
      const events = kc.events.concat(routerEvents, nodes).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 300);
      const sources = [...(kc.available ? ['Keycloak'] : []), ...(syslog.configured ? ['Router'] : []), ...(nodes.length ? ['Nodes'] : [])];
      res.json({ available: true, events, sources, message: kc.available ? undefined : kc.message });
    } catch (e) { next(e); }
  });

  r.get('/router', (_req, res) => {
    const { routerIp, syslog, snmp } = router();
    res.json({ routerIp, snmp: snmp.status(), syslog: syslog.status() });
  });

  r.get('/router/log', requireRole('admin'), (req, res) => {
    const { syslog } = router();
    const minIdx = Math.max(0, LEVELS.indexOf(req.query.level));
    const securityOnly = req.query.security === '1';
    const needle = String(req.query.q ?? '').slice(0, 200).toLowerCase();
    const limit = Math.min(Number(req.query.limit) || 300, MAX_LINES);
    const matched = syslog.entries.filter((e) =>
      LEVELS.indexOf(e.level) >= minIdx && (!securityOnly || e.sec) && (!needle || `${e.app ?? ''} ${e.msg}`.toLowerCase().includes(needle)));
    const lines = matched.slice(-limit).reverse().map((e) => ({ ...e, msg: maskSecrets(e.msg) }));
    res.json({ syslog: syslog.status(), lines, matched: matched.length });
  });

  return r;
}
