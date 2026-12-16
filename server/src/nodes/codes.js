// Identifiers and secrets for home-server nodes (ADR 0004): pairing codes, node ids, node tokens, verification numbers.
import crypto from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32

/** Crockford base32 of random bytes, lowercase. */
export function randomBase32(bytes) {
  const buf = crypto.randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.toLowerCase();
}

export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Constant-time comparison of two hex digests. */
export function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

/** 10 characters (50 bits), returned as "ABCDE" + "FGHJK" plus the normalised form that gets hashed. */
export function newPairingCode() {
  let raw = '';
  for (let i = 0; i < 10; i++) raw += ALPHABET[crypto.randomInt(32)];
  return { raw, display: `${raw.slice(0, 5)}-${raw.slice(5)}` };
}

/** Normalises user input the Crockford way (case, I/L -> 1, O -> 0, dashes and spaces ignored); null if malformed. */
export function normalizeCode(input) {
  if (typeof input !== 'string' || input.length > 32) return null;
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return /^[0-9A-HJKMNP-TV-Z]{10}$/.test(s) ? s : null;
}

export const newNodeId = () => `node_${randomBase32(16)}`;
export const newPairingId = () => `pair_${randomBase32(10)}`;
export const newHubId = () => `hub_${randomBase32(10)}`;

const TOKEN = /^hhqn_(node_[0-9a-z]{26})_([0-9a-z]{52})$/;

/** A fresh node token; only its SHA-256 is stored. */
export function newNodeToken(nodeId) {
  const token = `hhqn_${nodeId}_${randomBase32(32)}`;
  return { token, hash: sha256(token) };
}

/** Node id from a well-formed token, else null. */
export function tokenNodeId(token) {
  const m = typeof token === 'string' ? TOKEN.exec(token) : null;
  return m ? m[1] : null;
}

/** 6-digit number both the agent's terminal and the dashboard show, derived from the node and pairing ids. */
export function verificationNumber(nodeId, pairingId) {
  const n = crypto.createHash('sha256').update(`${nodeId}:${pairingId}`).digest().readUInt32BE(0) % 1_000_000;
  return String(n).padStart(6, '0');
}
