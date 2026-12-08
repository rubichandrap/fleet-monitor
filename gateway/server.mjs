import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { URL } from "node:url";

const DEFAULT_CONFIG = {
  port: Number(process.env.PORT || 8081),
  host: process.env.HOST || "0.0.0.0",
  clientsFile: process.env.CLIENTS_FILE || "/config/clients.json",
  victoriaMetricsUrl: (process.env.VICTORIAMETRICS_URL || "http://victoriametrics:8428").replace(/\/+$/, ""),
  lokiUrl: (process.env.LOKI_URL || "http://loki:3100").replace(/\/+$/, ""),
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES || 10 * 1024 * 1024),
  rateLimitPerMin: Number(process.env.RATE_LIMIT_PER_MIN || 600),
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

// =============================================================================
// Zero-dependency Snappy raw block codec (Google Snappy format)
// Used to decode, rewrite tenant labels, and re-encode Grafana Alloy Loki pushes.
// =============================================================================

function badRequest(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function snappyUncompress(input, maxOutputBytes = DEFAULT_CONFIG.maxBodyBytes) {
  if (!Buffer.isBuffer(input) || input.length === 0) {
    throw badRequest("Empty Snappy payload");
  }

  let pos = 0;
  let uncompressedLen = 0;
  let shift = 0;
  while (true) {
    if (pos >= input.length || shift > 28) {
      throw badRequest("Invalid Snappy length varint");
    }
    const b = input[pos++];
    uncompressedLen |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  uncompressedLen >>>= 0;

  if (uncompressedLen > maxOutputBytes) {
    throw badRequest("Decompressed Snappy payload exceeds limit", 413);
  }

  const out = Buffer.allocUnsafe(uncompressedLen);
  let outPos = 0;

  while (pos < input.length) {
    const tag = input[pos++];
    const type = tag & 0x03;

    if (type === 0) {
      // Literal
      const lenCode = tag >> 2;
      let len;
      if (lenCode < 60) {
        len = lenCode + 1;
      } else {
        const extraBytes = lenCode - 59; // 1..4
        if (pos + extraBytes > input.length) {
          throw badRequest("Truncated Snappy literal length");
        }
        len = 0;
        for (let i = 0; i < extraBytes; i += 1) {
          len |= input[pos + i] << (8 * i);
        }
        pos += extraBytes;
        len = (len >>> 0) + 1;
      }
      if (pos + len > input.length || outPos + len > uncompressedLen) {
        throw badRequest("Snappy literal out of bounds");
      }
      input.copy(out, outPos, pos, pos + len);
      pos += len;
      outPos += len;
    } else {
      let len;
      let offset;
      if (type === 1) {
        if (pos >= input.length) throw badRequest("Truncated Snappy copy-1");
        len = ((tag >> 2) & 0x07) + 4;
        offset = ((tag & 0xe0) << 3) | input[pos++];
      } else if (type === 2) {
        if (pos + 2 > input.length) throw badRequest("Truncated Snappy copy-2");
        len = (tag >> 2) + 1;
        offset = input.readUInt16LE(pos);
        pos += 2;
      } else {
        if (pos + 4 > input.length) throw badRequest("Truncated Snappy copy-4");
        len = (tag >> 2) + 1;
        offset = input.readUInt32LE(pos);
        pos += 4;
      }

      if (offset === 0 || offset > outPos || outPos + len > uncompressedLen) {
        throw badRequest("Snappy copy out of bounds");
      }
      for (let i = 0; i < len; i += 1) {
        out[outPos + i] = out[outPos - offset + i];
      }
      outPos += len;
    }
  }

  if (outPos !== uncompressedLen) {
    throw badRequest("Snappy uncompressed length mismatch");
  }
  return out;
}

export function snappyCompress(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const chunks = [];

  // Encode uncompressed length as varint32
  const lenBytes = [];
  let remaining = buf.length >>> 0;
  while (remaining >= 0x80) {
    lenBytes.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  lenBytes.push(remaining);
  chunks.push(Buffer.from(lenBytes));

  // Emit valid literal chunks (max 65,536 bytes per chunk)
  const MAX_CHUNK = 65536;
  for (let offset = 0; offset < buf.length; offset += MAX_CHUNK) {
    const slice = buf.subarray(offset, Math.min(buf.length, offset + MAX_CHUNK));
    const n = slice.length;
    if (n <= 60) {
      chunks.push(Buffer.from([(n - 1) << 2]));
    } else if (n <= 256) {
      chunks.push(Buffer.from([60 << 2, n - 1]));
    } else {
      const hdr = Buffer.allocUnsafe(3);
      hdr[0] = 61 << 2;
      hdr.writeUInt16LE(n - 1, 1);
      chunks.push(hdr);
    }
    chunks.push(slice);
  }

  return Buffer.concat(chunks);
}

// =============================================================================
// Zero-dependency Protobuf rewriter for Loki logproto.PushRequest
//   message PushRequest { repeated StreamAdapter streams = 1; }
//   message StreamAdapter { string labels = 1; repeated EntryAdapter entries = 2; uint32 hash = 3; }
// =============================================================================

function readProtoVarint(buf, start) {
  let pos = start;
  let value = 0n;
  let shift = 0n;
  while (true) {
    if (pos >= buf.length || shift > 63n) {
      throw badRequest("Invalid protobuf varint");
    }
    const b = BigInt(buf[pos++]);
    value |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) break;
    shift += 7n;
  }
  return { value, nextPos: pos };
}

function encodeProtoVarint(val) {
  let n = typeof val === "bigint" ? val : BigInt(val);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function skipProtoField(buf, pos, wireType) {
  switch (wireType) {
    case 0:
      return readProtoVarint(buf, pos).nextPos;
    case 1:
      if (pos + 8 > buf.length) throw badRequest("Truncated protobuf fixed64");
      return pos + 8;
    case 2: {
      const { value, nextPos } = readProtoVarint(buf, pos);
      const len = Number(value);
      if (len < 0 || nextPos + len > buf.length) throw badRequest("Truncated protobuf bytes");
      return nextPos + len;
    }
    case 5:
      if (pos + 4 > buf.length) throw badRequest("Truncated protobuf fixed32");
      return pos + 4;
    default:
      throw badRequest(`Unsupported protobuf wire type: ${wireType}`);
  }
}

export function parsePromLabelSet(raw) {
  const labels = new Map();
  const trimmed = String(raw || "").trim();
  if (!trimmed) return labels;
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    throw badRequest("Invalid Loki stream label set syntax");
  }

  let i = 1;
  const end = trimmed.length - 1;
  while (i < end) {
    while (i < end && (trimmed[i] === " " || trimmed[i] === "\t" || trimmed[i] === ",")) i += 1;
    if (i >= end) break;

    const keyStart = i;
    while (i < end && /[a-zA-Z0-9_:]/.test(trimmed[i])) i += 1;
    const key = trimmed.slice(keyStart, i);
    if (!key) throw badRequest("Empty label key in Loki stream");

    while (i < end && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    if (trimmed[i] !== "=") throw badRequest("Expected '=' in Loki stream label set");
    i += 1;
    while (i < end && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
    if (trimmed[i] !== '"') throw badRequest("Expected quoted value in Loki stream label set");
    i += 1;

    let val = "";
    let closed = false;
    while (i < end) {
      const ch = trimmed[i++];
      if (ch === "\\") {
        if (i >= end) throw badRequest("Truncated escape in Loki label value");
        const esc = trimmed[i++];
        if (esc === "n") val += "\n";
        else if (esc === "t") val += "\t";
        else val += esc;
      } else if (ch === '"') {
        closed = true;
        break;
      } else {
        val += ch;
      }
    }
    if (!closed) throw badRequest("Unterminated label string in Loki stream");
    labels.set(key, val);
  }
  return labels;
}

function serializeEnforcedLabelSet(labelMap, client) {
  labelMap.set("client_id", client.id);
  labelMap.set("client_name", client.name);
  labelMap.set("env", client.env);
  labelMap.set("tier", client.tier);

  const sorted = [...labelMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${sorted.map(([k, v]) => `${k}="${sanitizeLabelValue(v)}"`).join(", ")}}`;
}

function rewriteStreamAdapter(streamBuf, client) {
  const parts = [];
  let pos = 0;
  let sawLabels = false;

  while (pos < streamBuf.length) {
    const fieldStart = pos;
    const { value: tag, nextPos } = readProtoVarint(streamBuf, pos);
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);
    pos = nextPos;

    if (fieldNumber === 1 && wireType === 2) {
      const { value: lenBig, nextPos: dataStart } = readProtoVarint(streamBuf, pos);
      const len = Number(lenBig);
      if (len < 0 || dataStart + len > streamBuf.length) {
        throw badRequest("Truncated Loki stream labels field");
      }
      const rawLabels = streamBuf.subarray(dataStart, dataStart + len).toString("utf8");
      const labelMap = parsePromLabelSet(rawLabels);
      const enforced = Buffer.from(serializeEnforcedLabelSet(labelMap, client), "utf8");
      parts.push(encodeProtoVarint((1 << 3) | 2), encodeProtoVarint(enforced.length), enforced);
      sawLabels = true;
      pos = dataStart + len;
    } else if (fieldNumber === 3 && wireType === 0) {
      // Drop client-supplied stream hash so Loki recomputes it from enforced labels.
      pos = skipProtoField(streamBuf, pos, wireType);
    } else {
      const fieldEnd = skipProtoField(streamBuf, pos, wireType);
      parts.push(streamBuf.subarray(fieldStart, fieldEnd));
      pos = fieldEnd;
    }
  }

  if (!sawLabels) {
    const enforced = Buffer.from(serializeEnforcedLabelSet(new Map(), client), "utf8");
    parts.unshift(encodeProtoVarint((1 << 3) | 2), encodeProtoVarint(enforced.length), enforced);
  }

  return Buffer.concat(parts);
}

export function rewriteLokiProtobuf(snappyBuf, client, maxOutputBytes = DEFAULT_CONFIG.maxBodyBytes) {
  const protoBuf = snappyUncompress(snappyBuf, maxOutputBytes);
  const outParts = [];
  let pos = 0;

  while (pos < protoBuf.length) {
    const fieldStart = pos;
    const { value: tag, nextPos } = readProtoVarint(protoBuf, pos);
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);
    pos = nextPos;

    if (fieldNumber === 1 && wireType === 2) {
      const { value: lenBig, nextPos: dataStart } = readProtoVarint(protoBuf, pos);
      const len = Number(lenBig);
      if (len < 0 || dataStart + len > protoBuf.length) {
        throw badRequest("Truncated Loki PushRequest stream");
      }
      const rewrittenStream = rewriteStreamAdapter(protoBuf.subarray(dataStart, dataStart + len), client);
      outParts.push(
        encodeProtoVarint((1 << 3) | 2),
        encodeProtoVarint(rewrittenStream.length),
        rewrittenStream
      );
      pos = dataStart + len;
    } else {
      const fieldEnd = skipProtoField(protoBuf, pos, wireType);
      outParts.push(protoBuf.subarray(fieldStart, fieldEnd));
      pos = fieldEnd;
    }
  }

  return snappyCompress(Buffer.concat(outParts));
}

// =============================================================================
// ClientRegistry — Instant stat-based reload (zero stale window, fail-closed)
// =============================================================================

export class ClientRegistry {
  constructor(filePath) {
    this.filePath = filePath;
    this.lastStatKey = null;
    this.clients = [];
    this.load(true);
  }

  load(force = false) {
    try {
      const stat = fs.statSync(this.filePath);
      const statKey = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
      if (!force && statKey === this.lastStatKey) {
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
      this.lastStatKey = statKey;
    } catch (err) {
      // Fail closed: never retain potentially revoked keys if registry cannot be read/parsed.
      this.clients = [];
      this.lastStatKey = null;
      console.error(`[gateway] Fail-closed: unable to load clients file (${this.filePath}): ${err.message}`);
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
        reject(badRequest("Payload too large", 413));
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
  const registry = new ClientRegistry(cfg.clientsFile);
  const limiter = new SlidingWindowRateLimiter(cfg.rateLimitPerMin);
  const stats = {
    requests: new Map(),
  };

  function recordStat(route, status, clientId = "anonymous") {
    const key = `${route}|${status}|${clientId}`;
    stats.requests.set(key, (stats.requests.get(key) || 0) + 1);
  }

  // Re-verify API key immediately before dispatching an upstream write to close
  // the TOCTOU window across async body reads (await readRawBody).
  function recheckClientActive(res, route, apiKey, expectedClientId) {
    const fresh = registry.authenticate(apiKey);
    if (!fresh || fresh.id !== expectedClientId) {
      recordStat(route, 401, expectedClientId);
      sendJson(res, 401, { error: "Client API key is no longer valid" });
      return null;
    }
    if (!fresh.enabled) {
      recordStat(route, 403, expectedClientId);
      sendJson(res, 403, { error: "Client API key has been revoked" });
      return null;
    }
    return fresh;
  }

  async function forwardMetricsWrite(req, res, apiKey, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    const activeClient = recheckClientActive(res, "/api/v1/write", apiKey, client.id);
    if (!activeClient) return;

    const target = new URL(`${cfg.victoriaMetricsUrl}/api/v1/write`);
    // Enforce server-side labels so no client can spoof another client_id.
    target.searchParams.append("extra_label", `client_id=${activeClient.id}`);
    target.searchParams.append("extra_label", `client_name=${activeClient.name}`);
    target.searchParams.append("extra_label", `env=${activeClient.env}`);
    target.searchParams.append("extra_label", `tier=${activeClient.tier}`);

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
    recordStat("/api/v1/write", upstream.status, activeClient.id);
    res.writeHead(upstream.status, {
      "Content-Type": upstream.headers.get("content-type") || "text/plain; charset=utf-8",
    });
    res.end(upstreamText);
  }

  async function forwardLokiPush(req, res, apiKey, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    const contentEncoding = String(req.headers["content-encoding"] || "").toLowerCase().trim();
    const target = `${cfg.lokiUrl}/loki/api/v1/push`;

    let bodyToSend;
    const headers = {};

    if (contentType.includes("application/json")) {
      let jsonBuffer = rawBody;
      if (contentEncoding === "gzip") {
        try {
          jsonBuffer = zlib.gunzipSync(rawBody, { maxOutputLength: cfg.maxBodyBytes });
        } catch (err) {
          const code = err.code === "ERR_BUFFER_TOO_LARGE" ? 413 : 400;
          recordStat("/loki/api/v1/push", code, client.id);
          sendJson(res, code, { error: code === 413 ? "Decompressed payload too large" : "Invalid gzip payload" });
          return;
        }
      } else if (contentEncoding && contentEncoding !== "identity") {
        recordStat("/loki/api/v1/push", 415, client.id);
        sendJson(res, 415, { error: `Unsupported Content-Encoding for JSON Loki push: ${contentEncoding}` });
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(jsonBuffer.toString("utf8"));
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

      const activeClient = recheckClientActive(res, "/loki/api/v1/push", apiKey, client.id);
      if (!activeClient) return;

      for (const stream of parsed.streams) {
        if (!stream.stream || typeof stream.stream !== "object") {
          stream.stream = {};
        }
        stream.stream.client_id = activeClient.id;
        stream.stream.client_name = activeClient.name;
        stream.stream.env = activeClient.env;
        stream.stream.tier = activeClient.tier;
      }
      bodyToSend = Buffer.from(JSON.stringify(parsed), "utf8");
      headers["Content-Type"] = "application/json";
    } else if (contentType.includes("application/x-protobuf")) {
      if (contentEncoding && contentEncoding !== "snappy" && contentEncoding !== "identity") {
        recordStat("/loki/api/v1/push", 415, client.id);
        sendJson(res, 415, { error: `Unsupported Content-Encoding for protobuf Loki push: ${contentEncoding}` });
        return;
      }

      const activeClient = recheckClientActive(res, "/loki/api/v1/push", apiKey, client.id);
      if (!activeClient) return;

      bodyToSend = rewriteLokiProtobuf(rawBody, activeClient, cfg.maxBodyBytes);
      headers["Content-Type"] = "application/x-protobuf";
      if (contentEncoding === "snappy") {
        headers["Content-Encoding"] = "snappy";
      }
    } else {
      recordStat("/loki/api/v1/push", 415, client.id);
      sendJson(res, 415, { error: "Unsupported Content-Type; expected application/json or application/x-protobuf" });
      return;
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

  async function handleHeartbeat(req, res, apiKey, client) {
    const rawBody = await readRawBody(req, cfg.maxBodyBytes);
    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8") || "{}");
    } catch {
      recordStat("/api/v1/heartbeat", 400, client.id);
      sendJson(res, 400, { error: "Invalid JSON body" });
      return;
    }

    const activeClient = recheckClientActive(res, "/api/v1/heartbeat", apiKey, client.id);
    if (!activeClient) return;

    const promLines = buildHeartbeatMetrics(activeClient, payload);
    const vmResp = await fetch(`${cfg.victoriaMetricsUrl}/api/v1/import/prometheus`, {
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: promLines,
    });

    if (!vmResp.ok) {
      const errBody = await vmResp.text();
      recordStat("/api/v1/heartbeat", 502, activeClient.id);
      sendJson(res, 502, { error: "Failed to store heartbeat metrics", detail: errBody });
      return;
    }

    if (typeof payload.message === "string" && payload.message.trim()) {
      const stillActive = recheckClientActive(res, "/api/v1/heartbeat", apiKey, activeClient.id);
      if (!stillActive) return;

      const level = String(payload.level || (payload.status === "error" ? "error" : "info")).toLowerCase();
      const lokiPayload = {
        streams: [
          {
            stream: {
              client_id: stillActive.id,
              client_name: stillActive.name,
              env: stillActive.env,
              tier: stillActive.tier,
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
        console.error(`[gateway] Non-fatal Loki forward error for ${stillActive.id}: ${err.message}`);
      });
    }

    recordStat("/api/v1/heartbeat", 202, activeClient.id);
    sendJson(res, 202, {
      accepted: true,
      client_id: activeClient.id,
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
        await forwardMetricsWrite(req, res, apiKey, client);
        return;
      }
      if (pathname === "/loki/api/v1/push") {
        await forwardLokiPush(req, res, apiKey, client);
        return;
      }
      if (pathname === "/api/v1/heartbeat") {
        await handleHeartbeat(req, res, apiKey, client);
        return;
      }

      recordStat(pathname, 404, client.id);
      sendJson(res, 404, { error: "Route not found" });
    } catch (err) {
      const code = err.statusCode || 500;
      recordStat(pathname, code);
      console.error(`[gateway] Error on ${req.method} ${pathname}: ${err.message}`);
      if (!res.headersSent) {
        sendJson(res, code, { error: err.statusCode ? err.message : "Internal gateway error" });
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
