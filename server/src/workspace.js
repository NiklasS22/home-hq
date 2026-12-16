// Sandboxed access to the workspace folder shown in the file inspector, and the dashboard's JSON data files.
import fs from 'node:fs/promises';
import path from 'node:path';
import { httpError } from './http/errors.js';

export const MAX_FILE_BYTES = 1024 * 1024;
const IGNORED_DIRS = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.cache']);

const inside = (root, p) => p === root || p.startsWith(root + path.sep);

export class Workspace {
  /** @param {{ dir: string }} o */
  constructor({ dir }) {
    this.dir = dir;
  }

  /** Absolute path for a workspace-relative one; refuses hidden paths and anything that resolves outside. */
  async resolve(rel) {
    if (typeof rel !== 'string' || rel.includes('\0')) throw httpError(400, 'bad path');
    const root = await fs.realpath(this.dir);
    const target = path.resolve(root, rel.replace(/^\/+/, ''));
    if (!inside(root, target)) throw httpError(403, 'outside workspace');
    // Hidden files and folders (.env, .git, .claude, .ssh) can hold secrets or run code: same rule as the tree.
    const parts = path.relative(root, target).split(path.sep);
    if (parts.some((p) => p.startsWith('.') && p !== '.env.example') || parts.some((p) => IGNORED_DIRS.has(p))) {
      throw httpError(403, 'hidden path');
    }
    // Resolve symlinks on the deepest existing ancestor too, so a linked folder can't point a new file outside.
    let existing = target;
    let rest = '';
    for (;;) {
      try {
        const real = await fs.realpath(existing);
        const abs = rest ? path.join(real, rest) : real;
        if (!inside(root, abs)) throw httpError(403, 'outside workspace');
        return { root, abs };
      } catch (err) {
        if (err.status || err.code !== 'ENOENT' || existing === root) throw err.status ? err : httpError(400, 'bad path');
        rest = rest ? path.join(path.basename(existing), rest) : path.basename(existing);
        existing = path.dirname(existing);
      }
    }
  }

  async tree() {
    const root = await fs.realpath(this.dir);
    const files = [];
    await walk(root, root, 0, files);
    return { root: path.basename(root), files };
  }
}

async function walk(root, dir, depth, out) {
  if (depth > 6 || out.length > 2000) return;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') && e.name !== '.env.example') continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) await walk(root, abs, depth + 1, out);
    } else if (e.isFile()) {
      const st = await fs.stat(abs);
      out.push({ path: path.relative(root, abs).split(path.sep).join('/'), size: st.size, mtime: st.mtimeMs });
    }
  }
}

export function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** JSON files in DATA_DIR, created from the seed folder on first read (mock data for demos). */
export class DataFiles {
  /** @param {{ dataDir: string, seedDir: string }} o */
  constructor({ dataDir, seedDir }) {
    this.dataDir = dataDir;
    this.seedDir = seedDir;
  }

  async read(name) {
    const file = path.join(this.dataDir, `${name}.json`);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const seed = await fs.readFile(path.join(this.seedDir, `${name}.json`), 'utf8');
      await fs.mkdir(this.dataDir, { recursive: true });
      await fs.writeFile(file, seed);
      return JSON.parse(seed);
    }
  }

  async write(name, value) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const file = path.join(this.dataDir, `${name}.json`);
    await fs.writeFile(`${file}.tmp`, JSON.stringify(value, null, 2));
    await fs.rename(`${file}.tmp`, file);
  }
}
