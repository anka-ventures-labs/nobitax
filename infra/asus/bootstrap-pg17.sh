#!/usr/bin/env bash
# Idempotent, zero-sudo PostgreSQL 17 + private vault bootstrap for Nobitax dev on anka-asus-ci.
# Never touches existing host services (moonvn :55432, gha-runner :5432, MinIO :9000/:9001).

set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
RUN_LOCAL=false

usage() {
  cat <<'EOF'
Usage: bootstrap-pg17.sh [--local] [--host <ssh-host>]

Options:
  --local            Run directly on the current host (skip SSH dispatch).
  --host <ssh-host>  SSH host alias or user@host (default: anka-asus-ci).
  -h, --help         Show this help message.

Environment overrides (when running on target host):
  NOBITAX_HOME       Base directory (default: $HOME/services/nobitax)
  PG_BIN             Postgres 17 bin dir (default: /usr/lib/postgresql/17/bin)
  PG_PORT            Postgres port (default: 55433)
  PG_DB              Database name (default: nobitax_dev)
  PG_USER            Application role name (default: nobitax)
  PG_MAX_CONNECTIONS Max PG17 connections (default: 50)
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

# Auto-dispatch over SSH when invoked from a workstation without PG17 server binaries.
if [[ "$RUN_LOCAL" == false && ! -x /usr/lib/postgresql/17/bin/initdb ]]; then
  echo "[bootstrap-pg17] Dispatching to ${SSH_HOST} via SSH..."
  ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/bin'
  scp -q "$SCRIPT_PATH" "${SSH_HOST}:~/services/nobitax/bin/bootstrap-pg17.sh"
  exec ssh -o BatchMode=yes "$SSH_HOST" 'chmod 700 ~/services/nobitax/bin/bootstrap-pg17.sh && ~/services/nobitax/bin/bootstrap-pg17.sh --local'
fi

# --- Local execution on target host ---

if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Refusing to run as root. Run as the owning non-root user (e.g. minhnkn)." >&2
  exit 1
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
PGDATA="${PGDATA:-$NOBITAX_HOME/pgdata}"
PGSOCK="${PGSOCK:-$NOBITAX_HOME/run}"
PG_PORT="${PG_PORT:-55433}"
PG_DB="${PG_DB:-nobitax_dev}"
PG_USER="${PG_USER:-nobitax}"
PG_MAX_CONNECTIONS="${PG_MAX_CONNECTIONS:-50}"
PG_LOG="${PG_LOG:-$NOBITAX_HOME/logs/postgres.log}"
ENV_FILE="${ENV_FILE:-$NOBITAX_HOME/.env.dev}"
VAULT_DIR="${VAULT_DIR:-$NOBITAX_HOME/vault}"
APP_PORT="${APP_PORT:-3100}"
WORKER_PORT="${WORKER_PORT:-3101}"

# Guard against accidentally colliding with existing host services.
case "$PG_PORT" in
  5432|55432|9000|9001)
    echo "ERROR: Refusing to bind PG_PORT=${PG_PORT}; reserved for existing host services." >&2
    exit 1
    ;;
esac

for bin in initdb pg_ctl psql pg_isready; do
  if [[ ! -x "${PG_BIN}/${bin}" ]]; then
    echo "ERROR: Missing PostgreSQL 17 binary: ${PG_BIN}/${bin}" >&2
    exit 1
  fi
done

echo "[bootstrap-pg17] Preparing directories under ${NOBITAX_HOME}..."
mkdir -p \
  "$NOBITAX_HOME/app" \
  "$NOBITAX_HOME/bin" \
  "$NOBITAX_HOME/logs" \
  "$PGSOCK" \
  "$VAULT_DIR/uploads" \
  "$VAULT_DIR/artifacts" \
  "$VAULT_DIR/packs" \
  "$VAULT_DIR/exports"

chmod 700 "$PGSOCK" "$VAULT_DIR" \
  "$VAULT_DIR/uploads" \
  "$VAULT_DIR/artifacts" \
  "$VAULT_DIR/packs" \
  "$VAULT_DIR/exports"

# Helper: generate a cryptographically strong hex secret (bytes * 2 hex chars).
gen_secret() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    python3 -c "import secrets; print(secrets.token_hex(${bytes}))"
  fi
}

# Helper: read an existing env var value from $ENV_FILE if present.
read_existing_env() {
  local key="$1"
  if [[ -f "$ENV_FILE" ]]; then
    awk -F= -v k="$key" '$1 == k {sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE" | tr -d '\r\n'
  fi
}

