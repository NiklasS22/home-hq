// GitHub client for the Feature review and Git flow cards. No dependencies (global fetch).
// Config (env): GITHUB_TOKEN, GITHUB_REPO ("owner/name"), GITHUB_API (default https://api.github.com).
// The card data is served stale-while-revalidate: requests get the last good result at once and at most one
// refresh runs in the background. REST GETs are cached for ~20s and revalidated with ETags afterwards (304s do not
// count against the rate limit); responses keyed by a commit SHA are immutable and kept. Writes clear the rest.
// The token is never logged or put in errors.

const CACHE_MS = 20_000;
const CACHE_MAX = 600;
/** Reads are retried, so a hung connection costs one short timeout instead of failing the refresh. */
const READ_TIMEOUT_MS = 8_000;
const WRITE_TIMEOUT_MS = 15_000;
/** Per-PR extras (file preview, commits): a slow one degrades only that PR. */
const ITEM_TIMEOUT_MS = 8_000;
const READ_RETRIES = 2;
const RETRY_BACKOFF_MS = [300, 1_000];
const RETRY_STATUS = new Set([502, 503, 504]);
/** Consecutive failed background refreshes before a card shows a warning. */
const WARN_AFTER = 2;
const CONCURRENCY = 6;
/** Card data younger than this is served without starting a refresh. */
const FRESH_MS = 10_000;
const LABEL = 'changes-requested';
const LABEL_COLOR = 'f59e0b';
export const REBASE_LABEL = 'needs-rebase';
const REBASE_LABEL_COLOR = 'ef4444';
const STAGES = ['Proposed', 'Building', 'In review', 'Merged', 'Deployed'];
const MAIN_COLOR = '#2dd4bf';
const PALETTE = ['#a78bfa', '#f59e0b', '#60a5fa', '#f472b6', '#34d399', '#fb7185', '#facc15', '#38bdf8', '#c084fc', '#4ade80'];
// Branch prefixes that identify the agent that opened a PR (agents usually push with the owner's token).
const AGENT_PREFIXES = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', cursor: 'Cursor', devin: 'Devin', agent: 'Agent' };

export const DEFAULT_API = 'https://api.github.com';
let settings = { token: '', repo: '', api: DEFAULT_API };

const conf = () => settings;

/** Sets the repository and token (null = not connected) and drops everything cached for the previous ones. */
export function configureGithub({ token = '', repo = '', api = DEFAULT_API } = {}) {
  settings = { token: String(token ?? ''), repo: String(repo ?? '').trim(), api: String(api || DEFAULT_API).replace(/\/+$/, '') };
  resetCaches();
}

