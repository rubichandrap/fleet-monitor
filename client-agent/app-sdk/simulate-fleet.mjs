#!/usr/bin/env node
/**
 * Local Fleet Simulator
 * Pushes realistic heartbeats, server/DB/SSL metrics, and sample logs
 * for every active client in config/clients.json so you can immediately
 * verify the Grafana Fleet Overview dashboard locally.
 *
 * Usage:
 *   node client-agent/app-sdk/simulate-fleet.mjs --once
 *   node client-agent/app-sdk/simulate-fleet.mjs --ingest-url http://localhost:8080
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const CLIENTS_FILE = path.join(ROOT, "config", "clients.json");

const args = process.argv.slice(2);
const once = args.includes("--once");
const urlIdx = args.indexOf("--ingest-url");
const ingestUrl = (urlIdx !== -1 && args[urlIdx + 1] ? args[urlIdx + 1] : "http://localhost:8080").replace(/\/+$/, "");

function rand(min, max) {
  return Number((min + Math.random() * (max - min)).toFixed(1));
}

async function tick() {
  const { clients } = JSON.parse(fs.readFileSync(CLIENTS_FILE, "utf8"));
  const active = clients.filter((c) => c.enabled !== false);

  if (active.length === 0) {
    console.log("No active clients in config/clients.json. Add one with scripts/client-cli.mjs");
    return;
  }

  for (let i = 0; i < active.length; i += 1) {
    const client = active[i];
    const simulateWarning = i % 3 === 2;
    const payload = {
      app: "core-erp",
      version: "2.4.1",
      status: simulateWarning ? "degraded" : "ok",
      http_ok: true,
      db_ok: true,
      response_ms: rand(18, 95),
      cpu_percent: rand(15, 65),
      memory_percent: rand(35, 78),
      disk_percent: simulateWarning ? rand(86, 91) : rand(30, 65),
      ssl_days_left: simulateWarning ? 10 : 62,
      active_connections: Math.floor(rand(4, 28)),
      message: simulateWarning
        ? "WARN: Disk utilization above 85% and SSL certificate expires in 10 days"
        : "INFO: Scheduled health check completed cleanly",
      level: simulateWarning ? "warn" : "info",
    };

    try {
      const resp = await fetch(`${ingestUrl}/api/v1/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${client.apiKey}`,
        },
        body: JSON.stringify(payload),
      });
      console.log(`[${new Date().toISOString()}] ${client.id} -> HTTP ${resp.status}`);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] ${client.id} -> ERROR: ${err.message}`);
    }
  }
}

await tick();
if (!once) {
  console.log(`Simulating fleet heartbeats every 15s to ${ingestUrl} (Ctrl+C to stop)...`);
  setInterval(tick, 15_000);
}
