#!/usr/bin/env bash
# Zero-sudo reboot persistence & production cron installer for Nobitax on anka-asus-ci.
# - Installs user-level systemd units when `loginctl` linger is enabled, OR falls back
#   cleanly to an idempotent `crontab` @reboot + 1-min watchdog (zero-sudo safe!).
# - Installs production cron entries calling 127.0.0.1:3100/api/cron/* with CRON_SECRET
#   loaded from .env.prod via curl stdin config (never leaking CRON_SECRET in crontab or ps argv),
#   plus nightly backup-nobitax.sh.

set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
RUN_LOCAL=false
MODE="auto"
ENV_FILE_ARG=""

usage() {
  cat <<'EOF'
Usage: install-systemd-and-crons.sh [options]

Options:
  --local                 Run directly on the target host (skip SSH dispatch)
  --host <ssh-host>       SSH target (default: anka-asus-ci)
  --env-file <path>       Path to env file (default: ~/services/nobitax/.env.prod)
  --mode auto|systemd|cron
                          Service persistence backend (default: auto; uses systemd --user
                          only when Linger=yes, otherwise @reboot + 1-min cron watchdog)
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)
      RUN_LOCAL=true
      shift
      ;;
    --host)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --host requires an argument" >&2
        exit 2
      fi
      SSH_HOST="$2"
      shift 2
      ;;
    --env-file)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --env-file requires an argument" >&2
        exit 2
      fi
      ENV_FILE_ARG="$2"
      shift 2
      ;;
    --mode)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --mode requires an argument" >&2
        exit 2
      fi
      MODE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$MODE" in
  auto|systemd|cron) ;;
  *)
    echo "ERROR: Invalid --mode '${MODE}' (expected auto, systemd, or cron)" >&2
    exit 2
    ;;
esac

# Dispatch over SSH when invoked from workstation.
if [[ "$RUN_LOCAL" == false && ! -d "${HOME}/services/nobitax" ]]; then
  echo "[install-systemd-and-crons] Dispatching to ${SSH_HOST} via SSH..."
  ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/bin'
  scp -q "$SCRIPT_PATH" "${SSH_HOST}:~/services/nobitax/bin/install-systemd-and-crons.sh"
  EXTRA_FLAGS="--local --mode ${MODE}"
  if [[ -n "$ENV_FILE_ARG" ]]; then
    EXTRA_FLAGS="${EXTRA_FLAGS} --env-file $(printf '%q' "$ENV_FILE_ARG")"
  fi
  exec ssh -o BatchMode=yes "$SSH_HOST" \
    "chmod 700 ~/services/nobitax/bin/install-systemd-and-crons.sh && ~/services/nobitax/bin/install-systemd-and-crons.sh ${EXTRA_FLAGS}"
fi

if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Refusing to run as root." >&2
  exit 1
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
APP_DIR="${NOBITAX_HOME}/app"
BIN_DIR="${NOBITAX_HOME}/bin"
LOG_DIR="${NOBITAX_HOME}/logs"
RUN_DIR="${NOBITAX_HOME}/run"
PGDATA="${NOBITAX_HOME}/pgdata"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
ENV_FILE="${ENV_FILE_ARG:-${NOBITAX_HOME}/.env.prod}"

mkdir -p "$BIN_DIR" "$LOG_DIR" "$RUN_DIR"
chmod 700 "$RUN_DIR"

# 1. Install helper to invoke /api/cron/<route> without exposing CRON_SECRET in crontab or ps argv.
cat > "${BIN_DIR}/run-cron-endpoint.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

ROUTE="${1:-}"
ENV_FILE="${2:-$HOME/services/nobitax/.env.prod}"
LOG_FILE="$HOME/services/nobitax/logs/cron.log"

if [[ -z "$ROUTE" ]]; then
  echo "Usage: run-cron-endpoint.sh <route-slug> [env-file]" >&2
  exit 2
fi

if [[ ! -f "$ENV_FILE" ]]; then
  printf '[%s] [cron:%s] ERROR missing env file %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$ROUTE" "$ENV_FILE" >> "$LOG_FILE"
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

APP_PORT="${APP_PORT:-3100}"
if [[ "$ROUTE" == atum-bot-worker && "${NOBITAX_ATUM_BOT_ENABLED:-}" != true ]]; then
  exit 0
fi
if [[ "$ROUTE" == atum-launch-reconcile && "${NOBITAX_ATUM_LAUNCH_ENABLED:-}" != true &&
      "${NOBITAX_ATUM_PANEL_ENABLED:-}" != true && "${NOBITAX_ATUM_GROUP_ENABLED:-}" != true ]]; then
  exit 0
