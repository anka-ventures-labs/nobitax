#!/usr/bin/env bash
# Zero-sudo PRODUCTION deployment script for Nobitax on anka-asus-ci (3.2 GiB RAM host).
# Uses ~/services/nobitax/.env.prod (mode 600, separate from .env.dev), enforces strict
# production safety invariants BEFORE touching running processes, verifies vendor/sdk/SHA256SUMS,
# applies SQL migrations 001..010 via unified runner, supports --prebuilt off-box builds,
# restarts web (:3100) with --max-old-space-size=640 and worker (:3101) with WORKER_MAX_CONCURRENCY=1,
# and runs a strict healthcheck.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
REMOTE_BASE="services/nobitax"

PREBUILT=false
SKIP_SYNC=false
SKIP_MIGRATIONS=false
SKIP_BUILD=false
SKIP_WEB=false
SKIP_WORKER=false
DRY_RUN=false
RUN_REMOTE_PHASE=false

usage() {
  cat <<'EOF'
Usage: deploy-prod.sh [options]

Options:
  --host <ssh-host>   SSH target (default: anka-asus-ci)
  --prebuilt          Build Next.js locally off-box and sync .next/ + packages/dist/
                      to anka-asus-ci so the 3.2 GiB host skips `next build` (RECOMMENDED).
  --skip-sync         Skip rsync from local repo to remote ~/services/nobitax/app
  --skip-migrations   Skip SQL migration application
  --skip-build        Skip dependency install and build on both workstation & remote
  --skip-web          Do not restart Next.js (:3100)
  --skip-worker       Do not restart Python worker (:3101)
  --dry-run           Show rsync plan without modifying remote host
  --remote-phase      Internal flag: execute remote verify/migrate/restart phase on target host
  -h, --help          Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --host requires an argument" >&2
        exit 2
      fi
      SSH_HOST="$2"
      shift 2
      ;;
    --prebuilt)
      PREBUILT=true
      shift
      ;;
    --skip-sync)
      SKIP_SYNC=true
      shift
      ;;
    --skip-migrations)
      SKIP_MIGRATIONS=true
      shift
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --skip-web)
      SKIP_WEB=true
      shift
      ;;
    --skip-worker)
      SKIP_WORKER=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --remote-phase)
      RUN_REMOTE_PHASE=true
      shift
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

verify_vendor_checksums() {
  local base_dir="$1"
  local sums_file="${base_dir}/vendor/sdk/SHA256SUMS"
  if [[ ! -f "$sums_file" ]]; then
    echo "ERROR: Missing ${sums_file}" >&2
    exit 1
  fi
  echo "[deploy-prod] Verifying ${sums_file}..."
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "${base_dir}/vendor/sdk" && sha256sum -c SHA256SUMS)
  else
    (cd "${base_dir}/vendor/sdk" && shasum -a 256 -c SHA256SUMS)
  fi
}

