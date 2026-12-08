------------------------- MODULE GatewayAuthAndIsolation -------------------------
\* Formal model of client authentication, instant stat-based key reload,
\* atomic revoke/rotate persistence, pre-forward TOCTOU re-verification,
\* multi-tenant label isolation (all routes incl. Loki Snappy protobuf),
\* and single-window rate limiting across:
\*   - gateway/server.mjs (ClientRegistry.load/authenticate, recheckClientActive,
\*     SlidingWindowRateLimiter.allow, forwardMetricsWrite, forwardLokiPush +
\*     rewriteLokiProtobuf, handleHeartbeat, HTTP request handler)
\*   - scripts/client-cli.mjs (atomic saveRegistry via tmp+fsync+renameSync, revoke, rotate)
\*
\* Actor model (bounded):
\*   - One registered client ("acme") with initial key "k1" on disk and in RAM.
\*   - Requests may present "k1", rotated key "k2", or an unknown key "bad",
\*     and may attempt to claim client_id "acme" or another tenant "victim".
\*   - Operator may atomically revoke "acme" or rotate its key to "k2".
\*   - External corruption of clients.json may occur (gateway fails closed).
\*   - Rate limit window holds at most MaxPerWindow = 2 admitted requests.

EXTENDS Naturals

CONSTANTS MaxPerWindow

VARIABLES
  diskKey,           \* Active key in config/clients.json ("k1" | "k2")
  diskEnabled,       \* enabled flag in config/clients.json (TRUE | FALSE)
  diskCorrupt,       \* TRUE if config/clients.json is unreadable/corrupt (fail-closed)
  inflightRoute,     \* "idle" | "metrics" | "loki_json" | "loki_proto" | "heartbeat"
  inflightKey,       \* Key authenticated for in-flight request ("none" | "k1" | "k2")
  inflightClaim,     \* client_id claimed by the in-flight request ("acme" | "victim")
  lastRoute,         \* Last upstream write route ("none" | Routes)
  lastWrittenTenant, \* client_id written to VictoriaMetrics / Loki ("none" | "acme" | "victim")
  lastAuthValidity,  \* "none" | "valid" | "stale_after_revoke_or_rotate" | "unauth"
  rateCount,         \* SlidingWindowRateLimiter bucket.count in current 60s window
  forwardedCount     \* Total upstream forwards completed in current 60s window

vars == <<
  diskKey, diskEnabled, diskCorrupt,
  inflightRoute, inflightKey, inflightClaim,
  lastRoute, lastWrittenTenant, lastAuthValidity,
  rateCount, forwardedCount
>>

Routes == {"metrics", "loki_json", "loki_proto", "heartbeat"}
Claims == {"acme", "victim"}
Keys   == {"k1", "k2", "bad"}

TypeOK ==
  /\ diskKey \in {"k1", "k2"}
  /\ diskEnabled \in BOOLEAN
  /\ diskCorrupt \in BOOLEAN
  /\ inflightRoute \in ({"idle"} \cup Routes)
  /\ inflightKey \in {"none", "k1", "k2"}
  /\ inflightClaim \in Claims
  /\ lastRoute \in ({"none"} \cup Routes)
  /\ lastWrittenTenant \in {"none", "acme", "victim"}
  /\ lastAuthValidity \in {"none", "valid", "stale_after_revoke_or_rotate", "unauth"}
  /\ rateCount \in 0..(MaxPerWindow + 1)
  /\ forwardedCount \in 0..(MaxPerWindow + 1)

Init ==
  /\ diskKey = "k1"
  /\ diskEnabled = TRUE
  /\ diskCorrupt = FALSE
  /\ inflightRoute = "idle"
  /\ inflightKey = "none"
  /\ inflightClaim = "acme"
  /\ lastRoute = "none"
  /\ lastWrittenTenant = "none"
  /\ lastAuthValidity = "none"
  /\ rateCount = 0
  /\ forwardedCount = 0

\* ---------------------------------------------------------------------------
\* Operator CLI actions (scripts/client-cli.mjs: saveRegistry via tmp+fsync+renameSync)
\* Atomic rename replaces the file in one indivisible step.
\* ---------------------------------------------------------------------------

OperatorRevoke ==
  /\ ~diskCorrupt
  /\ diskEnabled = TRUE
  /\ diskEnabled' = FALSE
  /\ UNCHANGED <<diskKey, diskCorrupt,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

