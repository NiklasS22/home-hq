# Architecture decision records

An ADR records one decision for this repo: what was decided, why, and what follows from it. Agents and people
working here follow accepted ADRs.

## Numbering

- Files are named `NNNN-short-title.md`: a four-digit number, then the title in lowercase with hyphens, e.g.
  `0001-code-comments.md`.
- Take the next free number. Numbers are never reused, and ADRs are not deleted.
- To change a decision, write a new ADR, set the old one's status to `Superseded by NNNN` and link the new one.

## Template

```markdown
# NNNN. Title

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD

## Context

What problem or situation makes a decision necessary.

## Decision

What we do from now on. Short and concrete.

## Consequences

What gets easier or harder, and what has to change because of it.
```

## Index

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-code-comments.md) | Code comments describe the code, not the change | Accepted |
| [0002](0002-ticket-lifecycle.md) | Every change is a GitHub issue that moves through stage labels | Accepted |
| [0003](0003-server-core-integrations.md) | Server core: composition root, settings store and pluggable integrations | Accepted |
| [0004](0004-home-server-nodes.md) | Home-server nodes join Home HQ and pull their configuration | Accepted |
