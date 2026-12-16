# 0003. Server core: composition root, settings store and pluggable integrations

- Status: Accepted
- Date: 2026-12-16

## Context

The API grew as one `index.js` that read every setting from `process.env`, built every subsystem at module level
and registered every route. GitHub, Zigbee2MQTT and the router could only be configured in `.env` (often through
PowerShell scripts) and needed a restart. The goal (epic #38) is a Home HQ that starts with zero setup and is then
configured inside the app, and that can take more integrations later (other home servers as "nodes") without
touching the core.

## Decision

### Layers

```
index.js            entry point: bootstrap config, createApp(), listen
app.js              composition root: builds every dependency once and passes it in
config/bootstrap.js the only reader of process.env
config/settings.js  settings store (server/data/settings.json)
integrations/       registry, field schema, network helpers, one adapter per integration
http/               one Express router per domain, given its dependencies as arguments
github.js, zigbee.js, router.js, …  domain code; takes its configuration as arguments
```

- Only `config/bootstrap.js` reads `process.env`. Everything else gets values or objects passed in (dependency
  inversion: routers depend on small interfaces such as "the current Zigbee client", not on modules that find their
  own config).
- `app.js` is the one place that knows the concrete classes. Tests build the app with a fake auth layer and a
  temporary data dir.
- Routers live in `server/src/http/<domain>.js` and export `xxxRouter(deps)`.

### Configuration layers

1. **Bootstrap** (`.env` / environment): what the server needs before it can serve anything: port, Keycloak, data
   and workspace folders, hook token. Read once at start.
2. **Settings store** (`server/data/settings.json`): integration values entered in the app.
3. **Environment overrides**: an integration's environment variables (for example `GITHUB_TOKEN`) still work and win
   over the settings store. Such an integration reports `configuredBy: 'env'` and the API refuses to change it
   (409); the UI shows it read-only. A field-by-field mix would make it unclear which value is in use.

### Settings store

- One JSON file, written atomically (temp file in the same folder, `fsync`, rename) and serialised through one
  write queue.
- Values are validated against the integration's field schema before they are stored or applied.
- Secret fields are encrypted at rest with AES-256-GCM. The 256-bit key is generated on first use in
  `server/data/settings.key` (mode 0600 on POSIX; on Windows the file's ACL is limited to the current user where
  `icacls` allows it). Both files are in `server/data/`, which is gitignored and must be backed up together.
- Secrets are write-only through the API: reads return `{ set: true|false }`; in a write, an omitted key keeps the
  stored value and `null` clears it. Secrets are never logged.

### Integrations (ports and adapters)

Every integration is an adapter that implements one interface:

```js
{
  id, name, description, category,       // 'core' | 'network' | 'devices' | 'development' | 'nodes'
  schema: { fields },                    // drives validation and the settings form
  guide,                                 // optional step-by-step setup guide (markdown)
  env: { fieldKey: 'ENV_VAR' },          // environment overrides
  status(),                              // { status, message? } from the live state
  test(values),                          // { ok, message, details? } without applying anything
  configure(values),                     // apply effective values: stop, rebuild, start
  start(), stop(),
}
```

`integrations/registry.js` owns the adapters. It merges stored values with environment overrides, validates,
saves, and calls `configure()` so a saved config applies at once (hot reconfigure, no restart). Adapters can be
registered and unregistered at runtime (ids may contain `:`, e.g. `node:<id>` from ADR 0004). Adapters keep their
live client behind a getter (`adapter.client`), so routes always use the current one after a reconfigure.

"Test connection" uses user-entered addresses, so it only allows `http`/`https` (`ws`/`wss` for Zigbee2MQTT), has a
short timeout, never sends secrets to another origin and does not follow redirects to another host. Writes and
tests need the `admin` role.

### Setup status

`GET /api/setup/status` lists what is still to do (an admin account, then the optional integrations) so the web app
can guide a new installation. Its items come from the registry, so a new integration shows up without changes here.

The endpoints and types are described in [docs/api/integrations.md](../api/integrations.md).

## Consequences

- Adding an integration means one adapter file and one line in `app.js`; no route or setup code changes.
- `github.js` still keeps its caches at module level; its configuration is now passed in with `configureGithub()`.
  Turning it into an instance is a separate refactor.
- Losing `settings.key` makes stored secrets unreadable: the affected integrations show an error and need their
  secrets entered again. Restore both files together from a backup.
- `.env` setups keep working unchanged; moving a value into the app means removing it from `.env` first.