fi
if [[ -z "${CRON_SECRET:-}" ]]; then
  printf '[%s] [cron:%s] ERROR CRON_SECRET unset in %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$ROUTE" "$ENV_FILE" >> "$LOG_FILE"
  exit 1
fi

# Pass Authorization header over stdin (-K -) so CRON_SECRET never appears in process argv.
BODY="$(printf 'header = "Authorization: Bearer %s"\n' "$CRON_SECRET" \
  | curl -sS --max-time 60 -X POST -K - -w '\nHTTP_STATUS:%{http_code}' \
    "http://127.0.0.1:${APP_PORT}/api/cron/${ROUTE}" 2>&1 || true)"

HTTP_CODE="$(printf '%s' "$BODY" | awk -F: '/^HTTP_STATUS:/ {print $2}' | tail -n 1)"
RESP_LINE="$(printf '%s' "$BODY" | sed '/^HTTP_STATUS:/d' | tr '\n' ' ' | cut -c1-400)"

printf '[%s] [cron:%s] status=%s body=%s\n' \
  "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$ROUTE" "${HTTP_CODE:-err}" "$RESP_LINE" >> "$LOG_FILE"

[[ "$HTTP_CODE" == "200" ]]
EOF
chmod 700 "${BIN_DIR}/run-cron-endpoint.sh"

# 2. Install idempotent service watchdog script (used for @reboot + 1-min fallback when Linger=no).
cat > "${BIN_DIR}/ensure-services.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail

export PATH="\$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:\${PATH}"

NOBITAX_HOME="\${NOBITAX_HOME:-${NOBITAX_HOME}}"
APP_DIR="\${NOBITAX_HOME}/app"
LOG_DIR="\${NOBITAX_HOME}/logs"
RUN_DIR="\${NOBITAX_HOME}/run"
PGDATA="\${NOBITAX_HOME}/pgdata"
PG_BIN="${PG_BIN}"
ENV_FILE="\${1:-${ENV_FILE}}"
LOCK_FILE="\${RUN_DIR}/ensure-services.lock"

exec 9>"\$LOCK_FILE"
if ! flock -n 9; then
  exit 0
fi

# 1) PostgreSQL 17 (:55433)
if [[ -f "\${PGDATA}/PG_VERSION" ]]; then
  if ! "\${PG_BIN}/pg_isready" -h 127.0.0.1 -p 55433 >/dev/null 2>&1; then
    printf '[%s] [watchdog] Starting Nobitax PG17 (:55433)...\n' "\$(date -u '+%Y-%m-%dT%H:%M:%SZ')" >> "\${LOG_DIR}/watchdog.log"
    "\${PG_BIN}/pg_ctl" -D "\$PGDATA" -l "\${LOG_DIR}/postgres.log" -w start 9>&- >> "\${LOG_DIR}/watchdog.log" 2>&1 || true
  fi
fi

if [[ ! -f "\$ENV_FILE" ]]; then
  exit 0
fi

set -a
# shellcheck source=/dev/null
source "\$ENV_FILE"
set +a

APP_HOST="\${APP_HOST:-127.0.0.1}"
APP_PORT="\${APP_PORT:-3100}"
WORKER_HOST="\${WORKER_HOST:-127.0.0.1}"
WORKER_PORT="\${WORKER_PORT:-3101}"
WORKER_DIR="\${APP_DIR}/worker"

