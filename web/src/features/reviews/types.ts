export type Proposal = {
  id: string; title: string; summary: string; agent: string; branch: string; created: string;
  diff: { files: number; additions: number; deletions: number };
  checks: { name: string; ok: boolean | null }[];
  highlights: string[]; preview: string;
  status: 'pending' | 'approved' | 'changes_requested' | 'rejected';
  decision: { by: string; at: string; comment: string } | null;
  /** GitHub data only. */
  number?: number; url?: string; draft?: boolean; mergeable?: boolean | null; base?: string;
  /** Head commit shown in the card; approving merges exactly this commit. */
  headSha?: string;
  /** Opened from a fork, i.e. by someone outside the repository. */
  external?: boolean;
  /** Pending again because of commits newer than the last changes-requested comment. */
  revised?: boolean;
  /** Open PRs only: behind = main moved on without conflicts, dirty = conflicts, unknown = GitHub still computing. */
  mergeState?: MergeState | null;
  /** Labelled needs-rebase: the agent was asked to bring the branch up to date and resolve conflicts. */
  needsRebase?: boolean;
};
export type MergeState = 'clean' | 'behind' | 'dirty' | 'blocked' | 'unstable' | 'draft' | 'unknown';
export type ReviewsData = {
  /** 'github' = live pull requests, 'demo' = seed mock data. */
  source?: 'github' | 'demo';
  repo?: string;
  /** Present when GitHub is not configured or failed; the UI shows it as a hint. */
  warning?: string;
  /** Whether the signed-in user may approve/reject (realm role "admin"). */
  canDecide?: boolean;
  proposals: Proposal[];
  /** The server answered from its last result and is refreshing from GitHub in the background. */
  updating?: boolean;
  refreshedAt?: string;
};
