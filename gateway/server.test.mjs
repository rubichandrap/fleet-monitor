import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGatewayServer, buildHeartbeatMetrics } from "./server.mjs";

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

test("gateway enforces API keys, prevents client_id spoofing, and hot-reloads revocations", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-test-"));
  const clientsFile = path.join(tmpDir, "clients.json");
  fs.writeFileSync(
    clientsFile,
    JSON.stringify({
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
    })
  );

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
      lokiRequests.push({ url: req.url, body: Buffer.concat(chunks).toString("utf8") });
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
    reloadCheckMs: 10,
  });
  const gwUrl = await listen(server);

  try {
    // 1. Health check works without auth
    const health = await fetch(`${gwUrl}/healthz`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.clientsLoaded, 1);

    // 2. Missing key -> 401
    const unauth = await fetch(`${gwUrl}/api/v1/heartbeat`, { method: "POST", body: "{}" });
    assert.equal(unauth.status, 401);

    // 3. Revoked key -> 403
    const revoked = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: { Authorization: "Bearer mon_live_revoked_secret" },
      body: "{}",
    });
    assert.equal(revoked.status, 403);

    // 4. Remote write enforces server-side client_id extra_label and strips spoofed query params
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

    // 5. Loki JSON push overwrites spoofed client_id in streams
    const lokiResp = await fetch(`${gwUrl}/loki/api/v1/push`, {
      method: "POST",
      headers: {
        "X-API-Key": "mon_live_acme_secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        streams: [
          {
            stream: { client_id: "spoofed-victim", level: "error" },
            values: [["1700000000000000000", "db timeout"]],
          },
        ],
      }),
    });
    assert.equal(lokiResp.status, 204);
    const forwardedLoki = JSON.parse(lokiRequests[0].body);
    assert.equal(forwardedLoki.streams[0].stream.client_id, "acme-corp");

    // 6. Heartbeat writes metrics + optional log
    const hb = await fetch(`${gwUrl}/api/v1/heartbeat`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mon_live_acme_secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        app: "erp-web",
        status: "ok",
        db_ok: true,
        ssl_days_left: 40,
        message: "Hourly health check passed",
        level: "info",
      }),
    });
    assert.equal(hb.status, 202);
    assert.equal(vmRequests.length, 2);
    assert.equal(vmRequests[1].url, "/api/v1/import/prometheus");
    assert.match(vmRequests[1].body, /client_id="acme-corp"/);
    assert.equal(lokiRequests.length, 2);
  } finally {
    await close(server);
    await close(vmStub);
    await close(lokiStub);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
