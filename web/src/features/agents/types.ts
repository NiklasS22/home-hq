export type Room = { id: string; name: string; theme: 'teal' | 'violet' | 'amber' | 'blue' };
export type Agent = {
  id: string; name: string; room: string; status: 'working' | 'idle' | 'blocked';
  task: string; feature: string;
  /** 0..1, or null when unknown (live Claude Code sessions don't report progress). */
  progress: number | null;
  updated: string;
  /** Live data only: a top-level Claude Code session or one of its subagents. */
  kind?: 'session' | 'subagent';
  parent?: string;
  /** Live data only: what it is doing right now, e.g. "Editing App.tsx". */
  activity?: string;
  /** Live data only: epoch ms of the last hook event, for ordering. */
  lastEventAt?: number | null;
  ended?: boolean;
  /**
   * Live data only: what the session waits for. permission = a permission prompt, answer = it asked a question,
   * pr = its branch has an open PR awaiting review, done = finished and asked nothing.
   */
  need?: 'permission' | 'answer' | 'pr' | 'done' | null;
  /** One line from the session, untrusted: render as plain text only. */
  needText?: string;
  /** Epoch ms since when it waits (for pr: when the PR was opened). */
  needAt?: number | null;
  /** Pull request number when need is "pr". */
  pr?: number | null;
};
export type AgentsData = {
  /** 'claude-code-hooks' = live, 'demo' = seed mock data. */
  source?: 'claude-code-hooks' | 'demo';
  lastEventAt?: number | null;
  rooms: Room[]; agents: Agent[];
};
