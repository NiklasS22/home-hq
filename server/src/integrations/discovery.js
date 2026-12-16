// Opt-in LAN discovery for integrations (SSRF care): only private IPv4 networks of at most 256 addresses that the
// user picked, a few fixed ports, short timeouts, bounded concurrency and one scan at a time.
import net from 'node:net';
import os from 'node:os';
import { invalid } from './schema.js';

export const LOCALHOST = 'localhost';
const MAX_NETWORKS = 2;
const MIN_PREFIX = 24;

/** IPv4 dotted quad to a 32-bit unsigned number, or null. */
export function ipv4ToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export const intToIpv4 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** RFC 1918 private ranges: 10/8, 172.16/12, 192.168/16. */
export function isPrivateIPv4(ip) {
  const n = ipv4ToInt(ip);
  if (n == null) return false;
  return (n >>> 24) === 10 || (n >>> 20) === ((172 << 4) | 1) || (n >>> 16) === ((192 << 8) | 168);
}

/**
 * Parses "a.b.c.d/nn" into its host addresses; only private networks with a prefix of /24 or longer.
 * @returns {{ id: string, hosts: string[] }}
 */
export function parseNetwork(raw) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(raw ?? '').trim());
  if (!m) throw invalid(`"${raw}" is not a network such as 192.168.1.0/24.`);
  const prefix = Number(m[2]);
  const start = ipv4ToInt(m[1]);
  if (start == null || prefix > 32) throw invalid(`"${raw}" is not a network such as 192.168.1.0/24.`);
  if (prefix < MIN_PREFIX) throw invalid(`${raw} is too large: search at most a /${MIN_PREFIX} (256 addresses) at a time.`);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const first = (start & mask) >>> 0;
  const size = 2 ** (32 - prefix);
  if (!isPrivateIPv4(intToIpv4(first)) || !isPrivateIPv4(intToIpv4(first + size - 1))) {
    throw invalid(`${raw} is not a private home network (10.x, 172.16–31.x or 192.168.x).`);
  }
  const hosts = [];
  // Network and broadcast addresses are skipped in networks with more than two addresses.
  const [lo, hi] = size > 2 ? [first + 1, first + size - 2] : [first, first + size - 1];
  for (let n = lo; n <= hi; n++) hosts.push(intToIpv4(n));
  return { id: `${intToIpv4(first)}/${prefix}`, hosts };
}

/**
 * The private IPv4 networks this PC is on, as /24 (or smaller) networks to offer for a search, plus this PC itself.
 * @returns {{ id: string, label: string }[]}
 */
export function localNetworks(interfaces = os.networkInterfaces()) {
  const out = [{ id: LOCALHOST, label: 'This PC (localhost)' }];
  const seen = new Set();
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || !isPrivateIPv4(a.address)) continue;
      const prefix = Math.max(MIN_PREFIX, Number(a.cidr?.split('/')[1]) || MIN_PREFIX);
      const { id } = parseNetwork(`${a.address}/${prefix}`);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: `${id} (${name}, this PC is ${a.address})` });
    }
  }
  return out;
}

/** Whether a TCP port accepts a connection within `timeoutMs`. */
export function tcpOpen(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (open) => { s.destroy(); resolve(open); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

let running = false;

/**
 * Checks every host:port of the chosen networks: first a quick TCP connect, then `identify` on the open ones.
 * @param {object} o
 * @param {unknown} o.networks network ids from localNetworks() or "a.b.c.d/nn" (private, /24 or smaller)
 * @param {number[]} o.ports
 * @param {(host: string, port: number) => Promise<object|null>} o.identify returns a hit or null
 * @param {(host: string, port: number) => Promise<boolean>} [o.open]
 * @param {number} [o.concurrency]
 * @returns {Promise<{ found: object[], scanned: number, ms: number }>}
 */
export async function scanNetworks({ networks, ports, identify, open = tcpOpen, concurrency = 64 }) {
  if (!Array.isArray(networks) || networks.length === 0) throw invalid('Pick at least one network to search.');
  if (networks.length > MAX_NETWORKS) throw invalid(`Search at most ${MAX_NETWORKS} networks at a time.`);
  const hosts = new Set();
  for (const n of networks) {
    if (n === LOCALHOST) hosts.add('127.0.0.1');
    else for (const h of parseNetwork(n).hosts) hosts.add(h);
  }
  if (running) throw Object.assign(new Error('A search is already running. Wait for it to finish.'), { status: 409 });
  running = true;
  const started = Date.now();
  try {
    const targets = [...hosts].flatMap((h) => ports.map((p) => [h, p]));
    const found = [];
    let next = 0;
    const worker = async () => {
      while (next < targets.length) {
        const [h, p] = targets[next++];
        if (!(await open(h, p))) continue;
        const hit = await identify(h, p).catch(() => null);
        if (hit) found.push(hit);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
    return { found, scanned: hosts.size, ms: Date.now() - started };
  } finally {
    running = false;
  }
}