# ---------------------------------------------------------------------------
# Phase 1: Local workstation -> optional off-box build -> rsync -> remote phase
# ---------------------------------------------------------------------------
if [[ "$RUN_REMOTE_PHASE" == false ]]; then
  echo "[deploy-prod] Target host: ${SSH_HOST} (${REMOTE_BASE}/app, prebuilt=${PREBUILT})"

  verify_vendor_checksums "$REPO_ROOT"

  if [[ "$PREBUILT" == true && "$SKIP_BUILD" == false && "$DRY_RUN" == false ]]; then
    echo "[deploy-prod] Building the current revision locally off-box..."
    (cd "$REPO_ROOT" && NEXT_PUBLIC_APP_URL=https://nobitax.atumplatform.com npm run build)
  fi

  if [[ "$DRY_RUN" == false ]]; then
    ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/app ~/services/nobitax/bin ~/services/nobitax/logs ~/services/nobitax/run ~/services/nobitax/backups && chmod 700 ~/services/nobitax/run ~/services/nobitax/backups'
  fi

  if [[ "$SKIP_SYNC" == false ]]; then
    RSYNC_ARGS=(
      -az
      --delete
      --exclude='/.nobitax-vault/'
      --include='/vendor/'
      --include='/vendor/sdk/'
      --include='/vendor/sdk/**'
      --include='/packages/'
      --include='/packages/**'
    )

    if [[ "$PREBUILT" == true ]]; then
      RSYNC_ARGS+=(
        --include='/.next/'
        --exclude='/.next/cache/'
        --include='/.next/**'
      )
    else
      RSYNC_ARGS+=(
        --exclude='.next/'
        --filter='P .next/'
      )
    fi

    RSYNC_ARGS+=(
      --exclude='.git'
      --exclude='node_modules/'
      --exclude='.turbo/'
      --exclude='.venv/'
      --exclude='__pycache__/'
      --exclude='.pytest_cache/'
      --exclude='coverage/'
      --exclude='.env'
      --exclude='.env.*'
      --exclude='*.log'
      --exclude='.DS_Store'
      --filter='P node_modules/'
      --filter='P .venv/'
      --filter='P .env*'
    )

    if [[ "$DRY_RUN" == true ]]; then
      RSYNC_ARGS+=(--dry-run --itemize-changes)
    fi

    echo "[deploy-prod] Syncing repository to ${SSH_HOST}:${REMOTE_BASE}/app/..."
    rsync "${RSYNC_ARGS[@]}" "${REPO_ROOT}/" "${SSH_HOST}:${REMOTE_BASE}/app/"
  fi

  if [[ "$DRY_RUN" == true ]]; then
    echo "[deploy-prod] Dry run complete; remote phase skipped."
    exit 0
  fi

  # Keep ~/services/nobitax/bin operational scripts synchronized.
  scp -q \
    "${SCRIPT_DIR}/bootstrap-pg17.sh" \
    "${SCRIPT_DIR}/deploy-prod.sh" \
    "${SCRIPT_DIR}/healthcheck.sh" \
    "${SCRIPT_DIR}/install-systemd-and-crons.sh" \
    "${SCRIPT_DIR}/backup-nobitax.sh" \
    "${SSH_HOST}:~/services/nobitax/bin/"

  REMOTE_FLAGS=(--remote-phase)
  [[ "$PREBUILT" == true ]] && REMOTE_FLAGS+=(--prebuilt)
  [[ "$SKIP_MIGRATIONS" == true ]] && REMOTE_FLAGS+=(--skip-migrations)
  [[ "$SKIP_BUILD" == true ]] && REMOTE_FLAGS+=(--skip-build)
  [[ "$SKIP_WEB" == true ]] && REMOTE_FLAGS+=(--skip-web)
  [[ "$SKIP_WORKER" == true ]] && REMOTE_FLAGS+=(--skip-worker)

  exec ssh -o BatchMode=yes "$SSH_HOST" \
    "chmod 700 ~/services/nobitax/bin/*.sh && ~/services/nobitax/bin/deploy-prod.sh ${REMOTE_FLAGS[*]}"
fi

# ---------------------------------------------------------------------------
# Phase 2: Remote execution on anka-asus-ci (zero sudo)
# ---------------------------------------------------------------------------
if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Refusing to run deploy-prod.sh as root." >&2
  exit 1
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
APP_DIR="${NOBITAX_HOME}/app"
BIN_DIR="${NOBITAX_HOME}/bin"
LOG_DIR="${NOBITAX_HOME}/logs"
RUN_DIR="${NOBITAX_HOME}/run"
ENV_FILE="${ENV_FILE:-${NOBITAX_HOME}/.env.prod}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH}"

# ---------------------------------------------------------------------------
# 1. Production Safety Invariants (HARD FAIL before touching running services)
# ---------------------------------------------------------------------------
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Missing production env file ${ENV_FILE}. Create it with chmod 600 before deploying." >&2
  exit 1
fi

env_mode="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE" 2>/dev/null || echo 'unknown')"
if [[ "$env_mode" != "600" ]]; then
  echo "ERROR: ${ENV_FILE} permissions are ${env_mode}; expected 600 (run: chmod 600 ${ENV_FILE})." >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

SAFETY_FAILURES=0

safety_fail() {
  echo "[SAFETY FAIL] $1" >&2
  SAFETY_FAILURES=$((SAFETY_FAILURES + 1))
}

