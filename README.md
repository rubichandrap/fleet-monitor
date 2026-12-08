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
- **Fleet Dashboard & Alerts (`Grafana OSS`):** Pre-provisioned with **Fleet Overview**, **Client Deep-Dive**, and 5 alert rules (including a >3m dead-man's-switch for silent clients, HTTP down, DB down across Postgres/MySQL/MSSQL, SSL expiring <14d, and disk >85%).
- **App Error Tracking (`GlitchTip`):** Lightweight Sentry-compatible server (~1.5 GB RAM) — works with every official Sentry SDK via per-client DSN keys.

## Quickstart (Local Testing)

```bash
# 1. Copy starter environment and client registry (both are gitignored)
cp .env.example .env
cp config/clients.example.json config/clients.json
# Note: if port 8080 is already in use, change INGEST_HTTP_PORT in .env (e.g. 8088)

# 2. Start the central stack
docker compose up -d --build

# 3. Register sample clients (generates API keys + ready-to-deploy bundles)
node scripts/client-cli.mjs add acme-corp --name "Acme Corp" --env production
node scripts/client-cli.mjs add globex-inc --name "Globex Inc" --env production

# 4. Push live sample telemetry so the Fleet Overview dashboard lights up
node client-agent/app-sdk/simulate-fleet.mjs
```

Then open:
- **Grafana (Fleet Dashboard):** `http://localhost:3000` (credentials from `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` in `.env`)
- **GlitchTip (Error Tracking):** `http://localhost:8000` — create your first admin user with:
  ```bash
  docker compose exec glitchtip-web ./manage.py createsuperuser
  ```
- **Ingestion Gateway Health:** `http://localhost:8080/healthz` (or your configured `INGEST_HTTP_PORT`)

## Client Integrations (Language-Agnostic)

Both push modes feed the exact same Grafana dashboards and alert rules and can be mixed across your fleet:

1. **Standard Host Agent — Grafana Alloy (`client-agent/alloy/`):**
   - Single binary for Linux (`install-linux.sh`) and Windows (`install-windows.ps1`).
   - Collects OS CPU/RAM/disk/network, runs a local Blackbox HTTP & SSL expiry probe inside the client's private network, tails `WARN`/`ERROR` app logs, and includes ready-to-uncomment exporter blocks for **PostgreSQL**, **MySQL/MariaDB**, **Microsoft SQL Server (MSSQL)**, and **Redis** in `client-agent/alloy/config.alloy.tmpl`.
2. **App Error Tracking & Agentless Fallback (`client-agent/app-sdk/`):**
   - Works with **TypeScript (server & browser/SPA)**, **JavaScript (Node)**, **.NET / ASP.NET Core**, **Python**, or any language via plain HTTPS (`curl`).
   - See [`client-agent/app-sdk/README.md`](client-agent/app-sdk/README.md) for all bundled SDK helpers and the raw JSON HTTP contract for `/api/v1/heartbeat` and `/loki/api/v1/push`.

## Onboarding a New Client (2 Minutes)

```bash
node scripts/client-cli.mjs add client-alpha \
  --name "Client Alpha Ltd" \
  --env production \
  --ingest-url https://ingest.monitor.yourdomain.com \
  --app-url https://127.0.0.1:443/health \
  --app-log-path /var/log/client-alpha/*.log
```

This atomically updates `config/clients.json` (picked up immediately by `ingest-gateway` with zero downtime) and renders a deployment bundle in `generated-clients/client-alpha/`:
- `config.alloy` — Deploy with `sudo ./client-agent/alloy/install-linux.sh generated-clients/client-alpha/config.alloy` (Linux) or `.\client-agent\alloy\install-windows.ps1 -ConfigPath .\config.alloy` (Windows).
- `.env.monitoring` — Paste into the client app's environment alongside its generated GlitchTip `SENTRY_DSN`.

### Managing Client Keys

```bash
node scripts/client-cli.mjs list
node scripts/client-cli.mjs rotate client-alpha --ingest-url https://ingest.monitor.yourdomain.com
node scripts/client-cli.mjs revoke client-alpha   # Immediate zero-window revocation
node scripts/client-cli.mjs enable client-alpha
```

## Production Deployment (Single 4 vCPU / 8 GB RAM VM)

1. Point 3 DNS `A`/`AAAA` records to your central VM:
   - `ingest.monitor.yourdomain.com` — receives client Alloy and heartbeat pushes (HTTPS `443`)
   - `grafana.monitor.yourdomain.com` — internal ops dashboard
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
