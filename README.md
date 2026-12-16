# Home HQ

A self-hosted dashboard for the smart home setup: a login-protected dashboard with

- **Agent HQ** (top left): pixel-art office rooms showing your live Claude Code sessions and subagents (via Claude Code hooks).
- **Feature review** (top right): open pull requests of your GitHub repo, with approve (squash merge) / request changes / reject (close).
- **File inspector** (bottom left): browse and edit files in a workspace folder, with a full-screen mode (Ctrl/Cmd+S saves).
- **Git flow** (bottom right): branches and commits of the GitHub repo, feature pipeline (Proposed → Building → In review → Merged → Deployed), commit graph and "you are here" marker.
- **Local services** (scroll down): links to home services with a reachability dot, driven by `workspace/config/services.json`.
- **Control** tab: placeholder ("To be developed").

Set `DEMO_DATA=true` in `.env` to show the old mock data (seed files in `server/seed/`) instead of live data. The service links are placeholders.

## Stack

| Service | What | Port |
| --- | --- | --- |
| `web` | React + Vite SPA served by nginx, proxies `/api` | 8088 |
| `api` | Node/Express. Checks Keycloak tokens, serves data, reads/writes the workspace folder | internal |
| `keycloak` | Login, registration, user management (realm `home`) | 8080 |
| `keycloak-db` | Postgres for Keycloak | internal |

## First start (Windows)

Nothing to install first: no Docker, no VM, not even Node.js.

1. Get the code: `git clone https://github.com/NiklasS22/home-hq.git` (or download the ZIP from GitHub and unpack it).
2. In that folder, run once:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -StartAtLogon
   ```
   It puts a **Start Home HQ** icon on the desktop and starts Home HQ whenever you log on to Windows.
3. Double-click **Start Home HQ**. The first start downloads what is missing (about 1 GB, a few minutes), then opens the dashboard on a **Welcome** page. The start window shows a one-time **setup code** (the browser gets it too); enter it, create your admin account and sign in. A short checklist then shows what to connect next (GitHub, Zigbee, router: all optional, all set up in the app). Closed the window before using the code? Click **New setup code** in the Home HQ launcher (the "Home HQ" icon).

The setup code is stored only as a hash in `server/data/first-run.json`, works once, is refused after 5 wrong tries from one address (20 overall) per 15 minutes, and the welcome page closes for good as soon as an admin exists. Neither the code nor the password is written to a log.

Router, Zigbee and GitHub are optional and not needed to start; set them up later (see [Optional integrations](#optional-integrations-any-time-later)).

**Home HQ is down?** Double-click **Start Home HQ**. If that fails, click **Diagnose** in the Home HQ launcher (or run `powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1`): it checks every part and says what is wrong and what to do, for example "Home HQ was stopped on ... and nobody has started it since".

### What start.ps1 does

`start.ps1` (behind the icon; `-Open` opens the browser, `-Rebuild` forces a web build) is safe to run at any time:

- Checks disk space and the ports, and names the program when a port is taken by something else.
- Uses your Node.js if it is the version in `.nvmrc` or newer, otherwise downloads a portable Node.js. Downloads Java 21 and Keycloak once. All of it goes into `.local\` (`.local` is gitignored).
- Creates `.env` with random passwords on the first start (the Keycloak admin login is in there), runs `npm ci` and builds the web app when they are missing or out of date.
- Starts only what isn't running, and restarts a Keycloak or API that hangs or whose code changed.
- Writes its output to `.local\logs\start.log`, also when the logon task starts it hidden.

Keycloak runs in dev mode with a file database under `.local\` (fine for one home PC; heap capped at 512 MB) on http://localhost:8080, the dashboard on http://localhost:8088. To use other ports, set `KEYCLOAK_PUBLIC_URL` and `DASHBOARD_URL` in `.env` (behind a proxy: `KEYCLOAK_PORT` / `DASHBOARD_PORT`). `stop.ps1` stops this copy's Keycloak and API and nothing else.

`start.ps1` also generates `HOME_HQ_HOOK_TOKEN` in `.env` and sets it as a user environment variable for the Claude Code hooks (only for the copy on port 8088, which the hooks report to).

From a terminal instead of the icons:

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1 -Open
powershell -ExecutionPolicy Bypass -File .\stop.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1
```

