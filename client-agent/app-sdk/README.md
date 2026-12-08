# Client App SDKs & Language-Agnostic HTTP Contract

`fleet-monitor` is completely language- and framework-agnostic. Every client app integrates via standard HTTP protocols:

1. **Exceptions & crashes** → Any official [Sentry SDK](https://docs.sentry.io/platforms/) pointed at your GlitchTip `SENTRY_DSN` (TypeScript/JS, React, .NET, Python, Go, PHP/Laravel, Java/Spring, Ruby, Rust, Flutter).
2. **Server / DB / SSL / Logs** → **Grafana Alloy** (`../alloy/config.alloy.tmpl`) runs outside your app and works with any language.
3. **Optional Agentless Heartbeat & Log Push** → Plain HTTPS `POST` with `Authorization: Bearer <MONITOR_API_KEY>` (for locked-down servers where installing Alloy is not allowed).

## Included Helpers

| File | Stack | Includes |
| --- | --- | --- |
| [`ts-server.ts`](./ts-server.ts) | TypeScript backend (Node 22+, Express, Fastify, Hono, Next.js, TanStack Start) | GlitchTip `@sentry/node`, typed `startHeartbeatLoop`, direct `pushLog` |
| [`ts-browser.ts`](./ts-browser.ts) | TypeScript frontend (React, Vite, Next.js, Vue, Svelte) | GlitchTip `@sentry/browser` (public DSN only; never ships `MONITOR_API_KEY`) |
| [`node-example.mjs`](./node-example.mjs) | Plain JavaScript (Node 22+) | GlitchTip `@sentry/node`, `startHeartbeatLoop` |
| [`dotnet-example.cs`](./dotnet-example.cs) | C# / ASP.NET Core | `Sentry.AspNetCore` snippet + `FleetHeartbeatService` (`BackgroundService`) |
| [`python-example.py`](./python-example.py) | Python (FastAPI, Django, Flask, workers) | `sentry-sdk` + stdlib `urllib` background heartbeat thread |
| [`simulate-fleet.mjs`](./simulate-fleet.mjs) | Local test harness | Sends sample heartbeats & logs for all active clients in `config/clients.json` |

## Raw HTTP Contract (Any Language / `curl`)

### Heartbeat + App/Host/DB/SSL Metrics

```bash
curl -X POST "$MONITOR_INGEST_URL/api/v1/heartbeat" \
  -H "Authorization: Bearer $MONITOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "app": "my-service",
    "version": "1.2.0",
    "status": "ok",
    "http_ok": true,
    "db_ok": true,
    "response_ms": 24,
    "cpu_percent": 18.5,
    "memory_percent": 52.0,
    "disk_percent": 41.0,
    "ssl_days_left": 58,
    "message": "Optional log line shipped to Loki",
    "level": "info"
  }'
```

### Direct JSON Log Push (Loki)

`client_id`, `client_name`, `env`, and `tier` are always overwritten server-side from your API key:

```bash
curl -X POST "$MONITOR_INGEST_URL/loki/api/v1/push" \
  -H "Authorization: Bearer $MONITOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "streams": [{
      "stream": { "app": "my-service", "level": "error" },
      "values": [["'"$(date +%s%N)"'", "Payment gateway timeout"]]
    }]
  }'
```
