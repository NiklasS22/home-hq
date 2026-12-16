// Editable file tree of the workspace folder, for every user.
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MAX_FILE_BYTES, looksBinary } from '../workspace.js';
import { httpError } from './errors.js';

/** @param {{ workspace: import('../workspace.js').Workspace }} deps */
export function filesRouter({ workspace }) {
  const r = express.Router();

  r.get('/tree', async (_req, res, next) => {
    try { res.json(await workspace.tree()); } catch (e) { next(e); }
  });

  r.get('/content', async (req, res, next) => {
    try {
      const { abs } = await workspace.resolve(String(req.query.path ?? ''));
      const st = await fs.stat(abs).catch(() => null);
      if (!st?.isFile()) throw httpError(404, 'not a file');
      if (st.size > MAX_FILE_BYTES) throw httpError(413, 'file too large to edit (>1 MB)');
      const buf = await fs.readFile(abs);
      if (looksBinary(buf)) throw httpError(415, 'binary file');
      res.json({ path: req.query.path, content: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size });
    } catch (e) { next(e); }
  });

  r.put('/content', async (req, res, next) => {
    try {
      const { path: rel, content, baseMtime } = req.body ?? {};
      if (typeof content !== 'string') throw httpError(400, 'content must be a string');
      if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw httpError(413, 'file too large');
      const { abs } = await workspace.resolve(rel);
      const st = await fs.stat(abs).catch(() => null);
      if (st && !st.isFile()) throw httpError(400, 'not a file');
      // Optimistic concurrency: refuse to overwrite a file someone (or an agent) changed meanwhile.
      if (st && typeof baseMtime === 'number' && Math.abs(st.mtimeMs - baseMtime) > 1) {
        throw httpError(409, 'file changed on disk since you opened it');
      }
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
      const after = await fs.stat(abs);
      console.log(`[files] ${req.user.username} saved ${rel}`);
      res.json({ path: rel, mtime: after.mtimeMs, size: after.size });
    } catch (e) { next(e); }
  });

  return r;
}