### Launcher (click instead of typing)

A small window with a button for each command: open dashboard, start, stop, restart, pull and restart (`scripts\update.ps1`), diagnose (`scripts\doctor.ps1`), create or promote an admin, connect GitHub, install the Claude Code hooks, and open the logs or repo folder. It shows whether the dashboard and Keycloak are up, or "Home HQ is not running: click Start". Every command opens its own PowerShell console, so you see the output and type usernames, passwords and tokens there. Plain PowerShell + WinForms, nothing to install, a few MB of RAM while open.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1   # once: "Home HQ" and "Start Home HQ" shortcuts
```

Or run it directly: `powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File .\scripts\launcher.ps1`. Remove the shortcuts with `install-launcher.ps1 -Uninstall`.

**Start Home HQ** (desktop icon, also created by `install-launcher.ps1`) is the one-click start after a reboot: it runs `start.ps1 -Open`, which starts Keycloak and the dashboard if they aren't running yet, waits until both answer and opens `DASHBOARD_URL` in your browser. When Home HQ is already running it only opens the dashboard. The console shows progress and closes on success; on failure it stays open with the error and the path to `.local\logs`.

`install-launcher.ps1 -StartAtLogon` also starts Home HQ when you log on to Windows (a scheduled task "Home HQ start" for your account only, no admin rights; `-NoStartAtLogon` removes it). Without either switch it asks. Moved the folder? Run `install-launcher.ps1` again from the new place; `doctor.ps1` tells you when the icon or the task points elsewhere.

### Maintenance in the dashboard (admins)

**Setup → Maintenance** does what the launcher does while Home HQ runs: status of the API, Keycloak, Zigbee2MQTT and the router feeds, the running commit and whether `origin/main` is ahead, the actions Restart, Pull & restart, Rebuild web, Stop Home HQ and Install/repair Claude Code hooks (fixed scripts, one at a time, each logged with the admin's name), and user access (grant access, make admin, remove access). Commands that take a token or password (`setup-github.ps1`, `setup-router.ps1`, `create-admin.ps1`) stay scripts (the router is also set up in Setup → Router); the section shows them ready to copy. To start Home HQ when it is down you still need the launcher, `start.ps1` or logon start.

User access goes through the Keycloak client `home-hq-users`, a service account with only `view-users` and `manage-users` in realm `home`. `start.ps1` creates it with `scripts\setup-users-client.ps1` and keeps its secret as `HOME_HQ_USERS_CLIENT_SECRET` in `.env`. Keycloak doesn't let that account change Keycloak admin rights, so accounts promoted with `create-admin.ps1` (which also get `manage-users`) are lowered in the Keycloak admin console.

### Optional integrations (any time later)

None of these is needed to run Home HQ. All scripts: `powershell -ExecutionPolicy Bypass -File .\scripts\<name>.ps1`. Restart with `.\stop.ps1` then `.\start.ps1` afterwards.

These scripts are optional: the first start creates the admin in the browser, and **Setup → GitHub** connects GitHub in the app (with the exact token permissions and a prefilled token link).

1. **Admin user** – `create-admin.ps1` creates a user in realm `home` with the `admin` and `user` roles (needed to approve/merge PRs) and the realm-management roles `manage-users`/`view-users`, so the **Manage users** link in the user menu opens the home realm's admin console. To promote the account you already registered: `create-admin.ps1 -Username <name> -PromoteOnly`. Sign out and in again afterwards.
2. **GitHub** – `setup-github.ps1` asks for the repo (default `NiklasS22/home-hq`) and a token (hidden input), saves `GITHUB_REPO`/`GITHUB_TOKEN` in `.env` and checks read access. It prints a link to create a fine-grained token with the right permissions prefilled (contents, pull requests, issues: write; checks, metadata: read). Select **only the home-hq repository** and an expiry date.
3. **Claude Code hooks** – `install-claude-hooks.ps1` merges http hooks into `%USERPROFILE%\.claude\settings.json` that post session events to `http://localhost:8088/api/agent-events` with `HOME_HQ_HOOK_TOKEN` (so run `start.ps1` once first). Restart Claude Code afterwards.

