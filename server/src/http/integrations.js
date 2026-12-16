// Integrations and setup status (contract: docs/api/integrations.md). Reads for every user; writes and tests for admins.
import express from 'express';
import { requireRole } from './auth.js';

/** @param {{ registry: import('../integrations/registry.js').IntegrationRegistry }} deps */
export function integrationsRouter({ registry }) {
  const r = express.Router();
  const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  r.get('/', async (_req, res, next) => {
    try { res.json(await registry.list()); } catch (e) { next(e); }
  });

  r.get('/:id', async (req, res, next) => {
    try { res.json(await registry.detail(req.params.id)); } catch (e) { next(e); }
  });

  r.put('/:id', requireRole('admin'), async (req, res, next) => {
    try {
      const detail = await registry.save(req.params.id, body(req).values ?? {});
      console.log(`[integrations] ${req.user.username} saved ${req.params.id}`);
      res.json(detail);
    } catch (e) { next(e); }
  });

  r.post('/:id/test', requireRole('admin'), async (req, res, next) => {
    try { res.json(await registry.test(req.params.id, body(req).values ?? {})); } catch (e) { next(e); }
  });

  r.get('/:id/discover', requireRole('admin'), (req, res, next) => {
    try { res.json(registry.discoveryOptions(req.params.id)); } catch (e) { next(e); }
  });

  r.post('/:id/discover', requireRole('admin'), async (req, res, next) => {
    try {
      const result = await registry.discover(req.params.id, body(req).networks);
      console.log(`[integrations] ${req.user.username} searched ${result.scanned} addresses for ${req.params.id}: ${result.found.length} found`);
      res.json(result);
    } catch (e) { next(e); }
  });

  r.post('/:id/checks/:check', requireRole('admin'), async (req, res, next) => {
    try { res.json(await registry.check(req.params.id, req.params.check, body(req).values ?? {})); } catch (e) { next(e); }
  });

  r.delete('/:id', requireRole('admin'), async (req, res, next) => {
    try {
      const detail = await registry.reset(req.params.id);
      console.log(`[integrations] ${req.user.username} reset ${req.params.id}`);
      res.json(detail);
    } catch (e) { next(e); }
  });

  return r;
}

/**
 * @param {object} deps
 * @param {import('../integrations/registry.js').IntegrationRegistry} deps.registry
 * @param {{ configured: boolean, listUsers: () => Promise<{ level: string }[]> }} deps.users Keycloak user admin
 */
export function setupRouter({ registry, users }) {
  const r = express.Router();

  async function adminExists(req) {
    if (req.user.roles.includes('admin')) return true;
    if (!users.configured) return false;
    try { return (await users.listUsers()).some((u) => u.level === 'admin'); } catch { return false; }
  }

  r.get('/status', async (req, res, next) => {
    try {
      const items = [{
        id: 'admin',
        title: 'Create an admin account',
        description: 'An account with the "admin" role configures Home HQ and approves changes.',
        done: await adminExists(req),
        required: true,
      }];
      for (const s of await registry.list()) {
        if (s.id.startsWith('node:')) continue; // one per home server, configured under Nodes, not a setup step
        items.push({
          id: s.id,
          title: `Connect ${s.name}`,
          description: s.description,
          done: s.status === 'ok',
          required: false,
          integration: s.id,
        });
      }
      res.json({ complete: items.every((i) => !i.required || i.done), items });
    } catch (e) { next(e); }
  });

  return r;
}
