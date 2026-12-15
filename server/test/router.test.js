// Router monitoring without a real router: syslog parsing and classification, the UDP receiver on localhost,
// BER round trips and a tiny fake SNMP agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RouterSnmp, RouterSyslog, classify, counterRate, parseSyslog, pickInterface } from '../src/router.js';
import { SNMP_TYPES as T, SnmpClient, decodeMessage, encodeRequest } from '../src/snmp.js';

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'home-hq-router-'));
const NOW = new Date(2026, 11, 14, 23, 0, 0).getTime();

// ---------- syslog parsing ----------

test('parses RFC 3164 with host and tag', () => {
  const p = parseSyslog('<30>Dec 14 22:58:24 TP-Link httpd[812]: NCSI response check succeed.', NOW);
  assert.equal(p.sev, 6);
  assert.equal(p.level, 'info');
  assert.equal(p.host, 'TP-Link');
  assert.equal(p.app, 'httpd');
  assert.equal(p.msg, 'NCSI response check succeed.');
  assert.equal(p.ts, new Date(2026, 11, 14, 22, 58, 24).getTime());
});

test('parses RFC 3164 without host', () => {
  const p = parseSyslog('<31>Dec  4 02:59:03 pppd[1201]: sent [LCP EchoRep id=0x4a magic=0x1336faef]', NOW);
  assert.equal(p.level, 'debug');
  assert.equal(p.host, null);
  assert.equal(p.app, 'pppd');
  assert.match(p.msg, /^sent \[LCP EchoRep/);
});

test('RFC 3164 dates in the future belong to last year', () => {
  const jan = new Date(2027, 0, 1, 0, 5).getTime();
  const p = parseSyslog('<30>Dec 31 23:59:00 host app: x', jan);
  assert.equal(new Date(p.ts).getFullYear(), 2026);
});

test('parses RFC 5424 with structured data', () => {
  const p = parseSyslog('<165>1 2026-12-14T22:58:24.123Z router HTTPD 77 ID47 [ex@32473 a="b\\]c"] ﻿user admin login succeed from 192.168.1.20', NOW);
  assert.equal(p.sev, 5);
  assert.equal(p.host, 'router');
  assert.equal(p.app, 'HTTPD');
  assert.equal(p.msg, 'user admin login succeed from 192.168.1.20');
  assert.equal(p.ts, Date.parse('2026-12-14T22:58:24.123Z'));
});

test('parses TP-Link log table columns without a syslog tag', () => {
  const p = parseSyslog('2026-12-14 22:58:24 HTTPD Information DNS 217.237.151.142 resolve succeed for www.msftncsi.com', NOW);
  assert.equal(p.app, 'HTTPD');
  assert.equal(p.level, 'info');
  assert.equal(p.msg, 'DNS 217.237.151.142 resolve succeed for www.msftncsi.com');
  const q = parseSyslog('<14>Dec 14 22:58:43 TP-Link kernel: PPP Debug rcvd [LCP EchoReq id=0x47]', NOW);
  assert.equal(q.app, 'PPP');
  assert.equal(q.level, 'info', 'PRI severity wins over the level word');
});

test('never throws on junk and caps the message length', () => {
  for (const junk of ['', '<999>', '<', 'x'.repeat(5000), '<13>1 bad', '\u0000\u0001\u0002']) {
    const p = parseSyslog(junk, NOW);
    assert.ok(p.msg.length <= 1000);
  }
});

// ---------- classification ----------

const cls = (app, msg, level = 'info') => classify({ app, msg, level })?.type ?? null;

test('flags security-relevant router lines', () => {
  assert.equal(cls('HTTPD', 'user admin login failed from 192.168.1.50'), 'ROUTER_LOGIN_ERROR');
  assert.equal(cls('HTTPD', 'Login failed, incorrect password'), 'ROUTER_LOGIN_ERROR');
  assert.equal(cls('HTTPD', 'user admin login succeed from 192.168.1.20'), 'ROUTER_LOGIN');
  assert.equal(cls('HTTPD', 'admin logout'), 'ROUTER_LOGOUT');
  assert.equal(cls('SECURITY', 'TCP SYN Flood attack detected from 203.0.113.9'), 'ROUTER_ATTACK');
  assert.equal(cls('FIREWALL', 'DROP IN=ppp0 SRC=203.0.113.9 DST=84.1.2.3 PROTO=TCP DPT=22'), 'ROUTER_FIREWALL');
  assert.equal(cls('PPP', 'PPPoE connection terminated'), 'ROUTER_WAN_DOWN');
  assert.equal(cls('DSL', 'DSL line is down'), 'ROUTER_WAN_DOWN');
  assert.equal(cls('PPP', 'IPCP up, local IP address 84.1.2.3'), 'ROUTER_WAN_UP');
});

test('does not flag ordinary or debug lines', () => {
  assert.equal(cls('PPP', 'sent [LCP EchoRep id=0x4a magic=0x1336faef]', 'debug'), null);
  assert.equal(cls('PPP', 'PPPoE connection terminated', 'debug'), null);
  assert.equal(cls('HTTPD', 'NCSI response check succeed.'), null);
  assert.equal(cls('HTTPD', 'DNS 217.237.151.142 resolve succeed for www.msftncsi.com'), null);
});

// ---------- syslog receiver over UDP ----------

function send(port, text) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.send(Buffer.from(text), port, '127.0.0.1', (e) => { s.close(); e ? reject(e) : resolve(); });
  });
}
const settle = () => new Promise((r) => setTimeout(r, 150));
const freePort = () => 40_000 + Math.floor(Math.random() * 20_000);

