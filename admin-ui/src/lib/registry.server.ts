import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type {
  BundleOptions,
  ClientRecord,
  CreateClientInput,
  DbExporterType,
  RenderedBundle,
} from "./types";

const CLIENT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;

export function getClientsFilePath(): string {
  if (process.env.CLIENTS_FILE) return process.env.CLIENTS_FILE;
  const containerPath = "/config/clients.json";
  if (fs.existsSync("/config")) return containerPath;
  return path.resolve(process.cwd(), "..", "config", "clients.json");
}

export function getAlloyTemplatePath(): string {
  if (process.env.ALLOY_TEMPLATE_FILE) return process.env.ALLOY_TEMPLATE_FILE;
  const containerPath = "/templates/config.alloy.tmpl";
  if (fs.existsSync(containerPath)) return containerPath;
  return path.resolve(process.cwd(), "..", "client-agent", "alloy", "config.alloy.tmpl");
}

export function getDefaultIngestUrl(): string {
  return (process.env.PUBLIC_INGEST_URL || "http://localhost:8088").replace(/\/+$/, "");
}

export function maskApiKey(key: string): string {
  if (!key || key.length < 16) return "****";
  return `${key.slice(0, 12)}...${key.slice(-4)}`;
}

export function generateApiKey(): string {
  return `mon_live_${crypto.randomBytes(24).toString("hex")}`;
}