export function githubConfigured() {
  const c = conf();
  return Boolean(c.token) && /^[\w.-]+\/[\w.-]+$/.test(c.repo);
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// ---------- HTTP + cache ----------
const cache = new Map(); // url -> { at, etag, data, keep }

function remember(url, entry) {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/** Drops cached GETs except immutable (SHA-keyed) ones. */
function clearCache() {
  for (const [url, e] of cache) if (!e.keep) cache.delete(url);
}

// ---------- connections ----------
// Node's fetch (undici) negotiates HTTP/2 with api.github.com and multiplexes a whole refresh over one session,
// so one broken connection fails every request in flight. HTTP/1.1 connections confine a failure to one request.
// undici's Agent class is only reachable through the global dispatcher, which exists after a first fetch;
// without it requests use Node's default dispatcher.
let Agent = null;
let agent;

function newAgent() {
  try { return new Agent({ allowH2: false, keepAliveTimeout: 2_000, keepAliveMaxTimeout: 5_000 }); } catch { return undefined; }
}

export const connectionsReady = fetch('data:,')
  .then((r) => r.arrayBuffer())
  .then(() => {
    const A = globalThis[Symbol.for('undici.globalDispatcher.2')]?.constructor;
    if (typeof A === 'function' && A.name === 'Agent') { Agent = A; agent = newAgent(); }
  })
  .catch(() => {});

/** After a network failure: new requests get fresh connections; in-flight ones on the old agent finish or time out. */
function renewAgent(used) {
  if (!Agent || used !== agent) return;
  agent = newAgent();
  used?.close().catch(() => {});
}

/** "fetch failed (ECONNRESET: other side closed)": the cause chain's codes and messages, never headers or tokens. */
export function networkReason(err) {
  if (err?.name === 'TimeoutError') return 'timeout';
  const parts = [];
  for (let e = err?.cause, depth = 0; e && depth < 3; e = e.cause, depth++) {
    const inner = e instanceof AggregateError && e.errors?.[0] ? e.errors[0] : e;
    parts.push([inner.code, inner.message].filter(Boolean).join(': '));
  }
  const detail = parts.filter(Boolean).join(' <- ').slice(0, 200);
  return detail ? `${err?.message ?? 'fetch failed'} (${detail})` : (err?.message ?? 'fetch failed');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Calls the GitHub API. `path` is relative to /repos/{owner}/{name} unless it starts with "/".
 * `ttl: Infinity` marks the response immutable. `read: true` is a non-GET that changes nothing (GraphQL queries).
 * GETs and reads are retried on network errors and 502/503/504; writes never are (a merge may have gone through).
 */
async function gh(path, { method = 'GET', body, ttl = CACHE_MS, timeout, read = false, accept } = {}) {
  const c = conf();
  if (!githubConfigured()) throw httpError(503, 'GitHub is not configured');
  const url = path.startsWith('/') ? `${c.api}${path}` : `${c.api}/repos/${c.repo}${path ? `/${path}` : ''}`;
  const headers = {
    Authorization: `Bearer ${c.token}`,
    Accept: accept ?? 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'home-hq',
  };
  const isGet = method === 'GET';
  const idempotent = isGet || read;
  const retries = idempotent ? READ_RETRIES : 0;
  timeout ??= idempotent ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  const hit = isGet ? cache.get(url) : undefined;
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  if (hit?.etag) headers['If-None-Match'] = hit.etag;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  for (let attempt = 0; ; attempt++) {
    const used = agent;
    try {
      res = await fetch(url, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        dispatcher: used,
      });
    } catch (err) {
      const reason = networkReason(err);
      renewAgent(used);
      if (attempt < retries) {
        console.error(`[github] ${method} ${path.split('?')[0]} failed, retrying: ${reason}`);
        await sleep(RETRY_BACKOFF_MS[attempt] ?? 1_000);
        continue;
      }
      throw Object.assign(httpError(502, `GitHub unreachable: ${reason}`), { transient: true });
    }
    if (attempt < retries && RETRY_STATUS.has(res.status)) {
      console.error(`[github] ${method} ${path.split('?')[0]} answered ${res.status}, retrying`);
      await res.arrayBuffer().catch(() => {});
      await sleep(RETRY_BACKOFF_MS[attempt] ?? 1_000);
      continue;
    }
    break;
  }

  if (isGet && res.status === 304 && hit) {
    hit.at = Date.now();
    return hit.data;
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }

  if (!res.ok) {
    let msg = (data && typeof data === 'object' && data.message) || res.statusText || 'request failed';
    if (res.status === 401) msg = 'GitHub rejected the token (401). Check GITHUB_TOKEN.';
    else if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') msg = 'GitHub rate limit reached, try again later';
    throw Object.assign(httpError(res.status, msg), { transient: RETRY_STATUS.has(res.status) });
  }
  if (isGet) remember(url, { at: Date.now(), etag: res.headers.get('etag'), data, keep: ttl === Infinity });
  else if (!read) clearCache();
  return data;
}

// mergeStateStatus needs the merge-info preview media type.
const GQL_ACCEPT = 'application/vnd.github.merge-info-preview+json';

/** Runs a GraphQL query. Partial data (e.g. checks the token may not read) is returned as far as it goes. */
async function graphql(query, variables, opts = {}) {
  const r = await gh('/graphql', { method: 'POST', body: { query, variables }, read: true, accept: GQL_ACCEPT, ...opts });
  if (!r?.data) throw httpError(502, `GitHub GraphQL: ${r?.errors?.[0]?.message ?? 'no data'}`);
  return r.data;
}

/** Like Promise.all over `items.map(fn)`, with at most `limit` calls running at once. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Stale-while-revalidate holder for one expensive result. `get()` answers from the last good value (starting a
 * refresh when it is older than `freshMs`) and only waits when there is none yet. Concurrent refreshes share one run.
 */
export function swr(load, { freshMs = FRESH_MS, onError, warnAfter = WARN_AFTER } = {}) {
  let value;
  let at = 0;
  let error = null;
  let failures = 0;
  let inflight = null;
  let rerun = false;
  /** Bumped by reset(): a refresh started before it must not write its result back. */
  let generation = 0;
  const background = () => refresh().catch((err) => onError?.(err));
  const refresh = () => {
    const gen = generation;
    inflight ??= (async () => {
      try {
        const v = await load();
        if (gen !== generation) return v;
        value = v;
        at = Date.now();
        error = null;
        failures = 0;
        return value;
      } catch (err) {
        if (gen === generation) { error = err; failures++; }
        throw err;
      } finally {
        if (gen === generation) {
          inflight = null;
          if (rerun) { rerun = false; background(); }
        }
      }
    })();
    return inflight;
  };
  return {
    /** `error` is set only after `warnAfter` consecutive failed refreshes, so a single blip shows no warning. */
    async get() {
      if (value === undefined) return { value: await refresh(), updating: false, error: null };
      if (Date.now() - at >= freshMs && !inflight) background();
      return { value, updating: Boolean(inflight), error: failures >= warnAfter ? error : null };
    },
    refresh,
    /** Refreshes in the background after a write; a refresh already running started too early, so one more follows it. */
    invalidate() {
      at = 0;
      if (inflight) rerun = true;
      else background();
    },
    /** The last good value without waiting (undefined before the first load); starts a refresh when stale. */
    peek() {
      if ((value === undefined || Date.now() - at >= freshMs) && !inflight) refresh().catch((err) => onError?.(err));
      return value;
    },
    /** Replaces the cached value without a fetch (after a write) and marks it stale. */
    update(fn) { if (value !== undefined) value = fn(value); at = 0; },
    reset() { generation++; value = undefined; at = 0; error = null; failures = 0; inflight = null; rerun = false; },
  };
}

const enc = encodeURIComponent;

// ---------- reviews ----------
function stripBody(body) {
  return String(body ?? '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
}

const BULLET = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.+)$/;
const cleanInline = (s) => s.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();

export function summarize(body) {
  const paras = stripBody(body).split(/\n\s*\n/);
  for (const p of paras) {
    const lines = p.split('\n').filter((l) => l.trim() && !/^\s*#{1,6}\s/.test(l) && !BULLET.test(l) && !/^\s*(```|<\/?\w)/.test(l));
    if (!lines.length) continue;
    const text = cleanInline(lines.join(' ').replace(/\s+/g, ' '));
    if (!text) continue;
    return text.length > 300 ? `${text.slice(0, 297).trimEnd()}...` : text;
  }
  return '';
}

export function highlightsOf(body) {
  const out = [];
  for (const line of stripBody(body).split('\n')) {
    const m = BULLET.exec(line);
    if (!m) continue;
    const h = cleanInline(m[1]).slice(0, 160);
    if (h && !out.includes(h)) out.push(h);
    if (out.length >= 5) break;
  }
  return out;
}

/** True when the PR comes from another repository (a fork): anyone on GitHub can open one on a public repo. */
export function isExternal(pr) {
  const head = pr.head?.repo?.full_name;
  const base = pr.base?.repo?.full_name;
  if (!base) return false;
  return !head || head.toLowerCase() !== base.toLowerCase();
}

export function agentOf(pr) {
  // A fork can name its branch "claude/..." too, so branch prefixes only count for branches pushed to this repo.
  if (isExternal(pr)) return pr.user?.login ?? 'unknown';
  const prefix = /^([^/]+)\//.exec(pr.head?.ref ?? '')?.[1]?.toLowerCase();
  if (prefix && AGENT_PREFIXES[prefix]) return AGENT_PREFIXES[prefix];
  return pr.user?.login ?? 'unknown';
}

export function checkOk(run) {
  if (run.status !== 'completed') return null;
  if (['success', 'neutral', 'skipped'].includes(run.conclusion)) return true;
  if (['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale'].includes(run.conclusion)) return false;
  return null;
}

export function mapChecks(runs) {
  // The API lists newest first; keep the latest run per name.
  const seen = new Map();
  for (const r of runs ?? []) if (!seen.has(r.name)) seen.set(r.name, { name: r.name, ok: checkOk(r) });
  return [...seen.values()];
}

export function previewOf(files) {
  const f = (files ?? []).find((x) => x.patch);
  if (!f) return '';
  return [`--- ${f.filename}`, ...f.patch.split('\n').slice(0, 13)].join('\n');
}

const hasLabel = (pr, name = LABEL) => (pr.labels ?? []).some((l) => (l.name ?? l) === name);

export function statusOf(pr) {
  if (pr.merged_at || pr.merged) return 'approved';
  if (pr.state === 'closed') return 'rejected';
  if (hasLabel(pr)) return 'changes_requested';
  return 'pending';
}

/**
 * Merge state of an open PR from GitHub's mergeable / mergeable_state (REST) or the GraphQL equivalents:
 * clean, behind (main moved on, no conflicts), dirty (conflicts), blocked, unstable, draft or unknown
 * (GitHub is still computing it). `can_update_branch` is GraphQL's viewerCanUpdateBranch, which also reports
 * "behind" when branch protection does not require up-to-date branches. Null for closed PRs.
 */
export function mergeStateOf(d) {
  if (d.state !== 'open' || d.merged || d.merged_at) return null;
  const s = String(d.mergeable_state ?? '').toLowerCase();
  if (d.mergeable === false || s === 'dirty') return 'dirty';
  if (s === 'behind' || d.can_update_branch === true) return 'behind';
  if (s === 'has_hooks') return 'clean';
  return ['clean', 'blocked', 'unstable', 'draft'].includes(s) ? s : 'unknown';
}

/** Parses our own "**Changes requested** by X via Home HQ:\n\n<comment>" comments. */
export function parseChangesComment(c) {
  const body = String(c.body ?? '');
  const m = /^\*\*Changes requested\*\*(?: by (.+?) via Home HQ)?[:.]?\s*([\s\S]*)$/.exec(body);
  if (!m) return null;
  return { by: m[1] ?? c.user?.login ?? '', at: c.created_at, comment: m[2].trim().slice(0, 2000) };
}

/** Pure mapping from GitHub objects to a Proposal (see web/src/types.ts). */
export function toProposal(pr, { detail, runs, files, comments, headAt } = {}) {
  const d = detail ?? pr;
  let status = statusOf(d);
  let decision = null;
  // Commits newer than the last changes-requested comment put the PR back up for review. GETs never write to
  // GitHub, so the label stays until the next decision; the state is derived from the commit time instead.
  let revised = false;
  if (status === 'changes_requested' && comments && headAt) {
    const last = [...comments].reverse().map(parseChangesComment).find(Boolean);
    if (last && +new Date(headAt) > +new Date(last.at)) { status = 'pending'; revised = true; }
  }
  if (status === 'approved') decision = { by: d.merged_by?.login ?? '', at: d.merged_at ?? d.updated_at, comment: '' };
  else if (status === 'rejected') decision = { by: '', at: d.closed_at ?? d.updated_at, comment: '' };
  else if (status === 'changes_requested' && comments) {
    const last = [...comments].reverse().map(parseChangesComment).find(Boolean);
    decision = last ?? null;
  }
  return {
    id: String(d.number),
    number: d.number,
    url: d.html_url,
    title: d.title ?? '',
    summary: summarize(d.body),
    agent: agentOf(d),
    branch: d.head?.ref ?? '',
    headSha: d.head?.sha ?? '',
    external: isExternal(d),
    base: d.base?.ref,
    created: d.created_at,
    draft: Boolean(d.draft),
    mergeable: d.state === 'open' && typeof d.mergeable === 'boolean' ? d.mergeable : null,
    mergeState: mergeStateOf(d),
    needsRebase: hasLabel(d, REBASE_LABEL),
    diff: {
      files: d.changed_files ?? files?.length ?? 0,
      additions: d.additions ?? 0,
      deletions: d.deletions ?? 0,
    },
    checks: mapChecks(runs),
    highlights: highlightsOf(d.body),
    preview: previewOf(files),
    status,
    decision,
    revised,
  };
}

const PR_FIELDS = `number url title body state merged mergedAt closedAt createdAt updatedAt isDraft
  author { login } mergedBy { login } headRefName headRefOid baseRefName
  headRepository { nameWithOwner } baseRepository { nameWithOwner }
  additions deletions changedFiles mergeable mergeStateStatus viewerCanUpdateBranch
  labels(first: 20) { nodes { name } }
  comments(last: 30) { nodes { body createdAt author { login } } }
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { contexts(first: 50) { nodes {
    __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } }`;
const LIST_QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  open: pullRequests(states: OPEN, first: 30, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ...pr } }
  closed: pullRequests(states: [CLOSED, MERGED], first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...pr } }
} }
fragment pr on PullRequest { ${PR_FIELDS} }`;
const ONE_QUERY = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { ...pr }
} }
fragment pr on PullRequest { ${PR_FIELDS} }`;

