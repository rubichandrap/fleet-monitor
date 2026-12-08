------------------------- MODULE GatewayAuthAndIsolation -------------------------
\* Formal model of client authentication, hot-reload key revocation/rotation,
\* multi-tenant label isolation, and single-window rate limiting across:
\*   - gateway/server.mjs (ClientRegistry, SlidingWindowRateLimiter,
\*     forwardMetricsWrite, forwardLokiPush, handleHeartbeat, HTTP handler)
\*   - scripts/client-cli.mjs (saveRegistry, revoke, rotate)
\*
\* Actor model (bounded):
\*   - One registered client ("acme") with initial key "k1" on disk and in RAM.
\*   - Requests may present "k1", rotated key "k2", or an unknown key "bad",
\*     and may attempt to claim client_id "acme" or another tenant "victim".
\*   - An operator may revoke "acme" or rotate its key to "k2" via client-cli.mjs.
\*   - Rate limit window holds at most MaxPerWindow = 2 forwarded requests.

EXTENDS Naturals

CONSTANTS MaxPerWindow

VARIABLES
  diskKey,           \* Active key stored in config/clients.json ("k1" | "k2")
  diskEnabled,       \* enabled flag in config/clients.json (TRUE | FALSE)
  diskPartialWrite,  \* TRUE while saveRegistry fs.writeFileSync is mid-write
  cachedKey,         \* Key currently held in ClientRegistry.clients in RAM
  cachedEnabled,     \* enabled flag held in ClientRegistry.clients in RAM
  throttleExpired,   \* TRUE once now - lastChecked >= reloadCheckMs (2000ms)
  inflightRoute,     \* "idle" | "metrics" | "loki_json" | "loki_proto" | "heartbeat"
  inflightKey,       \* Key authenticated for the in-flight request ("none" | "k1" | "k2")
  inflightClaim,     \* client_id claimed by the in-flight request ("acme" | "victim")
  lastRoute,         \* Last upstream write route ("none" | "metrics" | "loki_json" | "loki_proto" | "heartbeat")
  lastWrittenTenant, \* client_id written to VictoriaMetrics / Loki ("none" | "acme" | "victim")
  lastAuthValidity,  \* "none" | "valid" | "stale_after_revoke_or_rotate" | "unauth"
  rateCount,         \* SlidingWindowRateLimiter bucket.count in current 60s window
  forwardedCount     \* Total upstream forwards completed in current 60s window

vars == <<
  diskKey, diskEnabled, diskPartialWrite,
  cachedKey, cachedEnabled, throttleExpired,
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
  /\ diskPartialWrite \in BOOLEAN
  /\ cachedKey \in {"k1", "k2"}
  /\ cachedEnabled \in BOOLEAN
  /\ throttleExpired \in BOOLEAN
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
  /\ diskPartialWrite = FALSE
  /\ cachedKey = "k1"
  /\ cachedEnabled = TRUE
  /\ throttleExpired = FALSE
  /\ inflightRoute = "idle"
  /\ inflightKey = "none"
  /\ inflightClaim = "acme"
  /\ lastRoute = "none"
  /\ lastWrittenTenant = "none"
  /\ lastAuthValidity = "none"
  /\ rateCount = 0
  /\ forwardedCount = 0

\* ---------------------------------------------------------------------------
\* Operator CLI actions (scripts/client-cli.mjs: saveRegistry, revoke, rotate)
\* saveRegistry calls fs.writeFileSync(CLIENTS_FILE, ...) directly (non-atomic).
\* ---------------------------------------------------------------------------

OperatorStartRevoke ==
  /\ diskEnabled = TRUE
  /\ diskPartialWrite = FALSE
  /\ diskPartialWrite' = TRUE
  /\ diskEnabled' = FALSE
  /\ UNCHANGED <<diskKey, cachedKey, cachedEnabled, throttleExpired,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

OperatorStartRotate ==
  /\ diskKey = "k1"
  /\ diskPartialWrite = FALSE
  /\ diskPartialWrite' = TRUE
  /\ diskKey' = "k2"
  /\ diskEnabled' = TRUE
  /\ UNCHANGED <<cachedKey, cachedEnabled, throttleExpired,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

OperatorFinishWrite ==
  /\ diskPartialWrite = TRUE
  /\ diskPartialWrite' = FALSE
  /\ UNCHANGED <<diskKey, diskEnabled, cachedKey, cachedEnabled, throttleExpired,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* ---------------------------------------------------------------------------
\* Time advances past reloadCheckMs (gateway/server.mjs:47-50)
\* ---------------------------------------------------------------------------

ReloadThrottleElapses ==
  /\ throttleExpired = FALSE
  /\ throttleExpired' = TRUE
  /\ UNCHANGED <<diskKey, diskEnabled, diskPartialWrite,
                 cachedKey, cachedEnabled,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* ---------------------------------------------------------------------------
\* Gateway request admission (gateway/server.mjs:323-348)
\* authenticate() -> load(false) -> enabled check -> limiter.allow()
\* If allowed, enters async body read (await readRawBody) before upstream fetch.
\* ---------------------------------------------------------------------------