# 2) Python Worker (:3101) with WORKER_MAX_CONCURRENCY=1
if [[ -d "\$WORKER_DIR" ]]; then
  if ! curl -sS -o /dev/null --max-time 3 "http://127.0.0.1:\${WORKER_PORT}/health" 2>/dev/null; then
    printf '[%s] [watchdog] Starting Python worker (:%s, WORKER_MAX_CONCURRENCY=1)...\n' "\$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "\$WORKER_PORT" >> "\${LOG_DIR}/watchdog.log"
    (
      exec 9>&-
      cd "\$WORKER_DIR"
      export WORKER_HOST="\$WORKER_HOST"
      export WORKER_PORT="\$WORKER_PORT"
      export WORKER_MAX_CONCURRENCY="\${WORKER_MAX_CONCURRENCY:-1}"
      export WORKER_QUEUE_TIMEOUT_SECONDS="\${WORKER_QUEUE_TIMEOUT_SECONDS:-45}"
      if [[ -x "\${WORKER_DIR}/.venv/bin/uvicorn" ]]; then
        setsid nohup "\${WORKER_DIR}/.venv/bin/uvicorn" main:app --app-dir "\$WORKER_DIR" --host "\$WORKER_HOST" --port "\$WORKER_PORT" --workers 1 </dev/null >>"\${LOG_DIR}/worker.log" 2>&1 &
      elif [[ -x "\${APP_DIR}/.venv/bin/uvicorn" ]]; then
        setsid nohup "\${APP_DIR}/.venv/bin/uvicorn" main:app --app-dir "\$WORKER_DIR" --host "\$WORKER_HOST" --port "\$WORKER_PORT" --workers 1 </dev/null >>"\${LOG_DIR}/worker.log" 2>&1 &
      else
        setsid nohup python3 "\${WORKER_DIR}/main.py" </dev/null >>"\${LOG_DIR}/worker.log" 2>&1 &
      fi
      printf '%s\n' "\$!" > "\${RUN_DIR}/worker.pid"
    )
  fi
fi

# 3) Next.js Web (:3100) with NODE_OPTIONS=--max-old-space-size=640
if [[ -f "\${APP_DIR}/.next/BUILD_ID" ]]; then
  if ! curl -sS -o /dev/null --max-time 3 "http://127.0.0.1:\${APP_PORT}/api/health" 2>/dev/null; then
    printf '[%s] [watchdog] Starting Next.js web (:%s, max-old-space-size=640)...\n' "\$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "\$APP_PORT" >> "\${LOG_DIR}/watchdog.log"
    (
      exec 9>&-
      cd "\$APP_DIR"
      export NODE_ENV=production
      export HOSTNAME="\$APP_HOST"
      export PORT="\$APP_PORT"
      export NODE_OPTIONS="--max-old-space-size=640"
      if [[ -x "\${APP_DIR}/node_modules/.bin/next" ]]; then
        setsid nohup "\${APP_DIR}/node_modules/.bin/next" start -H "\$APP_HOST" -p "\$APP_PORT" </dev/null >>"\${LOG_DIR}/web.log" 2>&1 &
      else
        setsid nohup node "\${APP_DIR}/node_modules/next/dist/bin/next" start -H "\$APP_HOST" -p "\$APP_PORT" </dev/null >>"\${LOG_DIR}/web.log" 2>&1 &
      fi
      printf '%s\n' "\$!" > "\${RUN_DIR}/web.pid"
    )
  fi
fi
EOF
chmod 700 "${BIN_DIR}/ensure-services.sh"

# 3. Decide between user-level systemd units (when Linger=yes) vs crontab @reboot + 1-min watchdog.
USE_SYSTEMD=false
LINGER_STATE="no"
if command -v loginctl >/dev/null 2>&1; then
  LINGER_STATE="$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo 'no')"
fi

if [[ "$MODE" == "systemd" ]]; then
  USE_SYSTEMD=true
elif [[ "$MODE" == "auto" && "$LINGER_STATE" == "yes" ]] \
  && command -v systemctl >/dev/null 2>&1 \
  && systemctl --user show-environment >/dev/null 2>&1; then
  USE_SYSTEMD=true
fi

if [[ "$USE_SYSTEMD" == true ]]; then
  UNIT_DIR="${HOME}/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  echo "[install-systemd-and-crons] Linger=${LINGER_STATE}; installing user systemd units in ${UNIT_DIR}..."

  cat > "${UNIT_DIR}/nobitax-pg17.service" <<EOF
[Unit]
Description=Nobitax Isolated PostgreSQL 17 (:55433)
After=network-online.target

[Service]
Type=forking
ExecStart=${PG_BIN}/pg_ctl -D ${PGDATA} -l ${LOG_DIR}/postgres.log -w start
ExecStop=${PG_BIN}/pg_ctl -D ${PGDATA} -m fast stop
ExecReload=${PG_BIN}/pg_ctl -D ${PGDATA} reload
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

  cat > "${UNIT_DIR}/nobitax-worker.service" <<EOF
[Unit]
Description=Nobitax Python Worker (:3101, concurrency=1)
After=network-online.target nobitax-pg17.service
Wants=nobitax-pg17.service

