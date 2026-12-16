# Home HQ node agent

The agent that lets a home server (Raspberry Pi, Debian, Windows) join Home HQ as a **node**, as designed in
[ADR 0004](../docs/adr/0004-home-server-nodes.md). The hub serves these files at `/node/<name>` and the dashboard
shows the install command (Setup, Add node).

| File | What |
| --- | --- |
| `homehq-node.mjs` | The whole agent: plain ESM for Node.js 18.19+ (Debian 13 ships 20), no npm dependencies |
| `install.sh` | Raspberry Pi OS / Debian: `nodejs` from apt, system user `homehq-node`, hardened systemd unit |
| `install.ps1` | Windows (PowerShell 5.1 and 7): Node.js LTS via winget, scheduled task as `LocalService` |
| `test/` | `node --test test/`: unit tests and a fake hub on 127.0.0.1 |

The install scripts contain the placeholder `__HOMEHQ_AGENT_SHA256__`; the hub replaces it with the agent's SHA-256
when it serves them, and the script refuses to run without a real checksum. `.gitattributes` keeps these files LF so
the hashes are the same on the Windows hub and in CI.

## Install, update, remove

Copy the command from the dashboard. Running it again updates the agent and keeps the node's identity; without
`--code` / `-Code` it only updates an enrolled node. `--uninstall` / `-Uninstall` removes the service, the account
(Linux), the agent and its credentials.

| | Linux | Windows |
| --- | --- | --- |
| Agent | `/opt/homehq-node/homehq-node.mjs` (root, 0644) | `C:\Program Files\HomeHQ Node\homehq-node.mjs` |
| State | `/var/lib/homehq-node/` (0700, `homehq-node`) | `C:\ProgramData\HomeHQ\node\` (SYSTEM, Administrators, LocalService) |
| Logs | `journalctl -u homehq-node` | `agent.log` in the state folder |

State holds `credentials.json` (hub URL, node id, token) and `config.json` (last known good config), both written
atomically with mode 0600.

## Config values the agent accepts (v1)

Unset values (`null`, `''`) take the default. Any other key fails validation and is reported as `applyError`.

| Key | Type | Default |
| --- | --- | --- |
| `heartbeatSeconds` | integer 15–300 | the hub's `heartbeatSeconds` |
| `metricsDisk`, `metricsTemperature`, `metricsBattery` | boolean | `true` |
| `watchServices` | systemd units or Windows services, list or text separated by commas/spaces/new lines, max 20, each `^[A-Za-z0-9@._-]{1,100}$` | none |
| `httpChecks` | `http(s)://localhost`, `127.0.0.1` or `[::1]` URLs, same list format, max 10 | none |
| `logLevel` | `error`, `warn`, `info`, `debug` | `info` |

## Heartbeat body

```text
{ agentVersion, appliedVersion: number|null, applyError?: string, uptime: seconds,
  metrics: { cpu: percent|null, memory: { totalBytes, usedBytes, percent }, load?: [1m, 5m, 15m],
             disks?: [{ mount, totalBytes, usedBytes, percent }], temperature?: °C, battery?: { percent, charging, status } },
  services: [{ kind: 'systemd'|'windows-service', name, ok, state, detail? }
           | { kind: 'http', name: url, ok, status?, ms?, error? }] }
```
