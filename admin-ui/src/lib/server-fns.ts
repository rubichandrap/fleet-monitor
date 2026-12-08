import { createServerFn } from "@tanstack/react-start";
import {
  clearSessionCookie,
  getSession,
  requireSession,
  setSessionCookie,
  verifyCredentials,
} from "./auth.server";
import {
  createClientRecord,
  deleteClientRecord,
  getDefaultIngestUrl,
  maskApiKey,
  readRegistry,
  renderClientBundle,
  rotateClientRecord,
  toggleClientRecord,
} from "./registry.server";
import {
  checkGatewayHealthy,
  emptyMetrics,
  fetchAllClientMetrics,
  sendTestPing,
} from "./telemetry.server";
import type {
  BundleOptions,
  ClientRecord,
  ClientSummary,
  CreateClientInput,
  CreateClientResult,
  FleetDashboardData,
  RenderedBundle,
  RotateKeyResult,
  TestPingResult,
} from "./types";

function toSummary(
  record: ClientRecord,
  metrics = emptyMetrics()
): ClientSummary {
  return {
    id: record.id,
    name: record.name,
    env: record.env || "production",
    tier: record.tier || "standard",
    enabled: record.enabled !== false,
    maskedKey: maskApiKey(record.apiKey),
    createdAt: record.createdAt ?? null,
    rotatedAt: record.rotatedAt ?? null,
    updatedAt: record.updatedAt ?? null,
    metrics,
  };
}

export const getSessionFn = createServerFn({ method: "GET" }).handler(async () => {
  return getSession();
});

export const loginFn = createServerFn({ method: "POST" })
  .validator((data: { username: string; password: string }) => data)
  .handler(async ({ data }) => {
    if (!verifyCredentials(data.username || "", data.password || "")) {
      return { ok: false as const, error: "Invalid username or password." };
    }
    setSessionCookie(data.username.trim());
    return { ok: true as const, username: data.username.trim() };
  });

export const logoutFn = createServerFn({ method: "POST" }).handler(async () => {
  clearSessionCookie();
  return { ok: true };
});

export const getFleetDataFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<FleetDashboardData> => {
    requireSession();

    const [{ clients }, { vmReachable, byClient }, gatewayHealthy] = await Promise.all([
      Promise.resolve(readRegistry()),
      fetchAllClientMetrics(),
      checkGatewayHealthy(),
    ]);

    const summaries = clients.map((c) => toSummary(c, byClient.get(c.id) ?? emptyMetrics()));

    return {
      clients: summaries,
      links: {
        grafanaUrl: (process.env.GRAFANA_PUBLIC_URL || "http://localhost:3000").replace(/\/+$/, ""),
        glitchtipUrl: (process.env.GLITCHTIP_PUBLIC_URL || "http://localhost:8000").replace(/\/+$/, ""),
        defaultIngestUrl: getDefaultIngestUrl(),
      },
      gatewayHealthy,
      vmReachable,
      fetchedAt: new Date().toISOString(),
    };
  }
);

export const createClientFn = createServerFn({ method: "POST" })
  .validator((data: CreateClientInput) => data)
  .handler(async ({ data }): Promise<CreateClientResult> => {
    requireSession();
    const record = createClientRecord(data);
    const bundle = renderClientBundle(record, data);
    return {
      client: toSummary(record),
      apiKey: record.apiKey,
      bundle,
    };
  });

export const rotateClientKeyFn = createServerFn({ method: "POST" })
  .validator((data: { id: string; options?: BundleOptions }) => data)
  .handler(async ({ data }): Promise<RotateKeyResult> => {
    requireSession();
    const record = rotateClientRecord(data.id);
    const bundle = renderClientBundle(record, data.options);
    return {
      client: toSummary(record),
      apiKey: record.apiKey,
      bundle,
    };
  });

export const toggleClientFn = createServerFn({ method: "POST" })
  .validator((data: { id: string; enabled: boolean }) => data)
  .handler(async ({ data }): Promise<ClientSummary> => {
    requireSession();
    const record = toggleClientRecord(data.id, data.enabled);
    return toSummary(record);
  });

export const deleteClientFn = createServerFn({ method: "POST" })
  .validator((data: { id: string }) => data)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    requireSession();
    deleteClientRecord(data.id);
    return { ok: true };
  });

export const renderBundleFn = createServerFn({ method: "POST" })
  .validator((data: { id: string; options?: BundleOptions }) => data)
  .handler(async ({ data }): Promise<RenderedBundle> => {
    requireSession();
    const { clients } = readRegistry();
    const client = clients.find((c) => c.id === data.id);
    if (!client) {
      throw new Error(`Client "${data.id}" not found.`);
    }
    return renderClientBundle(client, data.options);
  });

export const testClientPingFn = createServerFn({ method: "POST" })
  .validator((data: { id: string }) => data)
  .handler(async ({ data }): Promise<TestPingResult> => {
    requireSession();
    const { clients } = readRegistry();
    const client = clients.find((c) => c.id === data.id);
    if (!client) {
      throw new Error(`Client "${data.id}" not found.`);
    }
    return sendTestPing(client.apiKey, client.name);
  });
