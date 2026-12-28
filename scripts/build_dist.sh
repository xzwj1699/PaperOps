#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_DIR="${ROOT_DIR}/frontend"
PKG_WEB_DIST="${ROOT_DIR}/backend/paperops/_web_dist"
PRESET_RULES_SRC="${ROOT_DIR}/presets/rules"
PKG_PRESET_RULES="${ROOT_DIR}/backend/paperops/_presets_rules"

echo "[PaperOps] Building frontend assets..."
(
  cd "${FRONTEND_DIR}"
  if [ ! -d "node_modules" ]; then
    npm ci
  fi
  npm run typecheck
  npm run build
)

echo "[PaperOps] Syncing frontend/dist -> backend/paperops/_web_dist ..."
rm -rf "${PKG_WEB_DIST}"
mkdir -p "${PKG_WEB_DIST}"
cp -R "${FRONTEND_DIR}/dist/." "${PKG_WEB_DIST}/"

if [ ! -f "${PKG_WEB_DIST}/index.html" ]; then
  echo "[PaperOps] ERROR: ${PKG_WEB_DIST}/index.html missing after build!" >&2
  exit 1
fi

if [ -d "${PRESET_RULES_SRC}" ]; then
  echo "[PaperOps] Syncing presets/rules -> backend/paperops/_presets_rules ..."
  rm -rf "${PKG_PRESET_RULES}"
  mkdir -p "${PKG_PRESET_RULES}"
  cp "${PRESET_RULES_SRC}"/*.yaml "${PKG_PRESET_RULES}/"
fi

echo "[PaperOps] Synced web bundle cleanly to ${PKG_WEB_DIST}"
