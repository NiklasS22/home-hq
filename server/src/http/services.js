// Service links (workspace config/services.json, editable by every user) with optional reachability probes.
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';

export function isHttpUrl(raw) {
  try { return ['http:', 'https:'].includes(new URL(String(raw)).protocol); } catch { return false; }
}

async function probe(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(1500), redirect: 'manual' });
    res.body?.cancel().catch(() => {});
    return { status: 'up', code: res.status, ms: Date.now() - started };
  } catch {
    return { status: 'down', ms: Date.now() - started };
  }
}

/**
 * @param {object} o
 * @param {import('../workspace.js').Workspace} o.workspace
 * @param {string} o.seedDir
 */
export function serviceCatalog({ workspace, seedDir }) {
  return async function loadServices() {
    let services;
    try {
      const { abs } = await workspace.resolve('config/services.json');
      services = JSON.parse(await fs.readFile(abs, 'utf8'));
    } catch {
      services = JSON.parse(await fs.readFile(path.join(seedDir, 'services.json'), 'utf8'));
    }
    // services.json is editable by every user: only http(s) links are served or probed (no javascript:, file: etc.).
    for (const g of services.groups ?? []) {
      if (Array.isArray(g.items)) g.items = g.items.filter((item) => isHttpUrl(item?.url));
    }
    return services;
  };
}

/** @param {{ loadServices: () => Promise<any>, probeServices: boolean }} deps */
export function servicesRouter({ loadServices, probeServices }) {
  const r = express.Router();
  r.get('/', async (_req, res, next) => {
    try {
      const services = await loadServices();
      if (probeServices) {
        await Promise.all(
          (services.groups ?? []).flatMap((g) =>
            (g.items ?? []).map(async (item) => {
              if (item.url && item.probe !== false) item.health = await probe(item.url);
            }),
          ),
        );
      }
      res.json(services);
    } catch (e) { next(e); }
  });
  return r;
}
