#!/usr/bin/env bash
# Zero-sudo dev deployment script for Nobitax on anka-asus-ci.
# Syncs app + packages + migrations to ~/services/nobitax/app, runs idempotent SQL migrations,
# installs/builds Next.js & Python worker, and restarts user-owned processes on :3100 and :3101.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
REMOTE_BASE="services/nobitax"

SKIP_SYNC=false
SKIP_MIGRATIONS=false
SKIP_BUILD=false
SKIP_WEB=false
SKIP_WORKER=false
DRY_RUN=false
RUN_REMOTE_PHASE=false

usage() {
  cat <<'EOF'
Usage: deploy-dev.sh [options]

Options:
  --host <ssh-host>   SSH target (default: anka-asus-ci)
  --skip-sync         Skip rsync from local repo to remote ~/services/nobitax/app
  --skip-migrations   Skip SQL migration application
  --skip-build        Skip dependency install and build
  --skip-web          Do not restart Next.js (:3100)
  --skip-worker       Do not restart Python worker (:3101)
  --dry-run           Show rsync plan without modifying remote host
  --remote-phase      Internal flag: execute remote build/migrate/restart phase on target host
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

# ---------------------------------------------------------------------------
# Phase 1: Local workstation -> rsync to anka-asus-ci & invoke remote phase
# ---------------------------------------------------------------------------
if [[ "$RUN_REMOTE_PHASE" == false ]]; then
  echo "[deploy-dev] Target host: ${SSH_HOST} (${REMOTE_BASE}/app)"

  if [[ "$DRY_RUN" == false ]]; then
    ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/app ~/services/nobitax/bin ~/services/nobitax/logs ~/services/nobitax/run'
  fi

  if [[ "$SKIP_SYNC" == false ]]; then
    if [[ -f "${REPO_ROOT}/vendor/sdk/SHA256SUMS" ]]; then
      echo "[deploy-dev] Verifying local vendor/sdk/SHA256SUMS..."
      if command -v sha256sum >/dev/null 2>&1; then
        (cd "${REPO_ROOT}/vendor/sdk" && sha256sum -c SHA256SUMS)
      else
        (cd "${REPO_ROOT}/vendor/sdk" && shasum -a 256 -c SHA256SUMS)
      fi
    else
      echo "ERROR: Missing ${REPO_ROOT}/vendor/sdk/SHA256SUMS" >&2
      exit 1
    fi

    RSYNC_ARGS=(
      -az
      --delete
      --include='/vendor/'
      --include='/vendor/sdk/'
      --include='/vendor/sdk/**'
      --include='/packages/'
      --include='/packages/**'
      --exclude='.git'
      --exclude='node_modules/'
      --exclude='.next/'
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
      --filter='P .next/'
      --filter='P .venv/'
      --filter='P .env*'
    )
    if [[ "$DRY_RUN" == true ]]; then
      RSYNC_ARGS+=(--dry-run --itemize-changes)
    fi

    echo "[deploy-dev] Syncing repository (including vendor/sdk/ and packages/) to ${SSH_HOST}:${REMOTE_BASE}/app/..."
    rsync "${RSYNC_ARGS[@]}" "${REPO_ROOT}/" "${SSH_HOST}:${REMOTE_BASE}/app/"
  fi

  if [[ "$DRY_RUN" == true ]]; then
    echo "[deploy-dev] Dry run complete; remote phase skipped."
    exit 0
  fi

  # Keep ~/services/nobitax/bin copies fresh.
  scp -q \
    "${SCRIPT_DIR}/bootstrap-pg17.sh" \
    "${SCRIPT_DIR}/deploy-dev.sh" \
    "${SCRIPT_DIR}/healthcheck.sh" \
    "${SSH_HOST}:~/services/nobitax/bin/"

  REMOTE_FLAGS=(--remote-phase)
  [[ "$SKIP_MIGRATIONS" == true ]] && REMOTE_FLAGS+=(--skip-migrations)
  [[ "$SKIP_BUILD" == true ]] && REMOTE_FLAGS+=(--skip-build)
  [[ "$SKIP_WEB" == true ]] && REMOTE_FLAGS+=(--skip-web)
  [[ "$SKIP_WORKER" == true ]] && REMOTE_FLAGS+=(--skip-worker)

  exec ssh -o BatchMode=yes "$SSH_HOST" \
    "chmod 700 ~/services/nobitax/bin/*.sh && ~/services/nobitax/bin/deploy-dev.sh ${REMOTE_FLAGS[*]}"
fi

# ---------------------------------------------------------------------------
# Phase 2: Remote execution on anka-asus-ci (zero sudo)
# ---------------------------------------------------------------------------
if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Refusing to run deploy-dev.sh as root." >&2
  exit 1
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
APP_DIR="${NOBITAX_HOME}/app"
BIN_DIR="${NOBITAX_HOME}/bin"
LOG_DIR="${NOBITAX_HOME}/logs"
RUN_DIR="${NOBITAX_HOME}/run"
ENV_FILE="${NOBITAX_HOME}/.env.dev"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH}"

