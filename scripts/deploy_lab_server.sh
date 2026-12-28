#!/usr/bin/env bash
# Deploy PaperOps Multi-User Lab Server (single-process FastAPI + Yjs CRDT + native TeX Live)
# Usage:
#   bash scripts/deploy_lab_server.sh <ssh-host> [--bind-host 0.0.0.0] [--port 8789] [--remote-dir ~/paperops-server] [--python python3.11]

set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: bash scripts/deploy_lab_server.sh <ssh-host> [--bind-host 0.0.0.0] [--port 8789] [--remote-dir ~/paperops-server] [--python python3.11]" >&2
  exit 1
fi

SSH_HOST="$1"
shift

BIND_HOST="0.0.0.0"
PORT="8789"
REMOTE_DIR=""
PYTHON_BIN="python3.11"
ALLOW_MAKEFILE="0"

while [ $# -gt 0 ]; do
  case "$1" in
    --bind-host) BIND_HOST="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --remote-dir) REMOTE_DIR="$2"; shift 2 ;;
    --python) PYTHON_BIN="$2"; shift 2 ;;
    --allow-makefile) ALLOW_MAKEFILE="1"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

REMOTE_HOME="$(ssh "${SSH_HOST}" 'printf %s "$HOME"')"
if [ -z "${REMOTE_DIR}" ]; then
  REMOTE_DIR="${REMOTE_HOME}/paperops-server"
else
  REMOTE_DIR="${REMOTE_DIR/#\~/${REMOTE_HOME}}"
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DIST="$(mktemp -d)"
trap 'rm -rf "${TMP_DIST}"' EXIT

echo "[PaperOps Deploy] 1/4 Building frontend bundle & Python wheel..."
bash "${ROOT_DIR}/scripts/build_dist.sh"
if [ -x "${ROOT_DIR}/.venv/bin/pip" ]; then
  PIP_BIN="${ROOT_DIR}/.venv/bin/pip"
else
  PIP_BIN="pip"
fi
rm -rf "${ROOT_DIR}/build"
"${PIP_BIN}" wheel --no-deps --wheel-dir "${TMP_DIST}" "${ROOT_DIR}"
WHEEL_FILE="$(ls "${TMP_DIST}"/paperops-*.whl | head -n 1)"
WHEEL_NAME="$(basename "${WHEEL_FILE}")"

echo "[PaperOps Deploy] 2/4 Uploading ${WHEEL_NAME} to ${SSH_HOST}..."
ssh "${SSH_HOST}" "mkdir -p ${REMOTE_DIR}/wheels ${REMOTE_DIR}/data ${REMOTE_DIR}/workspaces ${REMOTE_DIR}/logs"
scp "${WHEEL_FILE}" "${SSH_HOST}:${REMOTE_DIR}/wheels/${WHEEL_NAME}"

echo "[PaperOps Deploy] 3/4 Installing wheel & configuring PaperOps server on ${SSH_HOST}..."
ssh "${SSH_HOST}" bash -s -- "${REMOTE_DIR}" "${WHEEL_NAME}" "${BIND_HOST}" "${PORT}" "${PYTHON_BIN}" "${ALLOW_MAKEFILE}" <<'REMOTE_EOF'
set -euo pipefail
RAW_DIR="$1"
WHEEL_NAME="$2"
BIND_HOST="$3"
PORT="$4"
PYTHON_BIN="$5"
ALLOW_MAKEFILE="${6:-0}"

BASE_DIR="$(eval echo "${RAW_DIR}")"
VENV_DIR="${BASE_DIR}/.venv"
DATA_DIR="${BASE_DIR}/data"
WS_DIR="${BASE_DIR}/workspaces"
LOG_FILE="${BASE_DIR}/logs/paperops.log"
PID_FILE="${BASE_DIR}/paperops.pid"

