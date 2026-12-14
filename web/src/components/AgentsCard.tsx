import { useMemo, useRef, useState } from 'react';
import type { FocusEvent, MouseEvent } from 'react';
import { Building2, LayoutGrid, List } from 'lucide-react';
import { Card, Loading } from './Card';
import { ago, usePoll } from '../usePoll';
import type { Agent, AgentsData, Room } from '../types';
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

const STATUS_LABEL: Record<Agent['status'], string> = { working: 'Working', idle: 'Idle', blocked: 'Blocked' };
const STATUS_DOT: Record<Agent['status'], string> = { working: 'dot-ok', idle: '', blocked: 'dot-bad' };
const pct = (p: number) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
const hasProgress = (a: Agent): a is Agent & { progress: number } => typeof a.progress === 'number';
const isSub = (a: Agent) => a.kind === 'subagent';
/** What the agent is doing right now: live activity, else the task. */
const doing = (a: Agent) => a.activity || a.task;
const statusText = (a: Agent) => (a.ended ? 'Ended' : STATUS_LABEL[a.status]);
const ariaLabel = (a: Agent) =>
  `${isSub(a) ? 'Subagent ' : ''}${a.name}: ${statusText(a)}, ${doing(a)} (${a.feature}${hasProgress(a) ? `, ${pct(a.progress)}` : ''})`;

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

const VW = 96; // room viewBox width (1 unit = 1 "pixel")
const VH = 56;
const PER_ROW = 3;
const BLEED = 80; // wall/floor drawn past the viewBox so letterboxing never shows

/** Placement of each desk unit (20x16 local units) for `n` agents: one big row, or two smaller rows. */
function deskSlots(n: number): { x: number; y: number; s: number }[] {
  const rows = Math.max(1, Math.ceil(n / PER_ROW));
  const s = rows === 1 ? 1.25 : 1;
  const slot = rows === 1 ? 31 : 32;
  const ys = rows === 1 ? [24] : [20, 37];
  const out: { x: number; y: number; s: number }[] = [];
  for (let r = 0; r < Math.min(rows, 2); r++) {
    const count = Math.min(PER_ROW, n - r * PER_ROW);
    const start = (VW - (count - 1) * slot - 20 * s) / 2;
    for (let i = 0; i < count; i++) out.push({ x: start + i * slot, y: ys[r], s });
  }
  return out;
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
      {agent.status === 'idle' && (
        <g className="ag-zz" fill="#cbd5e1">
          <rect x={14} y={-2} width={2} height={0.6} />
          <rect x={15} y={-1.4} width={0.6} height={0.6} />
          <rect x={14} y={-0.8} width={2} height={0.6} />
        </g>
      )}
      {agent.status === 'blocked' && (
        <g className="ag-alert">
          <rect x={13} y={-6} width={5} height={6} fill="#fef2f2" />
          <rect x={12} y={-5} width={7} height={4} fill="#fef2f2" />
          <rect x={13} y={0} width={1} height={1} fill="#fef2f2" />
          <rect x={15} y={-5} width={1} height={2.5} fill="#dc2626" />
          <rect x={15} y={-2} width={1} height={1} fill="#dc2626" />
        </g>
      )}
      {/* invisible hit area */}
      <rect x={0} y={0} width={20} height={16} fill="transparent" />
    </g>
  );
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
  };
}

