export type ClientEnv = "production" | "staging" | "development";
export type ClientTier = "standard" | "enterprise";
export type TargetOs = "linux" | "windows";
export type DbExporterType = "none" | "postgres" | "mysql" | "mssql" | "redis";

export interface ClientRecord {
  id: string;
  name: string;
  env: string;
  tier: string;
  apiKey: string;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
  rotatedAt?: string;
}

export interface ClientLiveMetrics {
  httpUp: boolean | null;
  dbUp: boolean | null;
  latencyMs: number | null;
  memoryPct: number | null;
  diskPct: number | null;
  sslDaysLeft: number | null;
  reporting: boolean;
}

export interface ClientSummary {
  id: string;
  name: string;
  env: string;
  tier: string;
  enabled: boolean;
  maskedKey: string;
  createdAt: string | null;
  rotatedAt: string | null;
  updatedAt: string | null;
  metrics: ClientLiveMetrics;
}

export interface FleetLinks {
  grafanaUrl: string;
  glitchtipUrl: string;
  defaultIngestUrl: string;
}

export interface FleetDashboardData {
  clients: ClientSummary[];
  links: FleetLinks;
  gatewayHealthy: boolean;
  vmReachable: boolean;
  fetchedAt: string;
}

export interface BundleOptions {
  ingestUrl?: string;
  appUrl?: string;
  appName?: string;
  appLogPath?: string;
  sentryDsn?: string;
  targetOs?: TargetOs;
  dbType?: DbExporterType;
  dbConnection?: string;
}

export interface RenderedBundle {
  clientId: string;
  clientName: string;
  alloyConfig: string;
  envMonitoring: string;
  installLinuxCmd: string;
  installWindowsCmd: string;
  dockerLocalCmd: string;
}

export interface CreateClientInput extends BundleOptions {
  id: string;
  name: string;
  env: ClientEnv;
  tier: ClientTier;
}

export interface CreateClientResult {
  client: ClientSummary;
  apiKey: string;
  bundle: RenderedBundle;
}

export interface RotateKeyResult {
  client: ClientSummary;
  apiKey: string;
  bundle: RenderedBundle;
}

export interface TestPingResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  detail: string;
}
