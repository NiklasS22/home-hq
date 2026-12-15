// Live agent state built from Claude Code hook events.
// Claude Code POSTs each hook's JSON input to /api/agent-events (an "http" hook, see
// scripts/install-claude-hooks.ps1). We keep a small in-memory model of sessions and their
// subagents, persist it to DATA_DIR so a restart doesn't blank the dashboard, and expose it
// in the AgentsData shape the UI already understands.
//
// Privacy: we only ever keep short, one-line, clipped strings (prompt summary, tool
// description, file base names). Tool outputs (tool_response, error), file contents and
// transcript paths are never read or stored.
// Stop's last_assistant_message is read only to tell "asked you something" from "done": we keep
// one sentence of it (the closing question, else the first sentence), with markdown stripped and
// anything that looks like a token, key, password, email address or credentials in a URL masked,
// clipped to 140 chars. The full message is never stored or logged. The UI renders that sentence
// as plain text only (it is untrusted), and /api/agents needs the "user" or "admin" role.
//
// Which sessions wait for you ("need"):
// - permission: a permission_prompt Notification (summary from the tool call that triggered it)
// - answer: Stop with a closing question or request to choose/approve, an elicitation, or an
//   idle_prompt when no Stop told us otherwise (idle_prompt also fires after every finished turn)
// - pr: idle, and the git branch checked out in its cwd has an open, non-draft PR awaiting review
// - done: Stop and nothing asked
// The branch comes from .git/HEAD of the session's cwd, read only for folders inside the user
// profile (after resolving symlinks), and counts only when the repo's GitHub remote is our repo.
//
// Hook input reference: https://code.claude.com/docs/en/hooks.md
// Note: SessionStart only supports command/mcp_tool hooks, so with http hooks a session
// first appears on its first UserPromptSubmit (or tool event).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { maskSecrets } from './monitoring.js';

const THEMES = ['teal', 'violet', 'amber', 'blue'];
const IDLE_AFTER_MS = 2 * 60 * 1000;          // working -> idle if no event for 2 min
const IDLE_IN_TOOL_MS = 15 * 60 * 1000;       // ...but allow long-running tools (builds, tests)
const FORGET_ENDED_MS = 5 * 60 * 1000;        // ended sessions stay (dimmed) for 5 min
// Hooks carry no process id, so silence is the only sign that a session's process is gone.
const FORGET_STALE_MS = 4 * 60 * 60 * 1000;
const FORGET_SUB_MS = 5 * 60 * 1000;          // drop finished subagents after 5 min
const MAX_SESSIONS = 50;
const MAX_SUBAGENTS = 20;                     // per session
const MAX_TEXT = 160;
const MAX_ID = 128;

/** One line, whitespace collapsed, at most `max` chars. Non-strings become ''. */
const clip = (s, max = MAX_TEXT) => {
  if (typeof s !== 'string') return '';
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};
const id = (s) => (typeof s === 'string' && s ? s.slice(0, MAX_ID) : null);
const base = (p) => (typeof p === 'string' ? clip(p.split(/[\\/]/).filter(Boolean).pop() ?? '', 60) : '');

/** Prompt summary: drop pasted blocks (may hold logs/secrets) and keep one clipped line. */
function summarizePrompt(p) {
  if (typeof p !== 'string') return '';
  return clip(p.replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, ' [pasted] '));
}

/** Host only, so tokens in query strings never get stored. */
function host(url) {
  try { return new URL(url).host; } catch { return ''; }
}

