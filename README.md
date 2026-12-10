# Fleet Monitor — Multi-Client Push Monitoring Stack

A self-hosted, language-agnostic, outbound-only monitoring stack built for **10–50+ private on-prem or varied client deployments** where central scraping is not possible.

```mermaid
flowchart LR
  subgraph client ["Client Private Server (No Inbound Ports)"]
    app["Client App + Sentry SDK"]
    db[("Client DB")]
    logs["App & OS Logs"]
    alloy["Grafana Alloy Agent"]
    db -->|local poll| alloy
    logs -->|tail| alloy
    app -.->|local HTTP & SSL probe| alloy
  end

  app -->|"HTTPS 443 + Client DSN"| gt
  alloy -->|"HTTPS 443 + Client API Key"| caddy

  subgraph central ["Central Server (4 vCPU / 8 GB RAM)"]
    caddy["Caddy Edge Proxy"] --> gw["ingest-gateway (Node 22)"]
    gw -->|"remote_write + enforced client_id"| vm[("VictoriaMetrics")]
    gw -->|"Loki JSON/gzip/protobuf + enforced client_id"| loki[("Grafana Loki")]
    gt[("GlitchTip (Sentry-compatible)")]
    vm --> graf["Grafana Fleet Dashboard"]
    loki --> graf
    graf --> alert["Alerts (Webhook / Slack / Teams / Telegram)"]
    gt --> alert
  end
```

## Architecture & Security Guarantees

- **Zero inbound ports on client servers:** All telemetry pushes outbound over standard HTTPS (`443`) using per-client API keys.
- **Hardened zero-dependency ingestion gateway (`gateway/`):**
  - Timing-safe SHA-256 API key validation with per-client sliding-window rate limiting.
  - **Instant, fail-closed hot-reload:** `scripts/client-cli.mjs` updates `config/clients.json` via atomic `tmp + fsync + renameSync`; `ingest-gateway` checks `ino:mtimeMs:size` on every request, fails closed if the file is unreadable/corrupt, and re-verifies key validity immediately before dispatching upstream writes (closing in-flight TOCTOU windows).
  - **Strict server-side tenant isolation across every route:** `client_id`, `client_name`, `env`, and `tier` are always bound from the authenticated API key record on VictoriaMetrics `remote_write` (`extra_label`), `/api/v1/heartbeat`, Loki plain/gzip JSON, and Loki Snappy-compressed `application/x-protobuf` (decoded, label-rewritten, and re-encoded server-side; unsupported formats return `415`).
