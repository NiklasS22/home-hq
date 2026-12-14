import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FocusEvent, KeyboardEvent, MouseEvent } from 'react';
import { AlertTriangle, ExternalLink, GitBranch } from 'lucide-react';
import { Card, Loading } from './Card';
import { ago, usePoll } from '../usePoll';
import type { Branch, Commit, GitData } from '../types';
import './GitTracker.css';

// Commit graph geometry (px, in SVG user units).
const STEP_X = 46;
const LANE_H = 30;
const PAD_LEFT = 56;
const PAD_TOP = 34;   // room for tag flags and the HEAD marker above lane 0
const PAD_BOTTOM = 22;
const PAD_RIGHT = 84; // room for the "→ open" end caps
const DOT_R = 5;

const short = (name: string) => name.replace(/^feature\//, '');

type Tip = { commit: Commit; left: number; top: number };

type Layout = {
  width: number;
  height: number;
  pos: Map<string, { x: number; y: number }>;
  segments: { branch: Branch; x1: number; x2: number; y: number; open: boolean; labelX: number }[];
  links: { id: string; d: string; color: string; branches: string[] }[];
};

function buildLayout(data: GitData): Layout {
  const branchBy = new Map(data.branches.map((b) => [b.name, b]));
  const laneOf = (c: Commit) => branchBy.get(c.branch)?.lane ?? 0;
  const maxLane = Math.max(0, ...data.branches.map((b) => b.lane));
  const pos = new Map<string, { x: number; y: number }>();
  data.commits.forEach((c, i) => pos.set(c.id, { x: PAD_LEFT + i * STEP_X, y: PAD_TOP + laneOf(c) * LANE_H }));

  // A branch tip is "merged" when a commit on another branch lists it as a parent.
  const mergedTips = new Set<string>();
  const byId = new Map(data.commits.map((c) => [c.id, c]));
  for (const c of data.commits) {
    for (const p of c.parents) {
      const parent = byId.get(p);
      if (parent && parent.branch !== c.branch) mergedTips.add(p);
    }
  }

  const segments: Layout['segments'] = [];
  for (const b of data.branches) {
    const own = data.commits.filter((c) => c.branch === b.name);
    if (!own.length) continue;
    const first = pos.get(own[0].id)!;
    const last = pos.get(own[own.length - 1].id)!;
    const tipId = own[own.length - 1].id;
    const open = b.name !== data.head.branch && b.lane !== 0 && !b.merged && !mergedTips.has(tipId);
    segments.push({ branch: b, x1: first.x, x2: last.x, y: first.y, open, labelX: first.x });
  }

  const links: Layout['links'] = [];
  for (const c of data.commits) {
    const to = pos.get(c.id)!;
    for (const p of c.parents) {
      const from = pos.get(p);
      const parent = byId.get(p);
      if (!from || !parent || from.y === to.y) continue; // same-lane links are covered by the lane line
      const mx = (from.x + to.x) / 2;
      // Color the connector by the side-branch: the child on branch-off, the merged branch on merge.
      const side = laneOf(parent) > laneOf(c) ? parent.branch : c.branch;
      const color = branchBy.get(side)?.color ?? '#888';
      links.push({
        id: `${p}-${c.id}`,
        d: `M${from.x},${from.y} C${mx},${from.y} ${mx},${to.y} ${to.x},${to.y}`,
        color,
        branches: [parent.branch, c.branch],
      });
    }
  }

  return {
    width: PAD_LEFT + Math.max(0, data.commits.length - 1) * STEP_X + PAD_RIGHT,
    height: PAD_TOP + maxLane * LANE_H + PAD_BOTTOM,
    pos,
    segments,
    links,
  };
}

export function GitTracker() {
  const { data, error } = usePoll<GitData>('/api/git', 15000);
  const [selected, setSelected] = useState<string | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);

  const layout = useMemo(() => (data ? buildLayout(data) : null), [data]);
  const branchBy = useMemo(() => new Map((data?.branches ?? []).map((b) => [b.name, b])), [data]);

  // Start scrolled to the latest commits (only once, so polling does not yank the view).
  useLayoutEffect(() => {
    if (!layout || scrolled.current || !scrollRef.current) return;
    scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
    scrolled.current = true;
  }, [layout]);

  if (!data || !layout) {
    return (
      <Card icon={<GitBranch size={18} />} title="Git flow" expandable>
        <Loading error={error} />
      </Card>
    );
  }

  const headCommit = data.commits.find((c) => c.id === data.head.commit);
  const colorOf = (name: string) => branchBy.get(name)?.color ?? 'var(--muted)';
  const dim = (names: string[]) => selected !== null && !names.includes(selected);
  const recent = [...data.commits].sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, 5);

  const showTip = (c: Commit) => (e: MouseEvent<SVGGElement> | FocusEvent<SVGGElement>) => {
    const root = rootRef.current?.getBoundingClientRect();
    const dot = e.currentTarget.getBoundingClientRect();
    if (!root) return;
    const half = 115;
    const center = dot.left + dot.width / 2 - root.left;
    const left = Math.min(Math.max(center, half + 6), root.width - half - 6);
    setTip({ commit: c, left, top: dot.top - root.top - 8 });
  };
  const hideTip = () => setTip(null);
  const openCommit = (c: Commit) => {
    if (c.url) window.open(c.url, '_blank', 'noopener,noreferrer');
  };
  const prLabel = (b: Branch) => (b.pr !== undefined ? `PR #${b.pr}` : 'branch');

  if (data.warning && data.commits.length === 0) {
    return (
      <Card icon={<GitBranch size={18} />} title="Git flow" mock={data.source === 'demo'} expandable>
        <div className="gt-empty">
          <AlertTriangle size={26} className="gt-warn-icon" />
          <p>{data.warning}</p>
        </div>
      </Card>
    );
  }

  return (
    <Card
      icon={<GitBranch size={18} />}
      title="Git flow"
      expandable
      meta={data.repo ? (
        <span className="mono gt-meta">
          {data.url ? <a href={data.url} target="_blank" rel="noreferrer noopener">{data.repo}</a> : data.repo}
          {data.head.commit && <> · HEAD {data.head.branch}@{data.head.commit}</>}
        </span>
      ) : undefined}
      mock={data.source === 'demo'}
      flush
    >
      <div className="gt-root" ref={rootRef}>
        {data.warning && <div className="gt-banner">{data.warning}</div>}
        {/* Feature pipeline */}
        <div className="gt-pipe" role="list" aria-label="Feature pipeline">
          {data.stages.map((stage) => {
            const items = data.branches.filter((b) => b.stage === stage);
            return (
              <div className="gt-stage" role="listitem" key={stage}>
                <div className="gt-stage-head">
                  <span>{stage}</span>
                  <span className="gt-count">{items.length}</span>
                </div>
                <div className="gt-stage-items">
                  {items.map((b) => (
                    <div key={b.name} className="gt-pill-row">
                      <button
                        type="button"
                        className={`gt-pill ${selected === b.name ? 'is-on' : ''} ${dim([b.name]) ? 'is-dim' : ''}`}
                        style={{ '--c': b.color } as CSSProperties}
                        aria-pressed={selected === b.name}
                        title={`${b.feature ?? b.name} (${b.name}${b.pr !== undefined ? `, PR #${b.pr}` : ''}). Click to highlight in the graph.`}
                        onClick={() => setSelected((s) => (s === b.name ? null : b.name))}
                      >
                        <span className="gt-pill-dot" />
                        <span className="gt-pill-txt">{b.feature ?? short(b.name)}</span>
                      </button>
                      {b.url && (
                        <a
                          className="gt-pill-link"
                          href={b.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          title={`Open ${prLabel(b)} on GitHub`}
                          aria-label={`Open ${prLabel(b)} for ${b.feature ?? b.name} on GitHub`}
                        >
                          {b.pr !== undefined ? `#${b.pr}` : <ExternalLink size={11} />}
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Commit graph */}
        {data.commits.length === 0 ? (
          <div className="gt-graph gt-graph-empty muted">No commits yet.</div>
        ) : (
          <div className="gt-graph" ref={scrollRef} onScroll={hideTip}>
            <svg
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label={`Commit graph of ${data.repo}: ${data.commits.length} commits on ${layout.segments.length} branches`}
            >
              {/* faint lane guides */}
              {Array.from({ length: Math.round((layout.height - PAD_TOP - PAD_BOTTOM) / LANE_H) + 1 }, (_, i) => (
                <line key={i} className="gt-guide" x1={0} x2={layout.width} y1={PAD_TOP + i * LANE_H} y2={PAD_TOP + i * LANE_H} />
              ))}

              {layout.links.map((l) => (
                <path key={l.id} d={l.d} className={`gt-link ${dim(l.branches) ? 'is-dim' : ''}`} stroke={l.color} />
              ))}

              {layout.segments.map((s) => (
                <g key={s.branch.name} className={dim([s.branch.name]) ? 'is-dim' : ''}>
                  <line className="gt-lane" x1={s.x1} x2={s.x2} y1={s.y} y2={s.y} stroke={s.branch.color} />
                  {s.open && (
                    <>
                      <line className="gt-open" x1={s.x2} x2={s.x2 + 34} y1={s.y} y2={s.y} stroke={s.branch.color} />
                      <text className="gt-open-txt" x={s.x2 + 38} y={s.y + 3.5} fill={s.branch.color}>→ open</text>
                    </>
                  )}
                  <text className="gt-label" x={s.labelX + 7} y={s.y + 16} fill={s.branch.color}>{short(s.branch.name)}</text>
                </g>
              ))}

              {data.commits.map((c) => {
                const p = layout.pos.get(c.id)!;
                const color = colorOf(c.branch);
                const isMerge = c.parents.length > 1;
                const isHead = c.id === data.head.commit;
                return (
                  <g
                    key={c.id}
                    className={`gt-commit ${dim([c.branch]) ? 'is-dim' : ''} ${c.url ? 'has-link' : ''}`}
                    tabIndex={0}
                    role={c.url ? 'link' : undefined}
                    onClick={() => openCommit(c)}
                    onKeyDown={(e: KeyboardEvent<SVGGElement>) => {
                      if (e.key === 'Enter') openCommit(c);
                    }}
                    aria-label={`${c.id}: ${c.msg} by ${c.author} on ${c.branch}, ${ago(c.at)}${isHead ? ' (HEAD)' : ''}`}
                    onMouseEnter={showTip(c)}
                    onFocus={showTip(c)}
                    onMouseLeave={hideTip}
                    onBlur={hideTip}
                  >
                    {c.tag && (
                      <g className="gt-tag" transform={`translate(${p.x}, ${p.y - DOT_R - 3})`}>
                        <line x1={0} x2={0} y1={0} y2={-16} />
                        <rect x={0} y={-24} width={c.tag.length * 6 + 8} height={13} rx={2} />
                        <text x={4} y={-14.5}>{c.tag}</text>
                      </g>
                    )}
                    {isHead && (
                      <>
                        <circle className="gt-head-pulse" cx={p.x} cy={p.y} r={DOT_R + 4} stroke={color} />
                        <g className="gt-head-flag" transform={`translate(${p.x}, ${p.y - DOT_R - 6})`}>
                          <rect x={-46} y={-20} width={92} height={15} rx={7.5} />
                          <text x={0} y={-9.5} textAnchor="middle">HEAD · you are here</text>
                          <path d="M-4,-5 L0,0 L4,-5 Z" />
                        </g>
                      </>
                    )}
                    <circle className="gt-hit" cx={p.x} cy={p.y} r={DOT_R + 6} />
                    {isMerge ? (
                      <circle className="gt-dot gt-merge" cx={p.x} cy={p.y} r={DOT_R} stroke={color} />
                    ) : (
                      <circle className="gt-dot" cx={p.x} cy={p.y} r={isHead ? DOT_R + 1 : DOT_R} fill={color} />
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        )}

        {/* Recent activity */}
        <div className="gt-activity">
          <div className="gt-section-title">
            Recent activity
            {selected && (
              <button type="button" className="gt-clear" onClick={() => setSelected(null)}>
                Clear highlight
              </button>
            )}
          </div>
          {recent.length === 0 && <div className="gt-none muted">No activity yet.</div>}
          <ul className="gt-list">
            {recent.map((c) => (
              <li key={c.id} className={`gt-row ${dim([c.branch]) ? 'is-dim' : ''}`}>
                <span className="gt-row-dot" style={{ background: colorOf(c.branch) }} title={c.branch} />
                <span className="gt-row-msg" title={`${c.msg} (${c.branch})`}>
                  {c.url ? <a href={c.url} target="_blank" rel="noreferrer noopener">{c.msg}</a> : c.msg}
                  {c.id === headCommit?.id && <span className="gt-row-head">HEAD</span>}
                </span>
                <span className="gt-row-author">{c.author}</span>
                <span className="gt-row-ago">{ago(c.at)}</span>
              </li>
            ))}
          </ul>
        </div>

        {tip && (
          <div className="gt-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
            <div className="gt-tip-msg">{tip.commit.msg}</div>
            <div className="gt-tip-row">
              <span className="gt-row-dot" style={{ background: colorOf(tip.commit.branch) }} />
              <span className="mono">{tip.commit.branch}</span>
            </div>
            <div className="gt-tip-row muted">
              {tip.commit.author} · {ago(tip.commit.at)} · <span className="mono">{tip.commit.id}</span>
              {tip.commit.tag && <> · {tip.commit.tag}</>}
            </div>
            {tip.commit.url && <div className="gt-tip-row gt-tip-hint">Click to open on GitHub</div>}
          </div>
        )}
      </div>
    </Card>
  );
}