# Preserve existing secrets on re-runs; otherwise generate URL-safe random secrets (stored only in .env.dev mode 600).
PG_PASS="$(read_existing_env PGPASSWORD)"
WORKER_HMAC_SECRET="$(read_existing_env NOBITAX_WORKER_HMAC_SECRET)"
SESSION_SECRET="$(read_existing_env NOBITAX_SESSION_SECRET)"
STORAGE_SIGNING_KEY="$(read_existing_env NOBITAX_STORAGE_SIGNING_KEY)"
OPERATOR_TOKEN="$(read_existing_env NOBITAX_OPERATOR_TOKEN)"
PAYOS_CHECKSUM_KEY_VAL="$(read_existing_env PAYOS_CHECKSUM_KEY)"
DEV_AUTH_VAL="$(read_existing_env NOBITAX_DEV_AUTH)"
DEV_PAYOS_MOCK_VAL="$(read_existing_env NOBITAX_DEV_PAYOS_MOCK)"

if [[ -z "$PG_PASS" ]]; then
  PG_PASS="$(gen_secret 24)"
  echo "[bootstrap-pg17] Generated new PostgreSQL password (stored only in ${ENV_FILE}, mode 600)."
else
  echo "[bootstrap-pg17] Preserving existing PostgreSQL password from ${ENV_FILE}."
fi

if [[ -z "$WORKER_HMAC_SECRET" ]]; then
  WORKER_HMAC_SECRET="$(gen_secret 32)"
  echo "[bootstrap-pg17] Generated new NOBITAX_WORKER_HMAC_SECRET (stored only in ${ENV_FILE}, mode 600)."
fi
[[ -z "$SESSION_SECRET" ]] && SESSION_SECRET="$(gen_secret 32)"
[[ -z "$STORAGE_SIGNING_KEY" ]] && STORAGE_SIGNING_KEY="$(gen_secret 32)"
[[ -z "$OPERATOR_TOKEN" ]] && OPERATOR_TOKEN="$(gen_secret 24)"
[[ -z "$PAYOS_CHECKSUM_KEY_VAL" ]] && PAYOS_CHECKSUM_KEY_VAL="$(gen_secret 24)"
[[ -z "$DEV_AUTH_VAL" ]] && DEV_AUTH_VAL="1"
[[ -z "$DEV_PAYOS_MOCK_VAL" ]] && DEV_PAYOS_MOCK_VAL="1"

# Detect active LAN and Tailscale IPs so listen_addresses never fails if an interface is down.
LISTEN_LIST="127.0.0.1"
LAN_IP=""
TS_IP=""
if command -v ip >/dev/null 2>&1; then
  if ip -4 -o addr show | awk '{print $4}' | cut -d/ -f1 | grep -qx '192.168.1.21'; then
    LAN_IP="192.168.1.21"
    LISTEN_LIST="${LISTEN_LIST},${LAN_IP}"
  fi
  if ip -4 -o addr show | awk '{print $4}' | cut -d/ -f1 | grep -qx '100.70.91.72'; then
    TS_IP="100.70.91.72"
    LISTEN_LIST="${LISTEN_LIST},${TS_IP}"
  fi
fi

APP_PUBLIC_HOST="${LAN_IP:-127.0.0.1}"

