/**
 * Drop-in Monitoring Helper for TypeScript Server Apps
 * (Node 22+, Express, Fastify, Hono, Next.js, TanStack Start, NestJS)
 *
 * 1. GlitchTip (Sentry-compatible) error tracking:
 *      npm install @sentry/node
 * 2. Agentless heartbeat & structured log shipping (zero extra dependencies;
 *    uses built-in fetch + node:os).
 */

import os from "node:os";

export interface ErrorTrackingOptions {
  dsn?: string;
  clientId?: string;
  env?: string;
  release?: string;
  tracesSampleRate?: number;
}

export interface HeartbeatPayload {
  app: string;
  version?: string;
  status: "ok" | "degraded" | "error";
  http_ok?: boolean;
  db_ok?: boolean;
  response_ms?: number;
  cpu_percent?: number;
  memory_percent?: number;
  disk_percent?: number;
  ssl_days_left?: number;
  active_connections?: number;
  message?: string;
  level?: "info" | "warn" | "error";
}

export interface HeartbeatLoopOptions {
  ingestUrl?: string;
  apiKey?: string;
  app?: string;
  version?: string;
  intervalMs?: number;
  timeoutMs?: number;
  checkDb?: () => Promise<boolean> | boolean;
  checkSslDaysLeft?: () => Promise<number | undefined> | number | undefined;
}

export interface PushLogOptions {
  ingestUrl?: string;
  apiKey?: string;
  app?: string;
  level?: "info" | "warn" | "error" | "fatal";
  message: string;
  labels?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Initializes Sentry SDK pointed at your self-hosted GlitchTip instance.
 * No-ops safely when SENTRY_DSN is unset.
 */
export async function initServerErrorTracking(options: ErrorTrackingOptions = {}): Promise<void> {
  const dsn = options.dsn ?? process.env.SENTRY_DSN;
  if (!dsn) return;

  const Sentry = await import("@sentry/node");
  Sentry.init({
    dsn,
    environment: options.env ?? process.env.MONITOR_ENV ?? "production",
    release: options.release ?? process.env.APP_VERSION ?? "1.0.0",
    tracesSampleRate: options.tracesSampleRate ?? 0,
    initialScope: {
      tags: {
        client_id: options.clientId ?? process.env.MONITOR_CLIENT_ID ?? "unknown-client",
      },
    },
  });
}

/**
 * Sends a single typed heartbeat to ingest-gateway (/api/v1/heartbeat).
 */
export async function sendHeartbeat(
  payload: HeartbeatPayload,
  options: Pick<HeartbeatLoopOptions, "ingestUrl" | "apiKey" | "timeoutMs"> = {}
): Promise<boolean> {
  const ingestUrl = (options.ingestUrl ?? process.env.MONITOR_INGEST_URL ?? "").replace(/\/+$/, "");
  const apiKey = options.apiKey ?? process.env.MONITOR_API_KEY ?? "";
  if (!ingestUrl || !apiKey) return false;

  const resp = await fetch(`${ingestUrl}/api/v1/heartbeat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
  return resp.ok;
}

/**
 * Starts a background heartbeat loop for locked-down servers without Grafana Alloy.
 * Returns a stop() function for graceful shutdown.
 */
export function startHeartbeatLoop(options: HeartbeatLoopOptions = {}): () => void {
  const ingestUrl = (options.ingestUrl ?? process.env.MONITOR_INGEST_URL ?? "").replace(/\/+$/, "");
  const apiKey = options.apiKey ?? process.env.MONITOR_API_KEY ?? "";
  if (!ingestUrl || !apiKey) {
    console.warn("[monitoring] Heartbeat disabled: MONITOR_INGEST_URL or MONITOR_API_KEY not set.");
    return () => {};
  }

  const app = options.app ?? process.env.APP_NAME ?? "ts-app";
  const version = options.version ?? process.env.APP_VERSION ?? "1.0.0";
  const intervalMs = options.intervalMs ?? 60_000;
  const timeoutMs = options.timeoutMs ?? 5000;

  async function tick(): Promise<void> {
    const started = Date.now();
    let dbOk = true;
    if (options.checkDb) {
      try {
        dbOk = Boolean(await options.checkDb());
      } catch {
        dbOk = false;
      }
    }

    let sslDaysLeft: number | undefined;
    if (options.checkSslDaysLeft) {
      try {
        sslDaysLeft = await options.checkSslDaysLeft();
      } catch {
        sslDaysLeft = undefined;
      }
    }

    const totalMem = os.totalmem();
    const memoryPercent = Number((((totalMem - os.freemem()) / totalMem) * 100).toFixed(1));
    const cpuPercent = Number(
      Math.min(100, (os.loadavg()[0] / Math.max(1, os.cpus().length)) * 100).toFixed(1)
    );

    try {
      const ok = await sendHeartbeat(
        {
          app,
          version,
          status: dbOk ? "ok" : "degraded",
          http_ok: true,
          db_ok: dbOk,
          response_ms: Date.now() - started,
          cpu_percent: cpuPercent,
          memory_percent: memoryPercent,
          ...(typeof sslDaysLeft === "number" ? { ssl_days_left: sslDaysLeft } : {}),
        },
        { ingestUrl, apiKey, timeoutMs }
      );
      if (!ok) console.warn("[monitoring] Heartbeat rejected by gateway");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[monitoring] Heartbeat network error: ${msg}`);
    }
  }

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Ships a structured log line directly to Loki via ingest-gateway (/loki/api/v1/push).
 * client_id, client_name, env, and tier are enforced server-side from MONITOR_API_KEY.
 */
export async function pushLog(options: PushLogOptions): Promise<boolean> {
  const ingestUrl = (options.ingestUrl ?? process.env.MONITOR_INGEST_URL ?? "").replace(/\/+$/, "");
  const apiKey = options.apiKey ?? process.env.MONITOR_API_KEY ?? "";
  if (!ingestUrl || !apiKey) return false;

  const stream: Record<string, string> = {
    ...(options.labels ?? {}),
    app: options.app ?? process.env.APP_NAME ?? "ts-app",
    level: options.level ?? "error",
  };

  const resp = await fetch(`${ingestUrl}/loki/api/v1/push`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      streams: [{ stream, values: [[`${Date.now()}000000`, options.message]] }],
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
  });
  return resp.ok;
}
