// GitHub REST client for the Feature review and Git flow cards. No dependencies (global fetch).
// Config (env): GITHUB_TOKEN, GITHUB_REPO ("owner/name"), GITHUB_API (default https://api.github.com).
// GET responses are cached in memory for ~20s and revalidated with ETags afterwards (304s do not count
// against the rate limit). Any write clears the cache. The token is never logged or put in errors.

const CACHE_MS = 20_000;
const CACHE_MAX = 600;
const LABEL = 'changes-requested';
const LABEL_COLOR = 'f59e0b';
const STAGES = ['Proposed', 'Building', 'In review', 'Merged', 'Deployed'];
const MAIN_COLOR = '#2dd4bf';
const PALETTE = ['#a78bfa', '#f59e0b', '#60a5fa', '#f472b6', '#34d399', '#fb7185', '#facc15', '#38bdf8', '#c084fc', '#4ade80'];
// Branch prefixes that identify the agent that opened a PR (agents usually push with the owner's token).
const AGENT_PREFIXES = { claude: 'Claude', codex: 'Codex', copilot: 'Copilot', cursor: 'Cursor', devin: 'Devin', agent: 'Agent' };

function conf() {
  return {
    token: process.env.GITHUB_TOKEN ?? '',
    repo: (process.env.GITHUB_REPO ?? '').trim(),
    api: (process.env.GITHUB_API ?? 'https://api.github.com').replace(/\/+$/, ''),
  };
}

export function githubConfigured() {
  const c = conf();
  return Boolean(c.token) && /^[\w.-]+\/[\w.-]+$/.test(c.repo);
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// ---------- HTTP + cache ----------
const cache = new Map(); // url -> { at, etag, data }

function remember(url, entry) {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/** Calls the GitHub API. `path` is relative to /repos/{owner}/{name} unless it starts with "/". */
async function gh(path, { method = 'GET', body, ttl = CACHE_MS } = {}) {
  const c = conf();
  if (!githubConfigured()) throw httpError(503, 'GitHub is not configured');
  const url = path.startsWith('/') ? `${c.api}${path}` : `${c.api}/repos/${c.repo}${path ? `/${path}` : ''}`;
  const headers = {
    Authorization: `Bearer ${c.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'home-hq',
  };
  const isGet = method === 'GET';
  const hit = isGet ? cache.get(url) : undefined;
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  if (hit?.etag) headers['If-None-Match'] = hit.etag;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(url, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw httpError(502, `GitHub unreachable: ${err.name === 'TimeoutError' ? 'timeout' : err.message}`);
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
    throw httpError(res.status, msg);
  }
  if (isGet) remember(url, { at: Date.now(), etag: res.headers.get('etag'), data });
  else cache.clear();
  return data;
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

const hasLabel = (pr) => (pr.labels ?? []).some((l) => (l.name ?? l) === LABEL);

export function statusOf(pr) {
  if (pr.merged_at || pr.merged) return 'approved';
  if (pr.state === 'closed') return 'rejected';
  if (hasLabel(pr)) return 'changes_requested';
  return 'pending';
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

let checksDeniedUntil = 0;
async function checkRuns(sha) {
  if (!sha || Date.now() < checksDeniedUntil) return [];
  try {
    const r = await gh(`commits/${sha}/check-runs?per_page=50`);
    return r?.check_runs ?? [];
  } catch (err) {
    // Fine-grained tokens may lack Checks access: stop asking for a while instead of failing.
    if (err.status === 403) { checksDeniedUntil = Date.now() + 10 * 60_000; return []; }
    if (err.status === 404) return [];
    throw err;
  }
}

async function loadProposal(pr) {
  const n = pr.number;
  // Files only change with a push, which bumps updated_at: cache them for as long as updated_at holds.
  const filesPath = `pulls/${n}/files?per_page=30&_u=${enc(pr.updated_at ?? '')}`;
  const [detail, runs, files] = await Promise.all([
    gh(`pulls/${n}`),
    checkRuns(pr.head?.sha),
    gh(filesPath, { ttl: Infinity }).catch(() => []),
  ]);
  let comments = null;
  let headAt = null;
  if (statusOf(detail) === 'changes_requested') {
    const sha = detail.head?.sha;
    [comments, headAt] = await Promise.all([
      gh(`issues/${n}/comments?per_page=100`).catch(() => null),
      // Commits are immutable.
      sha ? gh(`commits/${sha}`, { ttl: Infinity }).then((c) => c?.commit?.committer?.date ?? null).catch(() => null) : null,
    ]);
  }
  return toProposal(pr, { detail, runs, files, comments, headAt });
}

export async function getReviews(_user) {
  const [open, closed] = await Promise.all([
    gh('pulls?state=open&sort=created&direction=desc&per_page=30'),
    gh('pulls?state=closed&sort=updated&direction=desc&per_page=10'),
  ]);
  const closedSorted = [...closed].sort((a, b) => +new Date(b.closed_at) - +new Date(a.closed_at));
  const proposals = await Promise.all([...open, ...closedSorted].map(loadProposal));
  return { source: 'github', repo: conf().repo, proposals };
}

async function ensureLabel() {
  try {
    await gh(`labels/${enc(LABEL)}`);
  } catch (err) {
    if (err.status !== 404) throw err;
    try {
      await gh('labels', { method: 'POST', body: { name: LABEL, color: LABEL_COLOR, description: 'Changes requested via Home HQ' } });
    } catch (e) {
      if (e.status !== 422) throw e; // 422 = created concurrently
    }
  }
}

async function comment(n, body) {
  await gh(`issues/${n}/comments`, { method: 'POST', body: { body } });
}

/** `expectedSha`: the head commit the reviewer saw; approving fails with 409 if the branch moved since. */
export async function decide(number, decision, text, username, expectedSha) {
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'bad pull request number');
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
      if (hasLabel(pr)) await gh(`issues/${n}/labels/${enc(LABEL)}`, { method: 'DELETE' }).catch(() => {});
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
    if (hasLabel(pr)) {
      try { await gh(`issues/${n}/labels/${enc(LABEL)}`, { method: 'DELETE' }); } catch (err) { if (err.status !== 404) throw err; }
    }
    if (pr.state === 'closed') await gh(`pulls/${n}`, { method: 'PATCH', body: { state: 'open' } });
  } else {
    throw httpError(400, 'decision must be approved, changes_requested, rejected or pending');
  }

  cache.clear();
  const fresh = await gh(`pulls/${n}`, { ttl: 0 });
  return loadProposal(fresh);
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

export async function getGitGraph() {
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

  const prs = await Promise.all(prList.map(async (pr) => ({
    pr,
    commits: await gh(`pulls/${pr.number}/commits?per_page=100`).catch(() => []),
  })));

  const withPr = new Set([...open, ...closed].filter((p) => p.head?.repo?.full_name === info.full_name || !p.head?.repo).map((p) => p.head?.ref));
  const lone = allBranches.filter((b) => b.name !== def && !withPr.has(b.name)).slice(0, 6);
  const branches = (await Promise.all(lone.map(async (b) => {
    try {
      const cmp = await gh(`compare/${enc(def)}...${enc(b.name)}`);
      return { name: b.name, commits: cmp.commits ?? [] };
    } catch {
      return { name: b.name, commits: [] };
    }
  }))).filter((b) => b.commits.length > 0);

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

export function emptyGitData(warning) {
  return { source: 'github', warning, repo: '', head: { branch: 'main', commit: '' }, stages: STAGES, branches: [], commits: [] };
}
