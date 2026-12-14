// Minimal SNMP v2c client over UDP: GET and GETBULK table walks, enough for SNMPv2-MIB and IF-MIB.
// BER encoding/decoding is limited to the types those MIBs return.
import dgram from 'node:dgram';
import crypto from 'node:crypto';

const T = {
  INTEGER: 0x02, OCTET_STRING: 0x04, NULL: 0x05, OID: 0x06, SEQUENCE: 0x30,
  IP_ADDRESS: 0x40, COUNTER32: 0x41, GAUGE32: 0x42, TIMETICKS: 0x43, OPAQUE: 0x44, COUNTER64: 0x46,
  NO_SUCH_OBJECT: 0x80, NO_SUCH_INSTANCE: 0x81, END_OF_MIB_VIEW: 0x82,
  GET: 0xa0, GET_NEXT: 0xa1, RESPONSE: 0xa2, GET_BULK: 0xa5,
};
export const SNMP_TYPES = T;
const VERSION_2C = 1;
const MAX_PACKET = 65_507;

// ---------- BER encoding ----------

function encLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(type, value) {
  return Buffer.concat([Buffer.from([type]), encLength(value.length), value]);
}

function encInt(n) {
  const bytes = [];
  let x = n;
  do { bytes.unshift(x & 0xff); x >>= 8; } while (x !== 0 && x !== -1);
  if (n >= 0 && bytes[0] & 0x80) bytes.unshift(0);
  if (n < 0 && !(bytes[0] & 0x80)) bytes.unshift(0xff);
  return tlv(T.INTEGER, Buffer.from(bytes));
}

function encOid(oid) {
  const parts = parseOid(oid);
  if (parts.length < 2) throw new Error(`invalid OID ${oid}`);
  const out = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    const chunk = [p & 0x7f];
    for (let x = Math.floor(p / 128); x > 0; x = Math.floor(x / 128)) chunk.unshift((x & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(T.OID, Buffer.from(out));
}

export function parseOid(oid) {
  const parts = String(oid).replace(/^\./, '').split('.').map(Number);
  if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 0xffffffff)) throw new Error(`invalid OID ${oid}`);
  return parts;
}

/** Builds a v2c request. `type` is T.GET, T.GET_NEXT or T.GET_BULK (for bulk, `a`/`b` are non-repeaters/max-repetitions). */
export function encodeRequest({ community, requestId, type, oids, a = 0, b = 0 }) {
  const varbinds = tlv(T.SEQUENCE, Buffer.concat(oids.map((o) => tlv(T.SEQUENCE, Buffer.concat([encOid(o), tlv(T.NULL, Buffer.alloc(0))])))));
  const pdu = tlv(type, Buffer.concat([encInt(requestId), encInt(a), encInt(b), varbinds]));
  return tlv(T.SEQUENCE, Buffer.concat([encInt(VERSION_2C), tlv(T.OCTET_STRING, Buffer.from(community, 'utf8')), pdu]));
}

// ---------- BER decoding ----------

function readTlv(buf, pos) {
  if (pos + 2 > buf.length) throw new Error('truncated packet');
  const type = buf[pos];
  let len = buf[pos + 1];
  let start = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || start + n > buf.length) throw new Error('bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  const end = start + len;
  if (end > buf.length) throw new Error('truncated packet');
  return { type, start, end, next: end };
}

function decInt(buf) {
  if (!buf.length) return 0;
  let n = buf[0] & 0x80 ? -1 : 0;
  for (const b of buf) n = n * 256 + b;
  return n;
}

function decUnsigned(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  return n;
}

function decOid(buf) {
  if (!buf.length) return '';
  const parts = [Math.floor(buf[0] / 40), buf[0] % 40];
  let x = 0;
  for (const b of buf.subarray(1)) {
    x = x * 128 + (b & 0x7f);
    if (!(b & 0x80)) { parts.push(x); x = 0; }
  }
  return parts.join('.');
}

function decValue(type, raw) {
  switch (type) {
    case T.INTEGER: return decInt(raw);
    case T.OCTET_STRING: case T.OPAQUE: return raw;
    case T.NULL: return null;
    case T.OID: return decOid(raw);
    case T.IP_ADDRESS: return [...raw].join('.');
    case T.COUNTER32: case T.GAUGE32: case T.TIMETICKS: return Number(decUnsigned(raw) & 0xffffffffn);
    case T.COUNTER64: return decUnsigned(raw) & 0xffffffffffffffffn;
    default: return null;
  }
}

/**
 * Parses a v2c response packet.
 * @returns {{ community: string, type: number, requestId: number, errorStatus: number, errorIndex: number,
 *   varbinds: { oid: string, type: number, value: any }[] }}
 */