is_placeholder_secret() {
  local val="$1"
  local lower
  lower="$(printf '%s' "$val" | tr '[:upper:]' '[:lower:]')"
  [[ -z "$val" ]] && return 0
  [[ "${#val}" -lt 16 ]] && return 0
  [[ "$lower" == dev-* || "$lower" == dev_* || "$lower" == *change-me* || "$lower" == *replace-me* || "$lower" == replace-with-* || "$lower" == *placeholder* || "$lower" == *example* ]] && return 0
  return 1
}

if [[ "${NOBITAX_ENV:-}" != "production" ]]; then
  safety_fail "NOBITAX_ENV must be 'production' (got '${NOBITAX_ENV:-<unset>}')."
fi

if [[ "${NOBITAX_DEV_AUTH:-}" != "0" ]]; then
  safety_fail "NOBITAX_DEV_AUTH must be '0' in production (got '${NOBITAX_DEV_AUTH:-<unset>}')."
fi

if [[ "${NOBITAX_DEV_AUTH_ENABLED:-false}" == "true" || "${NOBITAX_DEV_AUTH_ENABLED:-0}" == "1" ]]; then
  safety_fail "NOBITAX_DEV_AUTH_ENABLED must be disabled in production."
fi

if [[ "${NOBITAX_DEV_PAYOS_MOCK:-}" != "0" ]]; then
  safety_fail "NOBITAX_DEV_PAYOS_MOCK must be '0' in production (got '${NOBITAX_DEV_PAYOS_MOCK:-<unset>}')."
fi

# Check the actual migration target as well as the separate pg_isready settings.
if [[ "${PGHOST:-127.0.0.1}" != 127.0.0.1 || "${PGPORT:-55433}" != 55433 ||
      ! "${DATABASE_URL:-}" =~ ^postgres(ql)?://[^/?#@]+@127\.0\.0\.1:55433/[a-zA-Z0-9_]+$ ||
      "${DATABASE_URL:-}" != *"/${PGDATABASE:-nobitax}" || "${NOBITAX_DB_DRIVER:-}" == memory ]]; then
  safety_fail "DATABASE_URL and PG settings must select the same database on 127.0.0.1:55433."
fi

for secret_var in \
  NOBITAX_SESSION_SECRET \
  NOBITAX_STORAGE_SIGNING_KEY \
  NOBITAX_WORKER_HMAC_SECRET \
  CRON_SECRET; do
  val="${!secret_var:-}"
  if is_placeholder_secret "$val"; then
    safety_fail "${secret_var} must be set (>= 16 chars) and MUST NOT be a dev-*/placeholder value."
  fi
done

for optional_secret_var in NOBITAX_AUTH_SECRET PAYOS_CHECKSUM_KEY NOBITAX_OPERATOR_TOKEN ATUM_SPECIALIST_BEARER_TOKEN ATUM_LIFECYCLE_SIGNING_SECRET; do
  val="${!optional_secret_var:-}"
  if [[ -n "$val" ]] && is_placeholder_secret "$val"; then
    safety_fail "${optional_secret_var} is set to an unsafe dev-*/placeholder value."
  fi
done

if [[ "$SAFETY_FAILURES" -gt 0 ]]; then
  echo "ERROR: Refusing to deploy — ${SAFETY_FAILURES} production safety invariant(s) failed." >&2
  exit 1
fi
echo "[deploy-prod] Production safety invariants PASSED."

APP_HOST="${APP_HOST:-127.0.0.1}"
APP_PORT="${APP_PORT:-3100}"
WORKER_HOST="${WORKER_HOST:-127.0.0.1}"
WORKER_PORT="${WORKER_PORT:-3101}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-55433}"

# Ensure PG17 is up on :55433 (never touching moonvn :55432 or gha-runner :5432).
if ! "${PG_BIN}/pg_isready" -h "$PGHOST" -p "$PGPORT" >/dev/null 2>&1; then
  echo "ERROR: Nobitax PostgreSQL 17 is not accepting connections on ${PGHOST}:${PGPORT}." >&2
  exit 1
fi

# 2. Verify vendored SDK checksums on target host.
verify_vendor_checksums "$APP_DIR"

