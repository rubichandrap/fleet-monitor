# Fleet Monitor — Multi-Client Push Monitoring Stack

A self-hosted, outbound-only monitoring stack built for **10–50 private on-prem / varied client deployments** where scraping client networks is not possible.

## Architecture

- **Zero inbound ports on client servers:** All telemetry pushes outbound over standard HTTPS (`443`) using per-client generated API keys.
- **Anti-spoofing API Key Gateway (`gateway/`):** Validates every client's Bearer token (timing-safe SHA-256 comparison, hot-reloaded from `config/clients.json` without restarting containers) and injects `client_id` server-side into VictoriaMetrics and Loki.
- **Metrics (`VictoriaMetrics`):** Stores host CPU/RAM/disk, DB health, private-network HTTP/SSL probes, and heartbeats with a lean RAM footprint (<500 MB for 50 servers).
- **Logs (`Grafana Loki`):** Centralized `WARN`/`ERROR` app & system logs with automatic 30-day retention compaction.
- **Fleet Dashboard & Alerts (`Grafana OSS`):** Pre-provisioned with **Fleet Overview**, **Client Deep-Dive**, and 5 critical alerts including a **Dead-Man's-Switch** (alerts if any client goes silent for >3 minutes).
- **App Error Tracking (`GlitchTip`):** Lightweight Sentry-compatible server — drop the official Sentry SDK into client apps with a generated per-client DSN key.
- **Two Client Push Modes (Both Work Together):**
  1. **Grafana Alloy (`client-agent/alloy/`):** Standard single binary (Linux systemd / Windows service) for host metrics, DB exporters, local private HTTP/SSL Blackbox probing, and log tailing.
  2. **App-Embedded Heartbeat (`POST /api/v1/heartbeat`):** Agentless fallback for locked-down servers where installing an OS service is forbidden.

## Quickstart (Local Testing)

```bash
# 1. Start the central stack
docker compose up -d

# 2. Register a couple of clients (generates API keys + ready-to-deploy configs)
node scripts/client-cli.mjs add acme-corp --name "Acme Corp" --env production
node scripts/client-cli.mjs add globex-inc --name "Globex Inc" --env production

# 3. Push sample telemetry to see the Fleet Overview dashboard light up
node client-agent/app-sdk/simulate-fleet.mjs
```

Then open:
- **Grafana (Fleet Dashboard):** http://localhost:3000 (`admin` / `admin-local-dev` from `.env`)
- **GlitchTip (Error Tracking):** http://localhost:8000 (create your first superuser via `docker compose exec glitchtip-web ./manage.py createsuperuser`)
- **Ingestion Gateway Health:** http://localhost:8080/healthz

## Production Deployment (Single 4 vCPU / 8 GB RAM VM)

1. Point 3 DNS `A` records to your central VM:
   - `ingest.monitor.yourdomain.com` (receives client Alloy & heartbeat pushes)
   - `grafana.monitor.yourdomain.com` (internal ops dashboard)
   - `errors.monitor.yourdomain.com` (GlitchTip UI + Sentry SDK events)
2. Copy `.env.example` to `.env`, set your real domains, and replace every `CHANGE_ME_*` secret.
3. Launch with automatic Let's Encrypt HTTPS:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

4. Create your GlitchTip admin user:

```bash
docker compose exec glitchtip-web ./manage.py createsuperuser
```

## Onboarding a New Client (2 Minutes)

```bash
node scripts/client-cli.mjs add client-alpha \
  --name "Client Alpha Ltd" \
  --env production \
  --ingest-url https://ingest.monitor.yourdomain.com \
  --app-url https://127.0.0.1:443/health \
  --app-log-path /var/log/client-alpha/*.log
```

This updates `config/clients.json` (hot-reloaded by `ingest-gateway` in 2 seconds) and outputs a deployment bundle in `generated-clients/client-alpha/`:
- `config.alloy` — Install on the client server via `sudo ./client-agent/alloy/install-linux.sh generated-clients/client-alpha/config.alloy` (or `install-windows.ps1` on Windows).
- `.env.monitoring` — Paste into your client app's `.env` alongside the GlitchTip DSN for Sentry SDK error reporting.

### Managing Keys

```bash
node scripts/client-cli.mjs list
node scripts/client-cli.mjs rotate client-alpha --ingest-url https://ingest.monitor.yourdomain.com
node scripts/client-cli.mjs revoke client-alpha   # Takes effect immediately, zero downtime
```

## Running Tests

```bash
npm --prefix gateway test
```
