// Settings store: integration values entered in the app, in DATA_DIR/settings.json.
// Secret fields are encrypted with AES-256-GCM; the key lives in DATA_DIR/settings.key and never leaves this module.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const VERSION = 1;
const ENC_PREFIX = 'v1';

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Shape check for settings.json; returns an error message or null. */
export function checkSettingsFile(data) {
  if (!isPlainObject(data)) return 'not an object';
  if (data.version !== VERSION) return `unknown version ${data.version}`;
  if (!isPlainObject(data.integrations)) return 'integrations is not an object';
  for (const [id, entry] of Object.entries(data.integrations)) {
    if (!/^[a-z0-9][a-z0-9:-]{0,79}$/.test(id)) return `bad integration id ${JSON.stringify(id)}`;
    if (!isPlainObject(entry) || !isPlainObject(entry.values)) return `integration ${id} has no values`;
    for (const [key, v] of Object.entries(entry.values)) {
      const ok = v === null || ['string', 'number', 'boolean'].includes(typeof v)
        || (isPlainObject(v) && typeof v.$enc === 'string');
      if (!ok) return `integration ${id}: bad value for ${key}`;
    }
  }
  return null;
}

export class SettingsStore {
  /**
   * @param {object} o
   * @param {string} o.dataDir
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ dataDir, log = (m) => console.error(m) }) {
    this.file = path.join(dataDir, 'settings.json');
    this.keyFile = path.join(dataDir, 'settings.key');
    this.dataDir = dataDir;
    this.log = log;
    this.data = { version: VERSION, integrations: {} };
    this.key = null;
    this.queue = Promise.resolve();
  }

  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    let data;
    let problem;
    try { data = JSON.parse(raw); problem = checkSettingsFile(data); } catch (e) { problem = `invalid JSON (${e.message})`; }
    if (problem) {
      // Keep the unreadable file for the owner to inspect and start with empty settings instead of refusing to start.
      const aside = `${this.file}.invalid-${Date.now()}`;
      await fs.rename(this.file, aside).catch(() => {});
      this.log(`[settings] ${path.basename(this.file)} is unusable (${problem}); moved it to ${path.basename(aside)}`);
      return;
    }
    this.data = data;
  }

  /** Stored values of one integration with secrets decrypted; `unreadable` lists secrets that failed to decrypt. */
  async get(id) {
    const entry = this.data.integrations[id];
    if (!entry) return null;
    const values = {};
    const unreadable = [];
    for (const [key, v] of Object.entries(entry.values)) {
      if (isPlainObject(v)) {
        try { values[key] = this.decrypt(await this.cipherKey(), v.$enc, `${id}.${key}`); } catch { unreadable.push(key); }
      } else values[key] = v;
    }
    return { values, unreadable, updatedAt: entry.updatedAt ?? null };
  }

  has(id) { return Object.hasOwn(this.data.integrations, id); }

  /**
   * Replaces the stored values of one integration. Keys in `secretKeys` are encrypted; null and undefined values are
   * not stored.
   */
  set(id, values, secretKeys = []) {
    return this.enqueue(async () => {
      const stored = {};
      for (const [key, v] of Object.entries(values)) {
        if (v == null || v === '') continue;
        stored[key] = secretKeys.includes(key) ? { $enc: this.encrypt(await this.cipherKey(), String(v), `${id}.${key}`) } : v;
      }
      const next = structuredClone(this.data);
      next.integrations[id] = { values: stored, updatedAt: new Date().toISOString() };
      await this.write(next);
      this.data = next;
    });
  }

  remove(id) {
    return this.enqueue(async () => {
      if (!this.has(id)) return;
      const next = structuredClone(this.data);
      delete next.integrations[id];
      await this.write(next);
      this.data = next;
    });
  }

  enqueue(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async write(data) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fh = await fs.open(tmp, 'w', 0o600);
    try {
      await fh.writeFile(JSON.stringify(data, null, 2));
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await fs.rename(tmp, this.file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  async cipherKey() {
    if (this.key) return this.key;
    try {
      const key = Buffer.from((await fs.readFile(this.keyFile, 'utf8')).trim(), 'base64');
      if (key.length !== 32) throw new Error(`${path.basename(this.keyFile)} does not hold a 256-bit key`);
      this.key = key;
      return key;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const key = crypto.randomBytes(32);
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      await fs.writeFile(this.keyFile, key.toString('base64'), { mode: 0o600, flag: 'wx' });
    } catch (err) {
      // Another write created it first: use that one.
      if (err.code === 'EEXIST') { this.key = null; return this.cipherKey(); }
      throw err;
    }
    await restrictToOwner(this.keyFile);
    this.key = key;
    return key;
  }

  encrypt(key, plain, aad) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [ENC_PREFIX, iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
  }

  decrypt(key, text, aad) {
    const [prefix, iv, tag, ct] = String(text).split(':');
    if (prefix !== ENC_PREFIX || !iv || !tag || ct == null) throw new Error('unknown secret format');
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  }
}

/** Windows ignores the POSIX mode: drop inherited access so only the current user can read the key (best effort). */
function restrictToOwner(file) {
  if (process.platform !== 'win32') return Promise.resolve();
  const user = os.userInfo().username;
  return new Promise((resolve) => {
    execFile('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true, timeout: 10_000 }, () => resolve());
  });
}