test('receiver accepts packets from the router address only and persists them', async () => {
  const dataDir = await tmpDir();
  const port = freePort();
  const rx = new RouterSyslog({ routerIp: '127.0.0.1', port, bind: '127.0.0.1', dataDir });
  await rx.start();
  await settle();
  assert.equal(rx.status().listening, true);
  await send(port, '<30>Dec 14 22:58:24 TP-Link HTTPD: user admin login failed from 192.168.1.50');
  await send(port, '<31>Dec 14 22:59:03 TP-Link PPP: sent [LCP EchoRep id=0x4a magic=0x1336faef]');
  await send(port, 'x'.repeat(5000));
  await settle();
  assert.equal(rx.entries.length, 2);
  assert.equal(rx.status().dropped, 1, 'oversized packet dropped');
  assert.equal(rx.entries[0].sec.type, 'ROUTER_LOGIN_ERROR');
  const ev = rx.securityEvents();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].ip, '192.168.1.50');
  await rx.save();
  rx.stop();

  const again = new RouterSyslog({ routerIp: '127.0.0.1', port: freePort(), bind: '127.0.0.1', dataDir });
  await again.start();
  assert.equal(again.entries.length, 2, 'entries survive a restart');
  again.stop();

  const other = new RouterSyslog({ routerIp: '192.168.1.1', port: freePort(), bind: '127.0.0.1', dataDir: await tmpDir() });
  await other.start();
  await settle();
  await send(other.port, '<30>Dec 14 22:58:24 spoofed: login failed');
  await settle();
  assert.equal(other.entries.length, 0);
  assert.equal(other.status().dropped, 1);
  other.stop();
});

test('new devices are flagged only after the learning day', async () => {
  const rx = new RouterSyslog({ routerIp: '127.0.0.1', port: 0, dataDir: await tmpDir() });
  const t0 = NOW;
  assert.equal(rx.add('<30>Dec 14 10:00:00 r DHCPD: DHCPACK 192.168.1.40 to aa:bb:cc:00:11:22', t0).sec, undefined);
  const later = t0 + 25 * 3600_000;
  assert.equal(rx.add('<30>Dec 15 11:00:00 r DHCPD: DHCPACK 192.168.1.40 to AA-BB-CC-00-11-22', later).sec, undefined, 'known MAC');
  assert.equal(rx.add('<30>Dec 15 11:00:00 r DHCPD: DHCPACK 192.168.1.41 to aa:bb:cc:00:11:99', later).sec.type, 'ROUTER_NEW_DEVICE');
});

// ---------- SNMP ----------

test('BER request round trip', () => {
  const buf = encodeRequest({ community: 'c0mm', requestId: 123456, type: T.GET_BULK, oids: ['1.3.6.1.2.1.2.2.1.2', '1.3.6.1.2.1.1.3.0'], a: 0, b: 16 });
  const m = decodeMessage(buf);
  assert.equal(m.version, 1);
  assert.equal(m.community, 'c0mm');
  assert.equal(m.type, T.GET_BULK);
  assert.equal(m.requestId, 123456);
  assert.equal(m.errorIndex, 16, 'max-repetitions sits where error-index is');
  assert.deepEqual(m.varbinds.map((v) => v.oid), ['1.3.6.1.2.1.2.2.1.2', '1.3.6.1.2.1.1.3.0']);
});

