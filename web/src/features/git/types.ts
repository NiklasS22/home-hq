export type Branch = {
  name: string; lane: number; color: string; feature?: string; stage?: string;
  /** GitHub data only. */
  merged?: boolean; pr?: number; url?: string;
};
export type Commit = { id: string; branch: string; parents: string[]; msg: string; author: string; at: string; tag?: string; url?: string };
export type GitData = {
  source?: 'github' | 'demo'; warning?: string; url?: string;
  repo: string; head: { branch: string; commit: string }; stages: string[]; branches: Branch[]; commits: Commit[];
  /** Deployed is derived from release tags; `configured: false` when the repo has none yet. */
  deploy?: { configured: boolean };
};
