import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { URL } from "node:url";

const DEFAULT_CONFIG = {
  port: Number(process.env.PORT || 8081),
  host: process.env.HOST || "0.0.0.0",
  clientsFile: process.env.CLIENTS_FILE || "/config/clients.json",
  victoriaMetricsUrl: (process.env.VICTORIAMETRICS_URL || "http://victoriametrics:8428").replace(/\/+$/, ""),
  lokiUrl: (process.env.LOKI_URL || "http://loki:3100").replace(/\/+$/, ""),
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES || 10 * 1024 * 1024),
  rateLimitPerMin: Number(process.env.RATE_LIMIT_PER_MIN || 600),
  reloadCheckMs: Number(process.env.RELOAD_CHECK_MS || 2000),
};

function sha256Buffer(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function sanitizeLabelValue(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, " ")
    .trim();
}

function sanitizeClientId(value) {
  return String(value ?? "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function formatPromLabels(labels) {
  const parts = Object.entries(labels)
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== "")
    .map(([k, v]) => `${k}="${sanitizeLabelValue(v)}"`);
  return `{${parts.join(",")}}`;
}

export class ClientRegistry {
  constructor(filePath, reloadCheckMs = 2000) {
    this.filePath = filePath;
    this.reloadCheckMs = reloadCheckMs;
    this.lastChecked = 0;
    this.lastMtimeMs = -1;
    this.clients = [];
    this.load(true);
  }

  load(force = false) {
    const now = Date.now();
    if (!force && now - this.lastChecked < this.reloadCheckMs) {
      return;
    }
    this.lastChecked = now;

    try {
      const stat = fs.statSync(this.filePath);
      if (!force && stat.mtimeMs === this.lastMtimeMs) {
        return;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed.clients) ? parsed.clients : [];

      this.clients = list
        .filter((c) => c && c.id && c.apiKey)
        .map((c) => ({
          id: sanitizeClientId(c.id),
          name: String(c.name || c.id),
          env: String(c.env || "production"),
          tier: String(c.tier || "standard"),
          enabled: c.enabled !== false,
          keyHash: sha256Buffer(c.apiKey),
        }));
      this.lastMtimeMs = stat.mtimeMs;
    } catch (err) {
      if (this.clients.length === 0) {
        console.error(`[gateway] Failed to load clients file (${this.filePath}): ${err.message}`);
      } else {
        console.error(`[gateway] Keeping previous client registry after reload error: ${err.message}`);
      }
    }
  }

  authenticate(rawKey) {
    this.load(false);
    if (!rawKey || typeof rawKey !== "string") return null;
    const candidateHash = sha256Buffer(rawKey.trim());
    let matched = null;
    for (const client of this.clients) {
      if (crypto.timingSafeEqual(candidateHash, client.keyHash)) {
        matched = client;
      }
    }
    return matched;
  }

  activeCount() {
    this.load(false);
    return this.clients.filter((c) => c.enabled).length;
  }
}

class SlidingWindowRateLimiter {
  constructor(maxPerMinute) {
    this.maxPerMinute = maxPerMinute;
    this.buckets = new Map();
  }

  allow(clientId) {
    if (this.maxPerMinute <= 0) return true;
    const now = Date.now();
    const windowMs = 60_000;
    let bucket = this.buckets.get(clientId);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { windowStart: now, count: 0 };
      this.buckets.set(clientId, bucket);
    }
    bucket.count += 1;
    return bucket.count <= this.maxPerMinute;
  }
}

