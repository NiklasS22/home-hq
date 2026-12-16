# Home HQ web app

React 19 + Vite + TypeScript. Signs in with Keycloak and talks to the Express API in `../server`.

## Structure

| Path | What |
| --- | --- |
| `src/App.tsx` | Top bar, tabs and the dashboard layout |
| `src/lib/` | `auth.ts` (Keycloak), `http.ts` (`api()`, `send()`, `resource()`), `usePoll.ts`, `shared.ts` (one poll shared by many components), `markdown.tsx` |
| `src/ui/` | UI kit: `Card`, `Button`, `Field`, `SchemaForm`, `Wizard`/`Stepper`, `StatusPill`, `EmptyState`, `Callout`; styles in `ui.css` (prefix `ui-`) |
| `src/features/<domain>/` | One folder per domain: components, `api.ts` (the only place with API paths), `types.ts`, CSS |
| `src/features/setup/` | Setup tab: checklist, integrations rendered from their schema, guides, `NotConfigured` empty states and `SetupButton` links |

Components call their feature's `api.ts`, never `api()` with a path. Reads are `resource()`s for `usePoll`;
writes are functions returning promises.

## Develop

```bash
npm ci
npm run dev                                   # proxies /api to http://localhost:3001
HQ_API=http://localhost:8088 npm run dev      # or to a running Home HQ
```

`/tests/app.html` on the dev server runs the whole app against a stubbed API and login, as a fresh install
(`?server=new` adds the integrations API, `?admin=0` signs in without the admin role).

## Checks

```bash
npx tsc -p tsconfig.app.json --noEmit
npm run lint
npm test              # unit tests (node --test)
npm run test:browser  # Playwright, uses tests/*.html fixtures
npm run build
```
