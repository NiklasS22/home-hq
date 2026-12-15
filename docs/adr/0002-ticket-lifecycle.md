# 0002. Every change is a GitHub issue that moves through stage labels

- Status: Accepted
- Date: 2026-12-15

## Context

Home HQ is built by many Claude Code sessions in parallel, coordinated by an orchestrator session, with one person
as product owner. Sessions crash, hit token limits or get archived. Work tracked only in a session's context, or in
local files like `STATUS.md`, is lost or invisible to the next session.

## Decision

Every idea or bug becomes a GitHub issue (a ticket). GitHub holds all state: the issue, its labels, its comments and
the linked branch and pull request. A ticket moves through these stages, each a `stage:*` label (exactly one at a
time):

| Stage | Label | Who | What happens | Leaves when |
| --- | --- | --- | --- | --- |
| Idea | `stage:idea` | anyone | Issue from the Idea or Bug form | orchestrator picks it for refinement |
| Refine | `stage:refine` | refiner | Writes the refined ticket into the issue: user story, acceptance criteria, out of scope, risks, size, affected areas; a short design note for size L | refinement is posted |
| Ready | `stage:ready` | **product owner** | Reads and approves. **Gate:** only the product owner sets `stage:ready` | orchestrator starts a developer |
| Build | `stage:build` | developer | Own worktree and branch `claude/<name>`, draft PR with `Closes #N` after the first meaningful commit, frequent commits and pushes | PR is marked ready for review |
| Verify | `stage:verify` | CI + reviewer | Workflow `CI` must be green; reviewer checks the acceptance criteria and the rules in `CLAUDE.md` and ADRs; findings go back to the developer | CI green and reviewer satisfied |
| Review | `stage:review` | **product owner** | Approves (squash-merge), requests changes or rejects in Home HQ's Feature review card. **Gate.** | merged or closed |
| Deploy | — | orchestrator | Home HQ update and restart with the merged change | Home HQ runs the change |
| Done | `stage:done` | orchestrator | Issue closed (by `Closes #N` on merge) | — |

Rules:

- **Gates:** nothing enters Build without `stage:ready` set by the product owner, and only the product owner merges.
  Agents never approve their own work.
- **WIP limit:** at most 3 tickets in `stage:build` at once. Finish or unblock before starting more.
- **Roles:** the orchestrator dispatches sessions and moves tickets between roles; the refiner and reviewer only
  write to the issue or PR; the developer is the only role that writes code for its ticket.
- **Models:** refine and review run on a cheaper model (Sonnet, or Haiku for size S); build runs on the strongest
  model. The orchestrator may raise the model for a hard ticket.
- **Durability:** a session posts a short status comment on the issue when it starts, at each milestone and before
  it stops: what is done, the next step, open questions. Code is pushed, not left in a local worktree. A new
  session must be able to resume from the issue, its last status comment and the linked PR alone. No secrets or
  personal data in issues, comments or PRs.
- Labels and their colours come from `scripts/setup-labels.ps1`; `type:*` and `size:*` labels sit beside the stage.

## Consequences

- Any session can pick up any ticket after a crash; no `STATUS.md` or session-local notes are needed.
- The product owner sees all work and its stage on GitHub and in Home HQ.
- More GitHub traffic (labels, comments). Phase 2 adds an Ideas/Board tab in Home HQ and headless dispatch on top
  of the same labels.
