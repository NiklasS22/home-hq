import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, RefObject, SyntheticEvent } from 'react';
import { Building2, GitPullRequest, LayoutGrid, List } from 'lucide-react';
import { Card, Loading } from '../../ui/Card';
import { ago, usePoll } from '../../lib/usePoll';
import { agentsApi } from './api';
import { isVisibleAgent, needsYou, openReview } from './agentNeed';
import type { Agent, Room } from './types';
import './AgentsCard.css';

/* ------------------------------------------------------------------ palette */

type Theme = Room['theme'];

/** Pixel-art colours per room theme (wall, wall trim, floor tile A/B, accent). */
const THEMES: Record<Theme, { wall: string; trim: string; floorA: string; floorB: string; accent: string }> = {
  teal: { wall: '#14403f', trim: '#0d2f2f', floorA: '#123634', floorB: '#0f2e2d', accent: '#2dd4bf' },
  violet: { wall: '#2f2556', trim: '#211a40', floorA: '#271f48', floorB: '#211a3e', accent: '#a78bfa' },
  amber: { wall: '#4a3415', trim: '#35250e', floorA: '#3d2c13', floorB: '#33250f', accent: '#f59e0b' },
  blue: { wall: '#173457', trim: '#10263f', floorA: '#142d4b', floorB: '#112741', accent: '#60a5fa' },
};

const HAIR = ['#2b1d14', '#6b3f1f', '#d9a441', '#1f2937', '#9a3412', '#e5e7eb', '#4c1d95'];
const SKIN = ['#f1c7a0', '#d9a37a', '#a86f4c', '#7a4a2e', '#f5d5b8'];
const SHIRT = ['#2dd4bf', '#a78bfa', '#f59e0b', '#60a5fa', '#f472b6', '#34d399', '#fb7185'];

