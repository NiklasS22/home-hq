# Working in this repo (instructions for AI agents)

Home HQ is a self-hosted home dashboard. Its "Feature review" card shows the pull requests you open here, and a
person approves (squash-merges), requests changes or rejects (closes) them from the dashboard. Work accordingly.

## Git and pull requests

- Never push to `main` and never merge your own PR. Home HQ reviews and squash-merges.
- Start from an up-to-date `main` and create a branch `claude/<short-feature-name>` (lowercase, hyphens),
  e.g. `claude/services-health-badges`.
- Small, focused commits with clear messages. One feature or fix per branch/PR.
- Open a PR against `main` with:
  - a clear, short title (it is the card title in the dashboard);
  - a body that starts with a one-paragraph summary, followed by `- ` bullet highlights (the dashboard shows
    the paragraph as the summary and the bullets as highlights). Example:

    ```
    Adds a health badge to every service link so broken services stand out.

    - Probes each service URL from the API every 30 s
    - Green/red dot with response time in the tooltip
    - No new dependencies
    ```
- If changes are requested, push more commits to the same branch; don't open a new PR.
  - Labelled `needs-rebase` (the PR conflicts with `main`): merge `origin/main` into the branch (or rebase, but
    never force-push over someone else's commits), resolve the conflicts, rerun the checks below and push to the
    same branch.

## Before opening a PR

```bash
cd web && npx tsc -p tsconfig.app.json --noEmit     # must pass
cd server && node --check src/index.js              # for every server file you touched
```

## Secrets and personal data

- Never commit secrets or personal data: `.env`, `.local/`, `server/data/`, tokens, passwords, API keys,
  real email addresses, home addresses or anything from the workspace folder that is personal.
- Never print or log secrets (`GITHUB_TOKEN`, `HOME_HQ_HOOK_TOKEN`, Keycloak passwords) and don't read `.env`.
  Use `.env.example` for new settings, with an empty value and a comment.
- Scripts that need a secret from the user prompt for it (`Read-Host -AsSecureString`) and write it to `.env`.

## Project map

| Path | What |
| --- | --- |
| `web/` | React 19 + Vite + TypeScript SPA. `src/App.tsx` layout, `src/components/*` cards, `src/types.ts` shared API types, `src/auth.ts` Keycloak login + `api()` helper, `src/usePoll.ts` polling hook, `src/index.css` theme variables |
| `server/` | Express 5 API (ESM). `src/index.js` routes + Keycloak token check, `src/agents.js` live Claude Code sessions from hooks, `src/github.js` PRs/commits for reviews and git flow, `seed/` demo data (`DEMO_DATA=true`) |
| `keycloak/realm-home.json` | Keycloak realm `home` (client `home-dashboard`, realm roles `user`, `admin`) |
| `scripts/` | Windows helpers: `setup-github.ps1`, `create-admin.ps1`, `install-claude-hooks.ps1` |
| `start.ps1`, `stop.ps1` | Run on Windows without Docker (portable Java + Keycloak in `.local\`) |
| `docker-compose.yml` | Run with Docker (Postgres, Keycloak, API, nginx web) |
| `workspace/` | Example folder shown in the file inspector |
| `docs/adr/` | Architecture decision records: accepted rules for this repo (`README.md` explains numbering and template) |

Style: match the existing code (Card component, CSS variables, class prefixes per card such as `ag-`, `rv-`,
`gt-`, lucide-react icons). PowerShell scripts must work in Windows PowerShell 5.1 and pwsh 7. Avoid new npm
dependencies unless essential.

### Code comments

See [ADR 0001](docs/adr/0001-code-comments.md).

- Comments describe the code as it is now, for a future reader. Write one only for a non-obvious why, an external
  constraint (GitHub API, Keycloak, Claude Code hooks) or a security/privacy reason; one line where possible.
- No history or story of the change ("now we…", "fixed…", "changed to…"), no reasoning or doubts, nothing
  addressed to the reviewer: that goes in the commit message or PR body.
- Don't restate what the code plainly does. No commented-out code, no `TODO` without a GitHub issue link.
- Short JSDoc on exported functions, types and fields is fine when it adds what the name and type don't say.