const lower = (v) => (v == null ? null : String(v).toLowerCase());

/** Check runs and commit statuses from a GraphQL status rollup, in the REST check-run shape. */
export function rollupRuns(commit) {
  return (commit?.statusCheckRollup?.contexts?.nodes ?? []).filter(Boolean).map((c) => (c.__typename === 'StatusContext'
    ? {
      name: c.context,
      status: ['PENDING', 'EXPECTED'].includes(c.state) ? 'in_progress' : 'completed',
      conclusion: c.state === 'SUCCESS' ? 'success' : 'failure',
    }
    : { name: c.name, status: lower(c.status), conclusion: lower(c.conclusion) }));
}

/** Maps a GraphQL PullRequest node to the REST-shaped inputs of toProposal. */
export function fromGraphql(n) {
  const commit = n.commits?.nodes?.[0]?.commit;
  const mergeable = n.mergeable === 'MERGEABLE' ? true : n.mergeable === 'CONFLICTING' ? false : null;
  return {
    detail: {
      number: n.number,
      html_url: n.url,
      title: n.title,
      body: n.body,
      state: n.state === 'OPEN' ? 'open' : 'closed',
      merged: Boolean(n.merged),
      merged_at: n.mergedAt,
      merged_by: n.mergedBy ? { login: n.mergedBy.login } : null,
      closed_at: n.closedAt,
      created_at: n.createdAt,
      updated_at: n.updatedAt,
      draft: Boolean(n.isDraft),
      user: { login: n.author?.login ?? 'ghost' },
      head: { ref: n.headRefName, sha: n.headRefOid, repo: n.headRepository ? { full_name: n.headRepository.nameWithOwner } : null },
      base: { ref: n.baseRefName, repo: n.baseRepository ? { full_name: n.baseRepository.nameWithOwner } : null },
      additions: n.additions,
      deletions: n.deletions,
      changed_files: n.changedFiles,
      labels: n.labels?.nodes ?? [],
      mergeable,
      mergeable_state: lower(n.mergeStateStatus),
      can_update_branch: Boolean(n.viewerCanUpdateBranch),
    },
    runs: rollupRuns(commit),
    comments: (n.comments?.nodes ?? []).map((c) => ({ body: c.body, created_at: c.createdAt, user: { login: c.author?.login } })),
    headAt: commit?.committedDate ?? null,
  };
}

