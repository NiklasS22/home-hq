# Integrations and setup API

How the web app configures integrations (GitHub, Zigbee2MQTT, the router, later other home servers) and finds out
what is left to set up. Architecture: [ADR 0003](../adr/0003-server-core-integrations.md).

All routes need a Keycloak access token of an account with the realm role `user` or `admin`. Writes, `test` and
checks need `admin`.

## Endpoints

| Method | Path | Body | Returns | Role |
| --- | --- | --- | --- | --- |
| GET | `/api/integrations` | | `IntegrationSummary[]` | user |
| GET | `/api/integrations/:id` | | `IntegrationDetail` | user |
| PUT | `/api/integrations/:id` | `{ values }` | `IntegrationDetail` | admin |
| POST | `/api/integrations/:id/test` | `{ values? }` | `TestResult` | admin |
| POST | `/api/integrations/:id/checks/:check` | `{ values? }` | `CheckResult` | admin |
| DELETE | `/api/integrations/:id` | | `IntegrationDetail` (back to unconfigured) | admin |
| GET | `/api/integrations/:id/discover` | | `{ networks: { id, label }[] }` (404 without discovery) | admin |
| POST | `/api/integrations/:id/discover` | `{ networks: string[] }` | `DiscoveryResult` | admin |
| GET | `/api/setup/status` | | `{ complete, items: SetupItem[] }` | user |

### First run (no login)

While no account has the `admin` role, these routes work without a token. Writes need the one-time setup code that
`start.ps1` (or `scripts\doctor.ps1 -SetupCode`, or `node src/cli/setup-code.js`) issues; only its SHA-256 is stored,
in `DATA_DIR/first-run.json`. Once an admin exists (created here or found in Keycloak) the flow is closed for good:
writes answer 410 and no new codes are issued.

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| GET | `/api/setup/first-run` | | `{ state: 'needed', codeIssued } \| { state: 'done' } \| { state: 'unavailable', message }` |
| POST | `/api/setup/first-run/code` | `{ code }` | `{ ok: true }` (checks the code, does not use it up) |
| POST | `/api/setup/first-run/admin` | `{ code, username, email, firstName, lastName, password }` | 201 `{ username }` |

Errors carry `{ error, code }`: 401 `bad_code`, 429 `rate_limited` (with `Retry-After`; 5 wrong codes per address and
20 overall per 15 minutes, even the right code waits), 400 `invalid` with `fields`, 409 `taken` or `busy`, 410 `done`,
502/503 when Keycloak fails. The admin is created through the `home-hq-users` service account with the realm roles
`user` and `admin`.

## Types

```ts
type Category = 'core' | 'network' | 'devices' | 'development' | 'nodes';
type Status = 'unconfigured' | 'ok' | 'warning' | 'error' | 'disabled';

interface IntegrationSummary {
  id: string; name: string; description: string; category: Category;
  status: Status; message?: string;
  configuredBy: 'app' | 'env' | null;   // env = set in .env, read-only in the UI
}

interface IntegrationDetail extends IntegrationSummary {
  schema: { fields: Field[] };
  values: Record<string, unknown>;      // secret fields: { set: boolean }
  guide?: GuideStep[];
}

interface Field {
  key: string; label: string;
  type: 'text' | 'url' | 'secret' | 'number' | 'select' | 'boolean' | 'host';
  required?: boolean; help?: string; placeholder?: string; default?: unknown;
  options?: { value: string; label: string }[]; min?: number; max?: number;
}

interface GuideStep {
  title: string; body: string /* markdown */;
  check?: string;   // 'test' = Test connection; any other value = POST .../checks/:check
  watch?: number;   // seconds: re-run the check this often while it is pending
  discover?: boolean;                    // step offers the opt-in network search below
  link?: { label: string; href: string } // in-app link (#...), e.g. '#devices/register'
}

interface CheckResult {
  ok: boolean; message: string;
  pending?: boolean;                 // not failed, still waiting (e.g. for the first log line)
  details?: Record<string, unknown>;
  fill?: Record<string, unknown>;    // suggested form values; applied only when the owner accepts them
  command?: string;                  // one command to copy and run, e.g. in an administrator PowerShell
}

interface TestResult {
  ok: boolean; message: string;
  checks?: { id: string; label: string; ok: boolean | null /* null = not tried */; message?: string }[];
  details?: Record<string, unknown>
}

// Discovery: networks are ids from GET (`localhost` or private IPv4 networks of /24 or smaller), at most 2 per
// search, one search at a time (409). Only fixed ports per integration, short timeouts.
interface DiscoveryResult { found: { label: string; values: Record<string, unknown> }[]; scanned: number; ms: number }

interface SetupItem {
  id: string; title: string; description: string; done: boolean; required: boolean;
  integration?: string; href?: string;
}
```

