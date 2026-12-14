# 0001. Code comments describe the code, not the change

- Status: Accepted
- Date: 2026-12-14

## Context

Most of Home HQ is written by Claude agents that open pull requests, and a person reviews them in the dashboard.
Agents have been leaving "thinking aloud" comments in the code: the story of the change, the agent's reasoning,
or explanations aimed at the reviewer. Once the PR is merged, these comments no longer match anything a reader
can see, they go stale with the next change, and they bury the few comments that matter.

## Decision

Comments describe the code as it is now, for a future reader of that code.

Write a comment only for what the code can't say itself:

- why something non-obvious is done;
- an external constraint or quirk (GitHub API, Keycloak, Claude Code hooks, …);
- a security or privacy reason.

Keep it to one line where possible.

Not allowed:

- the history or story of a change ("the agent pushed…", "now we…", "fixed…", "changed to…");
- the author's reasoning or doubts ("I think…", "not sure if…", "this should work because…");
- explanations addressed to the reviewer;
- restating what the code plainly does;
- commented-out code;
- `TODO`s without a link to a GitHub issue.

Reasoning, history and explanations for the reviewer go in the commit message or the PR body.

Short JSDoc on exported functions, types and fields is fine when it adds information that isn't already in the
name or type (units, accepted values, side effects).

### Example

Bad: tells the story of the change and explains the reasoning.

```js
// The agent pushed after changes were requested: the pull request is back up for review. The label is only
// removed by the next decision (GETs never write to GitHub), so derive the state from the commit time.
let revised = false;
```

Good: one line about the constraint that makes the code look odd.

```js
// GETs never write to GitHub, so the label lingers until the next decision: a newer commit means "revised".
let revised = false;
```

No comment at all is fine too, when the names and the surrounding code make the intent clear.

## Consequences

- Comments stay true as long as the code they sit on, and the ones that remain carry weight.
- Agents have to put their explanations in commit messages and PR bodies, where the reviewer reads them anyway.
- Reviews treat story, reasoning and reviewer-directed comments as a requested change.
- Existing comments that break this rule are cleaned up separately; new code follows it from now on.
