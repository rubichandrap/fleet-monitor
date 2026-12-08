#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLIENTS_FILE = path.join(ROOT, "config", "clients.json");
const ALLOY_TEMPLATE = path.join(ROOT, "client-agent", "alloy", "config.alloy.tmpl");
const OUTPUT_DIR = path.join(ROOT, "generated-clients");

function loadRegistry() {
  if (!fs.existsSync(CLIENTS_FILE)) {
    return { clients: [] };
  }
  return JSON.parse(fs.readFileSync(CLIENTS_FILE, "utf8"));
}

function saveRegistry(data) {
  const dir = path.dirname(CLIENTS_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpFile = path.join(
    dir,
    `.clients.json.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  );
  // 0o644 so the non-root gateway user inside the :ro Docker bind mount can read clients.json
  const fd = fs.openSync(tmpFile, "w", 0o644);
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, CLIENTS_FILE);
}

function generateApiKey() {
  return `mon_live_${crypto.randomBytes(24).toString("hex")}`;
}

function parseFlags(args) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = "true";
      }
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function renderClientBundle(client, opts = {}) {
  const ingestUrl = (opts.ingestUrl || "http://localhost:8080").replace(/\/+$/, "");
  const appUrl = opts.appUrl || "https://127.0.0.1:443/health";
  const appName = opts.appName || "client-app";
  const appLogPath = opts.appLogPath || "/var/log/app/*.log";
  const sentryDsn = opts.sentryDsn || "https://REPLACE_WITH_GLITCHTIP_DSN@errors.monitor.example.com/1";

  const outDir = path.join(OUTPUT_DIR, client.id);
  fs.mkdirSync(outDir, { recursive: true });

  const tmpl = fs.readFileSync(ALLOY_TEMPLATE, "utf8");
  const alloyConfig = tmpl
    .replaceAll("{{CLIENT_ID}}", client.id)
    .replaceAll("{{CLIENT_NAME}}", client.name)
    .replaceAll("{{CLIENT_ENV}}", client.env)
    .replaceAll("{{INGEST_URL}}", ingestUrl)
    .replaceAll("{{API_KEY}}", client.apiKey)
    .replaceAll("{{APP_HEALTH_URL}}", appUrl)
    .replaceAll("{{APP_NAME}}", appName)
    .replaceAll("{{APP_LOG_PATH}}", appLogPath);

  fs.writeFileSync(path.join(outDir, "config.alloy"), alloyConfig, "utf8");

  const envSnippet = `# Generated monitoring credentials for ${client.name} (${client.id})
MONITOR_INGEST_URL=${ingestUrl}
MONITOR_API_KEY=${client.apiKey}
MONITOR_CLIENT_ID=${client.id}
MONITOR_ENV=${client.env}

# Create a project for "${client.name}" in GlitchTip and paste its DSN here:
SENTRY_DSN=${sentryDsn}
`;
  fs.writeFileSync(path.join(outDir, ".env.monitoring"), envSnippet, "utf8");
  return outDir;
}

function maskKey(key) {
  if (!key || key.length < 16) return "****";
  return `${key.slice(0, 12)}...${key.slice(-4)}`;
}

function usage() {
  console.log(`Fleet Monitor Client CLI

Usage:
  node scripts/client-cli.mjs add <client_id> [--name "Acme Corp"] [--env production] [--tier standard] [--ingest-url https://ingest.monitor.example.com] [--app-url https://localhost/health] [--app-log-path /var/log/app/*.log]
  node scripts/client-cli.mjs list
  node scripts/client-cli.mjs rotate <client_id> [--ingest-url ...]
  node scripts/client-cli.mjs revoke <client_id>
  node scripts/client-cli.mjs enable <client_id>
  node scripts/client-cli.mjs render <client_id> [--ingest-url ...]
`);
}

const [, , cmd, ...rest] = process.argv;
const { flags, positionals } = parseFlags(rest);
const registry = loadRegistry();

switch (cmd) {
  case "add": {
    const id = positionals[0];
    if (!id || !/^[a-z0-9][a-z0-9_-]{1,62}$/.test(id)) {
      console.error("Error: client_id must be lowercase alphanumeric with hyphens/underscores (e.g., acme-corp).");
      process.exit(1);
    }
    if (registry.clients.some((c) => c.id === id)) {
      console.error(`Error: client "${id}" already exists. Use "rotate" or "render" instead.`);
      process.exit(1);
    }
    const client = {
      id,
      name: flags.name || id,
      env: flags.env || "production",
      tier: flags.tier || "standard",
      apiKey: generateApiKey(),
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    registry.clients.push(client);
    saveRegistry(registry);
    const outDir = renderClientBundle(client, {
      ingestUrl: flags["ingest-url"],
      appUrl: flags["app-url"],
      appName: flags["app-name"],
      appLogPath: flags["app-log-path"],
      sentryDsn: flags["sentry-dsn"],
    });
    console.log(`Added client "${client.id}" (${client.name})`);
    console.log(`API Key: ${client.apiKey}`);
    console.log(`Bundle generated in: ${outDir}`);
    console.log("Note: ingest-gateway hot-reloads config/clients.json automatically within 2 seconds.");
    break;
  }

  case "list": {
    if (registry.clients.length === 0) {
      console.log("No clients registered.");
      break;
    }
    console.log("CLIENT_ID            STATUS    ENV          TIER        API_KEY");
    console.log("-----------------------------------------------------------------------");
    for (const c of registry.clients) {
      const status = c.enabled !== false ? "ACTIVE" : "REVOKED";
      console.log(
        `${c.id.padEnd(20)} ${status.padEnd(9)} ${(c.env || "prod").padEnd(12)} ${(c.tier || "std").padEnd(11)} ${maskKey(c.apiKey)}`
      );
    }
    break;
  }

  case "revoke":
  case "enable": {
    const id = positionals[0];
    const client = registry.clients.find((c) => c.id === id);
    if (!client) {
      console.error(`Error: client "${id}" not found.`);
      process.exit(1);
    }
    client.enabled = cmd === "enable";
    client.updatedAt = new Date().toISOString();
    saveRegistry(registry);
    console.log(`Client "${id}" is now ${client.enabled ? "ACTIVE" : "REVOKED"} (hot-reloaded automatically).`);
    break;
  }

  case "rotate": {
    const id = positionals[0];
    const client = registry.clients.find((c) => c.id === id);
    if (!client) {
      console.error(`Error: client "${id}" not found.`);
      process.exit(1);
    }
    client.apiKey = generateApiKey();
    client.enabled = true;
    client.rotatedAt = new Date().toISOString();
    saveRegistry(registry);
    const outDir = renderClientBundle(client, {
      ingestUrl: flags["ingest-url"],
      appUrl: flags["app-url"],
      appName: flags["app-name"],
      appLogPath: flags["app-log-path"],
      sentryDsn: flags["sentry-dsn"],
    });
    console.log(`Rotated API key for "${id}": ${client.apiKey}`);
    console.log(`Updated bundle in: ${outDir}`);
    break;
  }

  case "render": {
    const id = positionals[0];
    const client = registry.clients.find((c) => c.id === id);
    if (!client) {
      console.error(`Error: client "${id}" not found.`);
      process.exit(1);
    }
    const outDir = renderClientBundle(client, {
      ingestUrl: flags["ingest-url"],
      appUrl: flags["app-url"],
      appName: flags["app-name"],
      appLogPath: flags["app-log-path"],
      sentryDsn: flags["sentry-dsn"],
    });
    console.log(`Rendered bundle for "${id}" in: ${outDir}`);
    break;
  }

  default:
    usage();
    process.exit(cmd ? 1 : 0);
}
