export const title = "Gateway Auth, Atomic Revocation and Multi-Tenant Isolation";

export const colors = {
  healthy: "teal",
  inflight: "blue",
  blocked: "yellow",
  breach: "pink",
};

export const state = (v) => {
  if (v.lastWrittenTenant === "victim") {
    return "Spoofed telemetry written under victim tenant";
  }
  if (v.lastAuthValidity === "stale_after_revoke_or_rotate") {
    return "Revoked/rotated key committed upstream write";
  }
  if (v.inflightRoute !== "idle") {
    const invalidated = v.diskCorrupt || !v.diskEnabled || v.inflightKey !== v.diskKey;
    return invalidated
      ? "In-flight request invalidated before upstream write"
      : "In-flight request authenticated";
  }
  if (v.diskCorrupt) return "Registry unreadable (fail-closed)";
  if (!v.diskEnabled) return "Client key revoked";
  if (v.rateCount >= 2) return "Rate-limit window full";
  return v.diskKey === "k2" ? "Active (rotated key)" : "Active (initial key)";
};

export const group = (v) => {
  if (v.lastWrittenTenant === "victim" || v.lastAuthValidity === "stale_after_revoke_or_rotate") {
    return "breach";
  }
  if (v.inflightRoute !== "idle") return "inflight";
  if (v.diskCorrupt || !v.diskEnabled) return "blocked";
  return "healthy";
};

export const step = (action, from, to) => {
  switch (action) {
    case "OperatorRevoke":
      return "operator revokes key (atomic rename)";
    case "OperatorRotate":
      return "operator rotates key (atomic rename)";
    case "DiskCorrupted":
      return "clients.json becomes corrupt";
    case "RequestAdmitted":
      return "gateway authenticates request";
    case "CompleteUpstreamWrite":
      return "recheck passes, writes under enforced acme";
    case "AbortInflightOnRecheck":
      return "pre-forward recheck aborts with 401/403";
    case "TerminalIdle":
      return "idle (revoked, corrupt, or window full)";
    default:
      return action;
  }
};