[Service]
Type=simple
WorkingDirectory=${APP_DIR}/worker
EnvironmentFile=${ENV_FILE}
Environment=WORKER_HOST=127.0.0.1
Environment=WORKER_PORT=3101
Environment=WORKER_MAX_CONCURRENCY=1
Environment=WORKER_QUEUE_TIMEOUT_SECONDS=45
ExecStart=/usr/bin/env bash -c 'if [ -x "${APP_DIR}/worker/.venv/bin/uvicorn" ]; then exec "${APP_DIR}/worker/.venv/bin/uvicorn" main:app --app-dir "${APP_DIR}/worker" --host "\${WORKER_HOST}" --port "\${WORKER_PORT}" --workers 1; elif [ -x "${APP_DIR}/.venv/bin/uvicorn" ]; then exec "${APP_DIR}/.venv/bin/uvicorn" main:app --app-dir "${APP_DIR}/worker" --host "\${WORKER_HOST}" --port "\${WORKER_PORT}" --workers 1; else exec python3 "${APP_DIR}/worker/main.py"; fi'
Restart=on-failure
RestartSec=5
MemoryMax=900M

[Install]
WantedBy=default.target
EOF

  cat > "${UNIT_DIR}/nobitax-web.service" <<EOF
[Unit]
Description=Nobitax Next.js Production Web (:3100)
After=network-online.target nobitax-pg17.service nobitax-worker.service
Wants=nobitax-pg17.service nobitax-worker.service

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=640
ExecStart=${APP_DIR}/node_modules/.bin/next start -H 127.0.0.1 -p 3100
Restart=on-failure
RestartSec=5
MemoryMax=850M

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable nobitax-pg17.service nobitax-worker.service nobitax-web.service
  echo "[install-systemd-and-crons] Enabled user systemd units: nobitax-pg17, nobitax-worker, nobitax-web."
else
  echo "[install-systemd-and-crons] User systemd linger not active (Linger=${LINGER_STATE}); using zero-sudo crontab @reboot + 1-min watchdog fallback."
fi

# 4. Install idempotent managed crontab block (preserves all non-Nobitax user cron lines).
BEGIN_MARK="# BEGIN NOBITAX MANAGED CRONS"
END_MARK="# END NOBITAX MANAGED CRONS"

EXISTING_CRON="$(crontab -l 2>/dev/null || true)"
CLEANED_CRON="$(printf '%s\n' "$EXISTING_CRON" | awk -v b="$BEGIN_MARK" -v e="$END_MARK" '
  $0 == b { skip = 1; next }
  $0 == e { skip = 0; next }
  !skip { print }
')"

NEW_BLOCK="$(cat <<EOF
${BEGIN_MARK}
SHELL=/bin/bash
PATH=${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin
$(if [[ "$USE_SYSTEMD" == false ]]; then
printf '@reboot %s/ensure-services.sh %s >> %s/watchdog.log 2>&1\n' "$BIN_DIR" "$ENV_FILE" "$LOG_DIR"
printf '* * * * * %s/ensure-services.sh %s >> %s/watchdog.log 2>&1\n' "$BIN_DIR" "$ENV_FILE" "$LOG_DIR"
fi)
* * * * * ${BIN_DIR}/run-cron-endpoint.sh purchase-reconcile ${ENV_FILE}
* * * * * ${BIN_DIR}/run-cron-endpoint.sh atum-outbox ${ENV_FILE}
* * * * * ${BIN_DIR}/run-cron-endpoint.sh atum-bot-worker ${ENV_FILE}
*/5 * * * * ${BIN_DIR}/run-cron-endpoint.sh atum-launch-reconcile ${ENV_FILE}
*/15 * * * * ${BIN_DIR}/run-cron-endpoint.sh llm-spend-watchdog ${ENV_FILE}
15 2 * * * ${BIN_DIR}/run-cron-endpoint.sh privacy-retention ${ENV_FILE}
30 2 * * * ${BIN_DIR}/backup-nobitax.sh --local --env-file ${ENV_FILE} >> ${LOG_DIR}/backup.log 2>&1
${END_MARK}
EOF
)"

TMP_CRON="$(mktemp)"
trap 'rm -f "$TMP_CRON"' EXIT
{
  if [[ -n "${CLEANED_CRON//[[:space:]]/}" ]]; then
    printf '%s\n\n' "$CLEANED_CRON"
  fi
  printf '%s\n' "$NEW_BLOCK"
} > "$TMP_CRON"

crontab "$TMP_CRON"
echo "[install-systemd-and-crons] Installed managed crontab block successfully."
crontab -l | awk -v b="$BEGIN_MARK" -v e="$END_MARK" '$0 == b {p=1} p {print} $0 == e {p=0}'