/** Short human description of a tool call, without dumping file contents or full commands. */
function describeTool(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'Bash': case 'PowerShell': {
      if (typeof i.description === 'string' && i.description.trim()) return clip(i.description);
      // Only the program name: full command lines can contain tokens.
      const prog = typeof i.command === 'string' ? base(i.command.trim().split(/\s+/)[0] ?? '') : '';
      return prog ? `Running ${prog}` : 'Running a command';
    }
    case 'Read': return `Reading ${base(i.file_path) || 'a file'}`;
    case 'Edit': case 'MultiEdit': return `Editing ${base(i.file_path) || 'a file'}`;
    case 'Write': return `Writing ${base(i.file_path) || 'a file'}`;
    case 'NotebookEdit': return `Editing ${base(i.notebook_path) || 'a notebook'}`;
    case 'Grep': case 'Glob': return `Searching ${clip(i.pattern, 60)}`.trim();
    case 'WebSearch': return `Searching the web: ${clip(i.query, 80)}`;
    case 'WebFetch': return `Reading ${host(i.url) || 'a web page'}`;
    case 'Task': case 'Agent': return `Delegating: ${clip(i.description, 80) || clip(i.subagent_type, 40) || 'subagent'}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'Updating todo list';
    default:
      if (typeof name !== 'string' || !name) return 'Working';
      if (name.startsWith('mcp__')) return `Using ${clip(name.split('__').slice(1).join(' '), 60)}`;
      return `Using ${clip(name, 60)}`;
  }
}

/* ------------------------------------------------------------ need summary */

const MAX_NEED = 140;
const EXTRA_MASKS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1***@'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})/g, '***'],
  [/\b(password|passwort|pwd|passphrase|pin)(\s+(?:is|ist|was|lautet))\s+\S+/gi, '$1$2 ***'],
  [/\b[0-9a-f]{32,}\b/gi, '***'],
];

/** Masks anything that looks like a secret or personal address. */
export function maskText(s) {
  let out = maskSecrets(s);
  for (const [re, sub] of EXTRA_MASKS) out = out.replace(re, sub);
  return out;
}

/** Markdown and HTML-ish markup reduced to plain words (the UI shows plain text anyway). */
function plain(s) {
  return s
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](?=\s|$|[.,!?:;])/g, '$1');
}

const sentences = (para) => para.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+(?=\S)/).filter(Boolean);
const isQuestion = (s) => /\?[\s"')\]*_]*$/.test(s) || /\?\s*\p{Extended_Pictographic}*$/u.test(s);
// Closing lines that ask the user to choose or approve without a question mark.
const ASKS = /\b(let me know|please (confirm|approve|review|choose|decide|advise)|your (call|choice|approval|go-?ahead|decision)|awaiting your|waiting for your|which (one|option|approach) (do|would|should)|sag(?:e|t)? (mir )?bescheid|bitte (bestätige|entscheide|wähle))\b/i;

/** One masked line for the UI and whether the message asks the user something. */
export function summarizeReply(msg) {
  if (typeof msg !== 'string' || !msg.trim()) return { asks: false, text: '' };
  // Only the start (first sentence) and the end (closing question) are ever looked at.
  const head = msg.slice(0, 2000);
  const tail = msg.length > 4000 ? msg.slice(-2000) : msg.slice(2000);
  const one = (s) => clip(maskText(clip(s, 1000)), MAX_NEED);
  const blocks = (t) => t.split(/\n\s*\n/).filter((p) => p.trim());
  const raw = blocks(msg.length > 2000 ? tail : head);
  const last = sentences(plain(raw.at(-1) ?? ''));
  // "Which one?" followed by a list of options: the question closes the paragraph before the list.
  const isList = raw.length > 1 && /^\s*([-*+]|\d+[.)])\s/m.test(raw.at(-1));
  const before = isList ? sentences(plain(raw.at(-2))).slice(-1) : [];
  const q = [...last].reverse().find(isQuestion) ?? before.find(isQuestion);
  if (q) return { asks: true, text: one(q) };
  const a = [...last].reverse().find((x) => ASKS.test(x)) ?? before.find((x) => ASKS.test(x));
  if (a) return { asks: true, text: one(a) };
  const first = sentences(plain(blocks(head)[0] ?? ''))[0] ?? '';
  return { asks: false, text: one(first) };
}

/* ------------------------------------------------------------ git branch */

const SMALL = 64 * 1024;
async function readSmall(file) {
  const fh = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(SMALL);
    const { bytesRead } = await fh.read(buf, 0, SMALL, 0);
    return buf.toString('utf8', 0, bytesRead);
  } finally { await fh.close(); }
}
const inside = (p, root) => {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Branch checked out in `cwd` and the GitHub repos ("owner/name", lower case) its remotes point to.
 * Reads only .git, HEAD, commondir and config, and only below `root` (symlinks resolved). Null otherwise.
 */
export async function gitInfo(cwd, root) {
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd) || typeof root !== 'string' || !root) return null;
  try {
    const realRoot = await fs.realpath(root);
    let dir = await fs.realpath(cwd);
    if (!inside(dir, realRoot)) return null;
    for (let i = 0; i < 40 && inside(dir, realRoot); i++) {
      const dotgit = path.join(dir, '.git');
      const st = await fs.stat(dotgit).catch(() => null);
      if (st) {
        let gitdir = dotgit;
        if (st.isFile()) {
          const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readSmall(dotgit));
          if (!m) return null;
          gitdir = await fs.realpath(path.resolve(dir, m[1]));
          if (!inside(gitdir, realRoot)) return null;
        }
        const head = /^ref: refs\/heads\/([A-Za-z0-9._/-]{1,200})\s*$/.exec(await readSmall(path.join(gitdir, 'HEAD')));
        if (!head) return null;
        let common = gitdir;
        const cd = await readSmall(path.join(gitdir, 'commondir')).catch(() => '');
        if (cd.trim()) {
          common = await fs.realpath(path.resolve(gitdir, cd.trim()));
          if (!inside(common, realRoot)) return null;
        }
        const config = await readSmall(path.join(common, 'config')).catch(() => '');
        const repos = [...config.matchAll(/^\s*url\s*=\s*\S*github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/gim)]
          .map((m) => m[1].toLowerCase());
        return { branch: head[1], repos };
      }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  } catch { /* unreadable: no branch */ }
  return null;
}

/** Notification types that mean "the agent waits for a human to decide something". */
const ANSWER_NOTIFICATIONS = new Set(['elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);
const GIT_TTL_MS = 30 * 1000;

export class AgentTracker {
  /** `gitRoot`: only working directories below it are checked for a git branch. */
  constructor(dataDir, { gitRoot = os.homedir() } = {}) {
    this.file = path.join(dataDir, 'agent-state.json');
    this.sessions = new Map();
    this.saveTimer = null;
    this.gitRoot = gitRoot;
    this.git = new Map(); // cwd -> { at, info }
  }

  /** Refreshes the cached branch of every live session's cwd (at most every GIT_TTL_MS). */
  async resolveGit(now = Date.now()) {
    const cwds = new Set([...this.sessions.values()].filter((s) => !s.ended && s.cwd).map((s) => s.cwd));
    for (const k of this.git.keys()) if (!cwds.has(k)) this.git.delete(k);
    await Promise.all([...cwds].map(async (cwd) => {
      const hit = this.git.get(cwd);
      if (hit && now - hit.at < GIT_TTL_MS) return;
      this.git.set(cwd, { at: now, info: await gitInfo(cwd, this.gitRoot) });
    }));
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
      for (const s of raw.sessions ?? []) {
        if (s && typeof s.id === 'string') this.sessions.set(s.id, { subagents: {}, ...s });
      }
    } catch { /* first run */ }
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(async () => {
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(this.file, JSON.stringify({ sessions: [...this.sessions.values()] }));
      } catch (err) { console.error('[agents] save failed', err.message); }
    }, 1000);
    this.saveTimer.unref?.();
  }

  /** Get or create a session; enforces MAX_SESSIONS by dropping the quietest one. */
  session(sid, now) {
    let s = this.sessions.get(sid);
    if (s) return s;
    if (this.sessions.size >= MAX_SESSIONS) {
      let oldest = null;
      for (const x of this.sessions.values()) if (!oldest || (x.lastEventAt ?? 0) < (oldest.lastEventAt ?? 0)) oldest = x;
      if (oldest) this.sessions.delete(oldest.id);
    }
    s = { id: sid, title: '', cwd: '', project: '', startedAt: now, lastEventAt: now, status: 'idle', task: '', activity: '', model: '', inTool: false, subagents: {}, ended: false, need: null, needText: '', needAt: null };
    this.sessions.set(sid, s);
    return s;
  }

  /** Get or create a subagent record (only for SubagentStart and tool events). */
  subagent(s, aid, type, now) {
    let sub = s.subagents[aid];
    if (!sub) {
      const ids = Object.keys(s.subagents);
      if (ids.length >= MAX_SUBAGENTS) {
        // Drop finished ones first, then the oldest.
        const victim = ids.find((k) => s.subagents[k].status === 'done') ?? ids[0];
        delete s.subagents[victim];
      }
      sub = s.subagents[aid] = { id: aid, type: clip(type, 40) || 'subagent', startedAt: now, lastEventAt: now, status: 'working', activity: 'Starting…', inTool: false };
    }
    if (type && clip(type, 40)) sub.type = clip(type, 40);
    sub.lastEventAt = now;
    return sub;
  }

  /** Apply one Claude Code hook payload. Returns false if it was ignored. */
  handle(ev, now = Date.now()) {
    if (!ev || typeof ev !== 'object') return false;
    const sid = id(ev.session_id);
    const kind = ev.hook_event_name;
    if (!sid || typeof kind !== 'string') return false;

    const s = this.session(sid, now);
    if (typeof ev.cwd === 'string' && ev.cwd && !s.cwd) {
      s.cwd = clip(ev.cwd, 300);
      s.project = base(ev.cwd) || 'project';
    }
    if (typeof ev.session_title === 'string' && ev.session_title.trim()) s.title = clip(ev.session_title, 40);
    s.lastEventAt = now;
    if (kind !== 'SessionEnd') { s.ended = false; delete s.endedAt; }
    const setNeed = (need, text = '') => { s.need = need; s.needText = need ? text : ''; s.needAt = need ? now : null; };

    // Events fired from inside a subagent carry agent_id (+ agent_type).
    const aid = id(ev.agent_id);
    const existing = aid ? s.subagents[aid] : null;
    if (existing) existing.lastEventAt = now;

    switch (kind) {
      case 'SessionStart': // only reachable with command hooks; harmless with http
        s.status = 'idle';
        if (typeof ev.model === 'string') s.model = clip(ev.model, 60);
        break;

      case 'UserPromptSubmit':
        s.task = summarizePrompt(ev.prompt) || s.task;
        s.status = 'working'; s.activity = 'Thinking…'; s.inTool = false;
        setNeed(null);
        break;

      case 'PreToolUse': {
        const what = describeTool(ev.tool_name, ev.tool_input);
        s.lastTool = { name: clip(ev.tool_name, 40), what };
        if (aid) {
          const sub = this.subagent(s, aid, ev.agent_type, now);
          sub.status = 'working'; sub.activity = what; sub.inTool = true;
        } else {
          s.status = 'working'; s.activity = what; s.inTool = true;
          setNeed(null);
        }
        break;
      }

      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (aid) {
          const sub = this.subagent(s, aid, ev.agent_type, now);
          sub.status = 'working'; sub.inTool = false;
        } else {
          s.status = 'working'; s.inTool = false;
        }
        // The tool ran, so any permission prompt was answered.
        if (s.need === 'permission') { setNeed(null); if (aid) s.status = 'working'; }
        break;

      case 'Notification': {
        const type = typeof ev.notification_type === 'string' ? ev.notification_type : '';
        if (type === 'permission_prompt' || (!type && s.status === 'working')) {
          const t = s.lastTool;
          const ask = t?.name ? `Allow ${t.name}: ${t.what}?` : clip(maskText(clip(ev.message, 500)), MAX_NEED);
          s.status = 'blocked'; s.activity = 'Waiting for permission';
          setNeed('permission', clip(maskText(ask), MAX_NEED) || 'Permission needed');
        } else if (ANSWER_NOTIFICATIONS.has(type)) {
          s.status = 'blocked'; s.activity = 'Waiting for your answer';
          setNeed('answer', clip(maskText(clip(ev.message, 500)), MAX_NEED) || 'Waiting for your answer');
        } else if (type === 'idle_prompt') {
          if (!s.need) setNeed('answer', 'Waiting for your input');
          s.status = s.need === 'answer' || s.need === 'permission' ? 'blocked' : 'idle';
          s.activity = s.need === 'done' ? 'Finished' : 'Waiting for your input';
        } else if (type === 'elicitation_complete' && s.need === 'answer') {
          setNeed(null); s.status = 'working'; s.activity = 'Thinking…';
        }
        // auth_*, quota_*, elicitation_complete, ... don't change what the agent is doing.
        break;
      }

      case 'SubagentStart': {
        if (!aid) break;
        const sub = this.subagent(s, aid, ev.agent_type, now);
        sub.status = 'working'; sub.activity = 'Starting…'; sub.inTool = false;
        delete sub.endedAt;
        break;
      }

      case 'SubagentStop':
        // Also fires for Claude Code's internal agents (prompt suggestions, /btw) that never
        // had a SubagentStart: only track agents we actually saw start.
        if (existing && existing.status !== 'done') {
          existing.status = 'done'; existing.activity = 'Finished'; existing.endedAt = now; existing.inTool = false;
        }
        break;

      case 'Stop': {
        s.inTool = false;
        const reply = summarizeReply(ev.last_assistant_message);
        if (reply.asks) {
          s.status = 'blocked'; s.activity = 'Waiting for your answer';
          setNeed('answer', reply.text);
        } else {
          s.status = 'idle'; s.activity = 'Finished';
          setNeed('done', reply.text);
        }
        break;
      }

      case 'StopFailure':
        s.status = 'blocked'; s.inTool = false;
        s.activity = `API error: ${clip(ev.error, 40) || 'unknown'}`;
        setNeed(null);
        break;

      case 'Interrupt':
        s.status = 'idle'; s.activity = 'Interrupted'; s.inTool = false;
        setNeed(null);
        break;

      case 'SessionEnd':
        s.ended = true; s.status = 'idle'; s.activity = 'Session ended'; s.endedAt = now; s.inTool = false;
        setNeed(null);
        for (const sub of Object.values(s.subagents)) {
          if (sub.status !== 'done') { sub.status = 'done'; sub.endedAt = now; sub.inTool = false; }
        }
        break;

      default:
        break;
    }
    this.scheduleSave();
    return true;
  }

  prune(now = Date.now()) {
    for (const [sid, s] of this.sessions) {
      if ((s.ended && now - (s.endedAt ?? now) > FORGET_ENDED_MS) || now - (s.lastEventAt ?? 0) > FORGET_STALE_MS) {
        this.sessions.delete(sid);
        continue;
      }
      for (const [aid, sub] of Object.entries(s.subagents ?? {})) {
        const stale = now - (sub.lastEventAt ?? 0) > FORGET_STALE_MS;
        if ((sub.status === 'done' && now - (sub.endedAt ?? now) > FORGET_SUB_MS) || stale) delete s.subagents[aid];
      }
    }
  }

  /**
   * AgentsData for the UI. Rooms are projects (working directories); the UI orders them.
   * `prs`: open pull requests awaiting review ({ number, branch, created }) in GitHub repo `repo`.
   */
  snapshot(now = Date.now(), { prs = [], repo = '' } = {}) {
    this.prune(now);
    const sessions = [...this.sessions.values()].sort((a, b) => (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));
    // Themed by name hash so a project keeps its colour.
    const rooms = [...new Set(sessions.map((s) => s.project))].sort((a, b) => a.localeCompare(b))
      .map((p) => ({ id: p, name: p, theme: THEMES[hashStr(p) % THEMES.length] }));
    const quiet = (x) => now - (x.lastEventAt ?? 0) > (x.inTool ? IDLE_IN_TOOL_MS : IDLE_AFTER_MS);

    const want = typeof repo === 'string' ? repo.toLowerCase() : '';
    const prOf = (s) => {
      const info = want && s.cwd ? this.git.get(s.cwd)?.info : null;
      if (!info || !info.repos.includes(want)) return null;
      return prs.find((p) => p && p.branch === info.branch) ?? null;
    };

    const agents = [];
    for (const s of sessions) {
      const status = s.status === 'working' && quiet(s) ? 'idle' : s.status;
      let need = s.ended ? null : s.need ?? null;
      if (need === 'permission' || need === 'answer') {
        if (status !== 'blocked') need = null;
      }
      let needText = need ? s.needText ?? '' : '';
      let needAt = need ? s.needAt ?? null : null;
      let pr = null;
      if (!s.ended && status === 'idle') {
        const open = prOf(s);
        if (open) {
          need = 'pr'; pr = open.number;
          needText = `PR #${open.number} waiting for your review`;
          needAt = Date.parse(open.created) || s.needAt || s.lastEventAt || null;
        }
      }
      agents.push({
        id: s.id,
        name: s.title || `Claude ${s.id.slice(0, 4)}`,
        kind: 'session',
        room: s.project,
        status,
        task: s.task || 'New session',
        activity: status === 'idle' && s.status === 'working' ? 'Quiet for a while' : s.activity,
        feature: s.project,
        progress: null,
        updated: ago(s.lastEventAt, now),
        lastEventAt: s.lastEventAt ?? null,
        ended: !!s.ended,
        need,
        needText,
        needAt,
        pr,
      });
      for (const sub of Object.values(s.subagents ?? {})) {
        if (sub.status === 'done') continue;
        agents.push({
          id: `${s.id}:${sub.id}`,
          name: sub.type,
          kind: 'subagent',
          parent: s.id,
          room: s.project,
          status: quiet(sub) ? 'idle' : 'working',
          task: sub.activity || 'Working',
          activity: sub.activity,
          feature: s.project,
          progress: null,
          updated: ago(sub.lastEventAt, now),
          lastEventAt: sub.lastEventAt ?? null,
        });
      }
    }

    return {
      source: 'claude-code-hooks',
      lastEventAt: sessions[0]?.lastEventAt ?? null,
      rooms,
      agents,
    };
  }
}

function hashStr(str) {
  let h = 7;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

function ago(t, now) {
  if (!t) return '–';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}
