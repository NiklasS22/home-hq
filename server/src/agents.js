// Live agent state built from Claude Code hook events.
// Claude Code POSTs each hook's JSON input to /api/agent-events (an "http" hook, see
// scripts/install-claude-hooks.ps1). We keep a small in-memory model of sessions and their
// subagents, persist it to DATA_DIR so a restart doesn't blank the dashboard, and expose it
// in the AgentsData shape the UI already understands.
//
// Privacy: we only ever keep short, one-line, clipped strings (prompt summary, tool
// description, file base names). Tool outputs (tool_response, error), file contents,
// last_assistant_message and transcript paths are never read or stored.
//
// Hook input reference: https://code.claude.com/docs/en/hooks.md
// Note: SessionStart only supports command/mcp_tool hooks, so with http hooks a session
// first appears on its first UserPromptSubmit (or tool event).
import fs from 'node:fs/promises';
import path from 'node:path';

const THEMES = ['teal', 'violet', 'amber', 'blue'];
const IDLE_AFTER_MS = 2 * 60 * 1000;          // working -> idle if no event for 2 min
const IDLE_IN_TOOL_MS = 15 * 60 * 1000;       // ...but allow long-running tools (builds, tests)
const FORGET_ENDED_MS = 15 * 60 * 1000;       // drop ended sessions after 15 min
const FORGET_STALE_MS = 6 * 60 * 60 * 1000;   // drop silent sessions after 6 h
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

/** Notification types that mean "the agent waits for a human to decide something". */
const BLOCKING_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

export class AgentTracker {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'agent-state.json');
    this.sessions = new Map();
    this.completedToday = { day: today(), count: 0 };
    this.saveTimer = null;
  }

  async load() {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
      for (const s of raw.sessions ?? []) {
        if (s && typeof s.id === 'string') this.sessions.set(s.id, { subagents: {}, ...s });
      }
      if (raw.completedToday?.day === today()) this.completedToday = raw.completedToday;
    } catch { /* first run */ }
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(async () => {
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(this.file, JSON.stringify({ sessions: [...this.sessions.values()], completedToday: this.completedToday }));
      } catch (err) { console.error('[agents] save failed', err.message); }
    }, 1000);
    this.saveTimer.unref?.();
  }

  bumpCompleted() {
    if (this.completedToday.day !== today()) this.completedToday = { day: today(), count: 0 };
    this.completedToday.count++;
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
    s = { id: sid, title: '', cwd: '', project: '', startedAt: now, lastEventAt: now, status: 'idle', task: '', activity: '', model: '', inTool: false, subagents: {}, ended: false };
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
        break;

      case 'PreToolUse': {
        const what = describeTool(ev.tool_name, ev.tool_input);
        if (aid) {
          const sub = this.subagent(s, aid, ev.agent_type, now);
          sub.status = 'working'; sub.activity = what; sub.inTool = true;
        } else {
          s.status = 'working'; s.activity = what; s.inTool = true;
        }
        break;
      }

      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (aid) {
          const sub = this.subagent(s, aid, ev.agent_type, now);
          sub.status = 'working'; sub.inTool = false;
        } else {
          // A permission prompt that got answered ends up here: back to work.
          s.status = 'working'; s.inTool = false;
        }
        break;

      case 'Notification': {
        const type = typeof ev.notification_type === 'string' ? ev.notification_type : '';
        if (BLOCKING_NOTIFICATIONS.has(type) || (!type && s.status === 'working')) {
          s.status = 'blocked'; s.activity = clip(ev.message) || 'Needs your attention';
        } else if (type === 'idle_prompt') {
          s.status = 'idle'; s.activity = 'Waiting for your input';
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
        // had a SubagentStart: only count agents we actually saw start.
        if (existing && existing.status !== 'done') {
          existing.status = 'done'; existing.activity = 'Finished'; existing.endedAt = now; existing.inTool = false;
          this.bumpCompleted();
        }
        break;

      case 'Stop':
        s.status = 'idle'; s.activity = 'Waiting for you'; s.inTool = false;
        this.bumpCompleted();
        break;

      case 'StopFailure':
        s.status = 'blocked'; s.inTool = false;
        s.activity = `API error: ${clip(ev.error, 40) || 'unknown'}`;
        break;

      case 'Interrupt':
        s.status = 'idle'; s.activity = 'Interrupted'; s.inTool = false;
        break;

      case 'SessionEnd':
        s.ended = true; s.status = 'idle'; s.activity = 'Session ended'; s.endedAt = now; s.inTool = false;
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

  /** AgentsData for the UI. Rooms are projects (working directories), most recent first. */
  snapshot(now = Date.now()) {
    this.prune(now);
    const sessions = [...this.sessions.values()].sort((a, b) => (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));
    // Rooms: the 4 most recently active projects, preferring ones with a live session.
    const roomIds = [];
    for (const s of [...sessions.filter((x) => !x.ended), ...sessions.filter((x) => x.ended)]) {
      if (!roomIds.includes(s.project)) roomIds.push(s.project);
    }
    // Sorted by name and themed by name hash so rooms don't jump around on every event.
    const rooms = roomIds.slice(0, 4).sort((a, b) => a.localeCompare(b))
      .map((p) => ({ id: p, name: p, theme: THEMES[hashStr(p) % THEMES.length] }));
    const quiet = (x) => now - (x.lastEventAt ?? 0) > (x.inTool ? IDLE_IN_TOOL_MS : IDLE_AFTER_MS);

    const agents = [];
    for (const s of sessions) {
      const status = s.status === 'working' && quiet(s) ? 'idle' : s.status;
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
        ended: !!s.ended,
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
        });
      }
    }

    return {
      source: 'claude-code-hooks',
      lastEventAt: sessions[0]?.lastEventAt ?? null,
      rooms,
      agents,
      stats: { completed: this.completedToday.day === today() ? this.completedToday.count : 0 },
    };
  }
}

function hashStr(str) {
  let h = 7;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

function today() { return new Date().toISOString().slice(0, 10); }

function ago(t, now) {
  if (!t) return '–';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}