/** File list for the diff preview; keyed by head SHA, so it is fetched once per commit. */
function filesOf(n, sha) {
  if (!sha) return Promise.resolve([]);
  return gh(`pulls/${n}/files?per_page=30&_sha=${enc(sha)}`, { ttl: Infinity, timeout: ITEM_TIMEOUT_MS }).catch(() => []);
}

/**
 * The list does not wait longer than this for a PR's file preview; a late preview still lands in the cache and
 * `late` collects it, so the caller can refresh once it is there.
 */
const PREVIEW_WAIT_MS = 2_000;

async function proposalFromNode(node, late) {
  const parts = fromGraphql(node);
  const filesP = filesOf(node.number, node.headRefOid);
  let timer;
  const files = late
    ? await Promise.race([filesP, new Promise((r) => { timer = setTimeout(r, PREVIEW_WAIT_MS, null); })])
    : await filesP;
  clearTimeout(timer);
  if (files === null) late.push(filesP);
  return toProposal(parts.detail, { ...parts, files: files ?? [] });
}

let checksDeniedUntil = 0;
async function checkRuns(sha) {
  if (!sha || Date.now() < checksDeniedUntil) return [];
  try {
    const r = await gh(`commits/${sha}/check-runs?per_page=50`, { timeout: ITEM_TIMEOUT_MS });
    return r?.check_runs ?? [];
  } catch (err) {
    // Fine-grained tokens may lack Checks access: stop asking for a while instead of failing.
    if (err.status === 403) { checksDeniedUntil = Date.now() + 10 * 60_000; return []; }
    if (err.status === 404) return [];
    throw err;
  }
}

