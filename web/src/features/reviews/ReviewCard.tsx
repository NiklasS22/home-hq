import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, ClipboardCheck, Copy, ExternalLink, GitBranch, GitMerge,
  GitPullRequest, GitPullRequestClosed, GitPullRequestArrow, MessageSquareDiff, Pause, Play, RotateCcw, ShieldAlert, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Card, Loading } from '../../ui/Card';
import { ago, usePoll } from '../../lib/usePoll';
import { onOpenReview, takePendingReview } from '../agents/agentNeed';
import { reviewsApi } from './api';
import { NotConfigured } from '../setup/NotConfigured';
import { useNotConfigured } from '../setup/useSource';
import type { MergeState, Proposal } from './types';
import './ReviewCard.css';
import { isDraft, reviewLists, type Filter } from './reviewFilters';

/**
 * pending: waiting for a decision. open: everything not merged or closed yet, so pull requests with
 * changes requested stay visible while the agent works on them. all: including merged and rejected.
 */
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'pending', label: 'Pending' },
  { id: 'open', label: 'Open' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'all', label: 'All' },
];
const FILTER_KEY = 'hq.review.filter';
type Decision = Proposal['status'];
/** The server also sends the PR's base branch for GitHub data. */
type LiveProposal = Proposal & { base?: string };

const NO_RIGHTS = 'Only admins can decide';

const POLL_MS = 15_000;
/** Poll again soon while the server refreshes in the background. */
const UPDATING_MS = 2_500;
const AUTO_MS = 8_000;

const MERGE_STATE: Record<MergeState, { label: string; chip: string; title: string } | null> = {
  clean: null,
  draft: null,
  behind: { label: 'Behind main', chip: 'chip-warn', title: 'The base branch has newer commits; no conflicts' },
  dirty: { label: 'Conflicts', chip: 'chip-bad', title: 'Conflicts with the base branch: GitHub cannot merge this' },
  blocked: { label: 'Blocked', chip: 'chip-warn', title: 'Branch protection blocks merging (required checks or reviews)' },
  unstable: { label: 'Checks failing', chip: 'chip-warn', title: 'Mergeable, but some checks did not pass' },
  unknown: { label: 'Checking…', chip: '', title: 'GitHub is still computing whether this can be merged' },
};
type Action = 'update_branch' | 'request_rebase';

const STATUS: Record<Decision, { label: string; chip: string }> = {
  pending: { label: 'Pending', chip: 'chip-warn' },
  approved: { label: 'Approved', chip: 'chip-ok' },
  changes_requested: { label: 'Changes requested', chip: 'chip-info' },
  rejected: { label: 'Rejected', chip: 'chip-bad' },
};
const STATUS_ICON: Record<Decision, LucideIcon> = {
  pending: GitPullRequest,
  approved: GitMerge,
  changes_requested: MessageSquareDiff,
  rejected: GitPullRequestClosed,
};
const RECENT_MAX = 20;
/** Last activity: the decision if there is one, otherwise when the pull request was opened. */
const lastActivity = (p: Proposal) => Math.max(Date.parse(p.created) || 0, p.decision ? Date.parse(p.decision.at) || 0 : 0);