# 3. Install Node dependencies & build (if not --skip-build).
if [[ "$SKIP_BUILD" == false ]]; then
  echo "[deploy-prod] Installing Node dependencies in ${APP_DIR}..."
  (
    cd "$APP_DIR"
    build_node_opts="--max-old-space-size=1024"
    if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
      NODE_OPTIONS="$build_node_opts" pnpm install --frozen-lockfile
    else
      NODE_OPTIONS="$build_node_opts" npm ci
    fi
  )
fi

# 4. Apply SQL migrations (001..010+) via unified Node migration runner.
if [[ "$SKIP_MIGRATIONS" == false ]]; then
  if [[ ! -f "${APP_DIR}/scripts/migrate.mjs" ]]; then
    echo "ERROR: Unified migration runner ${APP_DIR}/scripts/migrate.mjs is missing." >&2
    exit 1
  fi
  echo "[deploy-prod] Applying SQL migrations via node scripts/migrate.mjs..."
  (cd "$APP_DIR" && node scripts/migrate.mjs)
fi

# 5. Build Next.js only when NOT --prebuilt and NOT --skip-build.
if [[ "$PREBUILT" == true ]]; then
  if [[ ! -f "${APP_DIR}/.next/BUILD_ID" ]]; then
    echo "ERROR: --prebuilt specified but ${APP_DIR}/.next/BUILD_ID is missing." >&2
    exit 1
  fi
  echo "[deploy-prod] Using prebuilt .next/ (BUILD_ID: $(cat "${APP_DIR}/.next/BUILD_ID")) — skipping remote next build."
elif [[ "$SKIP_BUILD" == false ]]; then
  echo "[deploy-prod] Building Next.js on host with NODE_OPTIONS=--max-old-space-size=1024..."
  echo "[deploy-prod] TIP: Prefer --prebuilt to avoid RAM pressure on the 3.2 GiB Asus host."
  (
    cd "$APP_DIR"
    NODE_OPTIONS="--max-old-space-size=1024" npm run build
  )
fi

# 6. Install Python worker dependencies if not --skip-build.
WORKER_DIR="${APP_DIR}/worker"
if [[ -d "$WORKER_DIR" && "$SKIP_BUILD" == false ]]; then
  echo "[deploy-prod] Syncing Python worker dependencies in ${WORKER_DIR}..."
  (
    cd "$WORKER_DIR"
    if command -v uv >/dev/null 2>&1 && [[ -f pyproject.toml ]]; then
      uv sync --no-dev
    else
      python3 -m venv "${APP_DIR}/.venv"
      if [[ -f requirements.txt ]]; then
        "${APP_DIR}/.venv/bin/pip" install -r requirements.txt
      fi
    fi
  )
fi

# --- PID ownership helpers (never signal sibling services) ---
proc_start_time() {
  local pid="$1"
  if [[ -r "/proc/${pid}/stat" ]]; then
    awk '{ sub(/^.*\)[[:space:]]+/, ""); print $20 }' "/proc/${pid}/stat" 2>/dev/null || true
  fi
}

write_pidfile() {
  local pid="$1"
  local pidfile="$2"
  local st
  st="$(proc_start_time "$pid")"
  if [[ -n "$st" ]]; then
    printf '%s %s\n' "$pid" "$st" > "$pidfile"
  else
    printf '%s\n' "$pid" > "$pidfile"
  fi
}