test('counter rates handle 32-bit wrap and 64-bit resets', () => {
  assert.equal(counterRate(100n, 1100n, 10, true), 100);
  assert.equal(counterRate(2n ** 32n - 500n, 500n, 10, false), 100);
  assert.equal(counterRate(1000n, 10n, 10, true), null);
  assert.equal(counterRate(null, 10n, 10, false), null);
});

test('picks WAN and LAN interfaces by name', () => {
  const ifs = [
    { name: 'lo', status: 'up' }, { name: 'ptm0', status: 'up' }, { name: 'ppp0', status: 'down' }, { name: 'ppp1', status: 'up' }, { name: 'br0', status: 'up' },
  ];
  assert.equal(pickInterface(ifs, '', [/^ppp\d/i, /^ptm\d/i]).name, 'ppp1');
  assert.equal(pickInterface(ifs, 'ptm0', []).name, 'ptm0');
  assert.equal(pickInterface(ifs, '', [/^br0$/i]).name, 'br0');
});

// Fake agent: BER encoding of typed values for responses.
function tlv(type, value) {
  const len = value.length < 0x80 ? Buffer.from([value.length]) : Buffer.from([0x82, value.length >> 8, value.length & 0xff]);
  return Buffer.concat([Buffer.from([type]), len, value]);
}
function uint(n, type) {
  let x = BigInt(n);
  const bytes = [];
  do { bytes.unshift(Number(x & 0xffn)); x >>= 8n; } while (x > 0n);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(type, Buffer.from(bytes));
}
function oidTlv(oid) {
  const p = oid.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  for (const n of p.slice(2)) {
    const c = [n & 0x7f];
    for (let x = n >> 7; x > 0; x >>= 7) c.unshift((x & 0x7f) | 0x80);
    out.push(...c);
  }
  return tlv(T.OID, Buffer.from(out));
}
const cmp = (a, b) => {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

function fakeAgent(community, mib) {
  const sock = dgram.createSocket('udp4');
  const sorted = () => [...mib.entries()].sort((a, b) => cmp(a[0], b[0]));
  const vb = (oid, val) => tlv(0x30, Buffer.concat([oidTlv(oid), val]));
  sock.on('message', (buf, rinfo) => {
    const req = decodeMessage(buf);
    if (req.community !== community) return; // wrong community: agents stay silent
    const list = sorted();
    const out = [];
    if (req.type === T.GET) {
      for (const v of req.varbinds) out.push(vb(v.oid, mib.get(v.oid) ?? tlv(T.NO_SUCH_OBJECT, Buffer.alloc(0))));
    } else if (req.type === T.GET_BULK) {
      const cursors = req.varbinds.map((v) => v.oid);
      for (let r = 0; r < req.errorIndex; r++) {
        for (let i = 0; i < cursors.length; i++) {
          const next = list.find(([o]) => cmp(o, cursors[i]) > 0);
          if (!next) { out.push(vb(cursors[i], tlv(T.END_OF_MIB_VIEW, Buffer.alloc(0)))); continue; }
          out.push(vb(next[0], next[1]));
          cursors[i] = next[0];
        }
      }
    }
    const pdu = tlv(T.RESPONSE, Buffer.concat([uint(req.requestId, T.INTEGER), uint(0, T.INTEGER), uint(0, T.INTEGER), tlv(0x30, Buffer.concat(out))]));
    sock.send(tlv(0x30, Buffer.concat([uint(1, T.INTEGER), tlv(T.OCTET_STRING, Buffer.from(community)), pdu])), rinfo.port, rinfo.address);
  });
  return new Promise((resolve) => sock.bind(0, '127.0.0.1', () => resolve({ sock, port: sock.address().port })));
}

function routerMib({ uptime, wanIn, wanOut, lanIn32 }) {
  const m = new Map();
  const s = (v) => tlv(T.OCTET_STRING, Buffer.from(v));
  m.set('1.3.6.1.2.1.1.1.0', s('Archer VR2100v'));
  m.set('1.3.6.1.2.1.1.3.0', uint(uptime, T.TIMETICKS));
  m.set('1.3.6.1.2.1.1.5.0', s('router'));
  const ifs = [[1, 'lo', 1], [4, 'br0', 1], [9, 'ptm0', 1], [12, 'ppp0', 1]];
  for (const [i, name, st] of ifs) {
    m.set(`1.3.6.1.2.1.2.2.1.2.${i}`, s(name));
    m.set(`1.3.6.1.2.1.2.2.1.3.${i}`, uint(6, T.INTEGER));
    m.set(`1.3.6.1.2.1.2.2.1.5.${i}`, uint(1_000_000_000, T.GAUGE32));
    m.set(`1.3.6.1.2.1.2.2.1.8.${i}`, uint(st, T.INTEGER));
    m.set(`1.3.6.1.2.1.2.2.1.9.${i}`, uint(500, T.TIMETICKS));
    m.set(`1.3.6.1.2.1.2.2.1.10.${i}`, uint(i === 4 ? lanIn32 : 1000, T.COUNTER32));
    m.set(`1.3.6.1.2.1.2.2.1.16.${i}`, uint(2000, T.COUNTER32));
    if (i !== 4) {
      m.set(`1.3.6.1.2.1.31.1.1.1.1.${i}`, s(name));
      m.set(`1.3.6.1.2.1.31.1.1.1.6.${i}`, uint(i === 12 ? wanIn : 0, T.COUNTER64));
      m.set(`1.3.6.1.2.1.31.1.1.1.10.${i}`, uint(i === 12 ? wanOut : 0, T.COUNTER64));
    }
  }
  return m;
}

test('SNMP client walks tables and the poller computes throughput', async () => {
  const mib = routerMib({ uptime: 100_000, wanIn: 2n ** 40n, wanOut: 5_000_000n, lanIn32: 2 ** 32 - 1000 });
  const agent = await fakeAgent('ro-secret', mib);
  try {
    const client = new SnmpClient({ host: '127.0.0.1', port: agent.port, community: 'ro-secret' });
    const cols = await client.walkColumns(['1.3.6.1.2.1.2.2.1.2', '1.3.6.1.2.1.2.2.1.8'], { maxRepetitions: 3 });
    assert.deepEqual([...cols.get('1.3.6.1.2.1.2.2.1.2').keys()], ['1', '4', '9', '12']);

    const wrong = new SnmpClient({ host: '127.0.0.1', port: agent.port, community: 'nope', timeoutMs: 300, retries: 0 });
    await assert.rejects(wrong.get(['1.3.6.1.2.1.1.3.0']), /no SNMP answer/);

    const poller = new RouterSnmp({ routerIp: '127.0.0.1', community: 'ro-secret', dataDir: await tmpDir() });
    poller.client = client;
    await poller.poll();
    assert.equal(poller.error, null);
    // Second poll 60 s later: WAN 64-bit +60 MB in, LAN 32-bit counter wrapped.
    mib.set('1.3.6.1.2.1.1.3.0', uint(106_000, T.TIMETICKS));
    mib.set('1.3.6.1.2.1.31.1.1.1.6.12', uint(2n ** 40n + 60_000_000n, T.COUNTER64));
    mib.set('1.3.6.1.2.1.31.1.1.1.10.12', uint(5_000_000n + 6_000_000n, T.COUNTER64));
    mib.set('1.3.6.1.2.1.2.2.1.10.4', uint(5000 - 1000 + 1000 * 60, T.COUNTER32));
    await poller.poll();
    const st = poller.status();
    assert.equal(st.sysDescr, 'Archer VR2100v');
    assert.equal(st.uptimeSec, 1060);
    assert.equal(st.wan, 'ppp0');
    assert.equal(st.lan, 'br0');
    const wan = st.interfaces.find((i) => i.name === 'ppp0');
    assert.equal(wan.counters, 64);
    assert.equal(wan.inBps, 8_000_000);
    assert.equal(wan.outBps, 800_000);
    const lan = st.interfaces.find((i) => i.name === 'br0');
    assert.equal(lan.counters, 32);
    assert.equal(lan.inBps, Math.round((65_000 / 60) * 8));
    assert.equal(st.history.wan.length, 1);
    assert.equal(poller.wanStatus(), 'up');
  } finally {
    agent.sock.close();
  }
});