## Rules

- **Secrets are write-only.** GET returns `{ set: true|false }` for a secret field. In PUT and test, an omitted key
  keeps the stored value and `null` clears it.
- **Changing an address needs the secrets again.** When a PUT or test changes a `url` or `host` field, every stored
  secret of that integration must be sent again (400 with `fields` otherwise), so a stored token never goes to a
  new host.
- **Environment variables win.** An integration with any of its variables set in `.env` shows `configuredBy: 'env'`;
  PUT and DELETE answer 409.
- **Saving applies at once.** A valid PUT stores the values and reconfigures the running integration; no restart.
- **Errors.** 400 `{ error, fields? }` with a message per field key for invalid values; 404 for an unknown id; 403
  without the admin role. `test` never throws for a failed connection: it answers `{ ok: false, message }`, and for
  invalid values `details.fields`.
- **Guide step checks** are read-only probes named by a guide step (adapter `checks[id](values)`); unsaved values
  are merged like in `test`, invalid ones answer `{ ok: false, details.fields }`, an unknown check is 404. The web app
  runs a step's check when the step opens. The API never runs elevated: anything that needs administrator rights is
  returned as a `command` for the owner.
- **Test connection** only allows `http`/`https` (`ws`/`wss` for Zigbee2MQTT), times out after a few seconds and
  does not follow redirects to another host.

## Integrations

| id | Category | Fields | Environment variables |
| --- | --- | --- | --- |
| `github` | development | `repo`, `token` (secret), `api` | `GITHUB_REPO`, `GITHUB_TOKEN`, `GITHUB_API` |
| `zigbee2mqtt` | devices | `url`, `token` (secret) | `ZIGBEE2MQTT_URL`, `ZIGBEE2MQTT_TOKEN` |
| `router` | network | `routerIp`, `snmpCommunity` (secret), `snmpInterval`, `wanIf`, `syslogPort`, `syslogBind` | `ROUTER_IP`, `ROUTER_SNMP_COMMUNITY`, `ROUTER_SNMP_INTERVAL`, `ROUTER_WAN_IF`, `ROUTER_SYSLOG_PORT`, `ROUTER_SYSLOG_BIND` |

An integration is `unconfigured` until its essential values are set: `repo` and `token` for GitHub, `url` for
Zigbee2MQTT, an SNMP community or a syslog port for the router.

## Setup status

`items` starts with `admin` (an account with the `admin` role exists, `required: true`), followed by one optional
item per integration (`required: false`, `done` when its status is `ok`). `complete` is true when every required item
is done.

## Example

```http
PUT /api/integrations/github
Content-Type: application/json

{ "values": { "repo": "octocat/home-hq", "token": "github_pat_…" } }
```

```json
{
  "id": "github", "name": "GitHub", "category": "development", "status": "warning",
  "message": "Checking the connection…", "configuredBy": "app",
  "schema": { "fields": [ { "key": "repo", "label": "Repository", "type": "text", "required": true } ] },
  "values": { "repo": "octocat/home-hq", "token": { "set": true }, "api": "https://api.github.com" }
}
```