export function decodeMessage(buf) {
  const msg = readTlv(buf, 0);
  if (msg.type !== T.SEQUENCE) throw new Error('not an SNMP message');
  const ver = readTlv(buf, msg.start);
  if (ver.type !== T.INTEGER) throw new Error('bad version');
  const version = decInt(buf.subarray(ver.start, ver.end));
  const com = readTlv(buf, ver.next);
  if (com.type !== T.OCTET_STRING) throw new Error('bad community');
  const pdu = readTlv(buf, com.next);
  const rid = readTlv(buf, pdu.start);
  const es = readTlv(buf, rid.next);
  const ei = readTlv(buf, es.next);
  const vbl = readTlv(buf, ei.next);
  if (vbl.type !== T.SEQUENCE) throw new Error('bad varbind list');
  const varbinds = [];
  for (let p = vbl.start; p < vbl.end;) {
    const vb = readTlv(buf, p);
    const o = readTlv(buf, vb.start);
    if (o.type !== T.OID) throw new Error('bad varbind');
    const v = readTlv(buf, o.next);
    varbinds.push({ oid: decOid(buf.subarray(o.start, o.end)), type: v.type, value: decValue(v.type, buf.subarray(v.start, v.end)) });
    p = vb.next;
  }
  return {
    version,
    community: buf.subarray(com.start, com.end).toString('utf8'),
    type: pdu.type,
    requestId: decInt(buf.subarray(rid.start, rid.end)),
    errorStatus: decInt(buf.subarray(es.start, es.end)),
    errorIndex: decInt(buf.subarray(ei.start, ei.end)),
    varbinds,
  };
}

/** True for the v2c exception values (noSuchObject, noSuchInstance, endOfMibView). */
export const isException = (vb) => vb.type === T.NO_SUCH_OBJECT || vb.type === T.NO_SUCH_INSTANCE || vb.type === T.END_OF_MIB_VIEW;

// ---------- client ----------

const ERRORS = ['noError', 'tooBig', 'noSuchName', 'badValue', 'readOnly', 'genErr', 'noAccess', 'wrongType'];

/** SNMP v2c client for one agent. Answers are accepted only from the agent's address and with a matching request id. */
export class SnmpClient {
  constructor({ host, port = 161, community, timeoutMs = 3000, retries = 1 }) {
    Object.assign(this, { host, port, community, timeoutMs, retries });
  }

  async request(type, oids, a = 0, b = 0) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try { return await this.#once(type, oids, a, b); } catch (e) { lastErr = e; if (e.code !== 'ETIMEDOUT') break; }
    }
    throw lastErr;
  }

  #once(type, oids, a, b) {
    const requestId = crypto.randomInt(1, 0x7fffffff);
    const packet = encodeRequest({ community: this.community, requestId, type, oids, a, b });
    const sock = dgram.createSocket(this.host.includes(':') ? 'udp6' : 'udp4');
    return new Promise((resolve, reject) => {
      const done = (err, val) => { clearTimeout(timer); sock.close(); err ? reject(err) : resolve(val); };
      const timer = setTimeout(() => done(Object.assign(new Error(`no SNMP answer from ${this.host} within ${this.timeoutMs / 1000}s`), { code: 'ETIMEDOUT' })), this.timeoutMs);
      sock.on('error', (e) => done(e));
      sock.on('message', (buf, rinfo) => {
        if (rinfo.address !== this.host || buf.length > MAX_PACKET) return;
        let msg;
        try { msg = decodeMessage(buf); } catch { return; }
        if (msg.requestId !== requestId || msg.type !== T.RESPONSE) return;
        if (msg.errorStatus) return done(new Error(`SNMP error ${ERRORS[msg.errorStatus] ?? msg.errorStatus}`));
        done(null, msg.varbinds);
      });
      sock.send(packet, this.port, this.host, (e) => { if (e) done(e); });
    });
  }

  /** GET of scalar OIDs; returns a Map oid -> varbind (exceptions included). */
  async get(oids) {
    const vbs = await this.request(T.GET, oids);
    return new Map(vbs.map((vb) => [vb.oid, vb]));
  }

  /**
   * Walks several table columns at once with GETBULK.
   * @param {string[]} columns column OIDs, e.g. 1.3.6.1.2.1.2.2.1.2 (ifDescr)
   * @returns {Promise<Map<string, Map<string, any>>>} column -> (row index -> varbind)
   */
  async walkColumns(columns, { maxRepetitions = 16, maxRequests = 40 } = {}) {
    const result = new Map(columns.map((c) => [c, new Map()]));
    let cursors = columns.map((c) => ({ col: c, oid: c }));
    for (let n = 0; cursors.length && n < maxRequests; n++) {
      const vbs = await this.request(T.GET_BULK, cursors.map((c) => c.oid), 0, maxRepetitions);
      const active = new Set(cursors.map((_, i) => i));
      vbs.forEach((vb, i) => {
        const ci = i % cursors.length;
        const c = cursors[ci];
        if (!active.has(ci)) return;
        if (vb.type === T.END_OF_MIB_VIEW || isException(vb) || !vb.oid.startsWith(`${c.col}.`) || compareOid(vb.oid, c.oid) <= 0) {
          active.delete(ci);
          return;
        }
        result.get(c.col).set(vb.oid.slice(c.col.length + 1), vb);
        c.oid = vb.oid;
      });
      if (!vbs.length) break;
      cursors = cursors.filter((_, i) => active.has(i));
    }
    return result;
  }
}

export function compareOid(a, b) {
  const x = parseOid(a); const y = parseOid(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}