pid_belongs_to_nobitax() {
  local pid="$1"
  local expected_kind="$2"
  local expected_start="${3:-}"

  if [[ -n "$expected_start" ]]; then
    local actual_start
    actual_start="$(proc_start_time "$pid")"
    if [[ -n "$actual_start" && "$actual_start" != "$expected_start" ]]; then
      return 1
    fi
  fi

  local cwd=""
  if [[ -L "/proc/${pid}/cwd" ]]; then
    cwd="$(readlink -f "/proc/${pid}/cwd" 2>/dev/null || true)"
  fi
  local app_real
  app_real="$(readlink -f "$APP_DIR" 2>/dev/null || printf '%s' "$APP_DIR")"

  local cmdline=""
  if [[ -r "/proc/${pid}/cmdline" ]]; then
    cmdline="$(tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null || true)"
  else
    cmdline="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  fi
  [[ -z "$cmdline" ]] && return 1

  local path_ok=false
  if [[ -n "$cwd" && ( "$cwd" == "$app_real" || "$cwd" == "${app_real}/"* ) ]]; then
    path_ok=true
  elif [[ "$cmdline" == *"${APP_DIR}"* || "$cmdline" == *"${app_real}"* ]]; then
    path_ok=true
  fi
  [[ "$path_ok" != true ]] && return 1

  case "$expected_kind" in
    nobitax-web)
      [[ "$cmdline" == *"next-server"* || "$cmdline" == *"next"* || "$cmdline" == *"node"* ]]
      ;;
    nobitax-worker)
      [[ "$cmdline" == *"uvicorn"* || "$cmdline" == *"main.py"* || "$cmdline" == *"python"* ]]
      ;;
    *)
      return 0
      ;;
  esac
}

