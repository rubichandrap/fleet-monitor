export const title = "Gateway Auth, Hot-Reload Revocation and Multi-Tenant Isolation";

export const colors = {
  healthy: "teal",
  inflight: "blue",
  mutating: "yellow",
  breach: "pink",
};

export const state = (v) => {
  if (v.lastWrittenTenant === "victim") {
    return v.lastRoute === "loki_proto"
      ? "Spoofed log written under victim tenant"
      : "Spoofed telemetry written under victim tenant";
  }
  if (v.lastAuthValidity === "stale_after_revoke_or_rotate") {
    return "Stale/revoked key committed upstream write";
  }
  if (v.inflightRoute !== "idle") {
    const stale = !v.diskEnabled || v.inflightKey !== v.diskKey;
    const spoof = v.inflightRoute === "loki_proto" && v.inflightClaim === "victim";
    if (spoof) return "In-flight Loki protobuf claiming victim tenant";
    if (stale) return "In-flight request whose key was revoked/rotated";
    return "Request authenticated, awaiting upstream write";
  }
  if (v.diskPartialWrite) {
    return "CLI writing clients.json (partial file)";
  }
  if (!v.diskEnabled) {
    return v.cachedEnabled ? "Revoked on disk, cache still active" : "Revoked on disk and in cache";
  }
  if (v.diskKey === "k2" && v.cachedKey === "k1") {
    return "Key rotated on disk, cache holds old key";
  }
  if (v.rateCount >= 2) {
    return "Rate-limit window full";
  }
  return v.diskKey === "k2" ? "Active (rotated key)" : "Active (initial key)";
};

export const group = (v) => {
  if (v.lastWrittenTenant === "victim" || v.lastAuthValidity === "stale_after_revoke_or_rotate") {
    return "breach";
  }
  if (v.inflightRoute !== "idle") return "inflight";
  if (v.diskPartialWrite || !v.diskEnabled || v.cachedKey !== v.diskKey) return "mutating";
  return "healthy";
};

export const step = (action, from, to) => {
  switch (action) {
    case "OperatorStartRevoke":
      return "operator revokes client key";
    case "OperatorStartRotate":
      return "operator rotates client key";
    case "OperatorFinishWrite":
      return "CLI finishes writing clients.json";
    case "ReloadThrottleElapses":
      return "reload throttle (2s) elapses";
    case "RequestAdmitted":
      if (to.inflightRoute === "loki_proto" && to.inflightClaim === "victim") {
        return "client sends Loki protobuf claiming victim tenant";
      }
      if (!to.diskEnabled || to.inflightKey !== to.diskKey) {
        return "gateway admits revoked/old key from stale cache";
      }
      return "gateway authenticates request";
    case "RequestRejected":
      return "gateway reloads cache on next request";
    case "CompleteUpstreamWrite":
      if (to.lastWrittenTenant === "victim") {
        return to.lastRoute === "loki_proto"
          ? "Loki accepts spoofed victim stream"
          : "upstream accepts spoofed victim write";
      }
      if (to.lastAuthValidity === "stale_after_revoke_or_rotate") {
        return "upstream write commits after revocation/rotation";
      }
      return "upstream write succeeds under acme";
    case "TerminalIdle":
      return "idle (window full or client revoked)";
    default:
      return action;
  }
};
