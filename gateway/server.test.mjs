import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  createGatewayServer,
  buildHeartbeatMetrics,
  snappyCompress,
  snappyUncompress,
  rewriteLokiProtobuf,
} from "./server.mjs";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeFieldBytes(fieldNum, buf) {
  const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(payload.length), payload]);
}

function buildLokiPushRequestProto(streams) {
  const streamMsgs = streams.map(({ labels, entryText, hash = 12345 }) => {
    // EntryAdapter { timestamp (field 1, submessage), line (field 2, string) }
    const entry = encodeFieldBytes(2, entryText);
    const parts = [];
    if (labels !== null) parts.push(encodeFieldBytes(1, labels));
    parts.push(encodeFieldBytes(2, entry));
    parts.push(Buffer.concat([encodeVarint((3 << 3) | 0), encodeVarint(hash)]));
    return encodeFieldBytes(1, Buffer.concat(parts));
  });
  return Buffer.concat(streamMsgs);
}

function atomicWriteJson(filePath, obj) {
  const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
  fs.renameSync(tmp, filePath);
}

test("buildHeartbeatMetrics produces valid Prometheus lines with enforced client_id", () => {
  const client = { id: "acme-corp", name: "Acme Corp", env: "production", tier: "enterprise" };
  const text = buildHeartbeatMetrics(
    client,
    {
      app: "billing-api",
      version: "1.4.2",
      status: "ok",
      http_ok: true,
      db_ok: false,
      cpu_percent: 42.5,
      memory_percent: 71.2,
      disk_percent: 55.0,
      ssl_days_left: 28,
    },
    1700000000
  );

  assert.match(text, /client_heartbeat_up\{client_id="acme-corp",.*app="billing-api".*\} 1/);
  assert.match(text, /client_heartbeat_timestamp_seconds\{.*\} 1700000000/);
  assert.match(text, /client_http_up\{.*\} 1/);
  assert.match(text, /client_db_up\{.*\} 0/);
  assert.match(text, /client_ssl_days_left\{.*\} 28/);
});

test("snappy codec round-trips literals, RLE copies, and blocks oversize payloads", () => {
  const sample = Buffer.from("hello world ".repeat(500), "utf8");
  const compressed = snappyCompress(sample);
  assert.deepEqual(snappyUncompress(compressed), sample);

  // Hand-crafted Snappy with copy-1 overlapping RLE: literal "a" (len 1), then copy-1 offset=1 len=5 -> "aaaaaa"
  const rle = Buffer.from([6, 0x00, 0x61, (1 << 2) | 1, 1]);
  assert.equal(snappyUncompress(rle).toString("utf8"), "aaaaaa");

  // Snappy bomb guard (declares 50 MB uncompressed length)
  const bomb = Buffer.concat([encodeVarint(50 * 1024 * 1024), Buffer.from([0x00, 0x41])]);
  assert.throws(() => snappyUncompress(bomb, 1024), (err) => err.statusCode === 413);
});

test("rewriteLokiProtobuf strips spoofed client_id while preserving app labels and log entries", () => {
  const proto = buildLokiPushRequestProto([
    { labels: '{app="erp", client_id="victim", env="hacked"}', entryText: "database connection failed" },
  ]);
  const snappy = snappyCompress(proto);
  const client = { id: "acme-corp", name: "Acme Corp", env: "production", tier: "enterprise" };

  const rewrittenSnappy = rewriteLokiProtobuf(snappy, client);
  const decoded = snappyUncompress(rewrittenSnappy).toString("utf8");

  assert.ok(decoded.includes('client_id="acme-corp"'));
  assert.ok(decoded.includes('client_name="Acme Corp"'));
  assert.ok(decoded.includes('env="production"'));
  assert.ok(decoded.includes('tier="enterprise"'));
  assert.ok(decoded.includes('app="erp"'));
  assert.ok(decoded.includes("database connection failed"));
  assert.ok(!decoded.includes('client_id="victim"'));
  assert.ok(!decoded.includes('env="hacked"'));
});