/** REST fallback for one PR (about 5 calls). A failing call degrades this PR to what the list item holds. */
async function loadProposal(pr) {
  const n = pr.number;
  try {
    const [detail, runs, files] = await Promise.all([
      gh(`pulls/${n}`, { timeout: ITEM_TIMEOUT_MS }),
      checkRuns(pr.head?.sha).catch(() => []),
      filesOf(n, pr.head?.sha),
    ]);
    let comments = null;
    let headAt = null;
    if (statusOf(detail) === 'changes_requested') {
      const sha = detail.head?.sha;
      [comments, headAt] = await Promise.all([
        gh(`issues/${n}/comments?per_page=100`, { timeout: ITEM_TIMEOUT_MS }).catch(() => null),
        sha ? gh(`commits/${sha}`, { ttl: Infinity, timeout: ITEM_TIMEOUT_MS }).then((c) => c?.commit?.committer?.date ?? null).catch(() => null) : null,
      ]);
    }
    return toProposal(pr, { detail, runs, files, comments, headAt });
  } catch {
    return toProposal(pr);
  }
}

async function loadProposalsRest() {
  const [open, closed] = await Promise.all([
    gh('pulls?state=open&sort=created&direction=desc&per_page=30'),
    gh('pulls?state=closed&sort=updated&direction=desc&per_page=10'),
  ]);
  const closedSorted = [...closed].sort((a, b) => +new Date(b.closed_at) - +new Date(a.closed_at));
  return mapLimit([...open, ...closedSorted], CONCURRENCY, loadProposal);
}

const repoVars = () => {
  const [owner, name] = conf().repo.split('/');
  return { owner, name };
};

let graphqlOffUntil = 0;
/** Prefers one GraphQL query; a token or GitHub instance that refuses GraphQL falls back to REST for 10 minutes. */
async function viaGraphql(gq, rest) {
  if (Date.now() >= graphqlOffUntil) {
    try {
      return await gq();
    } catch (err) {
      // Network errors and GitHub outages would hit REST as well; only a refused GraphQL switches to REST.
      if (err.status === 503 || err.transient) throw err;
      console.error(`[github] GraphQL failed, using REST: ${err.status ?? ''} ${err.message}`);
      graphqlOffUntil = Date.now() + 10 * 60_000;
    }
  }
  return rest();
}

/** `late`: file previews that were not back in time (GraphQL path only). */
async function loadProposals(late) {
  return viaGraphql(async () => {
    const r = (await graphql(LIST_QUERY, repoVars())).repository;
    if (!r) throw httpError(404, 'repository not found');
    const closed = [...(r.closed?.nodes ?? [])].sort((a, b) => +new Date(b.closedAt) - +new Date(a.closedAt));
    return mapLimit([...(r.open?.nodes ?? []), ...closed], CONCURRENCY, (node) => proposalFromNode(node, late));
  }, loadProposalsRest);
}

/** Fresh state of one PR, bypassing caches. */
async function loadOne(n) {
  clearCache();
  return viaGraphql(async () => {
    const node = (await graphql(ONE_QUERY, { ...repoVars(), number: n })).repository?.pullRequest;
    if (!node) throw httpError(404, `#${n} not found`);
    return proposalFromNode(node);
  }, async () => loadProposal(await gh(`pulls/${n}`, { ttl: 0 })));
}

const UNKNOWN_RETRY_MS = 3_000;
let unknownRetries = 0;
const later = (ms, fn) => setTimeout(fn, ms).unref?.();

const reviews = swr(async () => {
  const late = [];
  const proposals = await loadProposals(late);
  // Failed previews come back empty and are not cached, so only successful ones are worth another refresh.
  if (late.length) {
    Promise.all(late).then((all) => { if (all.some((f) => f.length)) reviews.refresh().catch(() => {}); });
  }
  // GitHub computes mergeability lazily and answers "unknown" until it has; ask again shortly.
  if (proposals.some((p) => p.mergeState === 'unknown')) {
    if (unknownRetries++ < 3) later(UNKNOWN_RETRY_MS, () => reviews.refresh().catch(() => {}));
  } else unknownRetries = 0;
  return { source: 'github', repo: conf().repo, proposals, refreshedAt: new Date().toISOString() };
}, { onError: (err) => console.error(`[github] reviews refresh failed: ${err.status ?? ''} ${err.message}`) });

/** Puts a just-changed PR into the cached list and schedules a refresh. */
function patchReviews(item) {
  reviews.update((v) => ({ ...v, proposals: v.proposals.map((p) => (p.id === item.id ? item : p)) }));
}

export async function getReviews(_user) {
  const { value, updating, error } = await reviews.get();
  return { ...value, updating, ...(error ? { warning: `GitHub refresh failed: ${error.message}` } : {}) };
}

/**
 * Open, non-draft pull requests from this repository's own branches that wait for a review, from the cached
 * Feature review list. Never waits for GitHub: before the first load the list is empty.
 */