# 1. Ensure PG17 :55433, vault dirs, and required runtime/worker env credentials are provisioned.
if [[ ! -f "$ENV_FILE" ]] \
  || ! "${PG_BIN}/pg_isready" -h 127.0.0.1 -p 55433 >/dev/null 2>&1 \
  || ! grep -q '^NOBITAX_WORKER_HMAC_SECRET=.\+' "$ENV_FILE" \
  || ! grep -q '^NOBITAX_WORKER_URL=.\+' "$ENV_FILE" \
  || ! grep -q '^NOBITAX_SESSION_SECRET=.\+' "$ENV_FILE" \
  || ! grep -q '^NOBITAX_STORAGE_SIGNING_KEY=.\+' "$ENV_FILE"; then
  echo "[deploy-dev] Bootstrapping PostgreSQL 17, vault, and runtime credentials..."
  "${BIN_DIR}/bootstrap-pg17.sh" --local
fi

# Load environment safely.
set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

APP_HOST="${APP_HOST:-0.0.0.0}"
APP_PORT="${APP_PORT:-3100}"
WORKER_HOST="${WORKER_HOST:-127.0.0.1}"
WORKER_PORT="${WORKER_PORT:-3101}"

# Helper: extract process start time (field 22 of /proc/<pid>/stat, parsed safely after last ')').
proc_start_time() {
  local pid="$1"
  if [[ -r "/proc/${pid}/stat" ]]; then
    awk '{ sub(/^.*\)[[:space:]]+/, ""); print $20 }' "/proc/${pid}/stat" 2>/dev/null || true
  fi
}

# Helper: write "<pid> <start_time>" to a PID file so recycled PIDs are never confused with ours.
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

# Helper: inspect a PID's start time, canonical /proc/<pid>/cwd, and process title/cmdline before signalling
# so we NEVER kill an unrelated recycled PID AND we properly recognize Next.js 15 (which rewrites argv[0] to "next-server (...)").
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
  if [[ -z "$cmdline" ]]; then
    return 1
  fi

  # Verify ownership via canonical cwd inside APP_DIR (works even when Next.js overwrites process.title)
  # OR explicit APP_DIR substring in cmdline as fallback when /proc/<pid>/cwd is unavailable.
  local path_ok=false
  if [[ -n "$cwd" && ( "$cwd" == "$app_real" || "$cwd" == "${app_real}/"* ) ]]; then
    path_ok=true
  elif [[ "$cmdline" == *"${APP_DIR}"* || "$cmdline" == *"${app_real}"* ]]; then
    path_ok=true
  fi
  if [[ "$path_ok" != true ]]; then
    return 1
  fi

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

# Helper: stop a managed process cleanly via its verified PID file only (never broad pkill).
stop_pidfile() {
  local name="$1"
  local pidfile="$2"
  if [[ -f "$pidfile" ]]; then
    local pid="" recorded_start=""
    read -r pid recorded_start < "$pidfile" || true
    if [[ -n "$pid" && "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      if ! pid_belongs_to_nobitax "$pid" "$name" "$recorded_start"; then
        echo "[deploy-dev] WARNING: Refusing to signal PID ${pid} from ${pidfile}; process cwd/start_time/cmdline does not belong to ${name}." >&2
        rm -f "$pidfile"
        return 0
      fi
      echo "[deploy-dev] Stopping ${name} (PID ${pid})..."
      kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.5
      done
      if kill -0 "$pid" 2>/dev/null && pid_belongs_to_nobitax "$pid" "$name" "$recorded_start"; then
        echo "[deploy-dev] Force-stopping ${name} (PID ${pid})..."
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pidfile"
  fi
}

# Helper: verify that the newly started PID (or a direct child of it) actually owns the listening TCP port.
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
    # Check direct child PIDs (e.g. if next wrapper spawned next-server child)
    local child_pid
    for child_pid in $(pgrep -P "$pid" 2>/dev/null || true); do
      if [[ "$ss_out" == *"pid=${child_pid},"* ]]; then
        return 0
      fi
    done
    echo "ERROR: ${name} (PID ${pid}) does not own listening port :${port}! Listener state:" >&2
    echo "$ss_out" >&2
    return 1
  fi
  return 0
}

# 2. Verify portable vendored SDK tarballs before installing.
if [[ -f "${APP_DIR}/vendor/sdk/SHA256SUMS" ]]; then
  echo "[deploy-dev] Verifying vendor/sdk/SHA256SUMS on target host..."
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "${APP_DIR}/vendor/sdk" && sha256sum -c SHA256SUMS)
  else
    (cd "${APP_DIR}/vendor/sdk" && shasum -a 256 -c SHA256SUMS)
  fi
