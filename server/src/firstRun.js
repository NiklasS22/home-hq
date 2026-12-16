// First run: the one-time setup code that lets the owner create the first admin in the browser.
// Only the code's SHA-256 is stored, in DATA_DIR/first-run.json. A 100-bit random code needs no slow hash: it
// cannot be guessed from its hash, and the HTTP side is rate-limited.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Crockford base32: no I, L, O or U, so a code read off a screen cannot be mistyped as another code.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 4;
const GROUP_LEN = 5;
const CODE_LEN = GROUPS * GROUP_LEN;

/** Upper case, separators dropped, look-alike letters mapped to their digits. */
export function normalizeCode(input) {
  return String(input ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

export const hashCode = (code) => crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');

/** A new random code, formatted as XXXXX-XXXXX-XXXXX-XXXXX. */
export function generateCode() {
  let s = '';
  for (const b of crypto.randomBytes(CODE_LEN)) s += ALPHABET[b & 31]; // 256 is a multiple of 32: no bias
  return s.match(new RegExp(`.{${GROUP_LEN}}`, 'g')).join('-');
}

export class FirstRunStore {
  /** @param {{ dataDir: string }} o */
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'first-run.json');
  }

  /** @returns {Promise<{ codeHash?: string, issuedAt?: string, completedAt?: string }>} */
  async read() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch {
      return {};
    }
  }

  async write(data) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  async completed() {
    return Boolean((await this.read()).completedAt);
  }

  /** Replaces any earlier code with a new one and returns it. Refused once the first admin exists. */
  async issue() {
    if (await this.completed()) throw new Error('Home HQ already has an admin; setup codes are no longer issued.');
    const code = generateCode();
    await this.write({ codeHash: hashCode(code), issuedAt: new Date().toISOString() });
    return code;
  }

  /** Whether `code` is the current code; false once completed or when no code was issued. */
  async matches(code) {
    const { codeHash, completedAt } = await this.read();
    if (typeof code !== 'string' || code.length > 100) return false;
    if (completedAt || typeof codeHash !== 'string' || !/^[0-9a-f]{64}$/.test(codeHash)) return false;
    const normalized = normalizeCode(code);
    if (normalized.length !== CODE_LEN || ![...normalized].every((c) => ALPHABET.includes(c))) return false;
    return crypto.timingSafeEqual(Buffer.from(hashCode(normalized), 'hex'), Buffer.from(codeHash, 'hex'));
  }

  async hasCode() {
    const { codeHash, completedAt } = await this.read();
    return !completedAt && typeof codeHash === 'string';
  }

  /** Disables the first-run flow for good and forgets the code. */
  async complete() {
    await this.write({ completedAt: new Date().toISOString() });
  }
}