export function prsAwaitingReview() {
  if (!githubConfigured()) return { repo: '', prs: [] };
  const value = reviews.peek();
  const prs = (value?.proposals ?? [])
    .filter((p) => p.status === 'pending' && !p.draft && !p.external && p.branch && p.number)
    .map((p) => ({ number: p.number, branch: p.branch, created: p.created }));
  return { repo: conf().repo, prs };
}

/** For tests: forget cached card data and responses. */
export function resetCaches() {
  cache.clear();
  reviews.reset();
  git.reset();
  graphqlOffUntil = 0;
  checksDeniedUntil = 0;
  unknownRetries = 0;
}

async function ensureLabel(name = LABEL, color = LABEL_COLOR, description = 'Changes requested via Home HQ') {
  try {
    await gh(`labels/${enc(name)}`);
  } catch (err) {
    if (err.status !== 404) throw err;
    try {
      await gh('labels', { method: 'POST', body: { name, color, description } });
    } catch (e) {
      if (e.status !== 422) throw e; // 422 = created concurrently
    }
  }
}

async function removeLabel(n, name) {
  try { await gh(`issues/${n}/labels/${enc(name)}`, { method: 'DELETE' }); } catch (err) { if (err.status !== 404) throw err; }
}

async function comment(n, body) {
  await gh(`issues/${n}/comments`, { method: 'POST', body: { body } });
}

function prNumber(number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'bad pull request number');
  return n;
}

async function openPr(n) {
  const pr = await gh(`pulls/${n}`, { ttl: 0 });
  if (pr.merged || pr.merged_at) throw httpError(409, 'already merged');
  if (pr.state !== 'open') throw httpError(409, `#${n} is closed; reopen it first`);
  return pr;
}

/** After a write: both cards reload from GitHub so a merge shows in the Git graph at once. */
function refreshAfterWrite() {
  clearCache();
  reviews.invalidate();
  git.invalidate();
}

async function finish(n) {
  const item = await loadOne(n);
  patchReviews(item);
  refreshAfterWrite();
  return item;
}

/** `expectedSha`: the head commit the reviewer saw; approving fails with 409 if the branch moved since. */
export async function decide(number, decision, text, username, expectedSha) {
  const n = prNumber(number);
  const note = typeof text === 'string' ? text.trim().slice(0, 2000) : '';
  const who = username || 'someone';
  const pr = await gh(`pulls/${n}`, { ttl: 0 });
  const merged = Boolean(pr.merged || pr.merged_at);

  if (decision === 'approved') {
    if (!merged) {
      if (pr.state !== 'open') throw httpError(409, `#${n} is closed; reopen it first`);
      if (expectedSha && pr.head?.sha !== expectedSha) {
        throw httpError(409, `#${n} has new commits since you opened it. Reload and review them first.`);
      }
      if (note) await comment(n, `**Approved** by ${who} via Home HQ:\n\n${note}`);
      try {
        await gh(`pulls/${n}/merge`, {
          method: 'PUT',
          body: { merge_method: 'squash', sha: expectedSha || pr.head?.sha, commit_title: `${pr.title} (#${n})` },
        });
      } catch (err) {
        if (err.status === 405 || err.status === 409 || err.status === 422) throw httpError(409, `not mergeable: ${err.message}`);
        throw err;
      }
      if (hasLabel(pr)) await removeLabel(n, LABEL).catch(() => {});
      if (hasLabel(pr, REBASE_LABEL)) await removeLabel(n, REBASE_LABEL).catch(() => {});
    }
  } else if (decision === 'changes_requested') {
    if (merged) throw httpError(409, 'already merged');
    if (pr.state !== 'open') throw httpError(409, `#${n} is closed; reopen it first`);
    await comment(n, `**Changes requested** by ${who} via Home HQ${note ? `:\n\n${note}` : '.'}`);
    await ensureLabel();
    await gh(`issues/${n}/labels`, { method: 'POST', body: { labels: [LABEL] } });
  } else if (decision === 'rejected') {
    if (merged) throw httpError(409, 'already merged');
    if (note) await comment(n, `**Rejected** by ${who} via Home HQ:\n\n${note}`);
    if (pr.state === 'open') await gh(`pulls/${n}`, { method: 'PATCH', body: { state: 'closed' } });
  } else if (decision === 'pending') {
    if (merged) throw httpError(409, 'already merged');
    if (hasLabel(pr)) await removeLabel(n, LABEL);
    if (hasLabel(pr, REBASE_LABEL)) await removeLabel(n, REBASE_LABEL);
    if (pr.state === 'closed') await gh(`pulls/${n}`, { method: 'PATCH', body: { state: 'open' } });
  } else {
    throw httpError(400, 'decision must be approved, changes_requested, rejected or pending');
  }

  return finish(n);
}

/**
 * Merges the base branch into the PR branch on GitHub (PUT /pulls/{n}/update-branch). `expectedSha` pins the
 * head the reviewer saw. GitHub answers 202 and pushes the merge commit a moment later; the new head SHA then
 * puts the PR up for review again.
 */