# Write .env.dev cleanly with 0600 permissions; preserve any extra custom lines if present.
write_env_file() {
  local tmp_env
  tmp_env="$(mktemp "${NOBITAX_HOME}/.env.dev.tmp.XXXXXX")"
  chmod 600 "$tmp_env"
  {
    printf '# Nobitax Asus dev environment — managed by bootstrap-pg17.sh (DO NOT COMMIT)\n'
    printf 'NOBITAX_ENV=development\n'
    printf 'NOBITAX_HOME=%s\n' "$NOBITAX_HOME"
    printf 'NOBITAX_VAULT_DIR=%s\n' "$VAULT_DIR"
    printf 'PGHOST=127.0.0.1\n'
    printf 'PGPORT=%s\n' "$PG_PORT"
    printf 'PGDATABASE=%s\n' "$PG_DB"
    printf 'PGUSER=%s\n' "$PG_USER"
    printf 'PGPASSWORD=%s\n' "$PG_PASS"
    printf 'DATABASE_URL=postgresql://%s:%s@127.0.0.1:%s/%s\n' "$PG_USER" "$PG_PASS" "$PG_PORT" "$PG_DB"
    printf 'APP_HOST=0.0.0.0\n'
    printf 'APP_PORT=%s\n' "$APP_PORT"
    printf 'NEXT_PUBLIC_APP_URL=http://%s:%s\n' "$APP_PUBLIC_HOST" "$APP_PORT"
    printf 'WORKER_HOST=127.0.0.1\n'
    printf 'WORKER_PORT=%s\n' "$WORKER_PORT"
    printf 'WORKER_URL=http://127.0.0.1:%s\n' "$WORKER_PORT"
    printf 'NOBITAX_WORKER_URL=http://127.0.0.1:%s\n' "$WORKER_PORT"
    printf 'NOBITAX_WORKER_HMAC_SECRET=%s\n' "$WORKER_HMAC_SECRET"
    printf 'NOBITAX_SESSION_SECRET=%s\n' "$SESSION_SECRET"
    printf 'NOBITAX_STORAGE_SIGNING_KEY=%s\n' "$STORAGE_SIGNING_KEY"
    printf 'NOBITAX_OPERATOR_TOKEN=%s\n' "$OPERATOR_TOKEN"
    printf 'PAYOS_CHECKSUM_KEY=%s\n' "$PAYOS_CHECKSUM_KEY_VAL"
    printf 'NOBITAX_DEV_AUTH=%s\n' "$DEV_AUTH_VAL"
    printf 'NOBITAX_DEV_PAYOS_MOCK=%s\n' "$DEV_PAYOS_MOCK_VAL"
  } > "$tmp_env"

  # Preserve any extra user-added variables from a previous .env.dev (e.g. API keys).
  if [[ -f "$ENV_FILE" ]]; then
    grep -Ev '^(#|$|NOBITAX_ENV=|NOBITAX_HOME=|NOBITAX_VAULT_DIR=|PGHOST=|PGPORT=|PGDATABASE=|PGUSER=|PGPASSWORD=|DATABASE_URL=|APP_HOST=|APP_PORT=|NEXT_PUBLIC_APP_URL=|WORKER_HOST=|WORKER_PORT=|WORKER_URL=|NOBITAX_WORKER_URL=|NOBITAX_WORKER_HMAC_SECRET=|NOBITAX_SESSION_SECRET=|NOBITAX_STORAGE_SIGNING_KEY=|NOBITAX_OPERATOR_TOKEN=|PAYOS_CHECKSUM_KEY=|NOBITAX_DEV_AUTH=|NOBITAX_DEV_PAYOS_MOCK=)' "$ENV_FILE" >> "$tmp_env" || true
  fi

  mv "$tmp_env" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

write_env_file

# Initialize isolated PG17 cluster if not present.
if [[ ! -f "${PGDATA}/PG_VERSION" ]]; then
  echo "[bootstrap-pg17] Initializing isolated PostgreSQL 17 cluster in ${PGDATA}..."
  mkdir -p "$PGDATA"
  chmod 700 "$PGDATA"
  "${PG_BIN}/initdb" \
    -D "$PGDATA" \
    --encoding=UTF8 \
    --locale=C.UTF-8 \
    --auth-local=peer \
    --auth-host=scram-sha-256
else
  echo "[bootstrap-pg17] Existing PostgreSQL cluster found in ${PGDATA} (PG $(cat "${PGDATA}/PG_VERSION"))."
fi

# Ensure conf.d drop-in directory is enabled in postgresql.conf.
mkdir -p "${PGDATA}/conf.d"
chmod 700 "${PGDATA}/conf.d"
if ! grep -Eq "^include_dir[[:space:]]*=[[:space:]]*'conf\.d'" "${PGDATA}/postgresql.conf"; then
  printf "\n# Managed by Nobitax bootstrap-pg17.sh\ninclude_dir = 'conf.d'\n" >> "${PGDATA}/postgresql.conf"
fi

# Write low-memory, isolated PG17 settings for the 3.2 GiB RAM Asus host.
cat > "${PGDATA}/conf.d/99-nobitax.conf" <<EOF
# Managed by infra/asus/bootstrap-pg17.sh
listen_addresses = '${LISTEN_LIST}'
port = ${PG_PORT}
unix_socket_directories = '${PGSOCK}'
unix_socket_permissions = 0700

# Low-footprint tuning for 3.2 GiB RAM Asus host
max_connections = ${PG_MAX_CONNECTIONS}
shared_buffers = 128MB
work_mem = 4MB
maintenance_work_mem = 32MB
effective_cache_size = 512MB
wal_buffers = 4MB
min_wal_size = 64MB
max_wal_size = 512MB
max_worker_processes = 4
max_parallel_workers = 2
max_parallel_workers_per_gather = 1

# Auth & diagnostics
password_encryption = 'scram-sha-256'
logging_collector = off
log_min_duration_statement = 1000
timezone = 'Asia/Ho_Chi_Minh'
EOF
chmod 600 "${PGDATA}/conf.d/99-nobitax.conf"

# Restrict TCP authentication to loopback, local LAN (/24), and Tailscale CGNAT (/10) with scram-sha-256.
cat > "${PGDATA}/pg_hba.conf" <<'EOF'
# Managed by infra/asus/bootstrap-pg17.sh
# TYPE  DATABASE        USER            ADDRESS                 METHOD
local   all             all                                     peer
host    all             all             127.0.0.1/32            scram-sha-256
host    all             all             ::1/128                 scram-sha-256
host    all             all             192.168.1.0/24          scram-sha-256
host    all             all             100.64.0.0/10           scram-sha-256
EOF
chmod 600 "${PGDATA}/pg_hba.conf"

# Start or reload PostgreSQL 17 cluster.
if "${PG_BIN}/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
  echo "[bootstrap-pg17] PostgreSQL 17 is already running; reloading configuration..."
  "${PG_BIN}/pg_ctl" -D "$PGDATA" reload >/dev/null
  # Restart cleanly only if a postmaster-context parameter (port, listen_addresses, shared_buffers, etc.) changed.
  if "${PG_BIN}/psql" -h "$PGSOCK" -p "$PG_PORT" -d postgres -tAc \
    "SELECT count(*) FROM pg_settings WHERE pending_restart;" | grep -qv '^0$'; then
    echo "[bootstrap-pg17] Restarting PostgreSQL 17 to apply postmaster-level settings..."
    "${PG_BIN}/pg_ctl" -D "$PGDATA" -l "$PG_LOG" -w restart
  fi
else
  echo "[bootstrap-pg17] Starting PostgreSQL 17 on ${LISTEN_LIST}:${PG_PORT}..."
  "${PG_BIN}/pg_ctl" -D "$PGDATA" -l "$PG_LOG" -w start
fi

"${PG_BIN}/pg_isready" -h "$PGSOCK" -p "$PG_PORT"

# Create/update application role using \getenv so the secret never appears in process argv.
echo "[bootstrap-pg17] Ensuring role '${PG_USER}' and database '${PG_DB}'..."
NOBITAX_INIT_PASS="$PG_PASS" NOBITAX_INIT_USER="$PG_USER" "${PG_BIN}/psql" \
  -h "$PGSOCK" -p "$PG_PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv target_user NOBITAX_INIT_USER
\getenv target_pass NOBITAX_INIT_PASS
SELECT format('CREATE ROLE %I WITH LOGIN', :'target_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'target_user')
\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'target_user', :'target_pass')
\gexec
SQL

NOBITAX_INIT_USER="$PG_USER" NOBITAX_INIT_DB="$PG_DB" "${PG_BIN}/psql" \
  -h "$PGSOCK" -p "$PG_PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv target_user NOBITAX_INIT_USER
\getenv target_db NOBITAX_INIT_DB
SELECT format('CREATE DATABASE %I OWNER %I ENCODING ''UTF8''', :'target_db', :'target_user')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'target_db')
\gexec
SELECT format('ALTER DATABASE %I OWNER TO %I', :'target_db', :'target_user')
\gexec
SQL