else
  echo "ERROR: Missing ${APP_DIR}/vendor/sdk/SHA256SUMS on target host." >&2
  exit 1
fi

# 3. Install Node dependencies (so scripts/migrate.mjs and Next.js build have pg + vendored SDKs).
HAS_WEB=false
if [[ -f "${APP_DIR}/package.json" ]]; then
  HAS_WEB=true
  if [[ "$SKIP_BUILD" == false ]]; then
    echo "[deploy-dev] Installing Node dependencies in ${APP_DIR}..."
    (
      cd "$APP_DIR"
      build_node_opts="${NODE_OPTIONS:---max-old-space-size=1024}"
      if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
        NODE_OPTIONS="$build_node_opts" pnpm install --frozen-lockfile
      else
        NODE_OPTIONS="$build_node_opts" npm ci
      fi
    )
  fi
else
  echo "[deploy-dev] No package.json in ${APP_DIR} yet — skipping web build."
fi

# 4. Apply SQL migrations via the single unified Node runner (`scripts/migrate.mjs`).
apply_migrations() {
  if [[ ! -f "${APP_DIR}/scripts/migrate.mjs" ]]; then
    echo "ERROR: Unified migration runner ${APP_DIR}/scripts/migrate.mjs is missing." >&2
    exit 1
  fi
  echo "[deploy-dev] Applying migrations via unified runner (node scripts/migrate.mjs)..."
  (
    cd "$APP_DIR"
    node scripts/migrate.mjs
  )
}

if [[ "$SKIP_MIGRATIONS" == false ]]; then
  apply_migrations
fi

# 5. Build Next.js app (low-memory safe on 3.2 GiB RAM host).
if [[ "$HAS_WEB" == true && "$SKIP_BUILD" == false ]]; then
  echo "[deploy-dev] Building Next.js app in ${APP_DIR}..."
  (
    cd "$APP_DIR"
    build_node_opts="${NODE_OPTIONS:---max-old-space-size=1024}"
    if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
      NODE_OPTIONS="$build_node_opts" pnpm run build
    else
      NODE_OPTIONS="$build_node_opts" npm run build
    fi
  )
fi

# 4. Install Python worker dependencies if a worker directory exists.
WORKER_DIR=""
for candidate in "${APP_DIR}/worker" "${APP_DIR}/services/worker" "${APP_DIR}/packages/worker"; do
  if [[ -f "${candidate}/pyproject.toml" || -f "${candidate}/requirements.txt" || -f "${candidate}/main.py" ]]; then
    WORKER_DIR="$candidate"
    break
  fi
done

if [[ -n "$WORKER_DIR" ]]; then
  if [[ "$SKIP_BUILD" == false ]]; then
    echo "[deploy-dev] Installing Python worker dependencies in ${WORKER_DIR}..."
    (
      cd "$WORKER_DIR"
      if command -v uv >/dev/null 2>&1; then
        if [[ -f pyproject.toml ]]; then
          uv sync
        elif [[ -f requirements.txt ]]; then
          uv venv "${APP_DIR}/.venv"
          uv pip install --python "${APP_DIR}/.venv/bin/python" -r requirements.txt
        fi
      else
        python3 -m venv "${APP_DIR}/.venv"
        if [[ -f requirements.txt ]]; then
          "${APP_DIR}/.venv/bin/pip" install -r requirements.txt
        fi
      fi
    )
  fi
else
  echo "[deploy-dev] No Python worker found in ${APP_DIR} yet — skipping worker build."
fi