### PR workflow

Agents (Claude Code) work on a branch `claude/<feature>`, push it and open a PR with a summary paragraph and `- ` bullet highlights; the rules are in [CLAUDE.md](CLAUDE.md). The PR appears in **Feature review**. Admins approve (squash merge into `main`), request changes (a review comment for the agent) or reject (close the PR). Other users can look but not decide.

### Secrets

`.env` holds every secret (Keycloak and DB passwords, `HOME_HQ_HOOK_TOKEN`, `GITHUB_TOKEN`) and is gitignored, as are `.local\` and `server/data/`. The scripts read secrets hidden and write them straight to `.env`; they never print them. Never commit real values; `.env.example` only documents the settings. If a token leaks, revoke it on GitHub (or delete the `HOME_HQ_HOOK_TOKEN` line and rerun `start.ps1` to get a new one).

## Run it with Docker

Requires Docker with Compose.

```bash
cp .env.example .env        # then set the two passwords in .env (long random values), HOME_HQ_HOOK_TOKEN,
                            # GITHUB_REPO, GITHUB_TOKEN (and optionally DEMO_DATA) for live data
docker compose up -d --build
```

First start takes about a minute (Keycloak imports the `home` realm). Then:

1. Open http://localhost:8088. You are sent to the Keycloak login page.
2. Click **Register** to create your account. The dashboard says "Waiting for access": a new account has no role yet.
3. Make it an admin: `powershell -ExecutionPolicy Bypass -File .\scripts\create-admin.ps1 -Username <name> -PromoteOnly` (Windows setup), or in the Keycloak admin console give it the realm roles `user` and `admin`. Sign out and back in.
4. Keycloak admin console: http://localhost:8080/admin (user/password from `.env`). Users are under realm **home**.

### Users and registration

- Self-registration is on, but a registered account sees nothing until an admin grants it the realm role `user` (or `admin`): the API answers 403 and the dashboard shows "Waiting for access". Grant it in **Setup → Maintenance → Users**, with `scripts\create-admin.ps1 -Username <name> -PromoteOnly -AccessOnly` or in **Manage users** → Users → Role mapping. Once everyone is set up you can turn registration off: Keycloak admin → realm `home` → Realm settings → Login → "User registration".
- Password policy: at least 10 characters, not equal to the username (or, on new installs, the email). Brute-force protection is on.
- Password reset by email is off (no mail server). Reset passwords in the admin console.
- The `admin` role may approve/reject PRs, pair devices, see logs and restart, and sees **Manage users**; grant it with `scripts\create-admin.ps1` (or in the admin console).
- Security review and deployment checklist: [docs/security/audit-2026-12.md](docs/security/audit-2026-12.md).

### Workspace folder

The file inspector shows `WORKSPACE_PATH` from `.env` (default `./workspace`). Point it at your real config folder (for example your Home Assistant config) to edit it from the dashboard. Every user with access (realm role `user` or `admin`) can edit these files, so only mount what you're comfortable with. The API refuses paths outside the folder (also through symlinks), hidden files and folders such as `.env`, `.git` or `.claude`, binary files and files over 1 MB, and refuses to overwrite a file that changed on disk since you opened it.

### Accessing from other devices

Set both URLs in `.env` to the server's LAN address, e.g.

```
DASHBOARD_URL=http://homeserver.local:8088
KEYCLOAK_PUBLIC_URL=http://homeserver.local:8080
BIND_ADDRESS=0.0.0.0
```

then `docker compose up -d`. By default both ports listen on `127.0.0.1` only (`start.ps1` listens on all interfaces when the URLs already use a LAN address); `BIND_ADDRESS` opens them to the LAN. Never forward them on your router. Note: the login library needs a secure context (HTTPS) on any address other than `localhost`, so for other devices put HTTPS in front (a reverse proxy like Caddy, or Tailscale's HTTPS certificates, planned for later). `DASHBOARD_URL` is only read when the realm is first imported; after that add new redirect URIs in Keycloak admin → Clients → `home-dashboard`.

## Develop

```bash
docker compose up -d keycloak-db keycloak          # auth only
cd server && npm install && npm run dev            # API on :3001 (uses ../workspace)
cd web && npm install && npm run dev               # UI on :5173, proxies /api
```

## CI

GitHub Actions (`.github/workflows/ci.yml`, workflow **CI**) runs on every pull request to `main`, every push to `main` and on demand (Actions → CI → Run workflow). Four jobs run in parallel, on the Node version in `.nvmrc`:

| Job | Checks |
| --- | --- |
| `server` | `npm ci`, `node --check` on every `server/src/**/*.js`, `npm test` |
| `web` | `npm ci`, `tsc -p tsconfig.app.json --noEmit`, `npm run build` |
| `secrets` | fails if `.env`, `.env.*` (except `.env.example`), `.local/` or `server/data/` is tracked; [gitleaks](https://github.com/gitleaks/gitleaks) scan of the whole git history, PR commits included |
| `powershell` | every tracked `*.ps1` parses with the PowerShell parser and has no PSScriptAnalyzer errors (Windows runner) |

Run the same locally:

```bash
cd server && npm ci && find src -name '*.js' -exec node --check {} \; && npm test
cd web && npm ci && npx tsc -p tsconfig.app.json --noEmit && npm run build
git ls-files -- .env '.env.*' .local server/data     # must print only .env.example
gitleaks git --redact .                               # if gitleaks is installed
```

Dependabot (`.github/dependabot.yml`) opens weekly update PRs for `server`, `web` and the GitHub Actions, minor and patch updates grouped, at most 3 open per ecosystem.

### Protect `main` (one-time, in GitHub)

Rulesets need a public repo or GitHub Pro for a private one. Approvals stay at 0: PRs are opened with your own account, and GitHub doesn't let you approve your own PR; the dashboard's Approve is the review.

In the GitHub UI: repo → **Settings** → **Rules** → **Rulesets** → **New ruleset** → **New branch ruleset**:

1. Name `Protect main`, Enforcement status **Active**.
2. Target branches → **Add target** → **Include default branch**.
3. Tick **Restrict deletions** and **Block force pushes**.
4. Tick **Require a pull request before merging** (required approvals: 0).
5. Tick **Require status checks to pass** → **Add checks** → `server`, `web`, `secrets`, `powershell` (they show up after CI has run once).
6. **Create**.

Or the same with the GitHub CLI, from the repo root:

```powershell
gh api --method POST repos/NiklasS22/home-hq/rulesets --input .github/rulesets/main.json
```

## Data sources

- `GET /api/agents`: live Claude Code sessions from `POST /api/agent-events` (hooks, Bearer `HOME_HQ_HOOK_TOKEN`).
- `GET /api/reviews`, `POST /api/reviews/:id/decision`, `GET /api/git`: GitHub (`GITHUB_REPO`, `GITHUB_TOKEN`).
- With `DEMO_DATA=true` all three serve the seed data from `server/seed/` instead.
- `GET /api/devices`, `GET|POST /api/devices/pairing`, `PUT /api/devices/:ieee`: Zigbee devices and pairing through
  Zigbee2MQTT's frontend WebSocket API (`ZIGBEE2MQTT_URL`, optional `ZIGBEE2MQTT_TOKEN`). Pairing and renaming need
  the `admin` role. Rooms and device types are kept in `DATA_DIR/devices.json`. Without `ZIGBEE2MQTT_URL` the
  Devices tab shows demo devices.
- `GET /api/monitoring/router` (status, interfaces, 24 h traffic) and `GET /api/monitoring/router/log` (admins):
  the router over SNMP and syslog, see below. Router log lines also appear in the service logs (source `router`) and
  flagged ones in the security feed.

### Connecting Zigbee devices

1. Plug in a Zigbee coordinator (e.g. Sonoff ZBDongle-E/P) and run [Zigbee2MQTT](https://www.zigbee2mqtt.io/) with
   an MQTT broker (e.g. Mosquitto).
2. In Zigbee2MQTT's `configuration.yaml` enable the frontend on a free port (8080 is taken by Keycloak). Its API can
   pair and control every device, so keep it off the internet: listen on localhost when Zigbee2MQTT runs on the
   same PC, and set an `auth_token` (a long random string) when it has to listen on the LAN:
   ```yaml
   frontend:
     enabled: true
     port: 8099
     host: 127.0.0.1     # or the LAN address, together with auth_token
     # auth_token: <long random string>
   ```
3. Add `ZIGBEE2MQTT_URL=http://localhost:8099` (and `ZIGBEE2MQTT_TOKEN=` with the same `auth_token`, if set) to
   `.env` and restart Home HQ. The token stays on the server; the browser only talks to the Home HQ API. The Devices
   tab then shows a "Live" banner and admins can pair devices with **Register device**.

