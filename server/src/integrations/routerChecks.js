// Read-only probes of this PC and its network for the router setup guide: default gateway, whether the router
// answers, whether a UDP port is free and whether the Windows Firewall lets the router's log in. Nothing here changes
// a setting; the firewall rule is only offered as a command, because the API never runs elevated.
import dgram from 'node:dgram';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';

/** Display name of the firewall rule; the same name as `scripts/setup-router.ps1`, so either can replace the other's. */
export const FIREWALL_RULE = 'Home HQ router syslog';

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const run = (file, args, { timeoutMs = 8000, env } = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, env: env ? { ...process.env, ...env } : undefined },
    (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

/** Default gateway from `route print` output (Windows): the 0.0.0.0/0 route with the lowest metric. */
export function parseRoutePrint(text) {
  let best = null;
  for (const m of text.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+\S+\s+(\d+)\s*$/gm)) {
    const metric = Number(m[2]);
    if (!best || metric < best.metric) best = { gateway: m[1], metric };
  }
  return best?.gateway ?? null;
}

/** Default gateway from /proc/net/route (Linux): little-endian hex, destination 00000000. */
export function parseProcRoute(text) {
  let best = null;
  for (const line of text.split('\n').slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 7 || c[1] !== '00000000' || !/^[0-9A-F]{8}$/i.test(c[2])) continue;
    const metric = Number(c[6]);
    const n = parseInt(c[2], 16);
    const gateway = [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.');
    if (gateway !== '0.0.0.0' && (!best || metric < best.metric)) best = { gateway, metric };
  }
  return best?.gateway ?? null;
}

/** This PC's IPv4 default gateway (usually the router), or null. Inside Docker this is the container network's. */
export async function defaultGateway({ platform = process.platform } = {}) {
  try {
    if (platform === 'win32') return parseRoutePrint(await run('route', ['print', '-4', '0.0.0.0']));
    if (platform === 'linux') return parseProcRoute(await fs.readFile('/proc/net/route', 'utf8'));
    if (platform === 'darwin') {
      const gw = /gateway:\s*(\S+)/.exec(await run('route', ['-n', 'get', 'default']))?.[1];
      return gw && IPV4.test(gw) ? gw : null;
    }
  } catch { /* no route tool or no default route */ }
  return null;
}

/**
 * Whether a host answers on one of its usual web ports (TCP). A refused connection counts too: the host is there.
 * Used instead of ping because ICMP needs a raw socket or a localised `ping` output.
 * @returns {Promise<{ up: boolean, port?: number, web?: boolean, reason?: string }>}
 */
export async function reachable(host, { ports = [80, 443], timeoutMs = 2000 } = {}) {
  let reason = 'timeout';
  for (const port of ports) {
    const r = await new Promise((resolve) => {
      const sock = net.connect({ host, port, timeout: timeoutMs });
      const done = (v) => { sock.destroy(); resolve(v); };
      sock.once('connect', () => done({ up: true, port, web: true }));
      sock.once('timeout', () => done({ up: false, reason: 'timeout' }));
      sock.once('error', (e) => done(e.code === 'ECONNREFUSED' ? { up: true, port, web: false } : { up: false, reason: e.code ?? e.message }));
    });
    if (r.up) return r;
    reason = r.reason;
  }
  return { up: false, reason };
}

/** Tries to bind a UDP port for a moment. @returns {Promise<string|null>} null when free, else the error code. */
export function udpPortProblem(port, address = '0.0.0.0') {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: address.includes(':') ? 'udp6' : 'udp4', reuseAddr: false });
    sock.once('error', (e) => { try { sock.close(); } catch { /* closed */ } resolve(e.code ?? e.message); });
    sock.bind(port, address, () => sock.close(() => resolve(null)));
  });
}

// Values reach the script through environment variables, never through the command line text.
const FIREWALL_PS = `
$ErrorActionPreference = 'Stop'
$out = @{ rules = @(); blocks = @(); profiles = @() }
foreach ($r in @(Get-NetFirewallRule -DisplayName $env:HQ_RULE -ErrorAction SilentlyContinue)) {
  $pf = $r | Get-NetFirewallPortFilter
  $af = $r | Get-NetFirewallAddressFilter
  $out.rules += @{ enabled = [string]$r.Enabled; direction = [string]$r.Direction; action = [string]$r.Action;
    protocol = [string]$pf.Protocol; port = [string]($pf.LocalPort -join ','); remote = [string]($af.RemoteAddress -join ',') }
}
$out.blocks = @(Get-NetFirewallApplicationFilter -Program '*node.exe' -ErrorAction SilentlyContinue | Get-NetFirewallRule |
  Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Action -eq 'Block' -and [string]$_.Enabled -eq 'True' } |
  ForEach-Object { [string]$_.DisplayName })
$out.profiles = @(Get-NetFirewallProfile | Where-Object { $_.Enabled } | ForEach-Object { [string]$_.Name })
$out | ConvertTo-Json -Compress -Depth 4
`;

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/**
 * Reads the Windows Firewall (works without administrator rights).
 * @returns {Promise<{ rules: object[], blocks: string[], profiles: string[] }>}
 */
export async function readFirewall({ rule = FIREWALL_RULE } = {}) {
  const raw = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', FIREWALL_PS],
    { timeoutMs: 30_000, env: { HQ_RULE: rule } });
  const j = JSON.parse(raw.trim());
  return { rules: list(j.rules), blocks: list(j.blocks), profiles: list(j.profiles) };
}

/** Whether one of the rules lets UDP `port` in from `routerIp`. */
export function ruleAllows(rules, { routerIp, port }) {
  return rules.some((r) => r.enabled === 'True' && r.direction === 'Inbound' && r.action === 'Allow'
    && ['UDP', 'Any'].includes(r.protocol)
    && (r.port === 'Any' || r.port.split(',').includes(String(port)))
    && (/^(Any|LocalSubnet)$/i.test(r.remote) || r.remote.split(',').includes(routerIp)));
}

/** The one admin PowerShell line that (re)creates the rule; the same rule as `scripts/setup-router.ps1`. */
export function firewallCommand({ routerIp, port }) {
  if (!IPV4.test(routerIp) || !Number.isInteger(port)) throw new Error('router address and port must be set');
  return `Get-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; `
    + `New-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -Description 'Lets the router send its log to Home HQ (UDP, from the router only).' `
    + `-Direction Inbound -Action Allow -Protocol UDP -LocalPort ${port} -RemoteAddress ${routerIp} -Profile Any`;
}
