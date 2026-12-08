import type { ClientLiveMetrics, TestPingResult } from "./types";

function getVmUrl(): string {
  return (process.env.VICTORIAMETRICS_URL || "http://victoriametrics:8428").replace(/\/+$/, "");
}

function getGatewayUrl(): string {
  return (process.env.GATEWAY_INTERNAL_URL || "http://ingest-gateway:8081").replace(/\/+$/, "");
}

interface VmInstantResult {
  status: string;
  data?: {
    result?: Array<{
      metric: Record<string, string>;
      value: [number, string];
    }>;
  };
}

async function queryVmMap(promql: string): Promise<Map<string, number> | null> {
  try {
    const url = new URL(`${getVmUrl()}/api/v1/query`);
    url.searchParams.set("query", promql);
    const resp = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) return null;
    const json = (await resp.json()) as VmInstantResult;
    const map = new Map<string, number>();
    for (const item of json.data?.result ?? []) {
      const cid = item.metric.client_id;
      const val = Number(item.value?.[1]);
      if (cid && Number.isFinite(val)) {
        map.set(cid, val);
      }
    }
    return map;
  } catch {
    return null;
  }
}

export async function fetchAllClientMetrics(): Promise<{
  vmReachable: boolean;
  byClient: Map<string, ClientLiveMetrics>;
}> {
  const [httpMap, dbMap, latMap, memMap, diskMap, sslMap, activeMap] = await Promise.all([
    queryVmMap('min by (client_id) (probe_success{client_id!=""} or client_http_up{client_id!=""})'),
    queryVmMap(
      'min by (client_id) (pg_up{client_id!=""} or mysql_up{client_id!=""} or mssql_up{client_id!=""} or client_db_up{client_id!=""})'
    ),
    queryVmMap(
      'round(max by (client_id) ((probe_duration_seconds{client_id!=""} * 1000) or client_http_response_ms{client_id!=""}), 0.1)'
    ),
    queryVmMap(
      'round(max by (client_id) ((100 * (1 - node_memory_MemAvailable_bytes{client_id!=""} / node_memory_MemTotal_bytes{client_id!=""})) or client_host_memory_percent{client_id!=""}))'
    ),
    queryVmMap(
      'round(max by (client_id) ((100 * (1 - node_filesystem_avail_bytes{client_id!="",fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_size_bytes{client_id!="",fstype!~"tmpfs|overlay|squashfs"})) or client_host_disk_percent{client_id!=""}))'
    ),
    queryVmMap(
      'round(min by (client_id) (((probe_ssl_earliest_cert_expiry{client_id!=""} - time()) / 86400) or client_ssl_days_left{client_id!=""}))'
    ),
    queryVmMap('max by (client_id) (client_heartbeat_up{client_id!=""} or up{client_id!=""})'),
  ]);

  const vmReachable = activeMap !== null || httpMap !== null;
  const allIds = new Set<string>();
  for (const m of [httpMap, dbMap, latMap, memMap, diskMap, sslMap, activeMap]) {
    if (!m) continue;
    for (const id of m.keys()) allIds.add(id);
  }

  const byClient = new Map<string, ClientLiveMetrics>();
  for (const id of allIds) {
    const httpVal = httpMap?.get(id);
    const dbVal = dbMap?.get(id);
    byClient.set(id, {
      httpUp: httpVal === undefined ? null : httpVal >= 1,
      dbUp: dbVal === undefined ? null : dbVal >= 1,
      latencyMs: latMap?.get(id) ?? null,
      memoryPct: memMap?.get(id) ?? null,
      diskPct: diskMap?.get(id) ?? null,
      sslDaysLeft: sslMap?.get(id) ?? null,
      reporting: activeMap?.has(id) || httpMap?.has(id) || false,
    });
  }

  return { vmReachable, byClient };
}

export async function checkGatewayHealthy(): Promise<boolean> {
  try {
    const resp = await fetch(`${getGatewayUrl()}/healthz`, { signal: AbortSignal.timeout(2000) });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function sendTestPing(apiKey: string, clientName: string): Promise<TestPingResult> {
  const started = Date.now();
  try {
    const resp = await fetch(`${getGatewayUrl()}/api/v1/heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        app: "admin-ui-test-ping",
        version: "1.0.0",
        status: "ok",
        http_ok: true,
        message: `Admin console test ping for ${clientName}`,
        level: "info",
      }),
      signal: AbortSignal.timeout(5000),
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      latencyMs: Date.now() - started,
      detail: text.slice(0, 200),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export function emptyMetrics(): ClientLiveMetrics {
  return {
    httpUp: null,
    dbUp: null,
    latencyMs: null,
    memoryPct: null,
    diskPct: null,
    sslDaysLeft: null,
    reporting: false,
  };
}
