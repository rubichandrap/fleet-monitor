---
name: verify-fleet-monitor
description: "Formally verify client authentication, hot-reload key revocation/rotation, multi-tenant client_id isolation, and single-window rate limiting in fleet-monitor (gateway/server.mjs, scripts/client-cli.mjs) using TLA+. Use before or after editing authentication, ClientRegistry reload, revoke/rotate persistence, label injection, or SlidingWindowRateLimiter."
---

# Verify `fleet-monitor` (TLA+ Formal Verification)

Model-checks every interleaving of client telemetry requests, operator `revoke`/`rotate` CLI mutations, registry fail-closed reloads, pre-forward TOCTOU re-verification, and upstream forwarding against security and isolation invariants.

## Coverage & sync commit

- **Sync commit:** `2fa17b7`

| Area | Model & View | Covered code |
| --- | --- | --- |
| Gateway auth, atomic revocation/rotation, fail-closed reload, pre-forward recheck, tenant isolation, rate limiting | [`specs/GatewayAuthAndIsolation.tla`](./specs/GatewayAuthAndIsolation.tla), [`specs/GatewayAuthAndIsolation.cfg`](./specs/GatewayAuthAndIsolation.cfg), [`specs/GatewayAuthAndIsolation.view.mjs`](./specs/GatewayAuthAndIsolation.view.mjs) | `gateway/server.mjs` (`ClientRegistry.load`, `ClientRegistry.authenticate`, `recheckClientActive`, `SlidingWindowRateLimiter.allow`, `forwardMetricsWrite`, `forwardLokiPush`, `rewriteLokiProtobuf`, `handleHeartbeat`, HTTP request handler), `scripts/client-cli.mjs` (`saveRegistry`, `revoke`, `rotate`) |

Before trusting a pass, check whether covered files changed since the sync commit (and check `git diff` for uncommitted edits):

```sh
git diff 2fa17b7..HEAD -- gateway/server.mjs scripts/client-cli.mjs
```

If either file changed, inspect the diff against the TLA+ actions before running the checker so the model still matches the real atomic steps.

## Properties checked & baseline at `2fa17b7`

All invariants pass across 329 reachable states (701 transitions):

- **`NoUnauthWrite` — PASSES:** An unknown or missing API key never produces an upstream write to VictoriaMetrics or Loki.
- **`MetricsNoCrossTenantSpoof` — PASSES:** Every `/api/v1/write` forward stamps `client_id` from the authenticated key record, never from client query parameters.
- **`HeartbeatNoCrossTenantSpoof` — PASSES:** Every `/api/v1/heartbeat` write stamps `client_id` from the authenticated key record.
- **`LokiJsonNoCrossTenantSpoof` — PASSES:** Every `application/json` (plain or `gzip`) push to `/loki/api/v1/push` overwrites `stream.client_id` with the authenticated client's `id`.
- **`NoCrossTenantWriteAnyRoute` — PASSES:** Every write route — including Grafana Alloy Snappy-compressed `application/x-protobuf` Loki pushes (`rewriteLokiProtobuf`) — rewrites and enforces the authenticated `client_id`, and unknown `Content-Type` / `Content-Encoding` values are rejected with `415`.
- **`NoWriteAfterRevokeOrRotate` — PASSES:** Atomic `tmp + fsync + renameSync` persistence in `scripts/client-cli.mjs`, instant `ino:mtimeMs:size` stat-checking with fail-closed error handling in `ClientRegistry.load`, and synchronous `recheckClientActive` immediately before upstream `fetch()` prevent revoked, rotated-out, or corrupt-registry requests from writing upstream.
- **`RateLimitEnforced` — PASSES:** Forwarded requests within one rate-limit window never exceed `MaxPerWindow`.
- **`NoDeadlock` — PASSES:** No reachable non-terminal state gets stuck with no valid next step.

## How to run

1. Run the gateway test suite first:
   ```sh
   npm --prefix gateway test
   ```
2. Run the TLA+ spec `.agents/skills/verify-fleet-monitor/specs/GatewayAuthAndIsolation.tla` with its `.cfg` and `.view.mjs` using the `/statechart` skill, writing outputs to a fresh directory outside the repo (for example under `/tmp`).
3. Read every result through `/statechart`:
   - For any broken invariant, `/statechart` gives the shortest path in plain words.
   - When all invariants pass within the 500-state chart budget, `/statechart` draws the full transition chart.

## Telling a real bug from a modeling error

1. **Never weaken an invariant to make TLC pass.** Any failing invariant stays failing until the product code closes the gap.
2. When an invariant fails:
   - Follow the shortest path from `/statechart` step by step against `gateway/server.mjs` and `scripts/client-cli.mjs`.
   - Replay the exact sequence in a test against `createGatewayServer()` (see `gateway/server.test.mjs`).
   - If the real gateway reproduces the sequence, it is a real bug. If the real code cannot take one of the steps, the TLA+ model is out of date — update the action to match the real atomic step.

## Updating after intentional code changes

When you intentionally change `gateway/server.mjs` or `scripts/client-cli.mjs`:

1. Update `specs/GatewayAuthAndIsolation.tla` so each action maps 1-to-1 to one atomic step in the code, and update the view labels in `specs/GatewayAuthAndIsolation.view.mjs` if new states or actions are introduced.
2. Re-run the model through `/statechart` and run `npm --prefix gateway test`.
3. Prove every newly passing invariant is able to fail by introducing a temporary scratch break and confirming TLC catches it, then revert the scratch break.
4. Move **Sync commit** and the **Baseline** entries in this file forward **only after** confirming the model describes the code at the new commit (or run `/maintain-formal-verification-skill`).

## Scope, bounds, and assumptions

- **Bounds:** 1 registered client (`acme`) with key lifecycle `k1 -> k2` or revoked, external disk-corruption fault, 2 tenant labels (`acme`, `victim`), 4 routes (`metrics`, `loki_json`, `loki_proto`, `heartbeat`), and `MaxPerWindow = 2` in a single rate-limit window.
- **Assumptions:** Synchronous JS steps inside the HTTP handler (`load`, `authenticate`, `limiter.allow`, `recheckClientActive`) are atomic on Node's single-threaded event loop; `await readRawBody(req)` yields the event loop before `recheckClientActive`; `saveRegistry` uses POSIX atomic `renameSync` on a directory mount (`./config:/config:ro`); OS-level TCP socket transmission after `fetch()` has been dispatched is outside application control.
- **Left out:** SHA-256 / `timingSafeEqual` cryptographic guarantees, Snappy/protobuf byte-level wire corruption fuzzing and `413` body-size enforcement (covered by `gateway/server.test.mjs`), Caddy edge routing rules (`config/caddy/`), Grafana PromQL/LogQL alerting accuracy, and cross-window sliding-window boundary bursts.