export async function updateBranch(number, expectedSha) {
  const n = prNumber(number);
  if (!(typeof expectedSha === 'string' && /^[0-9a-f]{40}$/.test(expectedSha))) throw httpError(400, 'sha of the head commit is required');
  const pr = await openPr(n);
  // Updating a fork pushes to someone else's repository.
  if (isExternal(pr)) throw httpError(409, `#${n} comes from a fork; ask its author to update it`);
  if (pr.head?.sha !== expectedSha) throw httpError(409, `#${n} has new commits since you opened it. Reload first.`);
  try {
    await gh(`pulls/${n}/update-branch`, { method: 'PUT', body: { expected_head_sha: expectedSha } });
  } catch (err) {
    if (err.status === 422 || err.status === 409) throw httpError(409, `cannot update branch: ${err.message}`);
    throw err;
  }
  for (const ms of [2_000, 6_000]) later(ms, refreshAfterWrite);
  return finish(n);
}

export function rebaseText(base = 'main') {
  return `Please merge or rebase onto ${base} and resolve the conflicts.`;
}

/** One-click "changes requested" for a PR with conflicts: standard comment plus the needs-rebase label. */
export async function requestRebase(number, username) {
  const n = prNumber(number);
  const pr = await openPr(n);
  await comment(n, `**Changes requested** by ${username || 'someone'} via Home HQ:\n\n${rebaseText(pr.base?.ref)}`);
  await ensureLabel();
  await ensureLabel(REBASE_LABEL, REBASE_LABEL_COLOR, 'Merge or rebase onto the base branch and resolve conflicts');
  await gh(`issues/${n}/labels`, { method: 'POST', body: { labels: [LABEL, REBASE_LABEL] } });
  return finish(n);
}

// ---------- git graph ----------
const short = (sha) => String(sha ?? '').slice(0, 7);

function commitNode(c, branch) {
  return {
    id: short(c.sha),
    branch,
    parents: (c.parents ?? []).map((p) => short(p.sha)),
    msg: String(c.commit?.message ?? '').split('\n')[0],
    author: c.author?.login ?? c.commit?.author?.name ?? 'unknown',
    at: c.commit?.author?.date ?? c.commit?.committer?.date ?? new Date(0).toISOString(),
    url: c.html_url,
  };
}

/** Topological order (parents first), earliest author date first among ready commits. */
function orderCommits(nodes) {
  const ids = new Set(nodes.map((c) => c.id));
  const pending = new Map(nodes.map((c) => [c.id, c.parents.filter((p) => ids.has(p)).length]));
  const children = new Map();
  for (const c of nodes) for (const p of c.parents) if (ids.has(p)) children.set(p, [...(children.get(p) ?? []), c]);
  const t = (c) => +new Date(c.at) || 0;
  const ready = nodes.filter((c) => pending.get(c.id) === 0);
  const out = [];
  while (ready.length) {
    ready.sort((a, b) => t(a) - t(b) || a.id.localeCompare(b.id));
    const c = ready.shift();
    out.push(c);
    for (const ch of children.get(c.id) ?? []) {
      pending.set(ch.id, pending.get(ch.id) - 1);
      if (pending.get(ch.id) === 0) ready.push(ch);
    }
  }
  // Cycles cannot happen in git, but never drop commits if the data is odd.
  if (out.length < nodes.length) for (const c of nodes) if (!out.includes(c)) out.push(c);
  return out;
}

/**
 * Pure assembly of GitData from fetched GitHub objects.
 * input: { repo, repoUrl, defaultBranch, mainCommits, prs: [{pr, commits}], branches: [{name, commits}], tags }
 */
