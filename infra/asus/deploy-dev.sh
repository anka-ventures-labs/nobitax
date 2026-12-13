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
    RSYNC_ARGS=(
      -az
      --delete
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

    echo "[deploy-dev] Syncing repository to ${SSH_HOST}:${REMOTE_BASE}/app/..."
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

# 1. Ensure PG17 :55433 and vault dirs are up.
if [[ ! -f "$ENV_FILE" ]] || ! "${PG_BIN}/pg_isready" -h 127.0.0.1 -p 55433 >/dev/null 2>&1; then
  echo "[deploy-dev] Bootstrapping PostgreSQL 17 and vault..."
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

# Helper: stop a managed process cleanly via its PID file only (never broad pkill).
stop_pidfile() {
  local name="$1"
  local pidfile="$2"
  if [[ -f "$pidfile" ]]; then
    local pid
    pid="$(tr -d '[:space:]' < "$pidfile")"
    if [[ -n "$pid" && "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      echo "[deploy-dev] Stopping ${name} (PID ${pid})..."
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.5
      done
      if kill -0 "$pid" 2>/dev/null; then
        echo "[deploy-dev] Force-stopping ${name} (PID ${pid})..."
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pidfile"
  fi
}

# 2. Apply SQL migrations idempotently with checksum tracking.
apply_migrations() {
  local mig_dir=""
  for candidate in \
    "${APP_DIR}/database/migrations" \
    "${APP_DIR}/supabase/migrations" \
    "${APP_DIR}/db/migrations" \
    "${APP_DIR}/migrations"; do
    if [[ -d "$candidate" ]]; then
      mig_dir="$candidate"
      break
    fi
  done

  if [[ -z "$mig_dir" ]]; then
    echo "[deploy-dev] No SQL migrations directory found yet — skipping migrations."
    return 0
  fi

  echo "[deploy-dev] Ensuring schema_migrations tracking table..."
  "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
SQL

  local applied_count=0
  local skipped_count=0
  local sql_file
  while IFS= read -r sql_file; do
    [[ -z "$sql_file" ]] && continue
    local base checksum existing
    base="$(basename "$sql_file")"
    checksum="$(sha256sum "$sql_file" | awk '{print $1}')"
    # Query safely via \getenv (no SQL quoting hazard).
    existing="$(
      MIG_FILE="$base" "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -tA -v ON_ERROR_STOP=1 <<'SQL'
\getenv mig_file MIG_FILE
SELECT sha256 FROM public.schema_migrations WHERE filename = :'mig_file';
SQL
    )"

    if [[ -n "$existing" ]]; then
      if [[ "$existing" != "$checksum" ]]; then
        echo "WARNING: Migration ${base} already applied with different checksum (recorded=${existing}, current=${checksum}); skipping." >&2
      fi
      skipped_count=$((skipped_count + 1))
      continue
    fi

    echo "[deploy-dev] Applying migration: ${base}"
    "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 --single-transaction -f "$sql_file"
    MIG_FILE="$base" MIG_SUM="$checksum" "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 <<'SQL'
\getenv mig_file MIG_FILE
\getenv mig_sum MIG_SUM
INSERT INTO public.schema_migrations (filename, sha256) VALUES (:'mig_file', :'mig_sum');
SQL
    applied_count=$((applied_count + 1))
  done < <(find "$mig_dir" -maxdepth 1 -type f -name '*.sql' | sort)

  echo "[deploy-dev] Migrations complete (applied=${applied_count}, skipped=${skipped_count})."
}

if [[ "$SKIP_MIGRATIONS" == false ]]; then
  apply_migrations
fi

# 3. Install & build Next.js app (low-memory safe on 3.2 GiB RAM host).
HAS_WEB=false
if [[ -f "${APP_DIR}/package.json" ]]; then
  HAS_WEB=true
  if [[ "$SKIP_BUILD" == false ]]; then
    echo "[deploy-dev] Installing and building Next.js app in ${APP_DIR}..."
    (
      cd "$APP_DIR"
      build_node_opts="${NODE_OPTIONS:---max-old-space-size=1024}"
      if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
        NODE_OPTIONS="$build_node_opts" pnpm install --frozen-lockfile || NODE_OPTIONS="$build_node_opts" pnpm install
        NODE_OPTIONS="$build_node_opts" pnpm run build
      else
        NODE_OPTIONS="$build_node_opts" npm ci || NODE_OPTIONS="$build_node_opts" npm install
        NODE_OPTIONS="$build_node_opts" npm run build
      fi
    )
  fi
else
  echo "[deploy-dev] No package.json in ${APP_DIR} yet — skipping web build."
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
    if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
      NODE_OPTIONS="$run_node_opts" setsid nohup pnpm exec next start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    else
      NODE_OPTIONS="$run_node_opts" setsid nohup npx next start -H "$APP_HOST" -p "$APP_PORT" </dev/null >>"$WEB_LOG" 2>&1 &
    fi
    echo "$!" > "$WEB_PIDFILE"
  )
  echo "[deploy-dev] Started nobitax-web (PID $(cat "$WEB_PIDFILE"), log: ${WEB_LOG})."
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
      setsid nohup "${WORKER_DIR}/.venv/bin/uvicorn" main:app --host "$WORKER_HOST" --port "$WORKER_PORT" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${APP_DIR}/.venv/bin/uvicorn" ]]; then
      setsid nohup "${APP_DIR}/.venv/bin/uvicorn" main:app --host "$WORKER_HOST" --port "$WORKER_PORT" </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${WORKER_DIR}/.venv/bin/python" && -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup "${WORKER_DIR}/.venv/bin/python" main.py </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -x "${APP_DIR}/.venv/bin/python" && -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup "${APP_DIR}/.venv/bin/python" main.py </dev/null >>"$WORKER_LOG" 2>&1 &
    elif [[ -f "${WORKER_DIR}/main.py" ]]; then
      setsid nohup python3 main.py </dev/null >>"$WORKER_LOG" 2>&1 &
    else
      echo "WARNING: Worker directory found (${WORKER_DIR}) but no runnable entrypoint (main.py / uvicorn)." >&2
      exit 0
    fi
    echo "$!" > "$WORKER_PIDFILE"
  )
  if [[ -f "$WORKER_PIDFILE" ]]; then
    echo "[deploy-dev] Started nobitax-worker (PID $(cat "$WORKER_PIDFILE"), log: ${WORKER_LOG})."
  fi
fi

# 7. Run healthcheck.
if [[ -x "${BIN_DIR}/healthcheck.sh" ]]; then
  echo ""
  "${BIN_DIR}/healthcheck.sh" --local
fi
