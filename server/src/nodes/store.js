// Node registry on disk: DATA_DIR/nodes.json, written atomically. Holds token hashes, never tokens or pairing codes.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { newHubId } from './codes.js';

const VERSION = 1;

export class NodeStore {
  /**
   * @param {object} o
   * @param {string} o.dataDir
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ dataDir, log = (m) => console.error(m) }) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'nodes.json');
    this.log = log;
    this.data = { version: VERSION, hubId: null, nodes: [] };
    this.queue = Promise.resolve();
  }

  async load() {
    let raw = null;
    try { raw = await fs.readFile(this.file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (raw != null) {
      let data = null;
      try { data = JSON.parse(raw); } catch { /* handled below */ }
      if (data?.version === VERSION && typeof data.hubId === 'string' && Array.isArray(data.nodes)) {
        this.data = data;
        return;
      }
      // Keep the unusable file for the owner to inspect; nodes re-enroll.
      const aside = `${this.file}.invalid-${Date.now()}`;
      await fs.rename(this.file, aside).catch(() => {});
      this.log(`[nodes] ${path.basename(this.file)} is unusable; moved it to ${path.basename(aside)}`);
    }
    this.data = { version: VERSION, hubId: newHubId(), nodes: [] };
    await this.save();
  }

  get hubId() { return this.data.hubId; }
  get nodes() { return this.data.nodes; }

  /** Writes the current state; concurrent calls are serialised. */
  save() {
    const run = this.queue.then(() => this.write(structuredClone(this.data)));
    this.queue = run.catch((err) => this.log(`[nodes] could not save ${path.basename(this.file)}: ${err.message}`));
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
}