export function ReviewCard() {
  const { data, setData, error, reload } = usePoll(reviewsApi.list, POLL_MS);
  const updating = Boolean(data?.updating);
  useEffect(() => {
    if (!updating) return;
    const t = window.setTimeout(reload, UPDATING_MS);
    return () => window.clearTimeout(t);
  }, [updating, data, reload]);
  const [filter, setFilterState] = useState<Filter>(() => {
    try {
      const f = localStorage.getItem(FILTER_KEY);
      return f === 'open' || f === 'all' ? f : 'pending';
    } catch { return 'pending'; }
  });
  const setFilter = (f: Filter) => {
    setFilterState(f);
    try { localStorage.setItem(FILTER_KEY, f === 'drafts' ? 'pending' : f); } catch { /* storage blocked */ }
  };
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const n = takePendingReview();
    return n == null ? null : String(n);
  });
  const [auto, setAuto] = useState(false);
  // Agent HQ links point to ready proposals, even when viewing Drafts.
  useEffect(() => onOpenReview(() => {
    const n = takePendingReview();
    if (n != null) { setFilterState('pending'); setSelectedId(String(n)); setAuto(false); }
  }), []);
  const [busy, setBusy] = useState(false);
  // Proposals decided in this session, kept in the "Pending" view so their result and Undo stay visible.
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [composing, setComposing] = useState(false);

  const proposals = useMemo(() => data?.proposals ?? [], [data]);
  const live = data?.source === 'github';
  const githubMissing = useNotConfigured('github', live && !data?.repo && /not connected/i.test(data?.warning ?? '')) && data?.source !== 'demo';
  const canDecide = data?.canDecide !== false;
  const { counts, list, recent } = useMemo(() => {
    const groups = reviewLists(proposals, filter, touched);
    return { ...groups, recent: groups.recent.sort((a, b) => lastActivity(b) - lastActivity(a)).slice(0, RECENT_MAX) };
  }, [proposals, filter, touched]);
  const { pending: pendingCount, open: openCount } = counts;
  const pickRecent = (id: string) => {
    setFilter('all');
    setSelectedId(id);
  };

  const found = list.findIndex((p) => p.id === selectedId);
  const index = found >= 0 ? found : 0;
  const current = list[index] ?? null;

  const go = useCallback(
    (delta: number) => {
      if (list.length === 0) return;
      const next = (index + delta + list.length) % list.length;
      setSelectedId(list[next].id);
    },
    [index, list],
  );

  // Auto-advance; paused while writing a comment or sending a decision.
  useEffect(() => {
    if (!auto || composing || busy || list.length < 2) return;
    const t = setInterval(() => go(1), AUTO_MS);
    return () => clearInterval(t);
  }, [auto, composing, busy, list.length, go]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  };

  const pin = (p: Proposal) => (p.headSha ? { sha: p.headSha } : {});
  const submit = async (p: Proposal, request: () => Promise<Proposal>) => {
    if (isDraft(p)) return;
    setBusy(true);
    try {
      const updated = await request();
      setData((d) => d && { ...d, proposals: d.proposals.map((x) => (x.id === updated.id ? updated : x)) });
      setTouched((s) => new Set(s).add(updated.id));
      setSelectedId(updated.id);
    } finally {
      setBusy(false);
    }
  };
  const decide = (p: Proposal, decision: Decision, comment?: string) =>
    submit(p, () => reviewsApi.decide(p.id, { decision, ...(comment ? { comment } : {}), ...pin(p) }));
  const act = (p: Proposal, action: Action) => submit(p, () => reviewsApi.act(p.id, { action, ...pin(p) }));

  const header = {
    icon: <ClipboardCheck size={20} />,
    title: 'Feature review',
    meta: data ? (
      <>
        {`${live && data.repo ? `${data.repo} · ` : ''}${pendingCount} pending${openCount > pendingCount ? ` · ${openCount - pendingCount} need changes` : ''}`}
        {updating && (
          <span className="rv-updating" title="Showing the last result while it refreshes from GitHub">
            {' · '}<span className="rv-spin" aria-hidden /> updating…
          </span>
        )}
      </>
    ) : undefined,
    mock: data?.source === 'demo',
    actions: (
      <div className="rv-filter" role="group" aria-label="Filter proposals">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`rv-filter-btn ${filter === f.id ? 'is-on' : ''}`}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            title={f.id === 'open' ? 'Pending and changes requested' : f.id === 'all' ? 'Review history excluding active drafts' : undefined}
          >
            {f.label}
            {data && <span className="rv-filter-count">{counts[f.id]}</span>}
          </button>
        ))}
      </div>
    ),
  };

  if (!data) {
    return <Card {...header} flush expandable><Loading error={error} /></Card>;
  }

  return (
    <Card {...header} flush expandable>
      <div className="rv" tabIndex={0} onKeyDown={onKeyDown} aria-label="Feature review carousel, use left and right arrow keys">
        {error && <div className="rv-banner">Refresh failed: {error}</div>}
        {data.warning && proposals.length > 0 && <div className="rv-banner">{data.warning}</div>}
        {githubMissing && proposals.length === 0 ? (
          <NotConfigured source="github" feature="Feature review" />
        ) : current ? (
          <div className="rv-stage">
            <button
              type="button"
              className="rv-nav"
              onClick={() => go(-1)}
              disabled={list.length < 2}
              title="Previous proposal"
              aria-label="Previous proposal"
            >
              <ChevronLeft size={18} />
            </button>
            <Slide
              key={current.id}
              p={current}
              position={`${index + 1} / ${list.length}`}
              busy={busy}
              live={live}
              canDecide={canDecide}
              onDecide={decide}
              onAction={act}
              onComposing={setComposing}
            />
            <button
              type="button"
              className="rv-nav"
              onClick={() => go(1)}
              disabled={list.length < 2}
              title="Next proposal"
              aria-label="Next proposal"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        ) : data.warning && proposals.length === 0 ? (
          <div className="rv-empty">
            <AlertTriangle size={28} className="rv-warn-icon" />
            <p className="rv-hint">{data.warning}</p>
          </div>
        ) : (
          <div className="rv-empty">
            <ClipboardCheck size={28} />
            <p>
              {filter === 'drafts' ? 'No draft pull requests.' : filter === 'open'
                ? 'No open pull requests.'
                : live ? 'No pull requests waiting for review.' : 'Nothing to review. Agents are still working.'}
            </p>
            {recent.length > 0 && <RecentStrip items={recent} onPick={pickRecent} />}
            {filter === 'pending' && openCount > 0 ? (
              <button type="button" className="btn btn-ghost" onClick={() => setFilter('open')}>
                Show {openCount} open (changes requested)
              </button>
            ) : filter !== 'all' && counts.all > 0 && (
              <button type="button" className="btn btn-ghost" onClick={() => setFilter('all')}>Show all proposals</button>
            )}
          </div>
        )}

        <div className="rv-strip">
          <div className="rv-thumbs" role="tablist" aria-label="Proposals">
            {list.map((p, i) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={i === index}
                className={`rv-thumb rv-st-${p.status} ${i === index ? 'is-active' : ''}`}
                onClick={() => setSelectedId(p.id)}
                title={`${p.title} (${STATUS[p.status].label})`}
              >
                <span className="rv-thumb-bar" />
                <span className="rv-thumb-title">{p.title}</span>
                <span className="rv-thumb-sub">{p.number !== undefined ? `#${p.number} · ` : ''}{p.agent}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`btn rv-auto ${auto ? 'btn-accent' : ''}`}
            aria-pressed={auto}
            onClick={() => setAuto((a) => !a)}
            disabled={list.length < 2}
            title={auto ? 'Stop auto-advance' : 'Auto-advance every 8 seconds'}
          >
            {auto ? <Pause size={14} /> : <Play size={14} />} Auto
          </button>
        </div>
      </div>
    </Card>
  );
}