# Enable required extensions (pg_trgm, pgcrypto) and optional pgvector if installed on host.
echo "[bootstrap-pg17] Enabling extensions on '${PG_DB}'..."
"${PG_BIN}/psql" -h "$PGSOCK" -p "$PG_PORT" -d "$PG_DB" -v ON_ERROR_STOP=1 <<'SQL'
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS vector';
    RAISE NOTICE 'Extension vector (pgvector) enabled.';
  ELSE
    RAISE NOTICE 'Extension vector (pgvector) is NOT installed on this host (skipped).';
  END IF;
END
$$;
SQL

# Verify TCP authentication via scram-sha-256 on 127.0.0.1:55433 as the application role.
echo "[bootstrap-pg17] Verifying TCP connection to 127.0.0.1:${PG_PORT} as '${PG_USER}'..."
PGPASSWORD="$PG_PASS" "${PG_BIN}/psql" \
  -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 <<'SQL'
SELECT version();
SELECT current_database(), current_user, inet_server_addr(), inet_server_port();
SELECT extname, extversion FROM pg_extension WHERE extname IN ('pg_trgm', 'pgcrypto', 'vector') ORDER BY extname;
SQL

echo "[bootstrap-pg17] Bootstrap complete."
echo "  Listen addresses : ${LISTEN_LIST}"
echo "  Port             : ${PG_PORT}"
echo "  Database / Role  : ${PG_DB} / ${PG_USER}"
echo "  Vault directory  : ${VAULT_DIR} (mode 700)"
echo "  Env file         : ${ENV_FILE} (mode 600)"
