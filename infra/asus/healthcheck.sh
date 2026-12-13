#!/usr/bin/env bash
# Healthcheck for Nobitax dev infrastructure on anka-asus-ci.
# Verifies PG17 (:55433), vault dirs/permissions, neighbor PG (:55432 read-only),
# app (:3100), worker (:3101), and host RAM/disk headroom.

set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
RUN_LOCAL=false
STRICT=false
CHECK_WORKER=true

usage() {
  cat <<'EOF'
Usage: healthcheck.sh [--local] [--host <ssh-host>] [--strict] [--no-worker]

Options:
  --local            Run directly on the current host (skip SSH dispatch).
  --host <ssh-host>  SSH host alias or user@host (default: anka-asus-ci).
  --strict           Fail if web (:3100/api/health) or worker (:3101/health) does not return HTTP 200.
  --no-worker        Skip requiring worker (:3101/health) when worker was not started.
  -h, --help         Show this help message.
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
    --strict)
      STRICT=true
      shift
      ;;
    --no-worker)
      CHECK_WORKER=false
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

if [[ "$RUN_LOCAL" == false && ! -d "${HOME}/services/nobitax" ]]; then
  ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/bin'
  scp -q "$SCRIPT_PATH" "${SSH_HOST}:~/services/nobitax/bin/healthcheck.sh"
  STRICT_FLAG=""
  [[ "$STRICT" == true ]] && STRICT_FLAG="--strict"
  exec ssh -o BatchMode=yes "$SSH_HOST" "chmod 700 ~/services/nobitax/bin/healthcheck.sh && ~/services/nobitax/bin/healthcheck.sh --local ${STRICT_FLAG}"
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
ENV_FILE="${ENV_FILE:-$NOBITAX_HOME/.env.dev}"
VAULT_DIR="${VAULT_DIR:-$NOBITAX_HOME/vault}"
RUN_DIR="${RUN_DIR:-$NOBITAX_HOME/run}"

FAILURES=0

pass() { printf '[PASS] %s\n' "$1"; }
warn() { printf '[WARN] %s\n' "$1"; }
fail() { printf '[FAIL] %s\n' "$1"; FAILURES=$((FAILURES + 1)); }

echo "=== Nobitax Asus Dev Healthcheck ($(hostname) @ $(date -u '+%Y-%m-%dT%H:%M:%SZ')) ==="

# 1. Env file & permissions
if [[ -f "$ENV_FILE" ]]; then
  env_mode="$(stat -c '%a' "$ENV_FILE")"
  if [[ "$env_mode" == "600" ]]; then
    pass ".env.dev exists (mode 600)"
  else
    fail ".env.dev mode is ${env_mode}, expected 600"
  fi
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
else
  fail "Missing ${ENV_FILE}"
fi

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-55433}"
PGDATABASE="${PGDATABASE:-nobitax_dev}"
PGUSER="${PGUSER:-nobitax}"
APP_PORT="${APP_PORT:-3100}"
WORKER_PORT="${WORKER_PORT:-3101}"

# 2. PostgreSQL 17 (:55433)
if "${PG_BIN}/pg_isready" -h "$PGHOST" -p "$PGPORT" >/dev/null 2>&1; then
  pass "PostgreSQL 17 accepting connections on ${PGHOST}:${PGPORT}"
  if pg_info="$(PGPASSWORD="${PGPASSWORD:-}" "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -tA -F'|' -v ON_ERROR_STOP=1 -c "SELECT current_database(), current_user, (SELECT count(*) FROM pg_stat_activity), current_setting('max_connections'), current_setting('shared_buffers'), pg_size_pretty(pg_database_size(current_database()));" 2>&1)"; then
    IFS='|' read -r db usr conns max_conns sbuf db_size <<< "$pg_info"
    pass "PG17 auth & query OK (db=${db}, user=${usr}, conns=${conns}/${max_conns}, shared_buffers=${sbuf}, size=${db_size})"
    exts="$(PGPASSWORD="${PGPASSWORD:-}" "${PG_BIN}/psql" -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -tAc "SELECT string_agg(extname || '=' || extversion, ', ' ORDER BY extname) FROM pg_extension WHERE extname IN ('pg_trgm', 'pgcrypto', 'vector');")"
    pass "PG17 extensions: ${exts:-none}"
  else
    fail "PG17 authenticated query failed: ${pg_info}"
  fi
