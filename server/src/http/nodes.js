// Nodes in the dashboard (ADR 0004): pairing codes, approval, rename/disable, rotation and removal.
// Reading needs the "user" role (checked for every /api route); everything else needs "admin".
import express from 'express';
import { requireRole } from './auth.js';
import { NodeError } from '../nodes/service.js';

/**
 * @param {object} deps
 * @param {import('../nodes/service.js').NodeService} deps.nodes
 * @param {import('../integrations/registry.js').IntegrationRegistry} deps.registry restores go through node:<id>
 */
export function nodesRouter({ nodes, registry }) {
  const r = express.Router();
  const admin = requireRole('admin');
  const isAdmin = (req) => req.user.roles.includes('admin');
  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (err) {
      if (!(err instanceof NodeError)) return next(err);
      if (err.retryAfterMs) res.set('Retry-After', String(Math.ceil(err.retryAfterMs / 1000)));
      res.status(err.status).json({ error: err.message, code: err.code });
    }
  };

  r.post('/pairings', admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(201).json(await nodes.createPairing(req.user.username));
  }));
  r.get('/pairings/:id', admin, wrap(async (req, res) => res.json(await nodes.pairingStatus(req.params.id))));
  r.post('/pairings/:id/approve', admin, wrap(async (req, res) => {
    const node = await nodes.approvePairing(req.params.id, req.user.username);
    res.json(nodes.detail(node, { admin: true }));
  }));
  r.delete('/pairings/:id', admin, wrap(async (req, res) => {
    await nodes.cancelPairing(req.params.id, req.user.username);
    res.status(204).end();
  }));

  r.get('/', wrap(async (_req, res) => res.json(await nodes.list())));
  r.get('/:id', wrap(async (req, res) => res.json(nodes.detail(nodes.getNode(req.params.id), { admin: isAdmin(req) }))));
  r.get('/:id/history', wrap(async (req, res) => {
    nodes.getNode(req.params.id);
    res.json({ points: nodes.metrics.history(req.params.id) });
  }));
  r.get('/:id/config', wrap(async (req, res) => res.json(nodes.configInfo(req.params.id))));
  // Saves an older version's values as a new version, validated against the node's current fields.
  r.post('/:id/config/restore', admin, wrap(async (req, res) => {
    const version = req.body?.version;
    if (!Number.isInteger(version)) throw new NodeError(400, 'invalid_request', 'version must be a whole number');
    const values = nodes.configVersion(req.params.id, version);
    const integration = registry.get(`node:${req.params.id}`);
    const update = Object.fromEntries(integration.schema.fields.map((f) => [f.key, values[f.key] ?? null]));
    await registry.save(integration.id, update);
    res.json(nodes.configInfo(req.params.id));
  }));
  r.patch('/:id', admin, wrap(async (req, res) => {
    const node = await nodes.update(req.params.id, req.body, req.user.username);
    res.json(nodes.detail(node, { admin: true }));
  }));
  r.post('/:id/rotate', admin, wrap(async (req, res) => res.status(202).json(await nodes.requestRotation(req.params.id, req.user.username))));
  r.delete('/:id', admin, wrap(async (req, res) => {
    await nodes.remove(req.params.id, req.user.username);
    res.status(204).end();
  }));

  return r;
}