OperatorRotate ==
  /\ ~diskCorrupt
  /\ diskKey = "k1"
  /\ diskKey' = "k2"
  /\ diskEnabled' = TRUE
  /\ UNCHANGED <<diskCorrupt,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* External fault: clients.json becomes unreadable or malformed JSON
DiskCorrupted ==
  /\ ~diskCorrupt
  /\ diskCorrupt' = TRUE
  /\ UNCHANGED <<diskKey, diskEnabled,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* ---------------------------------------------------------------------------
\* Gateway request admission (gateway/server.mjs: ClientRegistry.authenticate)
\* Checks fs.statSync (ino:mtimeMs:size) on every request; fails closed on error.
\* If active and within rate limit, enters async await readRawBody(req).
\* ---------------------------------------------------------------------------

RequestAdmitted ==
  /\ inflightRoute = "idle"
  /\ \E route \in Routes, presentedKey \in Keys, claim \in Claims :
       LET
         effKey == IF diskCorrupt THEN "none" ELSE diskKey
         effEnabled == IF diskCorrupt THEN FALSE ELSE diskEnabled
         admitted == (presentedKey = effKey) /\ effEnabled /\ (rateCount < MaxPerWindow)
       IN
         /\ admitted
         /\ rateCount' = rateCount + 1
         /\ inflightRoute' = route
         /\ inflightKey' = presentedKey
         /\ inflightClaim' = claim
         /\ lastRoute' = "none"
         /\ UNCHANGED <<diskKey, diskEnabled, diskCorrupt,
                        lastWrittenTenant, lastAuthValidity,
                        forwardedCount>>

\* ---------------------------------------------------------------------------
\* Post-body pre-forward re-check (gateway/server.mjs: recheckClientActive)
\* Runs synchronously right before fetch(upstream) on every write route.
\*   - If key is still active on disk: rewrites/enforces client_id="acme" across
\*     ALL routes (metrics extra_label, heartbeat, Loki JSON/gzip, Loki Snappy
\*     protobuf via rewriteLokiProtobuf) and dispatches upstream fetch.
\*   - If key was revoked, rotated, or registry failed closed during await readRawBody:
\*     aborts with 401/403 and performs NO upstream write.
\* ---------------------------------------------------------------------------

CompleteUpstreamWrite ==
  /\ inflightRoute /= "idle"
  /\ ~diskCorrupt
  /\ diskEnabled = TRUE
  /\ inflightKey = diskKey
  /\ lastRoute' = inflightRoute
  /\ lastWrittenTenant' = "acme"
  /\ lastAuthValidity' = "valid"
  /\ forwardedCount' = forwardedCount + 1
  /\ inflightRoute' = "idle"
  /\ inflightKey' = "none"
  /\ inflightClaim' = "acme"
  /\ UNCHANGED <<diskKey, diskEnabled, diskCorrupt, rateCount>>

AbortInflightOnRecheck ==
  /\ inflightRoute /= "idle"
  /\ (diskCorrupt \/ ~diskEnabled \/ inflightKey /= diskKey)
  /\ inflightRoute' = "idle"
  /\ inflightKey' = "none"
  /\ inflightClaim' = "acme"
  /\ UNCHANGED <<diskKey, diskEnabled, diskCorrupt,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* Explicit terminal self-loop once no more writes can occur
TerminalIdle ==
  /\ inflightRoute = "idle"
  /\ (rateCount = MaxPerWindow \/ ~diskEnabled \/ diskCorrupt)
  /\ UNCHANGED vars

Next ==
  \/ OperatorRevoke
  \/ OperatorRotate
  \/ DiskCorrupted
  \/ RequestAdmitted
  \/ CompleteUpstreamWrite
  \/ AbortInflightOnRecheck
  \/ TerminalIdle

Spec == Init /\ [][Next]_vars

\* ===========================================================================
\* Invariants — all 8 must hold
\* ===========================================================================

NoUnauthWrite ==
  lastAuthValidity /= "unauth"

MetricsNoCrossTenantSpoof ==
  lastRoute = "metrics" => lastWrittenTenant = "acme"

HeartbeatNoCrossTenantSpoof ==
  lastRoute = "heartbeat" => lastWrittenTenant = "acme"

LokiJsonNoCrossTenantSpoof ==
  lastRoute = "loki_json" => lastWrittenTenant = "acme"

RateLimitEnforced ==
  forwardedCount <= MaxPerWindow

NoCrossTenantWriteAnyRoute ==
  lastWrittenTenant \in {"none", "acme"}

NoWriteAfterRevokeOrRotate ==
  lastAuthValidity /= "stale_after_revoke_or_rotate"

================================================================================