- **Metrics (`VictoriaMetrics`):** Stores host CPU/RAM/disk, DB health, private-network HTTP/SSL probes, and heartbeats with a lean RAM footprint (<500 MB for 50 servers, `90d` default retention).
- **Logs (`Grafana Loki`):** Centralized `WARN`/`ERROR` app and system logs with TSDB v13 compaction and `30d` retention.
- **Fleet Dashboard & Alerts (`Grafana OSS`):** Pre-provisioned with **Fleet Monitor — All Clients** (env/tier/client filters, KPI sparklines, client health matrix, 24h availability timeline, latency trend, SSL expiry table, and warning/error logs), **Client Deep-Dive**, and 5 alert rules (including a >3m dead-man's-switch for silent clients, HTTP down, DB down across Postgres/MySQL/MSSQL, SSL expiring <14d, and disk >85%).
- **Control Plane UI (`admin-ui/`, TanStack Start):** Optional separate internal web console (`http://localhost:3001` locally, `admin.monitor.yourdomain.com` in prod) for onboarding clients, downloading OS/DB-tailored `config.alloy` + `.env.monitoring` bundles, running live test pings, rotating/revoking keys atomically, and inspecting live UP/DOWN status from VictoriaMetrics — while keeping `ingest-gateway` strictly read-only (`/config:ro`).
- **App Error Tracking (`GlitchTip`):** Lightweight Sentry-compatible server (~1.5 GB RAM) — works with every official Sentry SDK via per-client DSN keys.

## Quickstart (Local Setup)

```bash
# 1. Copy starter environment and client registry (both are gitignored)
cp .env.example .env
cp config/clients.example.json config/clients.json
# Note: if port 8080 is already in use, change INGEST_HTTP_PORT in .env (e.g. 8088)

# 2. Start the central stack
docker compose up -d --build

# 3. Create your GlitchTip admin account
docker compose exec glitchtip-web ./manage.py createsuperuser
```

Then open:
- **Control Plane UI (Manage Clients & Bundles):** `http://localhost:3001` (`ADMIN_USER` / `ADMIN_PASSWORD` from `.env`)
- **Grafana (Fleet Dashboard):** `http://localhost:3000` (credentials from `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` in `.env`)
- **GlitchTip (Error Tracking):** `http://localhost:8000`
- **Ingestion Gateway Health:** `http://localhost:8080/healthz` (or your configured `INGEST_HTTP_PORT`)

## Connecting a Real Project (End-to-End)

Follow these 4 steps to monitor a real app (locally or on a client server):

### 1. Register the client deployment

```bash
node scripts/client-cli.mjs add acme-api \
  --name "Acme Corp API" \
  --env production \
  --tier enterprise \
  --ingest-url http://127.0.0.1:8080 \
  --app-url http://127.0.0.1:5000/health \
  --app-name acme-api \
  --app-log-path /var/log/acme-api/app.log
```

*(In production, replace `--ingest-url` with `https://ingest.monitor.yourdomain.com` and `--app-url` with the app's private HTTPS/HTTP health endpoint.)*

This atomically updates `config/clients.json` (picked up immediately by `ingest-gateway` with zero downtime) and generates `generated-clients/acme-api/` containing `config.alloy` and `.env.monitoring`.

### 2. Create a GlitchTip project & copy its DSN

1. Open GlitchTip (`http://localhost:8000` locally or `https://errors.monitor.yourdomain.com` in prod).
2. Create an Organization (e.g. your company name) and a Project for this client deployment (e.g. `acme-api`).
3. Copy the generated **DSN** (`https://<key>@errors.monitor.yourdomain.com/<project_id>`) into your app's `SENTRY_DSN` environment variable (or pass `--sentry-dsn` to `client-cli.mjs add/render`).

### 3. Wire error tracking (and optional agentless heartbeat) in your app

- **TypeScript server (Node / Express / Fastify / Hono / Next / TanStack Start):** copy [`client-agent/app-sdk/ts-server.ts`](client-agent/app-sdk/ts-server.ts) and call `initServerErrorTracking()` on startup (plus `startHeartbeatLoop()` if the server cannot run Alloy).
- **TypeScript browser / SPA (React / Vite / Vue):** copy [`client-agent/app-sdk/ts-browser.ts`](client-agent/app-sdk/ts-browser.ts) and call `initBrowserErrorTracking({ dsn: import.meta.env.VITE_SENTRY_DSN, clientId })` — never expose `MONITOR_API_KEY` to browser code.
- **.NET / ASP.NET Core:** add `Sentry.AspNetCore` and wire `builder.WebHost.UseSentry(...)` from [`client-agent/app-sdk/dotnet-example.cs`](client-agent/app-sdk/dotnet-example.cs).
- **Python / Go / PHP / Java / Rust:** see [`client-agent/app-sdk/README.md`](client-agent/app-sdk/README.md) for SDK helpers and the raw HTTPS JSON contract.

### 4. Start Grafana Alloy alongside the app

- **On a Linux client server (systemd):**
  ```bash
  sudo ./client-agent/alloy/install-linux.sh generated-clients/acme-api/config.alloy
  ```
- **On a Windows client server (PowerShell as Admin):**
  ```powershell
  .\client-agent\alloy\install-windows.ps1 -ConfigPath .\generated-clients\acme-api\config.alloy
  ```
- **Testing locally via Docker against an app running on your machine:**
  ```bash
  # Start your app logging to /tmp/acme-logs/app.log, then run Alloy on host network:
  docker run -d --name alloy-acme-api --network host \
    -v "$PWD/generated-clients/acme-api/config.alloy:/etc/alloy/config.alloy:ro" \
    -v "/tmp/acme-logs:/var/log/acme-api:ro" \
    grafana/alloy:v1.5.1 run /etc/alloy/config.alloy
  ```
- **Database metrics (optional):** uncomment the PostgreSQL, MySQL/MariaDB, Microsoft SQL Server (MSSQL), or Redis block in `generated-clients/acme-api/config.alloy` before deploying.

Within ~30 seconds, open Grafana (`Fleet Monitor — All Clients`) to see live HTTP uptime, latency, SSL days left, host CPU/RAM/disk, DB health, and tailed logs. Click any `Client ID` row to drill into **Client Deep-Dive**, and check GlitchTip **Issues** for grouped app exceptions.

### Managing Client Keys

```bash
node scripts/client-cli.mjs list
node scripts/client-cli.mjs rotate acme-api --ingest-url https://ingest.monitor.yourdomain.com
node scripts/client-cli.mjs revoke acme-api   # Immediate zero-window revocation
node scripts/client-cli.mjs enable acme-api
```

## Production Deployment (Single 4 vCPU / 8 GB RAM VM)

1. Point 4 DNS `A`/`AAAA` records to your central VM:
   - `ingest.monitor.yourdomain.com` — receives client Alloy and heartbeat pushes (HTTPS `443`)
   - `grafana.monitor.yourdomain.com` — internal ops dashboard
   - `admin.monitor.yourdomain.com` — internal TanStack Start control plane UI
   - `errors.monitor.yourdomain.com` — GlitchTip UI and Sentry SDK event ingestion
2. Copy `.env.example` to `.env` and `config/clients.example.json` to `config/clients.json`, set your real domains, and replace every `CHANGE_ME_*` secret.
3. Launch with automatic Let's Encrypt HTTPS:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```
4. Create your GlitchTip admin account:
   ```bash
   docker compose exec glitchtip-web ./manage.py createsuperuser
   ```

### Production Hardening Checklist

- **Restrict Grafana access:** Keep `ingest.` and `errors.` reachable from client networks, but put `grafana.monitor.yourdomain.com` behind Tailscale/WireGuard VPN, a Caddy IP allowlist, or OAuth2/SSO with MFA.
- **Wire real alert channels:** Replace the placeholder `ALERT_WEBHOOK_URL` in `.env` (or configure Slack, Microsoft Teams, Telegram, or Email contact points in Grafana Alerting).
- **Add an external watchdog:** Point a free external uptime check (e.g., Healthchecks.io or UptimeRobot) at `https://ingest.monitor.yourdomain.com/healthz` so you are still alerted if the central monitoring VM goes down.
- **Schedule off-box backups:** Back up `config/clients.json`, the `glitchtip_pg_data` Postgres database, and `grafana_data` daily to object storage (S3/B2).

## Verification & Formal Verification

```bash
# Gateway unit & integration tests (auth, anti-spoofing, Snappy/protobuf, TOCTOU, fail-closed)
npm --prefix gateway test

# Validate dev and production Docker Compose configs
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet
```

The gateway's authentication, atomic revocation/rotation, fail-closed reload, multi-tenant isolation, and single-window rate-limiting invariants are also formally modeled in TLA+ under [`.agents/skills/verify-fleet-monitor/`](.agents/skills/verify-fleet-monitor/SKILL.md) (verified across 329 states with 0 violations).