export function buildGraph({ repo, repoUrl, defaultBranch, mainCommits, prs, branches, tags }) {
  const nodes = new Map();
  const add = (c, branch) => {
    const id = short(c.sha);
    if (!nodes.has(id)) nodes.set(id, commitNode(c, branch));
  };

  const used = new Set([defaultBranch]);
  const uniq = (name) => {
    let n = name; let i = 2;
    while (used.has(n)) n = `${name}~${i++}`;
    used.add(n);
    return n;
  };

  const branchList = [];
  for (const { pr, commits } of prs) {
    const name = uniq(pr.head?.ref || `pr-${pr.number}`);
    for (const c of commits.slice(-10)) add(c, name);
    branchList.push({ name, pr, tip: short(commits.at(-1)?.sha) });
  }
  for (const b of branches) {
    const name = uniq(b.name);
    for (const c of b.commits.slice(-10)) add(c, name);
    branchList.push({ name, pr: null, tip: short(b.commits.at(-1)?.sha) });
  }
  for (const c of mainCommits) add(c, defaultBranch);

  // Squash merges: draw the PR tip flowing into its squash commit on the default branch.
  for (const { pr, tip } of branchList) {
    if (!pr?.merged_at || !pr.merge_commit_sha || !tip) continue;
    const sq = nodes.get(short(pr.merge_commit_sha));
    if (sq && sq.id !== tip && !sq.parents.includes(tip)) sq.parents.push(tip);
  }
  for (const c of nodes.values()) c.parents = [...new Set(c.parents.filter((p) => nodes.has(p)))];

  const commits = orderCommits([...nodes.values()]);
  const index = new Map(commits.map((c, i) => [c.id, i]));

  // Tags (only those pointing at a commit we show).
  let newestTag = -1;
  for (const t of tags ?? []) {
    const node = nodes.get(short(t.commit?.sha));
    if (!node || node.tag) continue;
    node.tag = t.name;
    newestTag = Math.max(newestTag, index.get(node.id));
  }
  const newestTagAt = newestTag >= 0 ? +new Date(commits[newestTag].at) : null;

  const outBranches = [{ name: defaultBranch, lane: 0, color: MAIN_COLOR, url: `${repoUrl}/tree/${defaultBranch}` }];
  const spans = [];
  branchList.forEach(({ name, pr }, i) => {
    let stage; let merged = false;
    if (!pr) stage = 'Building';
    else if (pr.merged_at) {
      merged = true;
      const sq = index.get(short(pr.merge_commit_sha));
      const deployed = newestTag >= 0 && (sq !== undefined ? sq <= newestTag : +new Date(pr.merged_at) <= newestTagAt);
      stage = deployed ? 'Deployed' : 'Merged';
    } else if (pr.draft) stage = 'Building';
    else stage = 'In review';
    const b = {
      name,
      lane: 1,
      color: PALETTE[i % PALETTE.length],
      feature: pr?.title || name,
      stage,
      merged,
      url: pr ? pr.html_url : `${repoUrl}/tree/${name}`,
    };
    if (pr) b.pr = pr.number;
    outBranches.push(b);
    const own = commits.filter((c) => c.branch === name).map((c) => index.get(c.id));
    if (own.length) {
      let end = Math.max(...own);
      const sq = merged ? index.get(short(pr.merge_commit_sha)) : undefined;
      if (sq !== undefined) end = Math.max(end, sq);
      else if (!merged) end = Infinity; // open branches keep their lane to the right edge
      spans.push({ b, start: Math.min(...own), end });
    }
  });

  // Greedy lanes: reuse a lane whose previous branch ended before this one starts.
  const laneEnd = [];
  for (const s of spans.sort((a, b) => a.start - b.start)) {
    let lane = laneEnd.findIndex((end) => end < s.start);
    if (lane < 0) { lane = laneEnd.length; laneEnd.push(s.end); } else laneEnd[lane] = s.end;
    s.b.lane = lane + 1;
  }

  const tip = mainCommits[0];
  return {
    source: 'github',
    url: repoUrl,
    repo,
    head: { branch: defaultBranch, commit: short(tip?.sha) },
    stages: STAGES,
    branches: outBranches,
    commits,
    // No release tag yet = no deploy target; the UI shows "Not configured" instead of 0.
    deploy: { configured: newestTag >= 0 },
  };
}

async function loadGitGraph() {
  const info = await gh('');
  const def = info.default_branch ?? 'main';
  const since = Date.now() - 14 * 86400_000;

  const [mainCommits, open, closed, allBranches, tags] = await Promise.all([
    gh(`commits?sha=${enc(def)}&per_page=25`),
    gh('pulls?state=open&sort=created&direction=desc&per_page=10'),
    gh('pulls?state=closed&sort=updated&direction=desc&per_page=30'),
    gh('branches?per_page=100').catch(() => []),
    gh('tags?per_page=30').catch(() => []),
  ]);
  const recentMerged = closed
    .filter((p) => p.merged_at && +new Date(p.merged_at) >= since)
    .sort((a, b) => +new Date(b.merged_at) - +new Date(a.merged_at))
    .slice(0, 6);
  const prList = [...open, ...recentMerged];
  const mainSha = mainCommits[0]?.sha;

  // Keyed by SHAs, so these are immutable and fetched once.
  const prs = await mapLimit(prList, CONCURRENCY, async (pr) => ({
    pr,
    commits: await gh(`pulls/${pr.number}/commits?per_page=100&_sha=${enc(pr.head?.sha ?? '')}`, {
      ttl: pr.head?.sha ? Infinity : CACHE_MS, timeout: ITEM_TIMEOUT_MS,
    }).catch(() => []),
  }));

  const withPr = new Set([...open, ...closed].filter((p) => p.head?.repo?.full_name === info.full_name || !p.head?.repo).map((p) => p.head?.ref));
  const lone = allBranches.filter((b) => b.name !== def && !withPr.has(b.name)).slice(0, 6);
  const branches = (await mapLimit(lone, CONCURRENCY, async (b) => {
    try {
      const sha = b.commit?.sha;
      const cmp = sha && mainSha
        ? await gh(`compare/${enc(mainSha)}...${enc(sha)}`, { ttl: Infinity, timeout: ITEM_TIMEOUT_MS })
        : await gh(`compare/${enc(def)}...${enc(b.name)}`, { timeout: ITEM_TIMEOUT_MS });
      return { name: b.name, commits: cmp.commits ?? [] };
    } catch {
      return { name: b.name, commits: [] };
    }
  })).filter((b) => b.commits.length > 0);

  return buildGraph({
    repo: info.full_name ?? conf().repo,
    repoUrl: info.html_url ?? `https://github.com/${conf().repo}`,
    defaultBranch: def,
    mainCommits,
    prs,
    branches,
    tags,
  });
}

const git = swr(loadGitGraph, { onError: (err) => console.error(`[github] git refresh failed: ${err.status ?? ''} ${err.message}`) });

export async function getGitGraph() {
  const { value, updating, error } = await git.get();
  return { ...value, updating, ...(error ? { warning: `GitHub refresh failed: ${error.message}` } : {}) };
}

export function emptyGitData(warning) {
  return { source: 'github', warning, repo: '', head: { branch: 'main', commit: '' }, stages: STAGES, branches: [], commits: [] };
}