stop_pidfile() {
  local name="$1"
  local pidfile="$2"
  if [[ -f "$pidfile" ]]; then
    local pid="" recorded_start=""
    read -r pid recorded_start < "$pidfile" || true
    if [[ -n "$pid" && "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      if ! pid_belongs_to_nobitax "$pid" "$name" "$recorded_start"; then
        echo "[deploy-prod] WARNING: Refusing to signal PID ${pid}; does not belong to ${name}." >&2
        rm -f "$pidfile"
        return 0
      fi
      echo "[deploy-prod] Stopping ${name} (PID ${pid})..."
      kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.5
      done
      if kill -0 "$pid" 2>/dev/null && pid_belongs_to_nobitax "$pid" "$name" "$recorded_start"; then
        echo "[deploy-prod] Force-stopping ${name} (PID ${pid})..."
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pidfile"
  fi
}

verify_pid_owns_port() {
  local pid="$1"
  local port="$2"
  local name="$3"
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "ERROR: ${name} (PID ${pid}) exited immediately after launch." >&2
    return 1
  fi
  if command -v ss >/dev/null 2>&1; then
    local ss_out
    ss_out="$(ss -ltnp "sport = :${port}" 2>/dev/null || true)"
    if [[ "$ss_out" == *"pid=${pid},"* ]]; then
      return 0
    fi
    local child_pid
    for child_pid in $(pgrep -P "$pid" 2>/dev/null || true); do
      if [[ "$ss_out" == *"pid=${child_pid},"* ]]; then
        return 0
      fi
    done
    echo "ERROR: ${name} (PID ${pid}) does not own listening port :${port}!" >&2
    echo "$ss_out" >&2
    return 1
  fi
  return 0
}

systemd_unit_enabled() {
  local unit="$1"
  command -v systemctl >/dev/null 2>&1 \
    && systemctl --user is-enabled "$unit" >/dev/null 2>&1
}

# 7. Restart Next.js web (:3100) with strict 640 MiB heap cap.
if [[ "$SKIP_WEB" == false ]]; then
  if systemd_unit_enabled "nobitax-web.service"; then
    echo "[deploy-prod] Restarting nobitax-web.service via systemd --user..."
    systemctl --user restart nobitax-web.service
  else
    WEB_PIDFILE="${RUN_DIR}/web.pid"
    WEB_LOG="${LOG_DIR}/web.log"
    stop_pidfile "nobitax-web" "$WEB_PIDFILE"

    echo "[deploy-prod] Starting Next.js production server on ${APP_HOST}:${APP_PORT} (NODE_OPTIONS=--max-old-space-size=640)..."
    (
      cd "$APP_DIR"
      export NODE_ENV=production
      export HOSTNAME="$APP_HOST"
      export PORT="$APP_PORT"
      export NODE_OPTIONS="--max-old-space-size=640"
      if [[ -x "${APP_DIR}/node_modules/.bin/next" ]]; then
        setsid nohup "${APP_DIR}/node_modules/.bin/next" start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
      else
        setsid nohup node "${APP_DIR}/node_modules/next/dist/bin/next" start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
      fi
      write_pidfile "$!" "$WEB_PIDFILE"
    )
    echo "[deploy-prod] Started nobitax-web (PID $(awk '{print $1}' "$WEB_PIDFILE"))."
  fi
fi

# 8. Restart Python worker (:3101) with WORKER_MAX_CONCURRENCY=1.
if [[ "$SKIP_WORKER" == false && -d "$WORKER_DIR" ]]; then
  if systemd_unit_enabled "nobitax-worker.service"; then
    echo "[deploy-prod] Restarting nobitax-worker.service via systemd --user..."
    systemctl --user restart nobitax-worker.service
  else
    WORKER_PIDFILE="${RUN_DIR}/worker.pid"
    WORKER_LOG="${LOG_DIR}/worker.log"
    stop_pidfile "nobitax-worker" "$WORKER_PIDFILE"

    echo "[deploy-prod] Starting Python worker on ${WORKER_HOST}:${WORKER_PORT} (WORKER_MAX_CONCURRENCY=1)..."
    (
      cd "$WORKER_DIR"
      export WORKER_HOST="$WORKER_HOST"
      export WORKER_PORT="$WORKER_PORT"
      export WORKER_MAX_CONCURRENCY="${WORKER_MAX_CONCURRENCY:-1}"
      export WORKER_QUEUE_TIMEOUT_SECONDS="${WORKER_QUEUE_TIMEOUT_SECONDS:-45}"
      if [[ -x "${WORKER_DIR}/.venv/bin/uvicorn" ]]; then
        setsid nohup "${WORKER_DIR}/.venv/bin/uvicorn" main:app --app-dir "$WORKER_DIR" --host "$WORKER_HOST" --port "$WORKER_PORT" --workers 1 </dev/null >>"$WORKER_LOG" 2>&1 &
      elif [[ -x "${APP_DIR}/.venv/bin/uvicorn" ]]; then
        setsid nohup "${APP_DIR}/.venv/bin/uvicorn" main:app --app-dir "$WORKER_DIR" --host "$WORKER_HOST" --port "$WORKER_PORT" --workers 1 </dev/null >>"$WORKER_LOG" 2>&1 &
      else
        setsid nohup python3 "${WORKER_DIR}/main.py" </dev/null >>"$WORKER_LOG" 2>&1 &
      fi
      write_pidfile "$!" "$WORKER_PIDFILE"
    )
    echo "[deploy-prod] Started nobitax-worker (PID $(awk '{print $1}' "$WORKER_PIDFILE"))."
  fi
fi

# 9. Wait for HTTP readiness, verify PID ownership (non-systemd), and run strict healthcheck.
if [[ "$SKIP_WEB" == false ]]; then
  for _ in $(seq 1 20); do
    if curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:${APP_PORT}/api/health" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  if ! systemd_unit_enabled "nobitax-web.service" && [[ -f "${RUN_DIR}/web.pid" ]]; then
    verify_pid_owns_port "$(awk '{print $1}' "${RUN_DIR}/web.pid")" "$APP_PORT" "nobitax-web"
  fi
fi

if [[ "$SKIP_WORKER" == false && -d "$WORKER_DIR" ]]; then
  for _ in $(seq 1 15); do
    if curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:${WORKER_PORT}/health" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  if ! systemd_unit_enabled "nobitax-worker.service" && [[ -f "${RUN_DIR}/worker.pid" ]]; then
    verify_pid_owns_port "$(awk '{print $1}' "${RUN_DIR}/worker.pid")" "$WORKER_PORT" "nobitax-worker"
  fi
  worker_health="$(curl -sS --max-time 3 "http://127.0.0.1:${WORKER_PORT}/health" || true)"
  if ! printf '%s' "$worker_health" | grep -q '"concurrency_limit":1'; then
    echo "[deploy-prod] WARNING: Worker /health did not report concurrency_limit=1: ${worker_health}" >&2
  fi
fi

if [[ -x "${BIN_DIR}/healthcheck.sh" ]]; then
  echo ""
  HC_FLAGS=(--local --strict)
  [[ "$SKIP_WORKER" == true ]] && HC_FLAGS+=(--no-worker)
  ENV_FILE="$ENV_FILE" "${BIN_DIR}/healthcheck.sh" "${HC_FLAGS[@]}"
fi

echo "[deploy-prod] Production deployment complete."