# 5. Restart Next.js (:3100) using detached setsid (survives SSH disconnect without linger/sudo).
if [[ "$SKIP_WEB" == false && "$HAS_WEB" == true ]]; then
  WEB_PIDFILE="${RUN_DIR}/web.pid"
  WEB_LOG="${LOG_DIR}/web.log"
  stop_pidfile "nobitax-web" "$WEB_PIDFILE"

  echo "[deploy-dev] Starting Next.js on ${APP_HOST}:${APP_PORT}..."
  (
    cd "$APP_DIR"
    export NODE_ENV=production
    export HOSTNAME="$APP_HOST"
    export PORT="$APP_PORT"
    run_node_opts="${NODE_OPTIONS:---max-old-space-size=768}"
    if [[ -x "${APP_DIR}/node_modules/.bin/next" ]]; then
      NODE_OPTIONS="$run_node_opts" setsid nohup "${APP_DIR}/node_modules/.bin/next" start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    elif [[ -f "${APP_DIR}/node_modules/next/dist/bin/next" ]]; then
      NODE_OPTIONS="$run_node_opts" setsid nohup node "${APP_DIR}/node_modules/next/dist/bin/next" start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    elif [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
      NODE_OPTIONS="$run_node_opts" setsid nohup pnpm --dir "$APP_DIR" exec next start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    else
      NODE_OPTIONS="$run_node_opts" setsid nohup npx --prefix "$APP_DIR" next start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    fi
    write_pidfile "$!" "$WEB_PIDFILE"
  )
  echo "[deploy-dev] Started nobitax-web (PID $(awk '{print $1}' "$WEB_PIDFILE"), log: ${WEB_LOG})."
fi

# 6. Restart Python worker (:3101) if present.
if [[ "$SKIP_WORKER" == false && -n "$WORKER_DIR" ]]; then
  WORKER_PIDFILE="${RUN_DIR}/worker.pid"
  WORKER_LOG="${LOG_DIR}/worker.log"
  stop_pidfile "nobitax-worker" "$WORKER_PIDFILE"

  echo "[deploy-dev] Starting Python worker on ${WORKER_HOST}:${WORKER_PORT}..."
  (
    cd "$WORKER_DIR"
    export WORKER_HOST="$WORKER_HOST"
    export WORKER_PORT="$WORKER_PORT"
    if [[ -x "${WORKER_DIR}/.venv/bin/uvicorn" ]]; then
      setsid nohup "${WORKER_DIR}/.venv/bin/uvicorn" main:app --app-dir "$WORKER_DIR" --host "$WORKER_HOST" --port "$WORKER_PORT" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${APP_DIR}/.venv/bin/uvicorn" ]]; then
      setsid nohup "${APP_DIR}/.venv/bin/uvicorn" main:app --app-dir "$WORKER_DIR" --host "$WORKER_HOST" --port "$WORKER_PORT" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${WORKER_DIR}/.venv/bin/python" && -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup "${WORKER_DIR}/.venv/bin/python" "${WORKER_DIR}/main.py" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${APP_DIR}/.venv/bin/python" && -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup "${APP_DIR}/.venv/bin/python" "${WORKER_DIR}/main.py" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup python3 "${WORKER_DIR}/main.py" </dev/null >>"$WORKER_LOG" 2>&1 &
    else
      echo "WARNING: Worker directory found (${WORKER_DIR}) but no runnable entrypoint (main.py / uvicorn)." >&2
      exit 0
    fi
    write_pidfile "$!" "$WORKER_PIDFILE"
  )
  if [[ -f "$WORKER_PIDFILE" ]]; then
    echo "[deploy-dev] Started nobitax-worker (PID $(awk '{print $1}' "$WORKER_PIDFILE"), log: ${WORKER_LOG})."
  fi
fi

# 8. Wait briefly for listeners, confirm new PIDs own their ports, then run strict healthcheck.
if [[ "$SKIP_WEB" == false && "$HAS_WEB" == true && -f "${RUN_DIR}/web.pid" ]]; then
  NEW_WEB_PID="$(awk '{print $1}' "${RUN_DIR}/web.pid")"
  for _ in $(seq 1 15); do
    if curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:${APP_PORT}/api/health" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  verify_pid_owns_port "$NEW_WEB_PID" "$APP_PORT" "nobitax-web"
fi

if [[ "$SKIP_WORKER" == false && -n "$WORKER_DIR" && -f "${RUN_DIR}/worker.pid" ]]; then
  NEW_WORKER_PID="$(awk '{print $1}' "${RUN_DIR}/worker.pid")"
  for _ in $(seq 1 10); do
    if curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:${WORKER_PORT}/health" 2>/dev/null; then
      break
    fi
    sleep 1
  done
  verify_pid_owns_port "$NEW_WORKER_PID" "$WORKER_PORT" "nobitax-worker"
fi

if [[ -x "${BIN_DIR}/healthcheck.sh" ]]; then
  echo ""
  HC_FLAGS=(--local --strict)
  if [[ "$SKIP_WORKER" == true || -z "$WORKER_DIR" ]]; then
    HC_FLAGS+=(--no-worker)
  fi
  "${BIN_DIR}/healthcheck.sh" "${HC_FLAGS[@]}"
fi
