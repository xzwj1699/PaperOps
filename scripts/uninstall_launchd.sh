#!/usr/bin/env bash
set -euo pipefail

# Stop and uninstall the macOS launchd always-on daemon for PaperOps.

LABEL="com.paperops.daemon"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: scripts/uninstall_launchd.sh is only supported on macOS (Darwin)." >&2
  exit 1
fi

UID_NUM="$(id -u)"

launchctl bootout "gui/${UID_NUM}/${LABEL}" 2>/dev/null || \
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true

if [[ -f "$PLIST_PATH" ]]; then
  rm -f "$PLIST_PATH"
  echo "Removed ${PLIST_PATH} and unloaded ${LABEL}."
else
  echo "${LABEL} unloaded (plist was already absent)."
fi
