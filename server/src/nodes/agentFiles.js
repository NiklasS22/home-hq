// The node agent and its install scripts, served from this checkout's node-agent/ folder (ADR 0004, "Node agent"),
// so a node runs exactly the reviewed code of its hub's version.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const AGENT_FILE = 'agent.mjs';
/** The only files served under /node/. */
export const SERVED_FILES = ['install.sh', 'install.ps1', AGENT_FILE];

const hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export class AgentFiles {
  /** @param {{ dir: string }} o node-agent/ folder */
  constructor({ dir }) {
    this.dir = dir;
  }

  /** File content, served byte for byte, or null when it does not exist (yet). */
  async read(name) {
    if (!SERVED_FILES.includes(name)) return null;
    let buf;
    try { buf = await fs.readFile(path.join(this.dir, name)); } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    return buf;
  }

  async sha256(name) {
    const buf = await this.read(name);
    return buf ? hex(buf) : null;
  }

  /**
   * One-line install commands with hub URL, script checksum and pairing code; null for a script that is missing.
   * `hub` is an origin checked by the nodes integration and `code` is base32 with a dash, so neither needs quoting.
   */
  async commands(hub, code) {
    const [sh, ps] = await Promise.all([this.sha256('install.sh'), this.sha256('install.ps1')]);
    return {
      debian: sh
        ? `curl -fsSLo /tmp/homehq-node.sh ${hub}/node/install.sh && echo "${sh}  /tmp/homehq-node.sh" | sha256sum -c - && sudo sh /tmp/homehq-node.sh --hub ${hub} --code ${code}`
        : null,
      windows: ps
        ? `$f="$env:TEMP\\homehq-node.ps1"; Invoke-WebRequest ${hub}/node/install.ps1 -OutFile $f -UseBasicParsing; if ((Get-FileHash $f -Algorithm SHA256).Hash -ne '${ps.toUpperCase()}') { throw 'Checksum mismatch' }; powershell -ExecutionPolicy Bypass -File $f -Hub ${hub} -Code ${code}`
        : null,
    };
  }
}
