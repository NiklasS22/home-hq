#!/bin/sh
# Installs, updates or removes the Home HQ node agent on Raspberry Pi OS / Debian (ADR 0004).
# Usage (as root):  sh install.sh --hub https://homepc.example.ts.net --code ABCDE-FGHJK
#                   sh install.sh --hub https://homepc.example.ts.net      (update an enrolled node)
#                   sh install.sh --uninstall
set -eu

# The hub replaces this placeholder with the SHA-256 of homehq-node.mjs when it serves the script.
AGENT_SHA256="__HOMEHQ_AGENT_SHA256__"

USER_NAME=homehq-node
APP_DIR=/opt/homehq-node
STATE_DIR=/var/lib/homehq-node
UNIT=/etc/systemd/system/homehq-node.service
MIN_NODE=18

HUB=""
CODE=""
UNINSTALL=0

die() { echo "Error: $*" >&2; exit 1; }
info() { echo "==> $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --hub) [ $# -ge 2 ] || die "--hub needs a value"; HUB="$2"; shift 2 ;;
    --code) [ $# -ge 2 ] || die "--code needs a value"; CODE="$2"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run this as root (sudo sh $0 ...)"

if [ "$UNINSTALL" -eq 1 ]; then
  info "Removing the Home HQ node agent"
  if [ -f "$UNIT" ]; then
    systemctl disable --now homehq-node.service 2>/dev/null || true
    rm -f "$UNIT"
    systemctl daemon-reload
  fi
  rm -rf "$APP_DIR" "$STATE_DIR"
  if id "$USER_NAME" >/dev/null 2>&1; then userdel "$USER_NAME" 2>/dev/null || true; fi
  info "Done. Remove the node in Home HQ too (Setup, Nodes) if it is still listed."
  exit 0
fi

case "$AGENT_SHA256" in
  *[!0-9a-f]*|"") die "this script has no agent checksum: download it from your Home HQ with the command from the dashboard" ;;
esac
[ ${#AGENT_SHA256} -eq 64 ] || die "the agent checksum in this script is malformed"

[ -n "$HUB" ] || die "--hub is required"
HUB=${HUB%/}
case "$HUB" in
  https://*) CURL_PROTO="=https" ;;
  http://localhost|http://localhost:*|http://127.0.0.1|http://127.0.0.1:*) CURL_PROTO="=http,https" ;;
  *) die "the hub address must start with https://" ;;
esac
case "$HUB" in *[!A-Za-z0-9.:/_-]*) die "the hub address contains characters that are not allowed" ;; esac
if [ -n "$CODE" ]; then
  case "$CODE" in *[!A-Za-z0-9-]*) die "the pairing code must look like ABCDE-FGHJK" ;; esac
fi

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt "$MIN_NODE" ]; then
  info "Installing Node.js from the Debian repository"
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs
fi
command -v node >/dev/null 2>&1 || die "Node.js could not be installed"
[ "$(node_major)" -ge "$MIN_NODE" ] || die "Node.js $MIN_NODE or newer is needed; this system has $(node --version)"
NODE_BIN=$(command -v node)

if ! id "$USER_NAME" >/dev/null 2>&1; then
  info "Creating the system user $USER_NAME"
  useradd --system --home-dir "$STATE_DIR" --no-create-home --shell /usr/sbin/nologin "$USER_NAME"
fi
install -d -m 0755 -o root -g root "$APP_DIR"
install -d -m 0700 -o "$USER_NAME" -g "$USER_NAME" "$STATE_DIR"

info "Downloading the agent from $HUB"
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
# No -L: the agent and this script follow no redirects.
curl -fsS --proto "$CURL_PROTO" -o "$TMP" "$HUB/node/homehq-node.mjs" || die "could not download the agent from $HUB"
echo "$AGENT_SHA256  $TMP" | sha256sum -c --quiet - || die "the agent's checksum does not match; nothing was installed"

if [ -f "$UNIT" ]; then systemctl stop homehq-node.service 2>/dev/null || true; fi
install -m 0644 -o root -g root "$TMP" "$APP_DIR/homehq-node.mjs"

as_agent() { runuser -u "$USER_NAME" -- "$NODE_BIN" "$APP_DIR/homehq-node.mjs" "$@" --state-dir "$STATE_DIR"; }

if [ -n "$CODE" ]; then
  as_agent enroll --hub "$HUB" --code "$CODE" || die "enrollment did not complete; the service was not started"
elif ! as_agent status >/dev/null; then
  die "this machine is not enrolled: run the command with --code from the dashboard (Setup, Add node)"
fi

info "Installing the systemd service"
cat > "$UNIT" <<EOF
[Unit]
Description=Home HQ node agent
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
Group=$USER_NAME
ExecStart=$NODE_BIN $APP_DIR/homehq-node.mjs run --state-dir $STATE_DIR
Restart=always
RestartSec=10
StateDirectory=homehq-node
StateDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallArchitectures=native
CapabilityBoundingSet=
AmbientCapabilities=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
MemoryMax=96M

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable homehq-node.service >/dev/null
systemctl restart homehq-node.service
info "Done. The agent runs as $USER_NAME; logs: journalctl -u homehq-node"
