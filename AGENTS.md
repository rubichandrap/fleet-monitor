# AGENTS.md

Multi-client outbound-push monitoring stack for private on-prem client deployments: `gateway/` (zero-dependency Node 22 ingestion proxy), `admin-ui/` (separate TanStack Start internal control plane container), `docker-compose.yml` + `docker-compose.prod.yml` (Caddy, VictoriaMetrics, Loki, Grafana, GlitchTip), `client-agent/` (Grafana Alloy templates, installers, app SDK helpers), and `scripts/client-cli.mjs` (per-client API key registry CLI).

## Read before editing

- **Gateway auth, routing, and tenant isolation** (`gateway/server.mjs`, `scripts/client-cli.mjs`) — load `.agents/skills/verify-fleet-monitor/SKILL.md` and run the TLA+ verification before trusting any change to authentication, hot-reload, revocation/rotation, rate limiting, or label injection.
- **Dashboards and alert rules** (`config/grafana/dashboards/`, `config/grafana/provisioning/alerting/alerts.yaml`) — every query unions Alloy metrics (`probe_success`, `node_*`, `pg_up`/`mysql_up`) with `/api/v1/heartbeat` metrics (`client_http_up`, `client_host_*`, `client_db_up`, `client_heartbeat_up`). Renaming any metric or label in `gateway/server.mjs` requires matching updates across both dashboards and `alerts.yaml`.
- **Edge routing** (`config/caddy/Caddyfile`, `config/caddy/Caddyfile.prod`) — expose only `/healthz`, `/api/v1/write`, `/loki/api/v1/push`, and `/api/v1/heartbeat` on the ingestion domain. Keep `/metrics` internal to the Docker network so VictoriaMetrics scrapes it without exposing gateway counters publicly.

## Architectural invariants

- **Outbound push only:** Client deployments live behind private NATs and firewalls. Never add central-to-client scrape jobs for client targets; collect private-network uptime, SSL expiry, host, DB, and log signals via the client-side Alloy agent or app-embedded heartbeat over outbound HTTPS `443`.
- **Server-side tenant binding:** Bind `client_id`, `client_name`, `env`, and `tier` from the authenticated API key record in `config/clients.json`, never from client-supplied query strings or payload fields.
- **Zero-dependency gateway:** Keep `gateway/server.mjs` on Node.js built-ins only (`node:http`, `node:fs`, `node:crypto`, `node:url`, `node:zlib`) and strictly read-only on `/config:ro`. Keep web UI dependencies isolated inside the separate `admin-ui/` container, and preserve atomic `tmp + fsync + renameSync` (`0o644`) writes in both `admin-ui/src/lib/registry.server.ts` and `scripts/client-cli.mjs`.
- **Secret hygiene:** `config/clients.json`, `.env`, and `generated-clients/` are gitignored runtime artifacts. Commit schema or default changes only to `config/clients.example.json` and `.env.example`.

## Verification gates

Run all applicable checks before finishing a change:

```sh
npm --prefix gateway test
pnpm --dir admin-ui check-types && pnpm --dir admin-ui test && pnpm --dir admin-ui build
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet
```

When touching `gateway/server.mjs` or `scripts/client-cli.mjs`, also follow `.agents/skills/verify-fleet-monitor/SKILL.md` (TLA+ check via `/statechart`) and keep its sync commit current only after confirming the spec matches the code.