export function readRegistry(filePath = getClientsFilePath()): { clients: ClientRecord[] } {
  if (!fs.existsSync(filePath)) {
    return { clients: [] };
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { clients?: ClientRecord[] };
  return { clients: Array.isArray(parsed.clients) ? parsed.clients : [] };
}

/**
 * Atomic POSIX replacement (tmp + fsync + renameSync) with mode 0o644 so the
 * read-only non-root ingest-gateway container observes changes instantaneously
 * and never reads a half-written JSON file.
 */
export function saveRegistryAtomic(
  data: { clients: ClientRecord[] },
  filePath = getClientsFilePath()
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpFile = path.join(
    dir,
    `.clients.json.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  );
  const fd = fs.openSync(tmpFile, "w", 0o644);
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, filePath);
}

export function createClientRecord(
  input: CreateClientInput,
  filePath = getClientsFilePath()
): ClientRecord {
  const id = input.id.trim().toLowerCase();
  if (!CLIENT_ID_RE.test(id)) {
    throw new Error(
      "Client ID must be 2–63 lowercase letters, digits, hyphens, or underscores (e.g. acme-corp)."
    );
  }
  const name = (input.name || id).trim();
  const registry = readRegistry(filePath);
  if (registry.clients.some((c) => c.id === id)) {
    throw new Error(`Client "${id}" already exists.`);
  }

  const record: ClientRecord = {
    id,
    name,
    env: input.env || "production",
    tier: input.tier || "standard",
    apiKey: generateApiKey(),
    enabled: true,
    createdAt: new Date().toISOString(),
  };

  registry.clients.push(record);
  saveRegistryAtomic(registry, filePath);
  return record;
}

export function rotateClientRecord(id: string, filePath = getClientsFilePath()): ClientRecord {
  const registry = readRegistry(filePath);
  const client = registry.clients.find((c) => c.id === id);
  if (!client) {
    throw new Error(`Client "${id}" not found.`);
  }
  client.apiKey = generateApiKey();
  client.enabled = true;
  client.rotatedAt = new Date().toISOString();
  saveRegistryAtomic(registry, filePath);
  return client;
}

export function toggleClientRecord(
  id: string,
  enabled: boolean,
  filePath = getClientsFilePath()
): ClientRecord {
  const registry = readRegistry(filePath);
  const client = registry.clients.find((c) => c.id === id);
  if (!client) {
    throw new Error(`Client "${id}" not found.`);
  }
  client.enabled = enabled;
  client.updatedAt = new Date().toISOString();
  saveRegistryAtomic(registry, filePath);
  return client;
}

export function deleteClientRecord(id: string, filePath = getClientsFilePath()): void {
  const registry = readRegistry(filePath);
  const next = registry.clients.filter((c) => c.id !== id);
  if (next.length === registry.clients.length) {
    throw new Error(`Client "${id}" not found.`);
  }
  saveRegistryAtomic({ clients: next }, filePath);
}

function buildDbExporterBlock(dbType: DbExporterType, connection?: string): string {
  switch (dbType) {
    case "postgres": {
      const dsn =
        connection?.trim() ||
        "postgresql://monitor_readonly:CHANGE_ME@127.0.0.1:5432/postgres?sslmode=disable";
      return `// 5. Database Exporter — PostgreSQL
prometheus.exporter.postgres "db" {
  data_source_names = [${JSON.stringify(dsn)}]
}
prometheus.scrape "postgres" {
  targets         = prometheus.exporter.postgres.db.targets
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}`;
    }
    case "mysql": {
      const dsn = connection?.trim() || "monitor_readonly:CHANGE_ME@(127.0.0.1:3306)/";
      return `// 5. Database Exporter — MySQL / MariaDB
prometheus.exporter.mysql "db" {
  data_source_name = ${JSON.stringify(dsn)}
}
prometheus.scrape "mysql" {
  targets         = prometheus.exporter.mysql.db.targets
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}`;
    }
    case "mssql": {
      const dsn =
        connection?.trim() ||
        "sqlserver://monitor_readonly:CHANGE_ME@127.0.0.1:1433?encrypt=disable";
      return `// 5. Database Exporter — Microsoft SQL Server (MSSQL)
prometheus.exporter.mssql "db" {
  connection_string = ${JSON.stringify(dsn)}
}
prometheus.scrape "mssql" {
  targets         = prometheus.exporter.mssql.db.targets
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}`;
    }
    case "redis": {
      const addr = connection?.trim() || "127.0.0.1:6379";
      return `// 5. Cache Exporter — Redis
prometheus.exporter.redis "cache" {
  redis_addr = ${JSON.stringify(addr)}
}
prometheus.scrape "redis" {
  targets         = prometheus.exporter.redis.cache.targets
  scrape_interval = "30s"
  forward_to      = [prometheus.remote_write.central.receiver]
}`;
    }
    default:
      return "";
  }
}

export function renderClientBundle(
  client: ClientRecord,
  opts: BundleOptions = {},
  templatePath = getAlloyTemplatePath()
): RenderedBundle {
  const ingestUrl = (opts.ingestUrl || getDefaultIngestUrl()).replace(/\/+$/, "");
  const targetOs = opts.targetOs || "linux";
  const dbType = opts.dbType || "none";
  const appUrl = opts.appUrl?.trim() || "https://127.0.0.1:443/health";
  const appName = opts.appName?.trim() || `${client.id}-app`;
  const appLogPath =
    opts.appLogPath?.trim() ||
    (targetOs === "windows" ? `C:\\\\logs\\\\${client.id}\\\\*.log` : `/var/log/${client.id}/*.log`);
  const sentryDsn =
    opts.sentryDsn?.trim() || "https://REPLACE_WITH_GLITCHTIP_DSN@errors.monitor.example.com/1";

  let alloyConfig = fs
    .readFileSync(templatePath, "utf8")
    .replaceAll("{{CLIENT_ID}}", client.id)
    .replaceAll("{{CLIENT_NAME}}", client.name)
    .replaceAll("{{CLIENT_ENV}}", client.env)
    .replaceAll("{{INGEST_URL}}", ingestUrl)
    .replaceAll("{{API_KEY}}", client.apiKey)
    .replaceAll("{{APP_HEALTH_URL}}", appUrl)
    .replaceAll("{{APP_NAME}}", appName)
    .replaceAll("{{APP_LOG_PATH}}", appLogPath);

  if (targetOs === "windows") {
    alloyConfig = alloyConfig
      .replace(
        /prometheus\.exporter\.unix "host" \{[\s\S]*?\}/,
        'prometheus.exporter.windows "host" {}'
      )
      .replace("prometheus.exporter.unix.host.targets", "prometheus.exporter.windows.host.targets");
  }

  const dbBlock = buildDbExporterBlock(dbType, opts.dbConnection);
  if (dbBlock) {
    alloyConfig = alloyConfig.replace(
      /\/\/ 5\. Optional Database Exporter[\s\S]*?(?=\/\/ 6\. Application Log Tailing)/,
      `${dbBlock}\n\n`
    );
  }

  const envMonitoring = `# Generated monitoring credentials for ${client.name} (${client.id})
MONITOR_INGEST_URL=${ingestUrl}
MONITOR_API_KEY=${client.apiKey}
MONITOR_CLIENT_ID=${client.id}
MONITOR_ENV=${client.env}

# GlitchTip (Sentry-compatible) DSN for application exception reporting:
SENTRY_DSN=${sentryDsn}
`;

  const installLinuxCmd = `sudo ./client-agent/alloy/install-linux.sh ./${client.id}-config.alloy`;
  const installWindowsCmd = `.\\client-agent\\alloy\\install-windows.ps1 -ConfigPath .\\${client.id}-config.alloy`;
  const dockerLocalCmd = `docker run -d --name alloy-${client.id} --restart unless-stopped --network host \\
  -v "$PWD/${client.id}-config.alloy:/etc/alloy/config.alloy:ro" \\
  -v "/var/log/${client.id}:/var/log/${client.id}:ro" \\
  grafana/alloy:v1.5.1 run /etc/alloy/config.alloy`;

  return {
    clientId: client.id,
    clientName: client.name,
    alloyConfig,
    envMonitoring,
    installLinuxCmd,
    installWindowsCmd,
    dockerLocalCmd,
  };
}
