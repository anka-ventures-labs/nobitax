#!/usr/bin/env bash
# Atomic nightly backup for Nobitax on anka-asus-ci (zero-sudo safe).
# - Runs `pg_dump --format=custom` of the Nobitax DB into ~/services/nobitax/backups/ (chmod 700).
# - Archives ~/services/nobitax/vault/ into a compressed .tar.gz with SHA-256 checksums.
# - Prunes local backups older than NOBITAX_BACKUP_RETENTION_DAYS (default: 14).
# - Optionally syncs off-box via rsync when NOBITAX_BACKUP_RSYNC_TARGET is configured.

set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
SSH_HOST="${ASUS_HOST:-anka-asus-ci}"
RUN_LOCAL=false
ENV_FILE_ARG=""

usage() {
  cat <<'EOF'
Usage: backup-nobitax.sh [--local] [--host <ssh-host>] [--env-file <path>]

Options:
  --local             Run directly on the current host (skip SSH dispatch)
  --host <ssh-host>   SSH target (default: anka-asus-ci)
  --env-file <path>   Path to env file (default: ~/services/nobitax/.env.prod)
  -h, --help          Show this help message

Optional environment variables (in .env.prod):
  NOBITAX_BACKUP_RETENTION_DAYS   Local retention in days (default: 14)
  NOBITAX_BACKUP_RSYNC_TARGET     Optional off-box rsync destination, e.g.:
                                  nmmacmini@100.x.y.z:"/Volumes/My Book/backups/nobitax/"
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
  echo "[backup-nobitax] Dispatching to ${SSH_HOST} via SSH..."
  ssh -o BatchMode=yes "$SSH_HOST" 'mkdir -p ~/services/nobitax/bin'
  scp -q "$SCRIPT_PATH" "${SSH_HOST}:~/services/nobitax/bin/backup-nobitax.sh"
  EXTRA_FLAGS="--local"
  if [[ -n "$ENV_FILE_ARG" ]]; then
    EXTRA_FLAGS="${EXTRA_FLAGS} --env-file $(printf '%q' "$ENV_FILE_ARG")"
  fi
  exec ssh -o BatchMode=yes "$SSH_HOST" \
    "chmod 700 ~/services/nobitax/bin/backup-nobitax.sh && ~/services/nobitax/bin/backup-nobitax.sh ${EXTRA_FLAGS}"
fi

if [[ "$(id -u)" -eq 0 ]]; then
  echo "ERROR: Refusing to run backup-nobitax.sh as root." >&2
  exit 1
fi

NOBITAX_HOME="${NOBITAX_HOME:-$HOME/services/nobitax}"
PG_BIN="${PG_BIN:-/usr/lib/postgresql/17/bin}"
ENV_FILE="${ENV_FILE_ARG:-${NOBITAX_HOME}/.env.prod}"
BACKUP_DIR="${NOBITAX_HOME}/backups"
RUN_DIR="${NOBITAX_HOME}/run"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: Missing env file ${ENV_FILE}" >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

mkdir -p "$BACKUP_DIR" "$RUN_DIR"
chmod 700 "$BACKUP_DIR" "$RUN_DIR"

LOCK_FILE="${RUN_DIR}/backup-nobitax.lock"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[backup-nobitax] Another backup is already running; skipping."
    exit 0
  fi
fi

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-55433}"
PGDATABASE="${PGDATABASE:-nobitax}"
PGUSER="${PGUSER:-nobitax}"
VAULT_DIR="${NOBITAX_VAULT_DIR:-${NOBITAX_HOME}/vault}"
RETENTION_DAYS="${NOBITAX_BACKUP_RETENTION_DAYS:-14}"
RSYNC_TARGET="${NOBITAX_BACKUP_RSYNC_TARGET:-}"

TIMESTAMP="$(date -u '+%Y%m%dT%H%M%SZ')"
DB_DUMP_FINAL="${BACKUP_DIR}/nobitax-db-${TIMESTAMP}.dump"
DB_DUMP_TMP="${DB_DUMP_FINAL}.tmp"
VAULT_ARCHIVE_FINAL="${BACKUP_DIR}/nobitax-vault-${TIMESTAMP}.tar.gz"
VAULT_ARCHIVE_TMP="${VAULT_ARCHIVE_FINAL}.tmp"