if [ ! -d "${VENV_DIR}" ] || [ ! -x "${VENV_DIR}/bin/pip" ]; then
  rm -rf "${VENV_DIR}"
  if ! "${PYTHON_BIN}" -m venv "${VENV_DIR}" 2>/dev/null; then
    rm -rf "${VENV_DIR}"
    if command -v virtualenv >/dev/null 2>&1; then
      virtualenv -p "${PYTHON_BIN}" "${VENV_DIR}"
    else
      "${PYTHON_BIN}" -m venv --without-pip "${VENV_DIR}"
      "${PYTHON_BIN}" -m pip --python "${VENV_DIR}/bin/python" install --quiet pip
    fi
  fi
fi

if "${VENV_DIR}/bin/python" -c "import paperops" >/dev/null 2>&1; then
  "${VENV_DIR}/bin/pip" install --quiet --upgrade --upgrade-strategy only-if-needed --force-reinstall --no-deps --no-cache-dir "${BASE_DIR}/wheels/${WHEEL_NAME}"
  "${VENV_DIR}/bin/pip" install --quiet --upgrade-strategy only-if-needed "${BASE_DIR}/wheels/${WHEEL_NAME}"
else
  "${VENV_DIR}/bin/pip" install --quiet --upgrade pip
  "${VENV_DIR}/bin/pip" install --quiet --no-cache-dir "${BASE_DIR}/wheels/${WHEEL_NAME}"
fi

# Stop any previous instance cleanly
if [ -f "${PID_FILE}" ]; then
  OLD_PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [ -n "${OLD_PID}" ] && kill -0 "${OLD_PID}" 2>/dev/null; then
    kill "${OLD_PID}" 2>/dev/null || true
    sleep 1
  fi
fi

# Prefer systemd --user if lingering is enabled, otherwise launch clean background daemon
USE_SYSTEMD=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  LINGER="$(loginctl show-user "$USER" 2>/dev/null | grep -o 'Linger=yes' || true)"
  if [ -n "${LINGER}" ]; then
    USE_SYSTEMD=1
  fi
fi

MAKEFILE_FLAG=""
if [ "${ALLOW_MAKEFILE}" = "1" ]; then
  MAKEFILE_FLAG="--allow-makefile"
fi

if [ "${USE_SYSTEMD}" = "1" ]; then
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/paperops-server.service" <<UNIT
[Unit]
Description=PaperOps Multi-User Lab Server
After=network.target

[Service]
Type=simple
WorkingDirectory=${BASE_DIR}
Environment=PAPEROPS_DATA_DIR=${DATA_DIR}
Environment=PAPEROPS_SERVER_MODE=1
Environment=PAPEROPS_WORKSPACE_ROOT=${WS_DIR}
Environment=PAPEROPS_ALLOW_MAKEFILE=${ALLOW_MAKEFILE}
ExecStart=${VENV_DIR}/bin/paperops serve --host ${BIND_HOST} --port ${PORT} --server-mode --workspace-root ${WS_DIR} ${MAKEFILE_FLAG}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now paperops-server.service
  systemctl --user restart paperops-server.service
else
  nohup env \
    PAPEROPS_DATA_DIR="${DATA_DIR}" \
    PAPEROPS_SERVER_MODE=1 \
    PAPEROPS_WORKSPACE_ROOT="${WS_DIR}" \
    PAPEROPS_ALLOW_MAKEFILE="${ALLOW_MAKEFILE}" \
    "${VENV_DIR}/bin/paperops" serve \
      --host "${BIND_HOST}" \
      --port "${PORT}" \
      --server-mode \
      --workspace-root "${WS_DIR}" \
      ${MAKEFILE_FLAG} \
      >> "${LOG_FILE}" 2>&1 < /dev/null &
  echo $! > "${PID_FILE}"
fi

sleep 2
CHECK_HOST="${BIND_HOST}"
if [ "${CHECK_HOST}" = "0.0.0.0" ]; then
  CHECK_HOST="127.0.0.1"
fi
curl --noproxy "*" -sf "http://${CHECK_HOST}:${PORT}/api/health" && echo ""
echo "[PaperOps Deploy] Server running at http://${BIND_HOST}:${PORT} (mode=$([ "${USE_SYSTEMD}" = "1" ] && echo systemd || echo nohup))"
REMOTE_EOF

echo "[PaperOps Deploy] 4/4 Done! Open http://${BIND_HOST}:${PORT} in your browser to create the initial admin account."
