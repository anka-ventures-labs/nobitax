# Cloudflare Tunnel & Public Cutover Guide (`nobitax.atumplatform.com`)

Nobitax runs on the Asus Ubuntu host (`anka-asus-ci`, 2-core Intel i5-3317U, 3.2 GiB RAM) behind Cloudflare Tunnel:

```text
Internet (HTTPS)
  -> Cloudflare Edge (TLS + WAF + Cache Rules)
  -> cloudflared tunnel on anka-asus-ci
  -> http://127.0.0.1:3100 (Next.js production server, heap cap 640 MiB)
       ├── http://127.0.0.1:3101 (Python worker, WORKER_MAX_CONCURRENCY=1, loopback only)
       └── 127.0.0.1:55433       (PostgreSQL 17, max_connections=50, private only)
```

> **Security boundary:** Never add Cloudflare Tunnel ingress rules for `:3101` (Python worker) or `:55433` (PostgreSQL). Only `http://127.0.0.1:3100` is exposed.

---

## 1. `cloudflared` Ingress Rule

See [`cloudflared-nobitax-ingress.yml.example`](./cloudflared-nobitax-ingress.yml.example) for the complete snippet. Merge the following rule into the existing `cloudflared` config on `anka-asus-ci` **above** the final `http_status:404` catch-all:

```yaml
  - hostname: nobitax.atumplatform.com
    service: http://127.0.0.1:3100
    originRequest:
      connectTimeout: 30s
      noTLSVerify: false
      keepAliveTimeout: 90s
      httpHostHeader: nobitax.atumplatform.com
```

Validate before reloading `cloudflared`:

```bash
cloudflared tunnel ingress validate
cloudflared tunnel ingress rule https://nobitax.atumplatform.com/api/health
```

---

## 2. Cloudflare Cache Rules (Mandatory for Auth & Privacy)

Configure two Cache Rules in Cloudflare Dashboard (**Caching → Cache Rules**) scoped to `http.host eq "nobitax.atumplatform.com"`:

### Rule A — Bypass Cache on Dynamic, Authenticated & Private Routes (Priority 1)

- **When incoming requests match:**
  ```text
  (http.host eq "nobitax.atumplatform.com") and (
    starts_with(http.request.uri.path, "/api/") or
    starts_with(http.request.uri.path, "/auth/") or
    http.request.uri.path eq "/chat" or
    http.request.uri.path eq "/kho-ho-so" or
    starts_with(http.request.uri.path, "/profile") or
    http.request.uri.path eq "/goi-ho-so" or
    starts_with(http.request.uri.path, "/ho-so/") or
    http.request.uri.path eq "/admin"
  )
  ```
- **Then:**
  - Cache eligibility: **Bypass cache**
  - Respect origin `Cache-Control: no-store` headers

Summary of bypassed paths:
- `/api/*`
- `/auth/*`
- `/chat`
- `/kho-ho-so`
- `/profile*`
- `/goi-ho-so`
- `/ho-so/*`
- `/admin`

### Rule B — Edge Cache Static & Public Sample Assets (Priority 2)

- **When incoming requests match:**
  ```text
  (http.host eq "nobitax.atumplatform.com") and (
    starts_with(http.request.uri.path, "/_next/static/") or
    starts_with(http.request.uri.path, "/samples/")
  )
  ```
- **Then:**
  - Cache eligibility: **Eligible for cache**
  - Edge TTL:
    - `/_next/static/*`: **1 year** (content-hashed immutable bundles)
    - `/samples/*`: **1 day** (public sample deliverables; purge cache on sample updates)

---

## 3. Owner Cutover Checklist

Complete these steps in order before opening public traffic:

### A. Cloudflare DNS & TLS
- [ ] Create DNS **CNAME** record:
  - Type: `CNAME`
  - Name: `nobitax` (resolves to `nobitax.atumplatform.com`)
  - Target: `<EXISTING_TUNNEL_UUID>.cfargotunnel.com`
  - Proxy status: **Proxied (Orange cloud ON)**
- [ ] Confirm **SSL/TLS → Edge Certificates**:
  - Always Use HTTPS: **ON**
  - Minimum TLS Version: **TLS 1.2**
  - Automatic HTTPS Rewrites: **ON**
- [ ] Add Cache Rules **A (Bypass)** and **B (Static)** above.
- [ ] Add ingress rule to `cloudflared`, run `cloudflared tunnel ingress validate`, and reload `cloudflared`.

### B. Google Cloud OAuth 2.0
- [ ] Open Google Cloud Console → **APIs & Services → Credentials → OAuth 2.0 Client IDs** (Web application).
- [ ] Add Authorized JavaScript origin:
  - `https://nobitax.atumplatform.com`
- [ ] Add Authorized redirect URI:
  - `https://nobitax.atumplatform.com/api/auth/callback/google`
- [ ] Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `anka-asus-ci:~/services/nobitax/.env.prod` (`chmod 600`).

### C. PayOS Live Webhook
- [ ] Open PayOS Dashboard → Payment Channel → **Webhook URL**.
- [ ] Set Webhook URL to:
  - `https://nobitax.atumplatform.com/api/commerce/payos-webhook`
- [ ] Confirm PayOS verification ping succeeds with HTTP 200.
- [ ] Put `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, and `PAYOS_CHECKSUM_KEY` in `.env.prod` and ensure `NOBITAX_DEV_PAYOS_MOCK=0`.

### D. Resend Transactional Email (OTP / Magic Link)
- [ ] Open Resend Dashboard → **Domains** → add sending domain (e.g. `mail.atumplatform.com` or `atumplatform.com`).
- [ ] Add all Resend DNS records in Cloudflare DNS (**DNS Only / Grey cloud** for MX/TXT/DKIM records):
  - **SPF** (`TXT` / `MX` bounce record as issued by Resend)
  - **DKIM** (`TXT` `resend._domainkey` record as issued by Resend)
  - **DMARC** (`TXT` `_dmarc` e.g. `v=DMARC1; p=quarantine; rua=mailto:dmarc@atumplatform.com`)
- [ ] Wait until Resend shows domain status **Verified**.
- [ ] Set `RESEND_API_KEY` and `NOBITAX_EMAIL_FROM="Nobitax <no-reply@mail.atumplatform.com>"` in `.env.prod`.

### E. Asus Production Env, Persistence & Crons
- [ ] Create `~/services/nobitax/.env.prod` (`chmod 600`) with real production secrets (`NOBITAX_ENV=production`, `NOBITAX_DEV_AUTH=0`, `NOBITAX_DEV_PAYOS_MOCK=0`, strong `CRON_SECRET`, etc.).
- [ ] Ensure PG17 has `max_connections = 50` via `./infra/asus/bootstrap-pg17.sh`.
- [ ] Deploy with off-box build: `./infra/asus/deploy-prod.sh --prebuilt`.
- [ ] Install reboot persistence + crons: `./infra/asus/install-systemd-and-crons.sh`.
- [ ] Run initial backup test: `./infra/asus/backup-nobitax.sh`.

### F. Post-Cutover Smoke Verification
```bash
# 1. Public healthcheck returns 200 and CF-Cache-Status: BYPASS or DYNAMIC
curl -sSI https://nobitax.atumplatform.com/api/health

# 2. Verify unauthenticated cron endpoints fail closed (401)
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://nobitax.atumplatform.com/api/cron/llm-spend-watchdog

# 3. Verify static asset caching
curl -sSI https://nobitax.atumplatform.com/samples/ | grep -iE 'http/|cache-control|cf-cache-status'
```