### Router monitoring

Monitoring → Router shows the router's WAN status, uptime, throughput (24 h graph), interfaces and its log, without
the router's web UI login (that UI allows only one session and has no read-only user). It uses two standard
protocols, each optional:

- **SNMP v2c, read-only**: Home HQ polls `sysUpTime`, `sysDescr` and the IF-MIB interface table every 60 s
  (`ROUTER_SNMP_COMMUNITY`, `ROUTER_SNMP_INTERVAL`) and works out throughput from the byte counters.
- **Remote syslog**: the router sends its log to this PC over UDP (`ROUTER_SYSLOG_PORT`). Home HQ accepts packets
  only from `ROUTER_IP`, listens only on this PC's address in the router's network, keeps the newest 2000 lines in
  `DATA_DIR/router-log.json` and flags logins, failed logins, attacks, firewall drops, new devices and WAN up/down.

Setup: open **Setup → Router** in the app and follow the steps. Each step is checked live: the router answers (its
address is suggested from this PC's default gateway), SNMP answers with the community (a random one is suggested),
the Windows Firewall rule for the syslog port exists (the app shows the one command to run in an administrator
PowerShell; Home HQ never runs elevated) and the first log line arrived from the router's address. Settings apply when
you save, without a restart.

`scripts\setup-router.ps1` is optional: it does the same from a terminal and writes the `ROUTER_*` values to `.env`
instead (then the app shows them read-only). Router menu names for the German TP-Link Archer VR web UI:

1. Erweitert → Systemtools → **SNMP-Einstellungen**: SNMP-Agent on, SNMP-Agent für WAN off,
   Read-Only-Community = the random value, Write-Community = a different random value (not the default `private`),
   Trap-Manager-IP empty.
2. Erweitert → Systemtools → **Systemprotokoll → Protokolleinstellungen**: send the log to this PC's IP
   on port 514, level *Information* (*Debug* adds a PPP keep-alive line every 10 s).
3. Recommended: a DHCP address reservation for this PC (Erweitert → Netz → DHCP-Server → Adressreservierung), so
   the router keeps sending to the right address.

Notes: SNMP v2c sends the community in clear text on the LAN, which is why it is read-only and random, and SNMP for
WAN stays off. The WAN interface is picked by name (`ppp0`, `ptm0`, …); set `ROUTER_WAN_IF` if the wrong one is shown.
With Docker only SNMP works: Docker rewrites the sender address of incoming UDP, so the syslog receiver would drop
every packet. The list of connected clients needs the router login and is not shown.