else
  fail "PostgreSQL 17 NOT accepting connections on ${PGHOST}:${PGPORT}"
fi

# 3. Neighbor moonvn Postgres (:55432) read-only check
if "${PG_BIN}/pg_isready" -h 127.0.0.1 -p 55432 >/dev/null 2>&1; then
  pass "Neighbor service moonvn PG (:55432) untouched & accepting connections"
else
  warn "Neighbor service moonvn PG (:55432) did not respond to pg_isready"
fi

# 4. Private vault & runtime directories
for dir in "$VAULT_DIR" "$VAULT_DIR/uploads" "$VAULT_DIR/artifacts" "$VAULT_DIR/packs" "$VAULT_DIR/exports" "$RUN_DIR"; do
  if [[ -d "$dir" ]]; then
    dmode="$(stat -c '%a' "$dir")"
    if [[ "$dmode" == "700" ]]; then
      pass "Directory ${dir} OK (mode 700)"
    else
      fail "Directory ${dir} mode is ${dmode}, expected 700"
    fi
  else
    fail "Missing directory ${dir}"
  fi
done

for dir in "$NOBITAX_HOME/app" "$NOBITAX_HOME/logs"; do
  if [[ -d "$dir" ]]; then
    pass "Directory ${dir} exists"
  else
    fail "Missing directory ${dir}"
  fi
done

# 5. Next.js app (:3100)
check_http_service() {
  local name="$1"
  local port="$2"
  local health_path="$3"
  local pidfile="$4"
  local running=false

  if [[ -f "$pidfile" ]]; then
    local pid
    pid="$(tr -d '[:space:]' < "$pidfile")"
    if [[ -n "$pid" && "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      running=true
    fi
  fi

  if ss -tln 2>/dev/null | grep -qE ":${port}[[:space:]]"; then
    local code
    code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${port}${health_path}" 2>/dev/null || echo '000')"
    if [[ "$code" == "200" ]]; then
      pass "${name} (:${port}) healthy (HTTP 200 on ${health_path})"
    elif [[ "$STRICT" == true ]]; then
      fail "${name} (:${port}) unhealthy in --strict mode (${health_path} returned HTTP ${code}, expected 200)"
    elif [[ "$code" =~ ^[23] ]]; then
      pass "${name} (:${port}) healthy (HTTP ${code} on ${health_path})"
    else
      local root_code
      root_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${port}/" 2>/dev/null || echo '000')"
      if [[ "$root_code" =~ ^[234] ]]; then
        pass "${name} (:${port}) responding (${health_path}=${code}, /=${root_code})"
      else
        fail "${name} (:${port}) listening but unhealthy (${health_path}=${code}, /=${root_code})"
      fi
    fi
  else
    if [[ "$STRICT" == true ]]; then
      fail "${name} (:${port}) is NOT running (--strict)"
    elif [[ "$running" == true ]]; then
      warn "${name} PID alive but port :${port} not listening yet"
    else
      warn "${name} (:${port}) not running yet (pre-deploy state)"
    fi
  fi
}

check_http_service "Next.js web" "$APP_PORT" "/api/health" "${RUN_DIR}/web.pid"
if [[ "$CHECK_WORKER" == true ]]; then
  check_http_service "Python worker" "$WORKER_PORT" "/health" "${RUN_DIR}/worker.pid"
else
  warn "Python worker (:${WORKER_PORT}) check skipped (--no-worker)"
fi

# 6. Host memory & disk summary
echo "--- Host Resources ---"
free -h | awk 'NR<=2 {print}'
df -h "$NOBITAX_HOME" | awk 'NR<=2 {print}'

if [[ "$FAILURES" -gt 0 ]]; then
  echo "=== Healthcheck FAILED (${FAILURES} failure(s)) ==="
  exit 1
fi

echo "=== Healthcheck PASSED ==="