function extractApiKey(req) {
  const auth = req.headers["authorization"];
  if (typeof auth === "string") {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) {
    return headerKey.trim();
  }
  return null;
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        const err = new Error("Payload too large");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function buildHeartbeatMetrics(client, payload, nowSeconds = Math.floor(Date.now() / 1000)) {
  const app = String(payload.app || "default-app");
  const version = String(payload.version || "unknown");
  const baseLabels = {
    client_id: client.id,
    client_name: client.name,
    env: client.env,
    tier: client.tier,
    app,
    version,
    source: "app_heartbeat",
  };
  const labelStr = formatPromLabels(baseLabels);
  const lines = [];

  const statusOk = payload.status === undefined ? 1 : payload.status === "ok" || payload.status === true ? 1 : 0;
  lines.push(`client_heartbeat_up${labelStr} ${statusOk}`);
  lines.push(`client_heartbeat_timestamp_seconds${labelStr} ${nowSeconds}`);

  const numericMap = [
    ["cpu_percent", "client_host_cpu_percent"],
    ["memory_percent", "client_host_memory_percent"],
    ["disk_percent", "client_host_disk_percent"],
    ["ssl_days_left", "client_ssl_days_left"],
    ["response_ms", "client_http_response_ms"],
    ["active_connections", "client_db_active_connections"],
  ];

  for (const [field, metricName] of numericMap) {
    const val = payload[field];
    if (typeof val === "number" && Number.isFinite(val)) {
      lines.push(`${metricName}${labelStr} ${val}`);
    }
  }

  if (typeof payload.http_ok === "boolean") {
    lines.push(`client_http_up${labelStr} ${payload.http_ok ? 1 : 0}`);
  }
  if (typeof payload.db_ok === "boolean") {
    lines.push(`client_db_up${labelStr} ${payload.db_ok ? 1 : 0}`);
  }

  return `${lines.join("\n")}\n`;
}

export function createGatewayServer(overrides = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  const registry = new ClientRegistry(cfg.clientsFile, cfg.reloadCheckMs);
  const limiter = new SlidingWindowRateLimiter(cfg.rateLimitPerMin);
  const stats = {
    requests: new Map(),
  };

  function recordStat(route, status, clientId = "anonymous") {
    const key = `${route}|${status}|${clientId}`;
    stats.requests.set(key, (stats.requests.get(key) || 0) + 1);
  }

  async function forwardMetricsWrite(req, res, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    const target = new URL(`${cfg.victoriaMetricsUrl}/api/v1/write`);
    // Enforce server-side labels so no client can spoof another client_id.
    target.searchParams.append("extra_label", `client_id=${client.id}`);
    target.searchParams.append("extra_label", `client_name=${client.name}`);
    target.searchParams.append("extra_label", `env=${client.env}`);
    target.searchParams.append("extra_label", `tier=${client.tier}`);

    const headers = {};
    if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
    if (req.headers["content-encoding"]) headers["Content-Encoding"] = req.headers["content-encoding"];
    if (req.headers["x-prometheus-remote-write-version"]) {
      headers["X-Prometheus-Remote-Write-Version"] = req.headers["x-prometheus-remote-write-version"];
    }

    const upstream = await fetch(target, {
      method: "POST",
      headers,
      body: rawBody,
    });
    const upstreamText = await upstream.text();
    recordStat("/api/v1/write", upstream.status, client.id);
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "text/plain; charset=utf-8",
    });
    res.end(upstreamText);
  }

  async function forwardLokiPush(req, res, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    const contentType = String(req.headers["content-type"] || "");
    const target = `${cfg.lokiUrl}/loki/api/v1/push`;

    let bodyToSend = rawBody;
    const headers = {
      "Content-Type": contentType || "application/json",
    };
    if (req.headers["content-encoding"]) {
      headers["Content-Encoding"] = req.headers["content-encoding"];
    }

    // For JSON pushes, strictly enforce server-side client labels on every stream.
    if (contentType.includes("application/json") && !req.headers["content-encoding"]) {
      let parsed;
      try {
        parsed = JSON.parse(rawBody.toString("utf8"));
      } catch {
        recordStat("/loki/api/v1/push", 400, client.id);
        sendJson(res, 400, { error: "Invalid JSON payload" });
        return;
      }
      if (!parsed || !Array.isArray(parsed.streams)) {
        recordStat("/loki/api/v1/push", 400, client.id);
        sendJson(res, 400, { error: "Expected { streams: [...] }" });
        return;
      }
      for (const stream of parsed.streams) {
        if (!stream.stream || typeof stream.stream !== "object") {
          stream.stream = {};
        }
        stream.stream.client_id = client.id;
        stream.stream.client_name = client.name;
        stream.stream.env = client.env;
        stream.stream.tier = client.tier;
      }
      bodyToSend = Buffer.from(JSON.stringify(parsed), "utf8");
      headers["Content-Type"] = "application/json";
    }

    const upstream = await fetch(target, {
      method: "POST",
      headers,
      body: bodyToSend,
    });
    const upstreamText = await upstream.text();
    recordStat("/loki/api/v1/push", upstream.status, client.id);
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "text/plain; charset=utf-8",
    });
    res.end(upstreamText);
  }

  async function handleHeartbeat(req, res, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8") || "{}");
    } catch {
      recordStat("/api/v1/heartbeat", 400, client.id);
      sendJson(res, 400, { error: "Invalid JSON body" });
      return;
    }

    const promLines = buildHeartbeatMetrics(client, payload);
    const vmResp = await fetch(`${cfg.victoriaMetricsUrl}/api/v1/import/prometheus`, {
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: promLines,
    });

    if (!vmResp.ok) {
      const errBody = await vmResp.text();
      recordStat("/api/v1/heartbeat", 502, client.id);
      sendJson(res, 502, { error: "Failed to store heartbeat metrics", detail: errBody });
      return;
    }

    if (typeof payload.message === "string" && payload.message.trim()) {
      const level = String(payload.level || (payload.status === "error" ? "error" : "info")).toLowerCase();
      const lokiPayload = {
        streams: [
          {
            stream: {
              client_id: client.id,
              client_name: client.name,
              env: client.env,
              tier: client.tier,
              app: String(payload.app || "default-app"),
              level,
              source: "app_heartbeat",
            },
            values: [[`${Date.now()}000000`, payload.message.trim()]],
          },
        ],
      };
      await fetch(`${cfg.lokiUrl}/loki/api/v1/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lokiPayload),
      }).catch((err) => {
        console.error(`[gateway] Non-fatal Loki forward error for ${client.id}: ${err.message}`);
      });
    }

    recordStat("/api/v1/heartbeat", 202, client.id);
    sendJson(res, 202, {
      accepted: true,
      client_id: client.id,
      received_at: new Date().toISOString(),
    });
  }

  function handleMetrics(res) {
    const lines = [
      "# HELP ingest_gateway_clients_active Number of enabled clients in registry",
      "# TYPE ingest_gateway_clients_active gauge",
      `ingest_gateway_clients_active ${registry.activeCount()}`,
      "# HELP ingest_gateway_requests_total Total authenticated/unauthenticated requests handled",
      "# TYPE ingest_gateway_requests_total counter",
    ];
    for (const [key, count] of stats.requests.entries()) {
      const [route, status, clientId] = key.split("|");
      lines.push(
        `ingest_gateway_requests_total{route="${sanitizeLabelValue(route)}",status="${sanitizeLabelValue(status)}",client_id="${sanitizeLabelValue(clientId)}"} ${count}`
      );
    }
    const body = `${lines.join("\n")}\n`;
    res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;

    try {
      if (req.method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, {
          status: "ok",
          clientsLoaded: registry.activeCount(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/metrics") {
        handleMetrics(res);
        return;
      }

      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }

      const apiKey = extractApiKey(req);
      const client = registry.authenticate(apiKey);
      if (!client) {
        recordStat(pathname, 401);
        sendJson(res, 401, { error: "Invalid or missing API key" });
        return;
      }
      if (!client.enabled) {
        recordStat(pathname, 403, client.id);
        sendJson(res, 403, { error: "Client API key has been revoked" });
        return;
      }
      if (!limiter.allow(client.id)) {
        recordStat(pathname, 429, client.id);
        sendJson(res, 429, { error: "Rate limit exceeded" });
        return;
      }

      if (pathname === "/api/v1/write") {
        await forwardMetricsWrite(req, res, client);
        return;
      }
      if (pathname === "/loki/api/v1/push") {
        await forwardLokiPush(req, res, client);
        return;
      }
      if (pathname === "/api/v1/heartbeat") {
        await handleHeartbeat(req, res, client);
        return;
      }

      recordStat(pathname, 404, client.id);
      sendJson(res, 404, { error: "Route not found" });
    } catch (err) {
      const code = err.statusCode || 500;
      recordStat(pathname, code);
      console.error(`[gateway] Error on ${req.method} ${pathname}: ${err.message}`);
      if (!res.headersSent) {
        sendJson(res, code, { error: code === 413 ? "Payload too large" : "Internal gateway error" });
      }
    }
  });

  return { server, registry, cfg };
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isMain) {
  const { server, registry, cfg } = createGatewayServer();
  process.on("SIGHUP", () => {
    registry.load(true);
    console.log(`[gateway] Reloaded client registry (${registry.activeCount()} active)`);
  });
  server.listen(cfg.port, cfg.host, () => {
    console.log(
      `[gateway] Listening on http://${cfg.host}:${cfg.port} (${registry.activeCount()} active clients)`
    );
  });
}
