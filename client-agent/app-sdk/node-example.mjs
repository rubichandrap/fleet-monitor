/**
 * Drop-in Monitoring Helper for Node.js Client Apps
 *
 * 1. Sends unhandled exceptions to your self-hosted GlitchTip using @sentry/node.
 * 2. Optionally sends a lightweight 60-second heartbeat to ingest-gateway
 *    (useful for locked-down client servers where Grafana Alloy cannot be installed).
 *
 * Install Sentry SDK in your app:
 *   npm install @sentry/node
 */

import os from "node:os";

// --- 1. GlitchTip (Sentry-compatible) Exception Reporting ---
export async function initErrorTracking({
  dsn = process.env.SENTRY_DSN,
  clientId = process.env.MONITOR_CLIENT_ID || "unknown-client",
  env = process.env.MONITOR_ENV || "production",
  release = process.env.APP_VERSION || "1.0.0",
} = {}) {
  if (!dsn) return;
  const Sentry = await import("@sentry/node");
  Sentry.init({
    dsn,
    environment: env,
    release,
    tracesSampleRate: 0, // Errors only — keeps GlitchTip lightweight
    initialScope: {
      tags: { client_id: clientId },
    },
  });
  return Sentry;
}

// --- 2. Optional App-Embedded Heartbeat (Agentless Fallback) ---
export function startHeartbeatLoop({
  ingestUrl = process.env.MONITOR_INGEST_URL,
  apiKey = process.env.MONITOR_API_KEY,
  app = process.env.APP_NAME || "client-app",
  version = process.env.APP_VERSION || "1.0.0",
  intervalMs = 60_000,
  checkDb = async () => true,
  checkSslDaysLeft = async () => undefined,
} = {}) {
  if (!ingestUrl || !apiKey) {
    console.warn("[monitoring] Heartbeat disabled: MONITOR_INGEST_URL or MONITOR_API_KEY missing.");
    return () => {};
  }

  const endpoint = `${ingestUrl.replace(/\/+$/, "")}/api/v1/heartbeat`;

  async function sendOnce() {
    const started = Date.now();
    let dbOk = true;
    try {
      dbOk = Boolean(await checkDb());
    } catch {
      dbOk = false;
    }

    let sslDaysLeft;
    try {
      sslDaysLeft = await checkSslDaysLeft();
    } catch {
      sslDaysLeft = undefined;
    }

    const totalMem = os.totalmem();
    const usedMemPct = Number((((totalMem - os.freemem()) / totalMem) * 100).toFixed(1));
    const load1m = os.loadavg()[0];
    const cpuPct = Number(Math.min(100, (load1m / Math.max(1, os.cpus().length)) * 100).toFixed(1));

    const body = {
      app,
      version,
      status: dbOk ? "ok" : "degraded",
      http_ok: true,
      db_ok: dbOk,
      response_ms: Date.now() - started,
      cpu_percent: cpuPct,
      memory_percent: usedMemPct,
      ...(typeof sslDaysLeft === "number" ? { ssl_days_left: sslDaysLeft } : {}),
    };

    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        console.warn(`[monitoring] Heartbeat rejected (${resp.status})`);
      }
    } catch (err) {
      console.warn(`[monitoring] Heartbeat network error: ${err.message}`);
    }
  }

  sendOnce();
  const timer = setInterval(sendOnce, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