function RoomScene({ room, desks, visitors, active, onHover }: {
  room: Room; desks: Agent[]; visitors: Map<string, Agent[]>; active: string | null; onHover: Hover;
}) {
  const t = THEMES[room.theme] ?? THEMES.teal;
  const shown = desks.slice(0, PER_ROW * 2);
  const slots = deskSlots(shown.length);
  const oneRow = shown.length <= PER_ROW;
  const pid = `ag-floor-${hash(room.id)}`;
  return (
    <svg className="ag-svg" viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="xMidYMid meet" shapeRendering="crispEdges">
      <defs>
        <pattern id={pid} width={8} height={8} patternUnits="userSpaceOnUse">
          <rect width={8} height={8} fill={t.floorA} />
          <rect width={4} height={4} fill={t.floorB} />
          <rect x={4} y={4} width={4} height={4} fill={t.floorB} />
        </pattern>
      </defs>
      {/* wall */}
      <rect x={-BLEED} y={-BLEED} width={VW + 2 * BLEED} height={18 + BLEED} fill={t.wall} />
      <rect x={-BLEED} y={16} width={VW + 2 * BLEED} height={2} fill={t.trim} />
      <rect x={-BLEED} y={15} width={VW + 2 * BLEED} height={1} fill={t.accent} opacity={0.35} />
      {/* window */}
      <rect x={40} y={3} width={16} height={10} fill="#1e293b" />
      <rect x={41} y={4} width={14} height={8} fill="#0c2340" />
      <rect x={43} y={5} width={1} height={1} fill="#fde68a" />
      <rect x={51} y={7} width={1} height={1} fill="#e0f2fe" />
      <rect x={47} y={4} width={1} height={8} fill="#1e293b" />
      {/* poster + clock + shelf */}
      <rect x={8} y={4} width={9} height={8} fill={t.trim} />
      <rect x={9} y={5} width={7} height={6} fill={t.accent} opacity={0.55} />
      <rect x={11} y={7} width={3} height={2} fill="#f8fafc" opacity={0.7} />
      <rect x={76} y={4} width={5} height={5} fill="#e2e8f0" />
      <rect x={78} y={5} width={1} height={2} fill="#0f172a" />
      <rect x={78} y={6} width={2} height={1} fill="#0f172a" />
      <rect x={66} y={11} width={22} height={1} fill="#6b4f36" />
      <rect x={67} y={8} width={2} height={3} fill="#f472b6" />
      <rect x={70} y={9} width={2} height={2} fill="#60a5fa" />
      <rect x={73} y={7} width={2} height={4} fill="#facc15" />
      {/* floor + rug */}
      <rect x={-BLEED} y={18} width={VW + 2 * BLEED} height={VH - 18 + BLEED} fill={`url(#${pid})`} />
      <rect x={30} y={50} width={36} height={4} fill={t.accent} opacity={0.18} />
      <Plant x={1} y={45} />
      <Plant x={90} y={45} />
      {shown.map((a, i) => {
        const subs = visitors.get(a.id) ?? [];
        const extra = subs.length - MAX_VISITORS;
        return (
          <g key={a.id} transform={`translate(${slots[i].x} ${slots[i].y}) scale(${slots[i].s})`}>
            <g {...hoverProps(a, onHover)}>
              <Desk agent={a} active={active === a.id} />
            </g>
            {subs.slice(0, MAX_VISITORS).map((v, j) => (
              <g key={v.id} transform={`translate(${VISITOR_X[j]} 8.5) scale(${VISITOR_SCALE})`} {...hoverProps(v, onHover)}>
                <Visitor agent={v} active={active === v.id} />
              </g>
            ))}
            {subs.length > 0 && oneRow && (
              <text className="ag-sub-label" x={0} y={19}>
                {short(subs[0].name, 12)}{subs.length > 1 ? ` +${subs.length - 1}` : ''}
              </text>
            )}
            {extra > 0 && !oneRow && (
              <text className="ag-sub-label" x={0} y={8}>+{extra}</text>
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

export function AgentsCard() {
  const { data, error, updatedAt } = usePoll<AgentsData>('/api/agents', 5000);
  const [roster, setRoster] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  const demo = data?.source === 'demo';
  const agents = useMemo(() => data?.agents ?? [], [data]);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  // Sessions sit at desks; subagents visit their parent's desk (or get a desk if the parent is unknown).
  const { desksByRoom, visitors } = useMemo(() => {
    const desksByRoom = new Map<string, Agent[]>();
    const visitors = new Map<string, Agent[]>();
    for (const a of agents) {
      if (isSub(a) && a.parent && byId.has(a.parent)) {
        visitors.set(a.parent, [...(visitors.get(a.parent) ?? []), a]);
      } else {
        desksByRoom.set(a.room, [...(desksByRoom.get(a.room) ?? []), a]);
      }
    }
    // Live sessions first, ended ones last.
    for (const list of desksByRoom.values()) list.sort((x, y) => Number(!!x.ended) - Number(!!y.ended));
    return { desksByRoom, visitors };
  }, [agents, byId]);

  const rooms = data?.rooms ?? [];
  const roomIds = new Set(rooms.map((r) => r.id));
  const elsewhere = agents.filter((a) => !roomIds.has(a.room));
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? id;
  const active = agents.filter((a) => a.status !== 'idle' && !a.ended);
  const empty = !!data && agents.length === 0;

  const onHover = (a: Agent | null, el?: Element) => {
    if (!a || !el || !wrap.current) return setTip(null);
    const w = wrap.current.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const below = r.top - w.top < 120;
    const left = Math.min(Math.max(r.left + r.width / 2 - w.left, 120), w.width - 120);
    setTip({ agent: a, left, top: below ? r.bottom - w.top + 6 : r.top - w.top - 6, below });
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
      {data && !demo && <span className="chip chip-ok" title="Live Claude Code sessions via hooks">Live</span>}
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
              <strong>No Claude Code sessions yet</strong>
              <span className="muted">
                Run <code>scripts\install-claude-hooks.ps1</code> on this PC, then start Claude Code.
              </span>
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
                  <span className={`dot ${a.ended ? '' : STATUS_DOT[a.status]}`} title={statusText(a)} />
                  <span className="ag-row-name" title={a.name}>{isSub(a) ? `↳ ${a.name}` : a.name}</span>
                  <span className="ag-row-room muted" title={roomName(a.room)}>{roomName(a.room)}</span>
                  <span className="ag-row-task" title={`${a.feature} / ${a.task}`}>{a.task}</span>
                  {hasProgress(a) ? (
                    <Progress agent={a} />
                  ) : (
                    <span className="ag-row-act muted" title={a.activity}>
                      {a.ended ? 'Ended' : a.activity || STATUS_LABEL[a.status]}
                      <span className="ag-row-upd mono"> · {a.updated}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className={`ag-rooms ag-rooms-${Math.min(rooms.length, 4)}`} ref={wrap}>
              {rooms.slice(0, 4).map((room) => {
                const list = desksByRoom.get(room.id) ?? [];
                const people = list.reduce((n, a) => n + 1 + (visitors.get(a.id)?.length ?? 0), 0);
                return (
                  <div key={room.id} className={`ag-room ag-theme-${room.theme}`}>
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
                    <span className={`chip ${tipAgent.ended ? '' : tipAgent.status === 'working' ? 'chip-ok' : tipAgent.status === 'blocked' ? 'chip-bad' : ''}`}>
                      {statusText(tipAgent)}
                    </span>
                  </div>
                  {isSub(tipAgent) && (
                    <div className="ag-tip-feat muted">Subagent of {tipParent?.name ?? 'a session'}</div>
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
            {!roster && elsewhere.length > 0 && (
              <button className="ag-tick ag-tick-more" onClick={() => setRoster(true)} title="Show all in the roster">
                +{elsewhere.length} in other projects
              </button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
