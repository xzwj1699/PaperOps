#!/usr/bin/env bash
set -euo pipefail

# Install and start the macOS launchd always-on daemon for PaperOps.
# Generates ~/Library/LaunchAgents/com.paperops.daemon.plist dynamically using $HOME
# (no hardcoded usernames or paths).

LABEL="com.paperops.daemon"
HOST="${PAPEROPS_HOST:-127.0.0.1}"
PORT="${PAPEROPS_PORT:-8789}"
DATA_DIR="${PAPEROPS_DATA_DIR:-$HOME/.paperops}"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$LAUNCH_AGENTS_DIR/${LABEL}.plist"
OUT_LOG="$DATA_DIR/daemon.out.log"
ERR_LOG="$DATA_DIR/daemon.err.log"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: scripts/install_launchd.sh is only supported on macOS (Darwin)." >&2
  exit 1
fi

PAPEROPS_BIN="${PAPEROPS_BIN:-$HOME/.local/bin/paperops}"
if [[ ! -x "$PAPEROPS_BIN" ]]; then
  if command -v paperops >/dev/null 2>&1; then
    PAPEROPS_BIN="$(command -v paperops)"
  else
    echo "Error: paperops executable not found at '$HOME/.local/bin/paperops' or in PATH." >&2
    echo "Install PaperOps first (e.g., pip install -e . and symlink .venv/bin/paperops to ~/.local/bin/paperops)." >&2
    exit 1
  fi
fi

mkdir -p "$DATA_DIR" "$LAUNCH_AGENTS_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>

  <key>ProgramArguments</key>
  <array>
    <string>${PAPEROPS_BIN}</string>
    <string>serve</string>
    <string>--host</string>
    <string>${HOST}</string>
    <string>--port</string>
    <string>${PORT}</string>
  </array>

  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>PATH</key>
    <string>${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/Library/TeX/texbin</string>
    <key>PAPEROPS_DATA_DIR</key>
    <string>${DATA_DIR}</string>
    <key>PYTHONUNBUFFERED</key>
    <string>1</string>
  </dict>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <true/>

  <key>StandardOutPath</key>
  <string>${OUT_LOG}</string>

  <key>StandardErrorPath</key>
  <string>${ERR_LOG}</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST_PATH" >/dev/null

UID_NUM="$(id -u)"

# Unload any prior registration cleanly before bootstrapping
launchctl bootout "gui/${UID_NUM}/${LABEL}" 2>/dev/null || \
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true
sleep 0.5

if ! launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH" 2>/dev/null; then
  launchctl load -w "$PLIST_PATH"
fi

# Wait briefly for health endpoint to respond
READY=0
for _ in $(seq 1 20); do
  if curl -sf "http://${HOST}:${PORT}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.3
done

echo "Installed and loaded ${LABEL} -> ${PLIST_PATH}"
echo "  Binary: ${PAPEROPS_BIN}"
echo "  URL:    http://${HOST}:${PORT}"
echo "  Logs:   ${OUT_LOG} / ${ERR_LOG}"
if [[ "$READY" -eq 1 ]]; then
  echo "  Health: OK (http://${HOST}:${PORT}/api/health)"
else
  echo "  Health: still starting — check ${ERR_LOG} if port ${PORT} is in use." >&2
fi
