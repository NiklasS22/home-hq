# 0004. Home-server nodes join Home HQ and pull their configuration

- Status: Accepted
- Date: 2026-12-16

## Context

Home HQ runs on one Windows PC (the **hub**). More machines are coming: a Raspberry Pi for DNS and outside
monitoring ([guide 04](../guides/04-raspberry-pi.md)), a ThinkPad running Proxmox and a Debian VM
([guide 05](../guides/05-thinkpad-server.md)), later others. The owner wants to add such a machine (a **node**) by
running one command copied from the dashboard, and then see and configure it in Home HQ (epic #38, issue #42).

This is the largest remote attack surface Home HQ will have: an endpoint that machines reach without a Keycloak
login, credentials that live on several machines, and a channel through which the hub influences other hosts.
Constraints from what already exists:

- Integrations are adapters behind one interface with a settings store and runtime configuration
  (ADR 0003, issue #39): `{ id, name, category, schema, status(), test(values), configure(values), start(), stop() }`,
  category `nodes` is reserved in the API contract.
- The hub listens on `127.0.0.1` and is reached through `tailscale serve` (HTTPS, tailnet only), never through
  router port forwards ([guide 03](../guides/03-tailscale.md), [security audit](../security/audit-2026-12.md)).
  Servers join the tailnet as `tag:server`, with Tailnet Lock and device approval.
- Machine-to-machine traffic today is the Claude Code hook endpoint: one shared bearer token from `.env`, compared in
  constant time, outside the Keycloak middleware (audit L-7 accepts its weaknesses because the impact is small).
  Nodes need more than that: one credential per machine, rotation and revocation.
- The owner rarely has time for maintenance: no CA to run, nothing to renew by hand, nothing that breaks silently.

## Decision

### Overview

```text
 node (Pi, ThinkPad, Windows box)                         hub (Home HQ API)
 ┌───────────────────────────┐   HTTPS, outbound only   ┌─────────────────────────────────────┐
 │ homehq-node agent         │ ───────────────────────► │ /api/node-agent/*  (node token)     │
 │  - heartbeat + metrics    │   enroll / heartbeat /   │ /api/nodes/*       (Keycloak admin)  │
 │  - pulls config, applies  │   config / rotate        │ integrations: nodes, node:<id>       │
 │  - runs unprivileged      │ ◄─────────────────────── │ data/nodes.json, node metrics        │
 └───────────────────────────┘   responses only         └─────────────────────────────────────┘
```

- The node always dials the hub. Nodes open **no inbound ports** for Home HQ; the hub never connects to a node.
- Every node has its own random credential (**per-node bearer token**), stored only as a hash on the hub.
- The hub tells a node *that* its configuration changed (in the heartbeat response); the node **pulls** it.
- Node configuration is **declarative data from a fixed allowlist, never commands or code**. Neither the hub nor an
  admin account can run arbitrary programs on a node through Home HQ.

### Transport

- The agent talks to one **hub URL** fixed at enrollment, for example `https://homepc.<tailnet>.ts.net`. It must be
  `https://` with a certificate that Node.js trusts by default (Tailscale Serve certificates, or a public CA behind
  Caddy as in [guide 07](../guides/07-service-access.md) level 3). `http://` is accepted only for `localhost`
  (development). The agent never disables certificate checks and follows no redirects.
- The hub URL is never changed by configuration. Moving the hub means re-enrolling (or a later, separately designed
  "move hub" flow), so a compromised config cannot point nodes at another server.
- Recommended network path: Tailscale, with a grant `tag:server → homehq tcp:443` in the tailnet policy. Hardening
  option, documented in the guide: publish only the node API on its own port with
  `tailscale serve --bg --https=10000 --set-path /api/node-agent http://127.0.0.1:8088/api/node-agent` and grant
  `tag:server → homehq tcp:10000` only, so a node cannot reach the dashboard or Keycloak at all.
- Every request carries `Home-HQ-Node-Protocol: 1`. The hub answers an unknown major version with `426` and an
  explanation, so old agents fail loudly instead of misbehaving.

### Enrollment with a one-time pairing code

1. An admin clicks **Add node** in the Setup tab. The hub creates a **pairing**: a code of 10 characters from the
   Crockford base32 alphabet (50 bits, shown as `ABCDE-FGHJK`), valid for **10 minutes**, usable **once**, stored
   only as a SHA-256 hash. At most 3 open pairings exist at a time. The dialog shows the install command for each OS
   with the hub URL and the code filled in, and a countdown.
2. The owner runs the command on the new machine. The agent calls `POST /api/node-agent/enroll` with the code and
   neutral facts about the machine (hostname, OS, architecture, agent version, capabilities).
3. The hub redeems the code (it is invalid from then on), creates the node in state `pending` with a fresh node id
   and token, and returns them. Both the agent's terminal and the dashboard dialog show the same **verification
   number** (6 digits derived from the node id and the pairing id), plus the hostname, OS and source address the hub
   saw.
4. The admin compares the number and clicks **Approve** (or **Reject**). A `pending` node may only send heartbeats
   and gets no configuration. Pending nodes that are not approved within 10 minutes are deleted with their token.

The approval step means that even a guessed or leaked code gets an attacker nothing without the owner clicking
Approve on a machine they did not expect, with a number that does not match their terminal.

**Brute force.** The enroll endpoint is the only unauthenticated node endpoint that does work. Limits, in memory on
the hub:

- 5 attempts per minute per source address (the address from `X-Forwarded-For` only when the request comes from a
  loopback proxy such as `tailscale serve`, otherwise the socket address);
- 30 failed attempts per hour in total: enrollment is then paused for 15 minutes, all open pairings are cancelled
  and a security event appears under Monitoring → Security;
- request bodies over 4 KB are refused.

With 50 bits per code, a 10-minute lifetime and at most 30 guesses an hour, the chance of guessing an open code is
below 10⁻¹³, before the approval step.

### Identity and credentials: per-node token (not mTLS)

- Node id: `node_` plus 16 random bytes (base32), assigned by the hub. The display name is editable and defaults to
  the hostname.
- Token: 32 random bytes, encoded as `hhqn_<node id>_<secret>`. The prefix makes leaked tokens easy to find in logs
  and lets `maskSecrets` mask them. The hub stores `SHA-256(token)` (enough for 256-bit random values; no slow
  hash needed), looks the node up by the id in the token, and compares hashes with `crypto.timingSafeEqual`.
- The agent sends it only in `Authorization: Bearer …`, never in a URL. It keeps it in a file readable only by the
  agent's account (`/var/lib/homehq-node/credentials.json`, mode 0600; on Windows
  `C:\ProgramData\HomeHQ\node\credentials.json` with an ACL for the service account and Administrators only).
- A token only works on `/api/node-agent/*` and only for its own node. It is not a Keycloak token and opens none
  of the dashboard routes.

**Rotation.** Tokens are rotated every 30 days, and at once when an admin clicks **Rotate credential**. The hub
sets `rotate: true` in the heartbeat response; the agent calls `POST /api/node-agent/rotate`, writes the new token
to a temporary file and renames it over the old one, then uses it. The hub accepts the old token until the new one
is first used, for at most 10 minutes. A token that was not rotated for 90 days (a node that was offline that long)
expires; the node shows as **Expired** with a "re-enroll" hint.

**Revocation.** **Remove node** deletes the node and its token hash: the next request gets `401` and the agent
stops calling the hub (it logs "removed from Home HQ, run the install command again to re-enroll" and checks once
an hour). **Disable** keeps the node record but answers `403 node_disabled`.

**Why not mTLS.** TLS for the hub ends in `tailscale serve` or Caddy, which do not pass client certificates to the
API, so the hub would need its own TLS listener next to the existing setup. It would also need its own CA, a
certificate signing step during enrollment, renewal on every node, and certificate stores on Windows: more moving
parts for the owner to keep alive, and each of them fails silently when it expires. A per-node bearer token over
TLS, hashed at rest, rotated and individually revocable gives the same protection against the threats below except
one: a stolen token can be replayed from another machine until it is rotated or revoked, where an mTLS key in a
hardware store could not be copied. Nodes here keep their key in a file either way, so that difference is small.
If it becomes worth closing, the upgrade path is a node-held Ed25519 key that signs requests (a later ADR); the
enrollment, rotation and revocation flows stay the same.

**Also considered.** Using Tailscale's own node identity (`tailscale whois`) instead of a credential: strong and
secret-free, but it ties nodes to Tailscale and does not work behind Caddy. The hub may record the Tailscale peer
name at enrollment later, as an extra check.

### Heartbeat, capabilities and metrics

- Every 30 seconds (configurable 15–300) the agent sends `POST /api/node-agent/heartbeat` with: agent version,
  applied config version and any apply error, uptime, and metrics: CPU use (from `os.cpus()` times), load average
  (Linux), memory, disk use per mount for up to 4 mounts (`fs.statfs`), and where available CPU temperature
  (`/sys/class/thermal`) and battery level and charging state (`/sys/class/power_supply`, for the ThinkPad), plus
  the state of the services it watches.
- **Capabilities** are a list of strings from a fixed set the hub knows, for example `metrics.basic`,
  `metrics.temperature`, `metrics.battery`, `watch.systemd`, `watch.windows-service`, `watch.http-local`. They
  decide which config fields the dashboard offers for a node. They are self-reported and only hints: the hub never
  grants anything because of them.
- The hub records `lastSeenAt` with its own clock (node clocks are not trusted) and the source address. A node is
  **online** while heartbeats arrive, **late** (warning) after 3 missed intervals and **offline** (error) after
  5 minutes. A change of source address or agent version is noted in the node's event list.
- Metrics are kept in memory at one-minute resolution for 24 hours per node and persisted like the existing
  monitoring history. Heartbeat bodies are limited to 32 KB, every field is validated (numbers in range, strings
  clipped), and a node sending faster than once per 10 seconds gets `429`.

### Configuration: pull, versioned, declarative

- The hub keeps each node's **desired config** as `{ version, values }`. `version` is an integer that the hub
  increases on every saved change; it keeps the last 10 versions so the dashboard can show and restore them.
- The heartbeat response carries the latest `configVersion`. When it differs from what the agent applied, the agent
  calls `GET /api/node-agent/config`, validates the values against its own schema, applies them and reports
  `appliedVersion` (or `applyError` with the version it kept) in the next heartbeat. The dashboard shows "applied"
  or "pending" or the error per node.
- The agent saves the last config it applied successfully (**last known good**) next to its credentials and starts
  from it after a reboot, before it has talked to the hub.
- Config values for v1: heartbeat interval, which metrics to send, systemd units or Windows services to watch
  (names checked against `^[A-Za-z0-9@._-]{1,100}$` and queried with fixed `execFile` arguments, never a shell),
  local HTTP checks (`http(s)://127.0.0.1|localhost` only, status and latency), and log level. A field whose value
  the agent does not recognise fails validation and is reported, not ignored.
- New kinds of config need an agent change and, if they let the hub change the node (install packages, edit
  system files, restart services), a new ADR. Remote shell, script upload and automatic agent updates are
  deliberately not part of this design (see the threat model).

### Offline behaviour

- **Hub unreachable:** the agent keeps running on its last known good config and retries with exponential backoff
  and jitter, from 5 seconds up to 5 minutes. Metrics are not buffered: the history shows a gap. A node's own
  services (DNS on the Pi, VMs on the ThinkPad) never depend on the hub.
- **Node unreachable:** the hub shows it as late, then offline with "last seen", and keeps its config. Changes saved
  while it is offline are picked up on its next heartbeat.
- **Hub restarted or restored from backup:** nodes reconnect on their own. If a backup is older than a rotation,
  their tokens no longer match; they show as removed and are re-enrolled with a new pairing code.
- **Token expired** after 90 days offline: re-enroll. Re-enrolling the same machine creates a new node id; the old
  entry is removed by the admin.

### Fit with the integration interface (ADR 0003)

Two kinds of integration in category `nodes`:

- **`nodes`**, one per hub (the feature itself). Schema: `publicUrl` (type `url`: the hub URL nodes should dial;
  defaults to `DASHBOARD_URL`), `enrollmentEnabled` (boolean), `heartbeatSeconds` (number, 15–300),
  `offlineAfterSeconds`. `status()` is `unconfigured` without an `https://` public URL, `warning` when a node is
  late or offline, `error` when enrollment is paused after failed attempts, else `ok`. `test(values)` fetches
  `GET {publicUrl}/api/node-agent/ping?nonce=…` from the hub itself (https only, 5 s timeout, no redirects) and
  checks that the answer carries this hub's id and the nonce, which proves the URL really reaches this hub. `start()`
  starts the offline watchdog and accepts node requests; `stop()` makes node endpoints answer `503`. A guide in the
  integration explains Tailscale Serve and the policy grant.
- **`node:<id>`**, one per approved node, added to the registry at runtime when a node is approved and removed when
  it is removed. `schema` lists the v1 config fields that the node's capabilities allow. `configure(values)`
  validates and stores a new desired config version. `status()` comes from the last heartbeat and the apply state.
  `test(values)` cannot reach the node (no inbound connections): it validates the values and reports whether the
  node is online and on the latest version. `DELETE /api/integrations/node:<id>` resets the config to the defaults;
  removing the node itself is `DELETE /api/nodes/:id`.

The registry from #39 therefore needs to add and remove integrations at runtime. If #39 lands without that, the
first nodes ticket adds it.

### API sketch

Admin routes use Keycloak like the rest of the API. Node routes are mounted before the Keycloak middleware, like
`/api/agent-events`.

```text
# Dashboard (Keycloak; reading needs role user, everything else admin)
POST   /api/nodes/pairings                  -> { pairingId, code, expiresAt, commands: { windows, debian } }
GET    /api/nodes/pairings/:id              -> { state: 'waiting'|'redeemed'|'approved'|'rejected'|'expired',
                                                 node?: { id, hostname, platform, arch, address, verification } }
POST   /api/nodes/pairings/:id/approve      -> NodeDetail
DELETE /api/nodes/pairings/:id              -> 204   (cancel the code, or reject the pending node)
GET    /api/nodes                           -> NodeSummary[]                       (user)
GET    /api/nodes/:id                       -> NodeDetail (metrics history, events) (user; addresses admin only)
PATCH  /api/nodes/:id        { name?, disabled? } -> NodeDetail
POST   /api/nodes/:id/rotate                -> 202   (rotation on the next heartbeat)
DELETE /api/nodes/:id                       -> 204   (revoke and forget)
       config: PUT/POST test/DELETE /api/integrations/node:<id> as in the #39 contract

# Node agent (bearer node token unless marked; header Home-HQ-Node-Protocol: 1)
GET    /api/node-agent/ping?nonce=          -> { hubId, nonce }                     (no auth, used by test())
POST   /api/node-agent/enroll               { code, hostname, platform, arch, agentVersion, capabilities }
                                            -> { nodeId, token, hubId, verification, heartbeatSeconds } (no auth, rate limited)
POST   /api/node-agent/heartbeat            { agentVersion, appliedVersion, applyError?, uptime, metrics, services }
                                            -> { state: 'pending'|'active', configVersion, heartbeatSeconds, rotate }
GET    /api/node-agent/config               -> { version, values }                  (403 while pending)
POST   /api/node-agent/rotate               -> { token }

NodeSummary = { id, name, platform, arch, state: 'pending'|'active'|'disabled'|'expired',
                health: 'online'|'late'|'offline', lastSeenAt, agentVersion, configVersion, appliedVersion,
                capabilities: string[], metrics: { cpu, memory, disk, temperature?, battery? } }
NodeDetail  = NodeSummary & { address? /* admin */, history: MetricPoint[], events: NodeEvent[], services }
```

Errors use the existing JSON shape `{ error, code? }`: `401 invalid_token`, `403 node_disabled`, `403 pending`,
`410 pairing_expired`, `426 protocol`, `429 rate_limited`, `503 enrollment_paused`.

### Node agent

- Lives in this repository (`node-agent/`), is plain ESM JavaScript for Node.js 20 or newer (built-in `fetch`,
  `fs.statfs`) and has **no npm dependencies**, so there is no supply chain beyond Node itself. The hub serves the
  agent and the install scripts from its own checkout at `/node/…`, so a node runs exactly the reviewed code of its
  hub's version, with the agent's SHA-256 embedded in the install script.
- Runs as an unprivileged account:
  - **Raspberry Pi OS / Debian:** system user `homehq-node`, a systemd unit with `NoNewPrivileges=yes`,
    `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `StateDirectory=homehq-node`,
    `CapabilityBoundingSet=` (none), `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `MemoryMax=96M`,
    `Restart=always`. Node.js from the Debian repository (`apt install nodejs`, maintained by Debian security).
  - **Windows:** a scheduled task at startup running as `NT AUTHORITY\LocalService` with restart on failure (no
    third-party service wrapper), state in `C:\ProgramData\HomeHQ\node\` with a restricted ACL. Node.js LTS from
    `winget install OpenJS.NodeJS.LTS` when missing.
- One-line install, copied from the dashboard with the hub URL, the script's SHA-256 and the code filled in (shown
  here with placeholders):

  ```bash
  # Raspberry Pi OS / Debian (as a user with sudo)
  curl -fsSLo /tmp/homehq-node.sh https://homepc.example.ts.net/node/install.sh && echo "<sha256>  /tmp/homehq-node.sh" | sha256sum -c - && sudo sh /tmp/homehq-node.sh --hub https://homepc.example.ts.net --code ABCDE-FGHJK
  ```

  ```powershell
  # Windows (PowerShell as administrator)
  $f="$env:TEMP\homehq-node.ps1"; Invoke-WebRequest https://homepc.example.ts.net/node/install.ps1 -OutFile $f -UseBasicParsing; if ((Get-FileHash $f -Algorithm SHA256).Hash -ne '<sha256>') { throw 'Checksum mismatch' }; powershell -ExecutionPolicy Bypass -File $f -Hub https://homepc.example.ts.net -Code ABCDE-FGHJK
  ```

  The script is downloaded and checked before it runs (no `curl | sh`). It installs Node.js if needed, creates the
  account and directories, downloads and verifies the agent, enrolls with the code, prints the verification number
  and waits for approval, then installs and starts the service. Running it again on an enrolled node updates the
  agent in place and keeps its identity; `--uninstall` removes the service, the account and the credentials.
- Updates are manual in v1: the dashboard shows "agent update available" with the command to run. An automatic
  update channel would turn the hub into a code-execution path onto every node; it needs its own ADR with signed
  releases.

### Threat model

Assets: node tokens, the hub's node registry, each node's host (root on a Pi that serves the home's DNS), the
integrity of what the dashboard shows. Attackers: a device on the LAN, a stolen or compromised tailnet device, a
compromised node, a stolen admin session, someone who sees the pairing command.

| # | Threat | Mitigation | Residual risk |
| --- | --- | --- | --- |
| T1 | Pairing code guessed | 50-bit code, 10 min, single use, per-address and global rate limits, lockout with security event, admin approval with a verification number | Negligible |
| T2 | Pairing command leaked (screenshot, shell history, shoulder surfing) | Same lifetime and single use; a stranger's enrollment shows up as an unexpected pending node with a mismatching number and is rejected | Owner approves without comparing: the guide and dialog say to compare |
| T3 | Node token stolen from disk or a backup | File readable only by the agent's account; scoped to that node's own agent endpoints; 30-day rotation; instant revocation; address and version changes shown as events | Replay from another machine until rotation or revocation (see "Why not mTLS") |
| T4 | Token read on the wire, request replayed or altered | HTTPS only with certificate checks, no redirects, token only in a header, tokens and codes masked in logs; enroll is single use; heartbeats are idempotent and timed by the hub's clock | — |
| T5 | Hub impersonated (DNS spoofing, rogue tailnet device) | Hub URL fixed at enrollment, certificate checked against its name, Tailnet Lock and device approval; config cannot change the hub URL | A trusted CA mis-issuing for the tailnet name |
| T6 | Compromised node lies or floods | Node data is untrusted: validated, size-capped, rendered as plain text; rate limit per node; a node can only write its own status and read its own config; capabilities grant nothing | Wrong metrics for that node |
| T7 | Compromised node attacks the hub or other machines | Node endpoints are a small surface; optional dedicated serve port so nodes cannot reach the dashboard or Keycloak; Tailscale policy grants `tag:server` only the hub's node port; no node-to-node grants | The hub's node endpoints themselves |
| T8 | Compromised hub or stolen admin session takes over nodes | Config is declarative data from an allowlist; no remote shell, scripts or auto-updates; agent unprivileged and sandboxed; admin writes need the Keycloak `admin` role (OTP recommended in the audit) | Wrong watch lists or intervals; a malicious agent version installed by the owner running an update command |
| T9 | Denial of service on enroll or heartbeat | Body limits, rate limits, cheap unauthenticated handlers, bounded in-memory state (pairings, metrics per node) | Tailnet-internal only |
| T10 | Install supply chain | Script and agent served by the hub from reviewed code, SHA-256 in the command and in the script, zero npm dependencies, Node.js from Debian or winget | Hub checkout compromised (then everything is) |
| T11 | Privacy | Neutral hostnames, no personal data in metrics, addresses visible to admins only, node data stays in `server/data/` (gitignored, part of backups) | — |

### Rejected alternatives

- **mTLS:** see above.
- **Hub pushes to nodes (agent listens on a port):** needs inbound ports and firewall rules on every node and a
  listening service with its own auth; pull through outbound HTTPS needs neither.
- **WebSocket or long polling for instant config:** a heartbeat every 30 s is fast enough for configuration and
  much simpler to keep correct across sleep, network changes and proxies. A later ADR can add it.
- **Reusing the hook token or Keycloak service accounts for nodes:** one shared token cannot be revoked per
  machine; Keycloak client credentials per node would need a Keycloak admin step per node and Keycloak reachable
  from every node.
- **Agent via `npm install -g` from the public registry:** adds a publishing step and a third party between the
  repository and the node.

## Consequences

- Adding a machine is: Setup → Add node → copy one command → run it → compare the number → Approve.
- The hub gains a second unauthenticated-at-first endpoint (`enroll`); its limits and lockout must be tested, and
  the security audit gets a "Nodes" section when it is implemented.
- The tailnet policy gains one grant (`tag:server → homehq`), documented in the Tailscale guide and a new
  "Add a home server" guide.
- The integration registry from ADR 0003 must support adding and removing integrations at runtime.
- What a node can be configured to do is limited on purpose. Anything that changes a node's system (packages,
  files, restarts, agent updates) stays manual through the guides until a later ADR designs it with signed
  artefacts.
- Losing the hub's `server/data/` means re-enrolling every node, so it belongs in the backup (guide 09).
- Phase 2 is split into tickets in `stage:refine` under epic #38: #45 server enrollment and credentials, #46 server
  heartbeat and config, #47 the node agent and its install scripts, #48 the dashboard UI, #49 the guide and audit
  update.
