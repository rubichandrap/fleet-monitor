import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createClientRecord,
  rotateClientRecord,
  toggleClientRecord,
  deleteClientRecord,
  renderClientBundle,
  readRegistry,
} from "../src/lib/registry.server.ts";

const ALLOY_TMPL = path.resolve(import.meta.dirname, "..", "..", "client-agent", "alloy", "config.alloy.tmpl");

test("atomic registry CRUD writes mode 0o644 and supports rotate/toggle/delete", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-ui-test-"));
  const file = path.join(dir, "clients.json");

  try {
    const created = createClientRecord(
      { id: "acme-api", name: "Acme API", env: "production", tier: "enterprise" },
      file
    );
    assert.ok(created.apiKey.startsWith("mon_live_"));
    const mode = fs.statSync(file).mode & 0o777;
    assert.equal(mode, 0o644, "clients.json must be 0o644 so read-only gateway container can read it");

    const rotated = rotateClientRecord("acme-api", file);
    assert.notEqual(rotated.apiKey, created.apiKey);

    const revoked = toggleClientRecord("acme-api", false, file);
    assert.equal(revoked.enabled, false);

    deleteClientRecord("acme-api", file);
    assert.equal(readRegistry(file).clients.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("renderClientBundle adapts Windows host exporter and enables MSSQL exporter block", () => {
  const bundle = renderClientBundle(
    {
      id: "win-erp",
      name: "Windows ERP",
      env: "production",
      tier: "enterprise",
      apiKey: "mon_live_test_key_1234567890",
      enabled: true,
    },
    {
      targetOs: "windows",
      dbType: "mssql",
      ingestUrl: "https://ingest.monitor.example.com",
      appUrl: "https://127.0.0.1:443/health",
    },
    ALLOY_TMPL
  );

  assert.ok(bundle.alloyConfig.includes('prometheus.exporter.windows "host" {}'));
  assert.ok(!bundle.alloyConfig.includes('prometheus.exporter.unix "host"'));
  assert.ok(bundle.alloyConfig.includes('prometheus.exporter.mssql "db"'));
  assert.ok(bundle.alloyConfig.includes('bearer_token = "mon_live_test_key_1234567890"'));
  assert.ok(bundle.envMonitoring.includes("MONITOR_API_KEY=mon_live_test_key_1234567890"));
});
