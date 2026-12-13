# Nobitax Zero-Cost Dev Server (`anka-asus-ci`)

Isolated, zero-sudo development environment on the Asus Ubuntu LAN/Tailscale box (`anka-asus-ci`, user `minhnkn`) used in place of paid Vercel + Supabase during pre-production development and E2E testing.

## Isolation Guarantee

Existing services on `anka-asus-ci` are **never** touched, restarted, or shared:

| Service | Owner / Stack | Ports | Status |
| --- | --- | --- | --- |
| `moonvn` Postgres | Existing | `127.0.0.1:55432` | Untouched |
| `gha-runner` Postgres | Existing | `:5432` | Untouched |
| MinIO | Existing | `:9000`, `:9001` | Untouched |
| **Nobitax Postgres 17** | `~/services/nobitax/pgdata` | `127.0.0.1`, `192.168.1.21`, `100.70.91.72` **`:55433`** | Managed here |
| **Nobitax Next.js** | `~/services/nobitax/app` | `0.0.0.0:3100` | Managed here |
| **Nobitax Worker** | `~/services/nobitax/app/worker` | `127.0.0.1:3101` | Managed here |

## Directory Layout (`~/services/nobitax/`)

```text
~/services/nobitax/
├── .env.dev              # chmod 600 — generated PG password & DATABASE_URL (NEVER commit)
├── app/                  # Synced Next.js app, packages, migrations, Python worker
├── bin/                  # Copied operational scripts (bootstrap-pg17.sh, deploy-dev.sh, healthcheck.sh)
├── logs/                 # postgres.log, web.log, worker.log
├── pgdata/               # Isolated PostgreSQL 17 cluster (conf.d/99-nobitax.conf, pg_hba.conf)
├── run/                  # chmod 700 — private Unix socket dir + web.pid / worker.pid
└── vault/                # chmod 700 — private local object vault
    ├── uploads/          # chmod 700
    ├── artifacts/        # chmod 700
    ├── packs/            # chmod 700
    └── exports/          # chmod 700
```

## Connection Pattern

- **Hosts:**
  - Local on Asus: `127.0.0.1:55433`
  - Home LAN: `192.168.1.21:55433` (Web: `http://192.168.1.21:3100`)
  - Tailscale (`ubuntu-asus`): `100.70.91.72:55433` (Web: `http://100.70.91.72:3100`)
- **Database / Role:** `nobitax_dev` / `nobitax`
- **Auth:** `scram-sha-256` on `127.0.0.1/32`, `::1/128`, `192.168.1.0/24`, and `100.64.0.0/10` (Tailscale CGNAT); `peer` on private Unix socket `~/services/nobitax/run`.
- **Secrets:** Stored exclusively in `anka-asus-ci:~/services/nobitax/.env.dev` (`chmod 600`).
- **SSH tunnel (optional from anywhere):**
  ```bash
  ssh -L 55433:127.0.0.1:55433 -L 3100:127.0.0.1:3100 anka-asus-ci
  ```

## Memory Footprint & Extensions (3.2 GiB RAM Host)

PostgreSQL 17 is tuned in `pgdata/conf.d/99-nobitax.conf` to stay lightweight alongside existing services:
- `max_connections = 30`
- `shared_buffers = 128MB`
- `work_mem = 4MB`
- `maintenance_work_mem = 32MB`
- `effective_cache_size = 512MB`
- `max_worker_processes = 4`, `max_parallel_workers = 2`
- Next.js build runs with `NODE_OPTIONS=--max-old-space-size=1024`; runtime uses `768MB`.

**Extensions:**
- `pg_trgm` — enabled in `nobitax_dev`
- `pgcrypto` — enabled in `nobitax_dev`
- `vector` (`pgvector`) — checked automatically; not installed on `anka-asus-ci` as of initial bootstrap (lexical/FTS + `pg_trgm` is used instead; if `postgresql-17-pgvector` is installed later, re-running `bootstrap-pg17.sh` enables it automatically).

## Zero-Sudo Operations

All scripts can be run from your workstation (they dispatch cleanly over SSH to `anka-asus-ci`) or directly on the Asus box with `--local`.

```bash
# 1. Bootstrap or reconcile PG17 (:55433) + vault dirs + .env.dev
./infra/asus/bootstrap-pg17.sh

# 2. Verify health (add --strict once web + worker are deployed)
./infra/asus/healthcheck.sh

# 3. Deploy repo -> apply SQL migrations -> build -> restart web (:3100) & worker (:3101)
./infra/asus/deploy-dev.sh
./infra/asus/deploy-dev.sh --dry-run          # preview rsync only
./infra/asus/deploy-dev.sh --skip-build       # migrations + restart only

# 4. Inspect logs on anka-asus-ci
ssh anka-asus-ci 'tail -n 100 ~/services/nobitax/logs/postgres.log'
ssh anka-asus-ci 'tail -n 100 ~/services/nobitax/logs/web.log'
ssh anka-asus-ci 'tail -n 100 ~/services/nobitax/logs/worker.log'
```

## Stop & Clean Up

> **Note:** `Linger=no` on `anka-asus-ci`, so managed processes use `pg_ctl` and detached `setsid nohup` with PID files under `~/services/nobitax/run/` (surviving SSH logout without sudo).

```bash
# Stop Nobitax web & worker only (using their PID files)
ssh anka-asus-ci 'for f in ~/services/nobitax/run/web.pid ~/services/nobitax/run/worker.pid; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null && rm -f "$f"; done'

# Stop Nobitax Postgres 17 (:55433) only
ssh anka-asus-ci '/usr/lib/postgresql/17/bin/pg_ctl -D ~/services/nobitax/pgdata -m fast stop'

# Restart Nobitax Postgres 17 (:55433)
./infra/asus/bootstrap-pg17.sh

# Full teardown of Nobitax dev data (leaves all other host services untouched)
# 1. Stop web, worker, and PG17 (:55433) first using the commands above.
# 2. Remove ~/services/nobitax safely via Python:
ssh anka-asus-ci 'python3 -c "import pathlib, shutil; shutil.rmtree(pathlib.Path.home() / \"services\" / \"nobitax\", ignore_errors=False)"'
```