RequestAdmitted ==
  /\ inflightRoute = "idle"
  /\ \E route \in Routes, presentedKey \in Keys, claim \in Claims :
       LET
         \* ClientRegistry.load(false): only reads disk when throttleExpired=TRUE.
         \* If diskPartialWrite=TRUE, JSON.parse throws and previous cache is kept
         \* (gateway/server.mjs:70-75).
         effKey ==
           IF throttleExpired /\ ~diskPartialWrite THEN diskKey ELSE cachedKey
         effEnabled ==
           IF throttleExpired /\ ~diskPartialWrite THEN diskEnabled ELSE cachedEnabled
         keyMatches == (presentedKey = effKey)
         admitted == keyMatches /\ effEnabled /\ (rateCount < MaxPerWindow)
       IN
         /\ admitted
         /\ cachedKey' = effKey
         /\ cachedEnabled' = effEnabled
         /\ throttleExpired' = FALSE
         /\ rateCount' = rateCount + 1
         /\ inflightRoute' = route
         /\ inflightKey' = presentedKey
         /\ inflightClaim' = claim
         /\ UNCHANGED <<diskKey, diskEnabled, diskPartialWrite,
                        lastRoute, lastWrittenTenant, lastAuthValidity,
                        forwardedCount>>

\* Rejected requests (401/403/429) may still refresh the cache when throttleExpired=TRUE.
RequestRejected ==
  /\ inflightRoute = "idle"
  /\ throttleExpired = TRUE
  /\ ~diskPartialWrite
  /\ (cachedKey /= diskKey \/ cachedEnabled /= diskEnabled)
  /\ cachedKey' = diskKey
  /\ cachedEnabled' = diskEnabled
  /\ throttleExpired' = FALSE
  /\ UNCHANGED <<diskKey, diskEnabled, diskPartialWrite,
                 inflightRoute, inflightKey, inflightClaim,
                 lastRoute, lastWrittenTenant, lastAuthValidity,
                 rateCount, forwardedCount>>

\* ---------------------------------------------------------------------------
\* Upstream forward completes after await readRawBody(req)
\*   - forwardMetricsWrite (gateway/server.mjs:176-205): forces extra_label=client_id=acme
\*   - handleHeartbeat (gateway/server.mjs:257-302): stamps client_id="acme"
\*   - forwardLokiPush JSON (gateway/server.mjs:222-243): overwrites stream.client_id="acme"
\*   - forwardLokiPush Protobuf (gateway/server.mjs:214-249): streams raw body untouched,
\*     preserving client-claimed client_id!
\* ---------------------------------------------------------------------------

CompleteUpstreamWrite ==
  /\ inflightRoute /= "idle"
  /\ LET
       writtenTenant ==
         IF inflightRoute = "loki_proto"
           THEN inflightClaim
           ELSE "acme"
       stillValidOnDisk ==
         (diskEnabled = TRUE) /\ (inflightKey = diskKey)
       authValidity ==
         IF inflightKey = "none" THEN "unauth"
         ELSE IF stillValidOnDisk THEN "valid"
         ELSE "stale_after_revoke_or_rotate"
     IN
       /\ lastRoute' = inflightRoute
       /\ lastWrittenTenant' = writtenTenant
       /\ lastAuthValidity' = authValidity
       /\ forwardedCount' = forwardedCount + 1
       /\ inflightRoute' = "idle"
       /\ inflightKey' = "none"
       /\ inflightClaim' = "acme"
       /\ UNCHANGED <<diskKey, diskEnabled, diskPartialWrite,
                      cachedKey, cachedEnabled, throttleExpired,
                      rateCount>>

\* Explicit terminal self-loop once no more writes can occur (window full or client revoked & synced)
TerminalIdle ==
  /\ inflightRoute = "idle"
  /\ ~diskPartialWrite
  /\ cachedKey = diskKey
  /\ cachedEnabled = diskEnabled
  /\ (rateCount = MaxPerWindow \/ ~diskEnabled)
  /\ UNCHANGED vars

Next ==
  \/ OperatorStartRevoke
  \/ OperatorStartRotate
  \/ OperatorFinishWrite
  \/ ReloadThrottleElapses
  \/ RequestAdmitted
  \/ RequestRejected
  \/ CompleteUpstreamWrite
  \/ TerminalIdle

Spec == Init /\ [][Next]_vars

\* ===========================================================================
\* Invariants
\* ===========================================================================

\* 1. An unknown or missing API key never produces an upstream write. (PASSES)
NoUnauthWrite ==
  lastAuthValidity /= "unauth"

\* 2. Metrics remote_write always stamps the authenticated client_id. (PASSES)
MetricsNoCrossTenantSpoof ==
  lastRoute = "metrics" => lastWrittenTenant = "acme"

\* 3. Heartbeat ingestion always stamps the authenticated client_id. (PASSES)
HeartbeatNoCrossTenantSpoof ==
  lastRoute = "heartbeat" => lastWrittenTenant = "acme"

\* 4. Uncompressed JSON Loki push always overwrites stream.client_id. (PASSES)
LokiJsonNoCrossTenantSpoof ==
  lastRoute = "loki_json" => lastWrittenTenant = "acme"

\* 5. Forwarded writes within a window never exceed MaxPerWindow. (PASSES)
RateLimitEnforced ==
  forwardedCount <= MaxPerWindow

\* 6. No route (including Loki Snappy protobuf) may write under another tenant's client_id.
\*    EXPECTED FINDING in current code: forwardLokiPush streams protobuf untouched.
NoCrossTenantWriteAnyRoute ==
  lastWrittenTenant \in {"none", "acme"}

\* 7. Once a client key is revoked or rotated on disk, no write using the old key
\*    may commit upstream.
\*    EXPECTED FINDING in current code: throttle window + in-flight TOCTOU + non-atomic write.
NoWriteAfterRevokeOrRotate ==
  lastAuthValidity /= "stale_after_revoke_or_rotate"

================================================================================
