// Small in-memory rate limits for the unauthenticated node endpoints (ADR 0004, "Brute force").

/** Token bucket per key with a bounded number of keys. */
export class RateLimiter {
  /**
   * @param {object} o
   * @param {number} o.capacity requests allowed in a burst
   * @param {number} o.perMs time to refill the whole bucket
   * @param {number} [o.maxKeys] oldest keys are dropped beyond this, so a flood of addresses cannot grow memory
   * @param {() => number} [o.now]
   */
  constructor({ capacity, perMs, maxKeys = 10_000, now = Date.now }) {
    Object.assign(this, { capacity, perMs, maxKeys, now });
    this.buckets = new Map();
  }

  /** Takes one token for `key`; returns 0 when allowed, else the milliseconds until the next one. */
  take(key) {
    const t = this.now();
    const rate = this.capacity / this.perMs;
    let b = this.buckets.get(key);
    if (b) {
      this.buckets.delete(key); // re-insert keeps the map ordered by last use
      b.tokens = Math.min(this.capacity, b.tokens + (t - b.at) * rate);
      b.at = t;
    } else {
      b = { tokens: this.capacity, at: t };
      if (this.buckets.size >= this.maxKeys) this.buckets.delete(this.buckets.keys().next().value);
    }
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.ceil((1 - b.tokens) / rate);
  }

  clear() { this.buckets.clear(); }
}

/** Counts events in a sliding window, keeping at most `limit` timestamps. */
export class SlidingCount {
  constructor({ limit, windowMs, now = Date.now }) {
    Object.assign(this, { limit, windowMs, now });
    this.times = [];
  }

  /** Records one event; true when `limit` events now fall inside the window. */
  add() {
    const t = this.now();
    this.times = this.times.filter((x) => t - x < this.windowMs);
    this.times.push(t);
    if (this.times.length > this.limit) this.times.shift();
    return this.times.length >= this.limit;
  }

  count() {
    const t = this.now();
    return this.times.filter((x) => t - x < this.windowMs).length;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Source address of a request. X-Forwarded-For is trusted only from a loopback proxy (tailscale serve, Caddy on this
 * PC); its last entry is the one that proxy appended, earlier entries come from the client and can be forged.
 */
export function clientAddress(req) {
  const socket = req.socket?.remoteAddress ?? '';
  if (!LOOPBACK.has(socket)) return socket || 'unknown';
  const xff = req.headers?.['x-forwarded-for'];
  const header = Array.isArray(xff) ? xff.join(',') : xff;
  if (!header) return socket;
  const last = header.split(',').map((s) => s.trim()).filter(Boolean).pop();
  return last && /^[0-9a-fA-F:.]{2,45}$/.test(last) ? last.replace(/^::ffff:/, '') : socket;
}