/** Compact, horizontally scrolling row of recent pull requests for the empty state. */
function RecentStrip({ items, onPick }: { items: Proposal[]; onPick: (id: string) => void }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = rowRef.current;
    if (!el) return;
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    measure();
    // React registers wheel listeners as passive, so preventDefault needs a native listener.
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener('wheel', onWheel);
      ro.disconnect();
    };
  }, [measure, items.length]);

  const page = (dir: number) => {
    const el = rowRef.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tiles = Array.from(rowRef.current?.querySelectorAll<HTMLButtonElement>('.rv-recent-tile') ?? []);
    const at = tiles.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === 'ArrowRight') next = Math.min(at + 1, tiles.length - 1);
    else if (e.key === 'ArrowLeft') next = Math.max(at - 1, 0);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tiles.length - 1;
    else return;
    // Keeps the carousel's own arrow-key handler on `.rv` from running.
    e.preventDefault();
    e.stopPropagation();
    tiles[next]?.focus();
    tiles[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  };

  return (
    <div className="rv-recent" aria-label="Recent pull requests" role="group">
      <span className="rv-recent-label">Recent</span>
      <div className="rv-recent-row">
        <button
          type="button"
          className="rv-recent-nav"
          style={{ visibility: edges.start ? 'visible' : 'hidden' }}
          onClick={() => page(-1)}
          tabIndex={-1}
          aria-label="Scroll left"
        >
          <ChevronLeft size={14} />
        </button>
        <div
          ref={rowRef}
          className={`rv-recent-tiles ${edges.start ? 'fade-start' : ''} ${edges.end ? 'fade-end' : ''}`}
          onScroll={measure}
          onKeyDown={onKeyDown}
        >
          {items.map((p) => {
            const Icon = STATUS_ICON[p.status];
            return (
              <button
                key={p.id}
                type="button"
                className={`rv-recent-tile rv-st-${p.status}`}
                onClick={() => onPick(p.id)}
                title={`${p.number !== undefined ? `#${p.number} ` : ''}${p.title} (${STATUS[p.status].label})`}
              >
                <Icon size={16} className="rv-recent-icon" aria-hidden />
                <span className="rv-recent-num mono">{p.number !== undefined ? `#${p.number}` : p.agent}</span>
                <span className="rv-recent-title">{p.title}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="rv-recent-nav"
          style={{ visibility: edges.end ? 'visible' : 'hidden' }}
          onClick={() => page(1)}
          tabIndex={-1}
          aria-label="Scroll right"
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

function Slide(props: {
  p: LiveProposal;
  position: string;
  busy: boolean;
  live: boolean;
  canDecide: boolean;
  onDecide: (p: Proposal, decision: Decision, comment?: string) => Promise<void>;
  onAction: (p: Proposal, action: Action) => Promise<void>;
  onComposing: (on: boolean) => void;
}) {
  const { p, position, busy, live, canDecide, onDecide, onAction, onComposing } = props;
  const [compose, setCompose] = useState<null | 'changes_requested' | 'rejected'>(null);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  useEffect(() => {
    onComposing(compose !== null || confirmMerge);
    return () => onComposing(false);
  }, [compose, confirmMerge, onComposing]);

  const [notice, setNotice] = useState<string | null>(null);
  const runAction = async (action: Action) => {
    setErr(null);
    setNotice(null);
    try {
      await onAction(p, action);
      if (action === 'update_branch') setNotice('Branch update started. The new commit shows up in a few seconds.');
    } catch (e) {
      setErr((e as Error).message || 'Could not run the action');
    }
  };

  const run = async (decision: Decision, text?: string) => {
    setErr(null);
    try {
      await onDecide(p, decision, text?.trim() || undefined);
      setCompose(null);
      setConfirmMerge(false);
      setComment('');
    } catch (e) {
      setErr((e as Error).message || 'Could not save decision');
    }
  };

  const copyBranch = async () => {
    try {
      await navigator.clipboard.writeText(p.branch);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setErr('Clipboard not available');
    }
  };

  const st = STATUS[p.status];
  const locked = busy || !canDecide;
  const lockTitle = canDecide ? undefined : NO_RIGHTS;
  // A merged pull request cannot be undone; a closed one can be reopened.
  const canUndo = !(live && p.status === 'approved');
  const undoLabel = live && p.status === 'rejected' ? 'Reopen' : 'Undo';
  const approve = () => (live ? setConfirmMerge(true) : run('approved'));
  const ms = live && p.mergeState ? MERGE_STATE[p.mergeState] : null;
  const conflicts = p.mergeState === 'dirty' || p.mergeable === false;
  const approveTitle = lockTitle ?? (conflicts ? 'Has conflicts with the base branch: resolve them before approving' : undefined);
  const showUpdate = live && canDecide && p.mergeState === 'behind' && !p.external;
  const showResolve = live && canDecide && conflicts;

  return (
    <article className="rv-slide" aria-roledescription="slide" aria-label={`${p.title}, ${position}`}>
      <div className="rv-title-row">
        {p.number !== undefined && <span className="rv-num mono">#{p.number}</span>}
        <h3 className="rv-title" title={p.title}>{p.title}</h3>
        {isDraft(p) ? <span className="chip" title="Still being built">Draft</span>
          : <span className={`chip ${st.chip}`}>{st.label}</span>}
        {ms && (
          <span className={`chip ${ms.chip}`} title={ms.title}>
            {p.mergeState === 'dirty' && <AlertTriangle size={11} />}
            {p.mergeState === 'unknown' && <span className="rv-spin" />}
            {ms.label}
          </span>
        )}
        {p.revised && (
          <span className="chip chip-info" title="New commits were pushed after changes were requested">
            <RotateCcw size={11} /> Updated
          </span>
        )}
        <span className="rv-pos muted">{position}</span>
      </div>

      <div className="rv-meta">
        <span className="rv-agent">{p.agent}</span>
        {p.external && (
          <span className="chip chip-warn" title="Opened from a fork by someone outside this repository. Read the whole diff before approving.">
            <ShieldAlert size={11} /> External fork
          </span>
        )}
        <span className="rv-branch mono">
          <GitBranch size={12} />
          {p.branch}
          <button
            type="button"
            className="rv-copy"
            onClick={copyBranch}
            title={copied ? 'Copied' : 'Copy branch name'}
            aria-label="Copy branch name"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        </span>
        <span className="muted" title={new Date(p.created).toLocaleString()}>{ago(p.created)}</span>
        {p.url && (
          <a className="rv-gh" href={p.url} target="_blank" rel="noreferrer noopener">
            <ExternalLink size={12} /> Open on GitHub
          </a>
        )}
      </div>

      <div className="rv-stats mono">
        <span className="rv-add">+{p.diff.additions}</span>
        <span className="rv-del">-{p.diff.deletions}</span>
        <span className="muted">{p.diff.files} files</span>
        <span className="rv-checks">
          {p.checks.map((c) => (
            <span
              key={c.name}
              className={`chip ${c.ok === true ? 'chip-ok' : c.ok === false ? 'chip-bad' : ''}`}
              title={c.ok === null ? `${c.name}: running` : `${c.name}: ${c.ok ? 'passed' : 'failed'}`}
            >
              {c.ok === true ? <Check size={11} /> : c.ok === false ? <X size={11} /> : <span className="rv-spin" />}
              {c.name}{c.ok === null && ' running'}
            </span>
          ))}
        </span>
      </div>

      {p.summary && <p className="rv-summary">{p.summary}</p>}

      {p.highlights.length > 0 && (
        <ul className="rv-highlights">
          {p.highlights.map((h) => <li key={h}>{h}</li>)}
        </ul>
      )}

      {p.preview && (
        <pre className="rv-code" aria-label="Code preview">
          {p.preview.split('\n').map((line, i) => (
            <span
              key={i}
              className={line.startsWith('+') ? 'rv-ln-add' : line.startsWith('-') ? 'rv-ln-del' : undefined}
            >
              {line}{'\n'}
            </span>
          ))}
        </pre>
      )}

      {!isDraft(p) && p.status !== 'pending' && (
        <div className={`rv-decision rv-st-${p.status}`}>
          <div>
            <b>{st.label}</b>
            {p.decision && (
              <span className="muted">
                {' '}by {p.decision.by} · <span title={new Date(p.decision.at).toLocaleString()}>{ago(p.decision.at)}</span>
              </span>
            )}
            {p.decision?.comment && <p className="rv-decision-comment">"{p.decision.comment}"</p>}
          </div>
          {canUndo && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={locked}
              onClick={() => run('pending')}
              title={lockTitle ?? (undoLabel === 'Reopen' ? 'Reopen the pull request' : 'Move back to pending')}
            >
              <RotateCcw size={14} /> {undoLabel}
            </button>
          )}
        </div>
      )}

      {isDraft(p) && <p className="muted">Review actions become available when the author marks this pull request ready.</p>}
      {!isDraft(p) && (p.status === 'pending' || p.status === 'changes_requested') && (
        compose ? (
          <div className="rv-compose">
            <label className="rv-compose-label" htmlFor={`rv-c-${p.id}`}>
              {compose === 'rejected' ? 'Reject' : 'Request changes'}: comment (optional)
            </label>
            <textarea
              id={`rv-c-${p.id}`}
              className="rv-textarea"
              rows={2}
              value={comment}
              autoFocus
              placeholder={compose === 'rejected' ? 'Why is this rejected?' : 'What should change?'}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setCompose(null);
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run(compose, comment);
              }}
            />
            <div className="rv-actions">
              <button
                type="button"
                className={`btn ${compose === 'rejected' ? 'btn-danger' : 'btn-solid'}`}
                disabled={locked}
                onClick={() => run(compose, comment)}
              >
                {compose === 'rejected' ? 'Confirm reject' : 'Send request'}
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setCompose(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          confirmMerge ? (
            <div className="rv-confirm" role="group" aria-label="Confirm merge">
              <span>
                <GitMerge size={14} /> Squash-merge <b>#{p.number}</b> into <span className="mono">{p.base ?? 'main'}</span>?
              </span>
              {conflicts && <span className="rv-conflict"><AlertTriangle size={12} /> Has conflicts</span>}
              <div className="rv-actions">
                <button type="button" className="btn btn-solid" disabled={locked || conflicts} autoFocus onClick={() => run('approved')} title={approveTitle}>
                  {busy ? 'Merging…' : 'Merge'}
                </button>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirmMerge(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="rv-actions" title={lockTitle}>
              <button type="button" className="btn btn-solid" disabled={locked || conflicts} onClick={approve} title={approveTitle}>
                <Check size={14} /> Approve
              </button>
              <button type="button" className="btn" disabled={locked} onClick={() => setCompose('changes_requested')} title={lockTitle}>
                Request changes
              </button>
              <button type="button" className="btn btn-danger" disabled={locked} onClick={() => setCompose('rejected')} title={lockTitle}>
                <X size={14} /> Reject
              </button>
              {showUpdate && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => runAction('update_branch')}
                  title={`Merge ${p.base ?? 'main'} into ${p.branch} on GitHub. The new commit needs a fresh review.`}
                >
                  <GitPullRequestArrow size={14} /> Update branch
                </button>
              )}
              {showResolve && (
                p.needsRebase && p.status === 'changes_requested' ? (
                  <span className="rv-conflict" title="The agent was asked to merge or rebase and resolve the conflicts">
                    <AlertTriangle size={12} /> Rebase requested
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => runAction('request_rebase')}
                    title="Request changes with a standard comment and the needs-rebase label: merge or rebase onto main and resolve the conflicts"
                  >
                    <AlertTriangle size={14} /> Resolve conflicts
                  </button>
                )
              )}
              {conflicts && !showResolve && (
                <span className="rv-conflict" title="GitHub cannot merge this pull request automatically">
                  <AlertTriangle size={12} /> Has conflicts
                </span>
              )}
              {!canDecide && <span className="rv-hint">{NO_RIGHTS}</span>}
            </div>
          )
        )
      )}

      {notice && !err && <div className="rv-hint" role="status">{notice}</div>}
      {err && <div className="rv-error" role="alert">{err}</div>}
    </article>
  );
}