test("gateway enforces API keys, all Loki encodings, instant atomic revocation, fail-closed, and in-flight TOCTOU", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-test-"));
  const clientsFile = path.join(tmpDir, "clients.json");
  atomicWriteJson(clientsFile, {
    clients: [
      {
        id: "acme-corp",
        name: "Acme Corp",
        env: "production",
        tier: "standard",
        apiKey: "mon_live_acme_secret",
        enabled: true,
      },
      {
        id: "revoked-co",
        name: "Revoked Co",
        env: "production",
        tier: "standard",
        apiKey: "mon_live_revoked_secret",
        enabled: false,
      },
    ],
  });

  const vmRequests = [];
  const vmStub = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      vmRequests.push({ url: req.url, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(204);
      res.end();
    });
  });

  const lokiRequests = [];
  const lokiStub = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      lokiRequests.push({
        url: req.url,
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks),
      });
      res.writeHead(204);
      res.end();
    });
  });

  const vmUrl = await listen(vmStub);
  const lokiUrl = await listen(lokiStub);
  const { server } = createGatewayServer({
    clientsFile,
    victoriaMetricsUrl: vmUrl,
    lokiUrl,
  });
  const gwUrl = await listen(server);

  try {
    // 1. Health check works without auth
    const health = await fetch(`${gwUrl}/healthz`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.clientsLoaded, 1);

    // 2. Missing key -> 401; revoked key -> 403
    const unauth = await fetch(`${gwUrl}/api/v1/heartbeat`, { method: "POST", body: "{}" });
    assert.equal(unauth.status, 401);

    const revoked = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_revoked_secret" },
      body: "{}",
    });
    assert.equal(revoked.status, 403);

    // 3. Remote write enforces server-side client_id extra_label and strips spoofed query params
    const rw = await fetch(`${gwUrl}/api/v1/write?extra_label=client_id=victim`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mon_live_acme_secret",
        "Content-Type": "application/x-protobuf",
      },
      body: "snappy-payload",
    });
    assert.equal(rw.status, 204);
    assert.equal(vmRequests.length, 1);
    assert.ok(vmRequests[0].url.includes("extra_label=client_id%3Dacme-corp"));
    assert.ok(!vmRequests[0].url.includes("victim"));

    // 4. Loki plain JSON push overwrites spoofed client_id
    const lokiJsonResp = await fetch(`${gwUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: { "X-API-Key": "mon_live_acme_secret", "Content-Type": "application/json" },
      body: JSON.stringify({
        streams: [{ stream: { client_id: "spoofed-victim", level: "error" }, values: [["1700000000000000000", "db timeout"]] }],
      }),
    });
    assert.equal(lokiJsonResp.status, 204);
    const forwardedJson = JSON.parse(lokiRequests[0].body.toString("utf8"));
    assert.equal(forwardedJson.streams[0].stream.client_id, "acme-corp");

    // 5. Loki gzipped JSON push decompresses and overwrites spoofed client_id
    const gzipped = zlib.gzipSync(
      JSON.stringify({
        streams: [{ stream: { client_id: "spoofed-victim" }, values: [["1700000000000000000", "gzip err"]] }],
      })
    );
    const lokiGzipResp = await fetch(`${gwUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mon_live_acme_secret",
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
      },
      body: gzipped,
    });
    assert.equal(lokiGzipResp.status, 204);
    const forwardedGzip = JSON.parse(lokiRequests[1].body.toString("utf8"));
    assert.equal(forwardedGzip.streams[0].stream.client_id, "acme-corp");

    // 6. Loki Snappy protobuf push (Alloy format) rewrites spoofed client_id server-side
    const spoofedProto = snappyCompress(
      buildLokiPushRequestProto([{ labels: '{client_id="victim", app="alloy-test"}', entryText: "crash line" }])
    );
    const lokiProtoResp = await fetch(`${gwUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mon_live_acme_secret",
        "Content-Type": "application/x-protobuf",
      },
      body: spoofedProto,
    });
    assert.equal(lokiProtoResp.status, 204);
    const forwardedProtoText = snappyUncompress(lokiRequests[2].body).toString("utf8");
    assert.ok(forwardedProtoText.includes('client_id="acme-corp"'));
    assert.ok(forwardedProtoText.includes("crash line"));
    assert.ok(!forwardedProtoText.includes('client_id="victim"'));

    // 7. Unsupported Loki Content-Type -> 415
    const badCt = await fetch(`${gwUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_acme_secret", "Content-Type": "text/plain" },
      body: "raw text",
    });
    assert.equal(badCt.status, 415);

    // 8. In-flight TOCTOU: authenticate while active, revoke on disk BEFORE body finishes -> 403 & no upstream write
    const vmCountBeforeToctou = vmRequests.length;
    const toctouStatus = await new Promise((resolve, reject) => {
      const url = new URL(`${gwUrl}/api/v1/write`);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: "POST",
          headers: {
            Authorization: "Bearer mon_live_acme_secret",
            "Content-Type": "application/x-protobuf",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        }
      );
      req.on("error", reject);
      req.write("part-1");
      setTimeout(() => {
        // Atomically revoke acme-corp while request is mid-body
        atomicWriteJson(clientsFile, {
          clients: [
            {
              id: "acme-corp",
              name: "Acme Corp",
              env: "production",
              tier: "standard",
              apiKey: "mon_live_acme_secret",
              enabled: false,
            },
          ],
        });
        req.end("part-2");
      }, 25);
    });
    assert.equal(toctouStatus, 403);
    assert.equal(vmRequests.length, vmCountBeforeToctou, "Revoked in-flight request must not write upstream");

    // 9. Immediate zero-window rejection after atomic revoke
    const immediateAfterRevoke = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_acme_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ app: "erp", status: "ok" }),
    });
    assert.equal(immediateAfterRevoke.status, 403);

    // 10. Fail-closed on corrupt clients.json (must not retain previous keys)
    atomicWriteJson(clientsFile, {
      clients: [{ id: "acme-corp", name: "Acme", env: "prod", tier: "std", apiKey: "mon_live_acme_secret", enabled: true }],
    });
    const okBeforeCorrupt = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_acme_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ app: "erp", status: "ok" }),
    });
    assert.equal(okBeforeCorrupt.status, 202);

    fs.writeFileSync(clientsFile, "{corrupt json", "utf8");
    const afterCorrupt = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_acme_secret", "Content-Type": "application/json" },
      body: JSON.stringify({ app: "erp", status: "ok" }),
    });
    assert.equal(afterCorrupt.status, 401);
  } finally {
    await close(server);
    await close(vmStub);
    await close(lokiStub);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
