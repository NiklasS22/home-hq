// Plain helpers for the nodes screens, without React, so `node --test` can check them.
import type { Battery, MetricPoint, NodeSummary, Percent } from './types';

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clampPct = (v: number | null) => (v == null ? null : Math.min(100, Math.max(0, v)));

/** A percentage from a number or `{ percent }` / `{ usedPct }`; null when missing or not a number. */
export function pct(v: Percent | undefined): number | null {
  if (v && typeof v === 'object') return clampPct(num(v.percent) ?? num(v.usedPct));
  return clampPct(num(v));
}

export function battery(v: Battery | undefined): { percent: number; charging: boolean | null } | null {
  if (v && typeof v === 'object') {
    const p = clampPct(num(v.percent) ?? num(v.level));
    return p == null ? null : { percent: p, charging: typeof v.charging === 'boolean' ? v.charging : null };
  }
  const p = clampPct(num(v));
  return p == null ? null : { percent: p, charging: null };
}

export function temperature(v: unknown): number | null {
  const t = num(v);
  return t != null && t > -50 && t < 150 ? t : null;
}

/** Health dot and label; the node's state wins over its heartbeat. */
export function healthInfo(n: Pick<NodeSummary, 'state' | 'health' | 'lastSeenAt'>): { tone: Tone; label: string; hint: string } {
  if (n.state === 'pending') return { tone: 'info', label: 'Waiting for approval', hint: 'Compare the number and approve it in the Add node dialog.' };
  if (n.state === 'disabled') return { tone: 'neutral', label: 'Disabled', hint: 'Home HQ refuses this node until you enable it again.' };
  if (n.state === 'expired') return { tone: 'bad', label: 'Credential expired', hint: 'Offline for 90 days. Run the install command again to re-enroll, then remove this entry.' };
  if (n.health === 'online') return { tone: 'ok', label: 'Online', hint: 'Heartbeats arrive on time.' };
  if (!n.lastSeenAt) return { tone: 'bad', label: 'Never connected', hint: 'The agent has not sent a heartbeat yet. Check that it runs on the machine.' };
  if (n.health === 'late') return { tone: 'warn', label: 'Late', hint: 'Missed a few heartbeats. It may be busy, asleep or losing its network.' };
  return { tone: 'bad', label: 'Offline', hint: 'No heartbeat for a while. Check that the machine is on and reaches Home HQ.' };
}

/** Whether the node runs the config Home HQ wants it to. */
export function configInfo(n: Pick<NodeSummary, 'configVersion' | 'appliedVersion' | 'applyError'>): { tone: Tone; label: string; hint: string } {
  if (n.applyError) return { tone: 'bad', label: 'Error', hint: `Version ${n.configVersion} failed on the node; it keeps its last working settings.` };
  if (!n.configVersion) return { tone: 'neutral', label: 'Defaults', hint: 'No settings saved for this node yet.' };
  if (n.appliedVersion === n.configVersion) return { tone: 'ok', label: 'Applied', hint: `Runs settings version ${n.configVersion}.` };
  return { tone: 'warn', label: 'Pending', hint: `Version ${n.configVersion} is picked up with the next heartbeat${n.appliedVersion ? ` (now ${n.appliedVersion})` : ''}.` };
}

/** The hub serves a different agent version than the node runs. */
export function updateAvailable(n: Pick<NodeSummary, 'agentVersion' | 'latestAgentVersion' | 'state'>): boolean {
  return n.state !== 'pending' && !!n.latestAgentVersion && !!n.agentVersion && n.latestAgentVersion !== n.agentVersion;
}

const PLATFORMS: Record<string, string> = { linux: 'Linux', win32: 'Windows', windows: 'Windows', darwin: 'macOS', freebsd: 'FreeBSD' };
export const platformLabel = (p: string | null | undefined) => (p ? PLATFORMS[p] ?? p : 'Unknown OS');

/** `m:ss` until `until`, never negative. */
export function countdown(until: string | number, now = Date.now()): string {
  const s = Math.max(0, Math.ceil(((typeof until === 'number' ? until : Date.parse(until)) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** `123456` as `123 456`, easier to compare with the terminal. */
export const groupDigits = (v: string) => (/^\d{6}$/.test(v) ? `${v.slice(0, 3)} ${v.slice(3)}` : v);

export type SeriesKey = 'cpu' | 'memory' | 'disk' | 'temperature' | 'battery';

/** One metric from the history as `[time ms, value]`, skipping gaps and bad points, oldest first. */
export function series(history: MetricPoint[], key: SeriesKey): [number, number][] {
  const out: [number, number][] = [];
  for (const p of history) {
    const t = Date.parse(p.at);
    if (!Number.isFinite(t)) continue;
    const v = key === 'temperature' ? temperature(p.temperature) : key === 'battery' ? battery(p.battery)?.percent ?? null : pct(p[key]);
    if (v != null) out.push([t, v]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Orders nodes: needing attention first (pending, offline, late), then by name. */
export function sortNodes<T extends Pick<NodeSummary, 'state' | 'health' | 'name'>>(list: T[]): T[] {
  const rank = (n: T) => (n.state === 'pending' ? 0 : n.state === 'expired' ? 1 : n.state === 'disabled' ? 5 : n.health === 'offline' ? 2 : n.health === 'late' ? 3 : 4);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