cleanup_tmp() {
  rm -f "$DB_DUMP_TMP" "$VAULT_ARCHIVE_TMP"
}
trap cleanup_tmp EXIT

checksum_file() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$(dirname "$target")" && sha256sum "$(basename "$target")" > "${target}.sha256")
  else
    (cd "$(dirname "$target")" && shasum -a 256 "$(basename "$target")" > "${target}.sha256")
  fi
  chmod 600 "${target}.sha256"
}

echo "[backup-nobitax] Starting backup (${TIMESTAMP})..."

# 1. Atomic PostgreSQL custom-format dump
if [[ ! -x "${PG_BIN}/pg_dump" ]]; then
  echo "ERROR: Missing ${PG_BIN}/pg_dump" >&2
  exit 1
fi

umask 077
# Use libpq's environment for credentials, never put DATABASE_URL in argv.
if [[ "$PGHOST" != 127.0.0.1 || "$PGPORT" != 55433 || ! "$PGDATABASE" =~ ^[A-Za-z0-9_]+$ ||
      ( -n "${DATABASE_URL:-}" && "$DATABASE_URL" != *"@127.0.0.1:55433/$PGDATABASE" ) ]]; then
  echo "ERROR: Expected the configured Nobitax database on 127.0.0.1:55433." >&2
  exit 1
fi
PGPASSWORD="${PGPASSWORD:-}" "${PG_BIN}/pg_dump" -w \
  --format=custom --compress=6 --no-owner --no-privileges \
  -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" \
  --file="$DB_DUMP_TMP"
chmod 600 "$DB_DUMP_TMP"
mv "$DB_DUMP_TMP" "$DB_DUMP_FINAL"
checksum_file "$DB_DUMP_FINAL"
echo "[backup-nobitax] DB dump OK: ${DB_DUMP_FINAL} ($(du -h "$DB_DUMP_FINAL" | awk '{print $1}'))"

# 2. Atomic compressed vault archive
if [[ -d "$VAULT_DIR" ]]; then
  tar -czf "$VAULT_ARCHIVE_TMP" -C "$(dirname "$VAULT_DIR")" "$(basename "$VAULT_DIR")"
  chmod 600 "$VAULT_ARCHIVE_TMP"
  mv "$VAULT_ARCHIVE_TMP" "$VAULT_ARCHIVE_FINAL"
  checksum_file "$VAULT_ARCHIVE_FINAL"
  echo "[backup-nobitax] Vault archive OK: ${VAULT_ARCHIVE_FINAL} ($(du -h "$VAULT_ARCHIVE_FINAL" | awk '{print $1}'))"
else
  echo "[backup-nobitax] WARNING: Vault directory ${VAULT_DIR} does not exist; skipping vault archive." >&2
fi

# 3. Prune local backups older than RETENTION_DAYS (default 14 days)
if [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  PRUNED_COUNT="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'nobitax-*' -mtime +"$RETENTION_DAYS" -print | wc -l | tr -d ' ')"
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'nobitax-*' -mtime +"$RETENTION_DAYS" -delete
  echo "[backup-nobitax] Pruned ${PRUNED_COUNT} local backup file(s) older than ${RETENTION_DAYS} days."
fi

# 4. Optional off-box rsync mirror (e.g. Mac mini external drive)
if [[ -n "$RSYNC_TARGET" ]]; then
  echo "[backup-nobitax] Syncing backups off-box to ${RSYNC_TARGET}..."
  if rsync -az --protect-args --chmod=F600,D700 "${BACKUP_DIR}/" "${RSYNC_TARGET}"; then
    echo "[backup-nobitax] Off-box rsync OK."
  else
    echo "[backup-nobitax] WARNING: Off-box rsync failed (local backups remain intact in ${BACKUP_DIR})." >&2
    exit 1
  fi
fi

echo "[backup-nobitax] Backup complete."
