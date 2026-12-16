import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  Agent, backoffMs, checkHttp, checkSystemdUnit, checkWindowsService, createClient, createLogger, HubError, listMounts,
  maskSecrets, neutralHostname, normalizeCode, NetworkError, parseArgs, parseHubUrl, readBattery, readDisk, readMemory,
  readTemperature, validateConfig, writeJson,
} from '../homehq-node.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '..');
const TOKEN_A = 'hhqn_node_aaaaaaaaaaaaaaaaaaaaaaaaaa_secretsecretsecretsecretsecretsecretsecret1';
const TOKEN_B = 'hhqn_node_aaaaaaaaaaaaaaaaaaaaaaaaaa_secretsecretsecretsecretsecretsecretsecret2';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'homehq-node-'));
const quiet = () => createLogger({ stream: null, level: 'debug' });

/** Minimal stand-in for the hub's /api/node-agent routes; each test sets `hub.handle`. */
function fakeHub() {
  const hub = { requests: [], handle: null };
  hub.server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined };
      hub.requests.push(entry);
      const [status, data, headers = {}] = hub.handle(entry);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(data === undefined ? '' : JSON.stringify(data));
    });
  });
  return hub;
}

describe('parseHubUrl', () => {
  test('accepts https and strips a trailing slash', () => {
    assert.equal(parseHubUrl('https://homepc.example.ts.net/'), 'https://homepc.example.ts.net');
    assert.equal(parseHubUrl(' https://h.example:10000 '), 'https://h.example:10000');
  });
  test('allows http only for localhost', () => {
    assert.equal(parseHubUrl('http://localhost:8088'), 'http://localhost:8088');
    assert.equal(parseHubUrl('http://127.0.0.1:1'), 'http://127.0.0.1:1');
    assert.throws(() => parseHubUrl('http://homepc.lan'), /https/);
    assert.throws(() => parseHubUrl('ftp://localhost'), /https/);
  });
  test('refuses credentials, queries and garbage', () => {
    assert.throws(() => parseHubUrl('https://u:p@h.example'), /user name/);
    assert.throws(() => parseHubUrl('https://h.example/?x=1'), /\?/);
    assert.throws(() => parseHubUrl('homepc'), /full URL/);
  });
});

describe('validateConfig', () => {
  test('defaults for empty or unset values', () => {
    const c = validateConfig({ heartbeatSeconds: null, logLevel: '' });
    assert.equal(c.heartbeatSeconds, null);
    assert.equal(c.logLevel, 'info');
    assert.deepEqual(validateConfig(undefined).watchServices, []);
  });
  test('parses lists from text and arrays', () => {
    const c = validateConfig({ watchServices: 'pihole-FTL, unbound\nssh@1.service', httpChecks: ['http://127.0.0.1:8080/health'] });
    assert.deepEqual(c.watchServices, ['pihole-FTL', 'unbound', 'ssh@1.service']);
    assert.deepEqual(c.httpChecks, ['http://127.0.0.1:8080/health']);
  });
  test('rejects bad values and unknown fields with every reason', () => {
    assert.throws(() => validateConfig({ heartbeatSeconds: 5 }), /heartbeatSeconds must be a whole number/);
    assert.throws(() => validateConfig({ watchServices: 'ok; rm -rf /' }), /invalid service name/);
    assert.throws(() => validateConfig({ httpChecks: 'http://192.168.1.10/' }), /only check/);
    assert.throws(() => validateConfig({ runCommand: 'reboot' }), /not a setting/);
    assert.throws(() => validateConfig({ metricsDisk: 'yes', logLevel: 'loud' }), /metricsDisk.*; logLevel/);
  });
});