function hash(s: string): number {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function look(a: Agent) {
  const k = `${a.id}:${a.name}`;
  return {
    hair: HAIR[hash(`h${k}`) % HAIR.length],
    skin: SKIN[hash(`s${k}`) % SKIN.length],
    shirt: SHIRT[hash(`c${k}`) % SHIRT.length],
  };
}

const STATUS_LABEL: Record<Agent['status'], string> = { working: 'Working', idle: 'Idle', blocked: 'Needs input' };
const STATUS_DOT: Record<Agent['status'], string> = { working: 'dot-ok', idle: '', blocked: 'dot-bad' };
const pct = (p: number) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
const hasProgress = (a: Agent): a is Agent & { progress: number } => typeof a.progress === 'number';
const isSub = (a: Agent) => a.kind === 'subagent';
/** What the agent is doing right now: live activity, else the task. */
const doing = (a: Agent) => a.activity || a.task;
const NEED_LABEL: Record<NonNullable<Agent['need']>, string> = {
  permission: 'Needs permission', answer: 'Asks you', pr: 'PR waiting', done: 'Done',
};
const NEED_DOT: Record<NonNullable<Agent['need']>, string> = { permission: 'dot-warn', answer: 'dot-warn', pr: 'dot-info', done: '' };
const NEED_CHIP: Record<NonNullable<Agent['need']>, string> = { permission: 'chip-warn', answer: 'chip-warn', pr: 'chip-info', done: 'chip-ok' };
const statusText = (a: Agent) => (a.ended ? 'Ended' : a.need ? NEED_LABEL[a.need] : STATUS_LABEL[a.status]);
const statusChip = (a: Agent) =>
  a.ended ? '' : a.need ? NEED_CHIP[a.need] : a.status === 'working' ? 'chip-ok' : a.status === 'blocked' ? 'chip-bad' : '';
/** "asked 3m ago" for questions and prompts, "opened …" for pull requests. */
const needSince = (a: Agent) =>
  a.needAt ? `${a.need === 'pr' ? 'opened' : a.need === 'done' ? 'finished' : 'asked'} ${ago(new Date(a.needAt))}` : '';
const ariaLabel = (a: Agent) =>
  `${isSub(a) ? 'Subagent ' : ''}${a.name}: ${statusText(a)}, ${doing(a)} (${a.feature}${hasProgress(a) ? `, ${pct(a.progress)}` : ''})`;

/* ---------------------------------------------------------------- order */

/** Waiting for you first, then working, then PR waiting for review, then done/idle; ended sessions last. */
const RANK_MAX = 4;
const rank = (a: Agent) =>
  a.ended ? RANK_MAX : needsYou(a) || a.status === 'blocked' ? 0 : a.status === 'working' ? 1 : a.need === 'pr' ? 2 : 3;

/** Seconds since the last activity: `lastEventAt` for live data, else parsed from `updated` ("40s", "2m"). */
function age(a: Agent, now: number): number {
  if (typeof a.lastEventAt === 'number') return (now - a.lastEventAt) / 1000;
  const m = /^(\d+)\s*([smh])/.exec(a.updated);
  return m ? Number(m[1]) * (m[2] === 'h' ? 3600 : m[2] === 'm' ? 60 : 1) : Infinity;
}

const byOrder = (now: number) => (x: Agent, y: Agent) =>
  rank(x) - rank(y) || age(x, now) - age(y, now) || x.name.localeCompare(y.name);

/** Display order for both views: sorted top-level agents, each followed by its own subagents. */
function orderAgents(agents: Agent[], now: number): Agent[] {
  const ids = new Set(agents.map((a) => a.id));
  const cmp = byOrder(now);
  const kids = new Map<string, Agent[]>();
  const top: Agent[] = [];
  for (const a of agents) {
    if (isSub(a) && a.parent && ids.has(a.parent)) kids.set(a.parent, [...(kids.get(a.parent) ?? []), a]);
    else top.push(a);
  }
  return top.sort(cmp).flatMap((a) => [a, ...(kids.get(a.id) ?? []).sort(cmp)]);
}

/** Progress bar, or an indeterminate activity line when progress is unknown (live sessions). */
function Progress({ agent }: { agent: Agent }) {
  if (hasProgress(agent)) {
    return (
      <>
        <span className="ag-bar" aria-label={`Progress ${pct(agent.progress)}`}><span style={{ width: pct(agent.progress) }} /></span>
        <span className="ag-row-pct mono muted">{pct(agent.progress)}</span>
      </>
    );
  }
  const moving = agent.status === 'working' && !agent.ended;
  return <span className={`ag-bar ag-bar-indet ${moving ? 'ag-bar-moving' : ''}`} aria-hidden="true"><span /></span>;
}

/* ------------------------------------------------------------- room drawing */

const VW = 96; // minimum room viewBox width (1 unit = 1 "pixel")
const VH = 56; // room viewBox height with up to two desk rows
const PER_ROW = 3;
const ROW_H = 17;
const BLEED = 80; // wall/floor drawn past the viewBox so letterboxing never shows

type Geo = { vw: number; vh: number; oneRow: boolean; slots: { x: number; y: number; s: number }[] };

/** Room size and desk placement (20x16 local units each) for `n` desks: one big row, or a grid that widens and deepens. */
function roomGeo(n: number): Geo {
  if (n <= PER_ROW) {
    const start = (VW - (n - 1) * 31 - 25) / 2;
    return { vw: VW, vh: VH, oneRow: true, slots: Array.from({ length: n }, (_, i) => ({ x: start + i * 31, y: 24, s: 1.25 })) };
  }
  const perRow = Math.min(8, Math.max(PER_ROW, Math.ceil(Math.sqrt(n * 1.6))));
  const rows = Math.ceil(n / perRow);
  const vw = Math.max(VW, (perRow - 1) * 32 + 32);
  const slots: Geo['slots'] = [];
  for (let r = 0; r < rows; r++) {
    const count = Math.min(perRow, n - r * perRow);
    const start = (vw - (count - 1) * 32 - 20) / 2;
    for (let i = 0; i < count; i++) slots.push({ x: start + i * 32, y: 20 + r * ROW_H, s: 1 });
  }
  return { vw, vh: Math.max(VH, 22 + rows * ROW_H), oneRow: false, slots };
}

function Plant({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <rect x={x + 1} y={y} width={3} height={2} fill="#3f9d4f" />
      <rect x={x} y={y + 2} width={2} height={2} fill="#2f7d3d" />
      <rect x={x + 3} y={y + 1} width={2} height={3} fill="#4cb85c" />
      <rect x={x + 2} y={y + 3} width={1} height={2} fill="#2f7d3d" />
      <rect x={x} y={y + 5} width={5} height={1} fill="#b45f3c" />
      <rect x={x + 1} y={y + 6} width={3} height={3} fill="#8f4a2e" />
    </g>
  );
}

function Desk({ agent, active }: { agent: Agent; active: boolean }) {
  const c = look(agent);
  const on = agent.status !== 'idle';
  return (
    <g className={`ag-agent ag-${agent.status} ${agent.ended ? 'ag-ended' : ''}`}>
      {active && <rect className="ag-focus" x={-1.5} y={-1.5} width={23} height={19} />}
      {/* chair back */}
      <rect x={5} y={4} width={10} height={7} fill="#1b2533" />
      <rect x={5} y={4} width={10} height={1} fill="#2a3648" />
      {/* character */}
      <g className="ag-body">
        <rect x={7} y={1} width={6} height={2} fill={c.hair} />
        <rect x={7} y={3} width={6} height={4} fill={c.skin} />
        <rect x={7} y={3} width={1} height={2} fill={c.hair} />
        <rect x={12} y={3} width={1} height={2} fill={c.hair} />
        <rect className="ag-eye" x={8} y={5} width={1} height={1} fill="#0b1220" />
        <rect className="ag-eye" x={11} y={5} width={1} height={1} fill="#0b1220" />
        <rect x={6} y={7} width={8} height={3} fill={c.shirt} />
        <rect x={6} y={7} width={8} height={1} fill="#ffffff" opacity={0.18} />
      </g>
      <rect className="ag-hand ag-hand-l" x={7} y={9} width={1} height={1} fill={c.skin} />
      <rect className="ag-hand ag-hand-r" x={12} y={9} width={1} height={1} fill={c.skin} />
      {/* desk */}
      <rect x={0} y={10} width={20} height={2} fill="#8a6a4a" />
      <rect x={0} y={10} width={20} height={1} fill="#a4825e" />
      <rect x={1} y={12} width={18} height={3} fill="#5e4631" />
      <rect x={1} y={15} width={1} height={1} fill="#3e2e20" />
      <rect x={18} y={15} width={1} height={1} fill="#3e2e20" />
      {/* mug */}
      <rect x={2} y={8} width={2} height={2} fill="#e5e7eb" />
      {/* monitor */}
      <rect x={16} y={9} width={2} height={1} fill="#334155" />
      <rect x={14} y={3} width={6} height={6} fill="#334155" />
      <rect className="ag-screen" x={15} y={4} width={4} height={4} fill={on ? '#0b2b3a' : '#0b1220'} />
      {on && (
        <g className="ag-code">
          <rect x={15} y={5} width={3} height={0.6} fill={agent.status === 'blocked' ? '#f87171' : '#5eead4'} />
          <rect className="ag-code-2" x={15} y={6.5} width={2} height={0.6} fill="#a78bfa" />
        </g>
      )}
      {agent.status === 'idle' && !agent.need && (
        <g className="ag-zz" fill="#cbd5e1">
          <rect x={14} y={-2} width={2} height={0.6} />
          <rect x={15} y={-1.4} width={0.6} height={0.6} />
          <rect x={14} y={-0.8} width={2} height={0.6} />
        </g>
      )}
      {/* invisible hit area */}
      <rect x={0} y={0} width={20} height={16} fill="transparent" />
    </g>
  );
}

/** Pixel speech bubble frame above the character's head (desk-local units). */
function BubbleFrame({ fill }: { fill: string }) {
  return (
    <>
      <rect x={13} y={-8} width={6} height={7} fill={fill} />
      <rect x={12} y={-7} width={8} height={5} fill={fill} />
      <rect x={13} y={-1} width={1} height={1} fill={fill} />
    </>
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * What the session waits for, drawn outside the idle dimming: "!" permission, "?" question (amber),
 * a pull-request glyph that selects the PR in Feature review, or a small check when done.
 */
function NeedBubble({ agent }: { agent: Agent }) {
  if (agent.ended) return null;
  const need = agent.need;
  if (need === 'permission' || need === 'answer' || (!need && agent.status === 'blocked')) {
    const ink = need ? '#78350f' : '#dc2626';
    return (
      <g className="ag-bubble ag-bubble-ask" aria-hidden="true">
        <BubbleFrame fill={need ? '#fbbf24' : '#fef2f2'} />
        {need === 'answer' ? (
          <g fill={ink}>
            <rect x={15} y={-7} width={2} height={1} />
            <rect x={17} y={-6} width={1} height={1} />
            <rect x={16} y={-5} width={1} height={1} />
            <rect x={16} y={-3} width={1} height={1} />
          </g>
        ) : (
          <g fill={ink}>
            <rect x={16} y={-7} width={1} height={3} />
            <rect x={16} y={-3} width={1} height={1} />
          </g>
        )}
      </g>
    );
  }
  if (need === 'pr' && typeof agent.pr === 'number') {
    const n = agent.pr;
    const open = (e: SyntheticEvent) => { e.stopPropagation(); openReview(n); };
    return (
      <g
        className="ag-bubble ag-bubble-pr"
        role="button"
        tabIndex={0}
        aria-label={`Open PR #${n} in Feature review`}
        onClick={open}
        onMouseDown={stop}
        onKeyDown={(e: KeyboardEvent<SVGGElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } }}
      >
        <BubbleFrame fill="#c4b5fd" />
        <g fill="#2e1065">
          <rect x={14} y={-7} width={1} height={4} />
          <rect x={13.5} y={-3.5} width={2} height={1.5} />
          <rect x={15} y={-7} width={2} height={1} />
          <rect x={17} y={-7} width={1} height={4} />
          <rect x={16.5} y={-3.5} width={2} height={1.5} />
        </g>
      </g>
    );
  }
  if (need === 'done') {
    return (
      <g className="ag-bubble ag-bubble-done" fill="#34d399" aria-hidden="true">
        <rect x={15} y={-2} width={1} height={1} />
        <rect x={16} y={-1} width={1} height={1} />
        <rect x={17} y={-2} width={1} height={1} />
        <rect x={18} y={-3} width={1} height={1} />
      </g>
    );
  }
  return null;
}

/** A subagent: a smaller standing character visiting its parent session's desk. */
function Visitor({ agent, active }: { agent: Agent; active: boolean }) {
  const c = look(agent);
  return (
    <g className={`ag-agent ag-visitor ag-${agent.status}`}>
      {active && <rect className="ag-focus" x={-1} y={-1} width={8} height={11} />}
      <g className="ag-body">
        <rect x={1} y={0} width={4} height={1.5} fill={c.hair} />
        <rect x={1} y={1.5} width={4} height={2.5} fill={c.skin} />
        <rect className="ag-eye" x={2} y={2.5} width={0.7} height={0.7} fill="#0b1220" />
        <rect className="ag-eye" x={3.3} y={2.5} width={0.7} height={0.7} fill="#0b1220" />
        <rect x={0.5} y={4} width={5} height={3} fill={c.shirt} />
        <rect x={0.5} y={4} width={5} height={0.6} fill="#ffffff" opacity={0.18} />
        {/* visitor badge */}
        <rect x={3.6} y={4.9} width={1.2} height={1} fill="#f8fafc" />
      </g>
      <rect x={1} y={7} width={1.5} height={2} fill="#1e293b" />
      <rect x={3.5} y={7} width={1.5} height={2} fill="#1e293b" />
      <rect x={0} y={0} width={6} height={9} fill="transparent" />
    </g>
  );
}

/** Subagents drawn next to their parent's desk; any further ones get a desk of their own. */
const MAX_VISITORS = 3;
const VISITOR_X = [0, 14, 7]; // sides first so the session's own character stays visible
const VISITOR_SCALE = 0.85;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

type Hover = (a: Agent | null, el?: Element) => void;

function hoverProps(a: Agent, onHover: Hover) {
  return {
    tabIndex: 0,
    role: 'img',
    'aria-label': ariaLabel(a),
    className: 'ag-hit',
    onMouseEnter: (e: MouseEvent<SVGGElement>) => onHover(a, e.currentTarget),
    onMouseLeave: () => onHover(null),
    onFocus: (e: FocusEvent<SVGGElement>) => onHover(a, e.currentTarget),
    onBlur: () => onHover(null),
    onClick: (e: MouseEvent<SVGGElement>) => onHover(a, e.currentTarget),
  };
}

function RoomScene({ room, desks, visitors, active, onHover }: {
  room: Room; desks: Agent[]; visitors: Map<string, Agent[]>; active: string | null; onHover: Hover;
}) {
  const t = THEMES[room.theme] ?? THEMES.teal;
  const { vw, vh, oneRow, slots } = roomGeo(desks.length);
  const wx = Math.round(vw / 2 - 8); // window
  const sx = vw - 30; // shelf and clock
  const pid = `ag-floor-${hash(room.id)}`;
  return (
    <svg className="ag-svg" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet" shapeRendering="crispEdges">
      <defs>
        <pattern id={pid} width={8} height={8} patternUnits="userSpaceOnUse">
          <rect width={8} height={8} fill={t.floorA} />
          <rect width={4} height={4} fill={t.floorB} />
          <rect x={4} y={4} width={4} height={4} fill={t.floorB} />
        </pattern>
      </defs>
      {/* wall */}
      <rect x={-BLEED} y={-BLEED} width={vw + 2 * BLEED} height={18 + BLEED} fill={t.wall} />
      <rect x={-BLEED} y={16} width={vw + 2 * BLEED} height={2} fill={t.trim} />
      <rect x={-BLEED} y={15} width={vw + 2 * BLEED} height={1} fill={t.accent} opacity={0.35} />
      {/* window */}
      <rect x={wx} y={3} width={16} height={10} fill="#1e293b" />
      <rect x={wx + 1} y={4} width={14} height={8} fill="#0c2340" />
      <rect x={wx + 3} y={5} width={1} height={1} fill="#fde68a" />
      <rect x={wx + 11} y={7} width={1} height={1} fill="#e0f2fe" />
      <rect x={wx + 7} y={4} width={1} height={8} fill="#1e293b" />
      {/* poster + clock + shelf */}
      <rect x={8} y={4} width={9} height={8} fill={t.trim} />
      <rect x={9} y={5} width={7} height={6} fill={t.accent} opacity={0.55} />
      <rect x={11} y={7} width={3} height={2} fill="#f8fafc" opacity={0.7} />
      <rect x={sx + 10} y={4} width={5} height={5} fill="#e2e8f0" />
      <rect x={sx + 12} y={5} width={1} height={2} fill="#0f172a" />
      <rect x={sx + 12} y={6} width={2} height={1} fill="#0f172a" />
      <rect x={sx} y={11} width={22} height={1} fill="#6b4f36" />
      <rect x={sx + 1} y={8} width={2} height={3} fill="#f472b6" />
      <rect x={sx + 4} y={9} width={2} height={2} fill="#60a5fa" />
      <rect x={sx + 7} y={7} width={2} height={4} fill="#facc15" />
      {/* floor + rug */}
      <rect x={-BLEED} y={18} width={vw + 2 * BLEED} height={vh - 18 + BLEED} fill={`url(#${pid})`} />
      <rect x={vw / 2 - 18} y={vh - 6} width={36} height={4} fill={t.accent} opacity={0.18} />
      <Plant x={1} y={vh - 11} />
      <Plant x={vw - 6} y={vh - 11} />
      {desks.map((a, i) => {
        const subs = visitors.get(a.id) ?? [];
        return (
          <g key={a.id} transform={`translate(${slots[i].x} ${slots[i].y}) scale(${slots[i].s})`}>
            <g {...hoverProps(a, onHover)}>
              <Desk agent={a} active={active === a.id} />
              <NeedBubble agent={a} />
            </g>
            {subs.map((v, j) => (
              <g key={v.id} transform={`translate(${VISITOR_X[j]} 8.5) scale(${VISITOR_SCALE})`} {...hoverProps(v, onHover)}>
                <Visitor agent={v} active={active === v.id} />
              </g>
            ))}
            {subs.length > 0 && oneRow && (
              <text className="ag-sub-label" x={0} y={19}>
                {short(subs[0].name, 12)}{subs.length > 1 ? ` +${subs.length - 1}` : ''}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ---------------------------------------------------------------- card */

type Tip = { agent: Agent; left: number; top: number; below: boolean };

const EMPTY_ROOM: Room = { id: 'empty', name: '', theme: 'teal' };
const ROOM_THEMES = Object.keys(THEMES) as Theme[]; // same order and hash as the server, so colours match
const ROOM_HEAD = 24; // px, .ag-room-head
const ROOM_GAP = 10; // px, .ag-rooms gap
const MIN_ROOM_W = 200; // px; below this the rooms scroll instead of shrinking further

type Fit = { cols: number; rows: string; scroll: boolean };

/** Rooms per row, in display order, so each row's height follows its deepest room. */
function rowsOf<T>(items: T[], cols: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += cols) out.push(items.slice(i, i + cols));
  return out;
}

/**
 * Column count that makes the rooms (height/width ratios `aspects`) as large as possible in a
 * `w` x `h` box; when even that leaves them narrower than MIN_ROOM_W the grid scrolls.
 */
function fitRooms(aspects: number[], w: number, h: number): Fit {
  const n = Math.max(1, aspects.length);
  const rowAsp = (cols: number) => rowsOf(aspects, cols).map((r) => Math.max(...r));
  let best = { cols: 1, size: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const colW = (w - ROOM_GAP * (cols - 1)) / cols;
    const ra = rowAsp(cols);
    const fitW = (h - (ROOM_GAP + ROOM_HEAD) * ra.length + ROOM_GAP) / ra.reduce((x, y) => x + y, 0);
    const size = Math.min(colW, fitW);
    if (size > best.size) best = { cols, size };
  }
  if (best.size >= MIN_ROOM_W || n === 1) {
    const rows = rowAsp(best.cols).map((a) => `minmax(0, ${Math.round(ROOM_HEAD + Math.max(best.size, 0) * a)}fr)`);
    return { cols: best.cols, rows: rows.join(' '), scroll: false };
  }
  const cols = Math.min(n, Math.max(1, Math.floor((w + ROOM_GAP) / (MIN_ROOM_W + ROOM_GAP))));
  const colW = (w - ROOM_GAP * (cols - 1)) / cols;
  return { cols, rows: rowAsp(cols).map((a) => `${Math.round(ROOM_HEAD + colW * a)}px`).join(' '), scroll: true };
}

/** Content-box size of an element, kept up to date. */
function useSize(ref: RefObject<HTMLElement | null>, on: boolean) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, on]);
  return size;
}

export function AgentsCard() {
  const { data, error, updatedAt } = usePoll(agentsApi.list, 5000);
  const [roster, setRoster] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  const demo = data?.source === 'demo';
  const agents = useMemo(() => (data ? orderAgents(data.agents.filter(isVisibleAgent), updatedAt?.getTime() ?? 0) : []), [data, updatedAt]);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  // Sessions sit at desks; subagents visit their parent's desk, or get a desk of their own when the
  // parent is unknown or already has MAX_VISITORS visitors. Every agent is drawn somewhere.
  const { rooms, desksByRoom, visitors } = useMemo(() => {
    const desksByRoom = new Map<string, Agent[]>();
    const visitors = new Map<string, Agent[]>();
    for (const a of agents) {
      const around = isSub(a) && a.parent && byId.has(a.parent) ? visitors.get(a.parent) ?? [] : null;
      if (around && a.parent && around.length < MAX_VISITORS) {
        visitors.set(a.parent, [...around, a]);
      } else {
        desksByRoom.set(a.room, [...(desksByRoom.get(a.room) ?? []), a]);
      }
    }
    const known = new Map((data?.rooms ?? []).map((r) => [r.id, r]));
    for (const id of desksByRoom.keys()) {
      if (!known.has(id)) known.set(id, { id, name: id, theme: ROOM_THEMES[hash(id) % ROOM_THEMES.length] });
    }
    // Rooms with working agents first; name order within a group keeps them from jumping around.
    const best = (id: string) => Math.min(RANK_MAX, ...(desksByRoom.get(id) ?? []).map(rank));
    const rooms = [...known.values()]
      .filter((r) => desksByRoom.has(r.id))
      .sort((x, y) => best(x.id) - best(y.id) || x.name.localeCompare(y.name));
    return { rooms, desksByRoom, visitors };
  }, [agents, byId, data]);

  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? id;
  const active = agents.filter((a) => a.status !== 'idle' && !a.ended);
  const empty = !!data && agents.length === 0;

  const showRooms = !!data && !empty && !roster;
  const size = useSize(wrap, showRooms);
  const fit = useMemo(() => {
    const aspects = rooms.map((r) => { const g = roomGeo(desksByRoom.get(r.id)?.length ?? 0); return g.vh / g.vw; });
    return fitRooms(aspects, size.w, size.h);
  }, [rooms, desksByRoom, size]);

  const onHover = (a: Agent | null, el?: Element) => {
    if (!a || !el || !wrap.current) return setTip(null);
    const box = wrap.current;
    const w = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const below = r.top - w.top < 190; // room for the tallest tooltip above
    const left = Math.min(Math.max(r.left + r.width / 2 - w.left, 120), w.width - 120) + box.scrollLeft;
    setTip({ agent: a, left, top: (below ? r.bottom - w.top + 6 : r.top - w.top - 6) + box.scrollTop, below });
  };

  const actions = (
    <button
      className="btn btn-accent"
      onClick={() => { setRoster((v) => !v); setTip(null); }}
      aria-pressed={roster}
      title={roster ? 'Show rooms' : 'Show agent roster'}
      disabled={empty}
    >
      {roster ? <LayoutGrid size={15} /> : <List size={15} />}
      {roster ? 'Rooms' : 'Roster'}
    </button>
  );

  const title = (
    <>
      Agent HQ
      {data && !demo && <span className="chip chip-ok" title="Live agent sessions via hooks">Live</span>}
    </>
  );
  const meta = demo || !data
    ? `HQ snapshot · ${ago(updatedAt)}`
    : `Last event · ${data.lastEventAt ? ago(new Date(data.lastEventAt)) : 'none yet'}`;

  const tipAgent = tip?.agent;
  const tipParent = tipAgent?.parent ? byId.get(tipAgent.parent) : undefined;

  return (
    <Card icon={<Building2 size={18} />} title={title} meta={meta} actions={actions} mock={demo} flush expandable>
      {!data ? (
        <Loading error={error} />
      ) : empty ? (
        <div className="ag-root">
          <div className="ag-empty">
            <div className="ag-room ag-theme-teal ag-empty-room">
              <RoomScene room={EMPTY_ROOM} desks={[]} visitors={new Map()} active={null} onHover={() => {}} />
            </div>
            <div className="ag-empty-text">
              <strong>No active agent sessions</strong>
              <span className="muted">
                Working agents and requests for your input appear here.
              </span>
              {!demo && !data.lastEventAt && (
                <span className="muted">
                  No Claude Code session has reported yet. If you use Claude Code on the Home HQ PC, install its hooks once
                  under <a href="#setup/maintenance">Setup → Maintenance</a> (admins).
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="ag-root">
          {roster ? (
            <ul className="ag-roster">
              {agents.map((a) => (
                <li
                  key={a.id}
                  className={`ag-row ag-row-${a.status} ${isSub(a) ? 'ag-row-sub' : ''} ${a.ended ? 'ag-row-ended' : ''} ${hasProgress(a) ? '' : 'ag-row-live'}`}
                >
                  <span className={`dot ${a.ended ? '' : a.need ? NEED_DOT[a.need] : STATUS_DOT[a.status]}`} title={statusText(a)} />
                  <span className="ag-row-name" title={a.name}>{isSub(a) && a.parent && byId.has(a.parent) ? `↳ ${a.name}` : a.name}</span>
                  <span className="ag-row-room muted" title={roomName(a.room)}>{roomName(a.room)}</span>
                  <span className="ag-row-task" title={`${a.feature} / ${a.task}`}>{a.task}</span>
                  {hasProgress(a) ? (
                    <Progress agent={a} />
                  ) : (
                    <span className="ag-row-act muted" title={a.activity}>
                      {!a.ended && (a.need ? a.need !== 'done' : a.status === 'blocked') && (
                        <span className={`chip ${statusChip(a)} ag-wait`}>{a.need ? NEED_LABEL[a.need] : 'Needs input'}</span>
                      )}
                      {a.ended ? 'Ended' : a.activity || STATUS_LABEL[a.status]}
                      <span className="ag-row-upd mono"> · {a.updated}</span>
                    </span>
                  )}
                  {!a.ended && a.need && a.needText && (
                    <span className={`ag-row-need ag-need-${a.need}`}>
                      <span className="ag-row-need-text" title={a.needText}>{a.needText}</span>
                      {a.need === 'pr' && typeof a.pr === 'number' && (
                        <button type="button" className="btn btn-ghost ag-pr-link" onClick={() => openReview(a.pr as number)}>
                          <GitPullRequest size={13} />Review PR #{a.pr}
                        </button>
                      )}
                      {a.needAt ? <span className="ag-row-upd mono muted">{needSince(a)}</span> : null}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div
              className={`ag-rooms ${fit.scroll ? 'ag-rooms-scroll' : ''}`}
              ref={wrap}
              onScroll={() => setTip(null)}
              style={{ gridTemplateColumns: `repeat(${fit.cols}, minmax(0, 1fr))`, gridTemplateRows: fit.rows }}
            >
              {rooms.map((room) => {
                const list = desksByRoom.get(room.id) ?? [];
                const people = list.reduce((n, a) => n + 1 + (visitors.get(a.id)?.length ?? 0), 0);
                const allEnded = list.every((a) => a.ended);
                return (
                  <div key={room.id} className={`ag-room ag-theme-${room.theme} ${allEnded ? 'ag-room-ended' : ''}`}>
                    <div className="ag-room-head">
                      <span className="ag-room-name" title={room.name}>{room.name}</span>
                      <span className="ag-count" title={`${people} agent${people === 1 ? '' : 's'}`}>{people}</span>
                    </div>
                    <RoomScene room={room} desks={list} visitors={visitors} active={tip?.agent.id ?? null} onHover={onHover} />
                  </div>
                );
              })}
              {tipAgent && tip && (
                <div
                  className={`ag-tip ${tip.below ? 'ag-tip-below' : ''}`}
                  style={{ left: tip.left, top: tip.top }}
                  role="tooltip"
                >
                  <div className="ag-tip-head">
                    <strong className="ag-tip-name">{tipAgent.name}</strong>
                    <span className={`chip ${statusChip(tipAgent)}`}>{statusText(tipAgent)}</span>
                  </div>
                  {isSub(tipAgent) && (
                    <div className="ag-tip-feat muted">Subagent of {tipParent?.name ?? 'a session'}</div>
                  )}
                  {!tipAgent.ended && tipAgent.need && tipAgent.needText && (
                    <div className={`ag-tip-need ag-need-${tipAgent.need}`}>
                      {tipAgent.needText}
                      {tipAgent.needAt ? <span className="ag-tip-since mono muted"> · {needSince(tipAgent)}</span> : null}
                      {tipAgent.need === 'pr' && <span className="ag-tip-hint muted">Click the bubble to review it</span>}
                    </div>
                  )}
                  {!isSub(tipAgent) && <div className="ag-tip-task">{tipAgent.task}</div>}
                  {tipAgent.activity && <div className="ag-tip-act">{tipAgent.activity}</div>}
                  <div className="ag-tip-feat mono muted">
                    {tipAgent.feature}{hasProgress(tipAgent) ? '' : ` · ${tipAgent.updated} ago`}
                  </div>
                  <div className="ag-tip-prog"><Progress agent={tipAgent} /></div>
                </div>
              )}
            </div>
          )}
          <div className="ag-ticker" aria-label="Current tasks">
            {active.length === 0 && <span className="muted">{demo ? 'All agents idle' : 'All sessions idle'}</span>}
            {active.map((a) => (
              <span key={a.id} className={`ag-tick ag-tick-${a.status}`} title={`${a.name}: ${doing(a)}`}>
                <span className="ag-tick-bullet">•</span>
                <span className="ag-tick-feat mono">{short(a.feature, 24)}</span>
                <span className="muted">/</span>
                {isSub(a) && <span className="muted">{a.name}:</span>}
                {short(doing(a), 80)}
              </span>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