describe('metrics from /proc and /sys', () => {
  let root;
  before(async () => {
    root = tmpDir();
    const w = async (p, text) => {
      await fsp.mkdir(path.dirname(path.join(root, p)), { recursive: true });
      await fsp.writeFile(path.join(root, p), text);
    };
    await w('proc/meminfo', 'MemTotal:        4000000 kB\nMemFree:          100000 kB\nMemAvailable:    1000000 kB\n');
    await w('proc/self/mounts', [
      'sysfs /sys sysfs rw 0 0',
      '/dev/mmcblk0p2 / ext4 rw 0 0',
      '/dev/mmcblk0p1 /boot/firmware vfat rw 0 0',
      '/dev/sda1 /mnt/usb\\040disk ext4 rw 0 0',
      '/dev/sda1 /srv/again ext4 rw 0 0',
    ].join('\n'));
    await w('sys/class/thermal/thermal_zone0/temp', '48312\n');
    await w('sys/class/thermal/thermal_zone1/temp', '51000\n');
    await w('sys/class/thermal/cooling_device0/type', 'fan\n');
    await w('sys/class/power_supply/AC/type', 'Mains\n');
    await w('sys/class/power_supply/BAT0/type', 'Battery\n');
    await w('sys/class/power_supply/BAT0/capacity', '87\n');
    await w('sys/class/power_supply/BAT0/status', 'Charging\n');
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  test('memory uses MemAvailable', async () => {
    const m = await readMemory({ platform: 'linux', root });
    assert.equal(m.totalBytes, 4000000 * 1024);
    assert.equal(m.percent, 75);
  });
  test('mounts: real file systems, / first, no /boot, one per device', async () => {
    assert.deepEqual(await listMounts({ platform: 'linux', root }), ['/', '/mnt/usb disk']);
  });
  test('disk usage from statfs', async () => {
    const d = await readDisk('/', async () => ({ blocks: 100, bfree: 30, bavail: 20, bsize: 4096 }));
    assert.equal(d.totalBytes, 409600);
    assert.equal(d.percent, 77.8);
  });
  test('temperature is the hottest zone', async () => {
    assert.equal(await readTemperature(root), 51);
    assert.equal(await readTemperature(path.join(root, 'nothing')), null);
  });
  test('battery', async () => {
    assert.deepEqual(await readBattery(root), { percent: 87, charging: true, status: 'charging' });
  });
});

describe('watch', () => {
  test('systemd unit via systemctl show with fixed arguments', async () => {
    const calls = [];
    const run = async (file, args) => {
      calls.push([file, args]);
      return { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n' };
    };
    const r = await checkSystemdUnit('pihole-FTL', { run, systemctl: '/usr/bin/systemctl' });
    assert.deepEqual(r, { kind: 'systemd', name: 'pihole-FTL', ok: true, state: 'active', detail: 'running' });
    assert.deepEqual(calls[0], ['/usr/bin/systemctl', ['show', '--property=LoadState,ActiveState,SubState', '--', 'pihole-FTL']]);
    const missing = await checkSystemdUnit('nope', { run: async () => ({ code: 0, stdout: 'LoadState=not-found\nActiveState=inactive\n' }), systemctl: '/x' });
    assert.equal(missing.state, 'not-found');
    assert.equal((await checkSystemdUnit('a b', { run, systemctl: '/x' })).state, 'invalid');
    assert.equal(calls.length, 1);
  });
  test('Windows service via sc.exe', async () => {
    const out = 'SERVICE_NAME: Spooler\n        TYPE               : 110  WIN32_OWN_PROCESS\n        STATUS             : 4  RUNNING\n';
    const r = await checkWindowsService('Spooler', { run: async () => ({ code: 0, stdout: out }), env: { SystemRoot: 'C:\\Windows' } });
    assert.equal(r.ok, true);
    assert.equal(r.state, 'running');
    const gone = await checkWindowsService('Nope', { run: async () => ({ code: 1060, stdout: '' }), env: {} });
    assert.equal(gone.state, 'not-found');
  });
  test('local HTTP check does not follow redirects', async () => {
    const hub = fakeHub();
    hub.handle = (r) => (r.url === '/ok' ? [200, {}] : [302, undefined, { Location: 'http://example.com/' }]);
    await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${hub.server.address().port}`;
    const ok = await checkHttp(`${base}/ok`);
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
    const moved = await checkHttp(`${base}/moved`);
    assert.equal(moved.status, 302);
    assert.equal(hub.requests.length, 2);
    hub.server.close();
    const down = await checkHttp(`${base}/ok`);
    assert.equal(down.ok, false);
  });
});

describe('helpers', () => {
  test('backoff grows from 5-10 s to at most 5 min', () => {
    assert.equal(backoffMs(1, () => 0), 5000);
    assert.equal(backoffMs(1, () => 1), 10000);
    assert.equal(backoffMs(20, () => 1), 300000);
    assert.equal(backoffMs(20, () => 0), 150000);
  });
  test('pairing code normalisation', () => {
    assert.equal(normalizeCode(' abcde fghjk '), 'ABCDE-FGHJK');
    assert.throws(() => normalizeCode('short'), /ABCDE-FGHJK/);
  });
  test('tokens are masked', () => {
    assert.equal(maskSecrets(`token ${TOKEN_A} end`), 'token hhqn_*** end');
  });
  test('hostname is reduced to what the hub accepts', () => {
    assert.equal(neutralHostname('my pi_4'), 'my-pi-4');
    assert.equal(neutralHostname('x'.repeat(80)).length, 63);
  });
  test('command line', () => {
    assert.deepEqual(parseArgs(['enroll', '--hub', 'https://h', '--code', 'X']), { command: 'enroll', opts: { hub: 'https://h', code: 'X' } });
    assert.throws(() => parseArgs(['run', '--evil']), /Unknown/);
  });
  test('credentials are written atomically and only for the owner', async () => {
    const d = tmpDir();
    const f = path.join(d, 'credentials.json');
    await writeJson(f, { a: 1 });
    await writeJson(f, { a: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { a: 2 });
    assert.deepEqual(fs.readdirSync(d), ['credentials.json']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe('install files', () => {
  test('install scripts carry the hub checksum placeholder and the served agent name', () => {
    for (const f of ['install.sh', 'install.ps1']) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.match(text, /__HOMEHQ_AGENT_SHA256__/, f);
      assert.match(text, /\/node\/homehq-node\.mjs/, f);
      assert.doesNotMatch(text, /\r\n/, `${f} must use LF line endings`);
    }
  });
  test('systemd unit is hardened as ADR 0004 requires', () => {
    const sh = fs.readFileSync(path.join(dir, 'install.sh'), 'utf8');
    for (const line of ['NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'CapabilityBoundingSet=\n',
      'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX', 'MemoryMax=96M', 'Restart=always', 'User=$USER_NAME']) {
      assert.ok(sh.includes(line), line);
    }
    assert.doesNotMatch(sh, /curl[^\n]*\s-[a-zA-Z]*L/, 'curl must not follow redirects');
  });
});

describe('agent against a fake hub', () => {
  let hub;
  let base;
  let stateDir;
  const sleeps = [];
  const makeAgent = () => new Agent({
    stateDir, log: quiet(), print: () => {}, platform: 'linux', root: path.join(here, 'no-such-root'),
    systemctl: '/usr/bin/systemctl', run: async () => ({ code: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n' }),
    statfs: async () => ({ blocks: 10, bfree: 5, bavail: 5, bsize: 4096 }),
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0,
  });

  before(async () => {
    hub = fakeHub();
    await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${hub.server.address().port}`;
  });
  after(() => hub.server.close());
  beforeEach(() => {
    stateDir = tmpDir();
    hub.requests.length = 0;
    sleeps.length = 0;
  });

  test('enrolls, waits for approval, then pulls and saves config', async () => {
    let approved = false;
    let beats = 0;
    hub.handle = (r) => {
      if (r.url === '/api/node-agent/enroll') return [201, { nodeId: 'node_a', token: TOKEN_A, hubId: 'hub_1', verification: '123456', heartbeatSeconds: 30, state: 'pending' }];
      if (r.url === '/api/node-agent/heartbeat') {
        beats += 1;
        if (beats === 2) approved = true;
        return [200, { state: approved ? 'active' : 'pending', configVersion: 3, heartbeatSeconds: 30, rotate: false }];
      }
      if (r.url === '/api/node-agent/config') return [200, { version: 3, values: { heartbeatSeconds: 60, watchServices: 'unbound' } }];
      return [404, { error: 'no' }];
    };
    const printed = [];
    const agent = makeAgent();
    agent.print = (l) => printed.push(l);
    const res = await agent.enroll({ hubUrl: base, code: 'abcde-fghjk', pollMs: 1 });
    assert.equal(res.status, 'approved');
    assert.ok(printed.some((l) => l.includes('Verification number: 123456')));

    const enroll = hub.requests[0];
    assert.equal(enroll.headers['home-hq-node-protocol'], '1');
    assert.equal(enroll.headers.authorization, undefined);
    assert.equal(enroll.body.code, 'ABCDE-FGHJK');
    assert.deepEqual(Object.keys(enroll.body).sort(), ['agentVersion', 'arch', 'capabilities', 'code', 'hostname', 'platform']);
    assert.ok(enroll.body.capabilities.includes('watch.systemd'));

    const creds = JSON.parse(fs.readFileSync(path.join(stateDir, 'credentials.json'), 'utf8'));
    assert.equal(creds.token, TOKEN_A);
    assert.equal(creds.hubUrl, base);

    // Service start: a new agent reads the credentials and pulls config version 3.
    const svc = makeAgent();
    const delay = await svc.cycle();
    const hb = hub.requests.filter((r) => r.url === '/api/node-agent/heartbeat').at(-1);
    assert.equal(hb.headers.authorization, `Bearer ${TOKEN_A}`);
    assert.deepEqual(Object.keys(hb.body).sort(), ['agentVersion', 'appliedVersion', 'metrics', 'services', 'uptime']);
    assert.equal(hb.body.appliedVersion, null);
    assert.equal(svc.appliedVersion, 3);
    assert.equal(delay, 60000);
    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'config.json'), 'utf8'));
    assert.equal(saved.version, 3);

    // Next start (e.g. after a reboot): last known good before any hub contact.
    const rebooted = makeAgent();
    await rebooted.loadLastKnownGood();
    assert.equal(rebooted.appliedVersion, 3);
    assert.deepEqual(rebooted.config.watchServices, ['unbound']);
    await rebooted.cycle();
    const last = hub.requests.at(-1);
    assert.equal(last.url, '/api/node-agent/heartbeat');
    assert.equal(last.body.appliedVersion, 3);
    assert.equal(last.body.services[0].name, 'unbound');
  });

  test('reports a config it cannot apply and keeps the last good one', async () => {
    await writeJson(path.join(stateDir, 'credentials.json'), { hubUrl: base, nodeId: 'node_a', token: TOKEN_A });
    hub.handle = (r) => {
      if (r.url === '/api/node-agent/heartbeat') return [200, { state: 'active', configVersion: 4, heartbeatSeconds: 30, rotate: false }];
      if (r.url === '/api/node-agent/config') return [200, { version: 4, values: { installPackage: 'nmap' } }];
      return [404, {}];
    };
    const agent = makeAgent();
    await agent.cycle();
    assert.equal(agent.appliedVersion, null);
    assert.match(agent.applyError, /version 4.*installPackage/);
    await agent.cycle();
    assert.equal(hub.requests.filter((r) => r.url === '/api/node-agent/config').length, 1, 'a failed version is not fetched again');
    assert.match(hub.requests.at(-1).body.applyError, /installPackage/);
  });

  test('rotates the token and uses the new one', async () => {
    await writeJson(path.join(stateDir, 'credentials.json'), { hubUrl: base, nodeId: 'node_a', token: TOKEN_A });
    let rotated = false;
    hub.handle = (r) => {
      if (r.url === '/api/node-agent/rotate') {
        rotated = true;
        assert.equal(r.body, undefined);
        return [200, { token: TOKEN_B }];
      }
      return [200, { state: 'active', configVersion: 0, heartbeatSeconds: 30, rotate: !rotated }];
    };
    const agent = makeAgent();
    agent.appliedVersion = 0;
    await agent.cycle();
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, 'credentials.json'), 'utf8')).token, TOKEN_B);
    await agent.cycle();
    assert.equal(hub.requests.at(-1).headers.authorization, `Bearer ${TOKEN_B}`);
  });

  test('on 401 it marks itself removed and checks hourly', async () => {
    await writeJson(path.join(stateDir, 'credentials.json'), { hubUrl: base, nodeId: 'node_a', token: TOKEN_A });
    hub.handle = () => [401, { error: 'Unknown node', code: 'invalid_token' }];
    const agent = makeAgent();
    assert.equal(await agent.cycle(), 3600000);
    assert.ok(JSON.parse(fs.readFileSync(path.join(stateDir, 'credentials.json'), 'utf8')).revokedAt);
    const before = hub.requests.length;
    assert.ok((await agent.cycle()) > 3500000);
    assert.equal(hub.requests.length, before, 'no hub call within the hour');
    assert.equal(await makeAgent().status(), 3);
  });

  test('backs off with growing delays while the hub fails', async () => {
    await writeJson(path.join(stateDir, 'credentials.json'), { hubUrl: base, nodeId: 'node_a', token: TOKEN_A });
    hub.handle = () => [503, { error: 'Starting', code: 'unavailable' }];
    const agent = makeAgent();
    const delays = [];
    for (let i = 0; i < 8; i++) delays.push(await agent.cycle());
    assert.deepEqual(delays, [5000, 10000, 20000, 40000, 80000, 150000, 150000, 150000]);
    hub.handle = () => [200, { state: 'active', configVersion: 0, heartbeatSeconds: 45, rotate: false }];
    agent.appliedVersion = 0;
    assert.equal(await agent.cycle(), 45000);
  });

  test('client refuses redirects and reports hub errors', async () => {
    hub.handle = () => [301, undefined, { Location: 'https://elsewhere.example/' }];
    const client = createClient({ hubUrl: base, token: TOKEN_A });
    await assert.rejects(client.request('GET', '/api/node-agent/config'), NetworkError);
    hub.handle = () => [426, { error: 'Update the agent', code: 'protocol' }];
    await assert.rejects(client.request('GET', '/api/node-agent/config'), (e) => e instanceof HubError && e.status === 426 && e.code === 'protocol');
  });

  test('re-running enroll keeps an accepted identity', async () => {
    await writeJson(path.join(stateDir, 'credentials.json'), { hubUrl: base, nodeId: 'node_a', token: TOKEN_A });
    hub.handle = () => [200, { state: 'active', configVersion: 0, heartbeatSeconds: 30, rotate: false }];
    const res = await makeAgent().enroll({ hubUrl: base, code: 'ABCDE-FGHJK' });
    assert.equal(res.status, 'kept');
    assert.equal(hub.requests.filter((r) => r.url === '/api/node-agent/enroll').length, 0);
  });
});
