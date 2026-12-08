import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Bug,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  KeyRound,
  LogOut,
  Plus,
  Power,
  RefreshCw,
  Search,
  Server,
  ShieldOff,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  createClientFn,
  deleteClientFn,
  getFleetDataFn,
  getSessionFn,
  loginFn,
  logoutFn,
  renderBundleFn,
  rotateClientKeyFn,
  testClientPingFn,
  toggleClientFn,
} from "../lib/server-fns";
import type {
  BundleOptions,
  ClientSummary,
  CreateClientInput,
  RenderedBundle,
} from "../lib/types";
import { LoginScreen } from "../components/LoginScreen";
import { OnboardClientModal } from "../components/OnboardClientModal";
import { BundleDrawer } from "../components/BundleDrawer";

export const Route = createFileRoute("/")({
  loader: async () => {
    const session = await getSessionFn();
    return { initialSession: session };
  },
  component: ControlPlanePage,
});

type StatusFilter = "all" | "up" | "down" | "nodata" | "revoked";

function ControlPlanePage() {
  const { initialSession } = Route.useLoaderData();
  const [session, setSession] = useState(initialSession);

  if (!session.authenticated) {
    return (
      <LoginScreen
        onLogin={async (username, password) => {
          const res = await loginFn({ data: { username, password } });
          if (!res.ok) return res.error;
          setSession({ authenticated: true, username: res.username });
          return null;
        }}
      />
    );
  }

  return (
    <FleetConsole
      username={session.username || "admin"}
      onLogout={async () => {
        await logoutFn();
        setSession({ authenticated: false, username: null });
      }}
    />
  );
}

function FleetConsole({
  username,
  onLogout,
}: {
  username: string;
  onLogout: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showOnboard, setShowOnboard] = useState(false);
  const [activeBundle, setActiveBundle] = useState<{
    bundle: RenderedBundle;
    freshKey?: string | null;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const fleetQuery = useQuery({
    queryKey: ["fleet-data"],
    queryFn: () => getFleetDataFn(),
    refetchInterval: autoRefresh ? 15_000 : false,
  });

  const data = fleetQuery.data;
  const clients = data?.clients ?? [];

  const counts = useMemo(() => {
    let up = 0;
    let down = 0;
    let activeKeys = 0;
    let revokedKeys = 0;
    for (const c of clients) {
      if (c.enabled) activeKeys += 1;
      else revokedKeys += 1;
      if (c.metrics.httpUp === true) up += 1;
      else if (c.metrics.httpUp === false) down += 1;
    }
    return { total: clients.length, up, down, activeKeys, revokedKeys };
  }, [clients]);

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((c) => {
      if (q && !c.id.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q) && !c.env.toLowerCase().includes(q)) {
        return false;
      }
      if (filter === "up") return c.metrics.httpUp === true;
      if (filter === "down") return c.metrics.httpUp === false;
      if (filter === "nodata") return c.metrics.httpUp === null;
      if (filter === "revoked") return !c.enabled;
      return true;
    });
  }, [clients, search, filter]);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["fleet-data"] });
  }

  async function handleCreateClient(input: CreateClientInput) {
    setBannerError(null);
    const res = await createClientFn({ data: input });
    setShowOnboard(false);
    setActiveBundle({ bundle: res.bundle, freshKey: res.apiKey });
    await refresh();
  }

  async function handleOpenBundle(client: ClientSummary) {
    setBannerError(null);
    setBusyId(client.id);
    try {
      const bundle = await renderBundleFn({ data: { id: client.id } });
      setActiveBundle({ bundle, freshKey: null });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to render bundle.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRotate(client: ClientSummary) {
    if (!window.confirm(`Rotate API key for "${client.name}" (${client.id})? The old key will be rejected immediately.`)) {
      return;
    }
    setBannerError(null);
    setBusyId(client.id);
    try {
      const res = await rotateClientKeyFn({ data: { id: client.id } });
      setActiveBundle({ bundle: res.bundle, freshKey: res.apiKey });
      await refresh();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to rotate key.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(client: ClientSummary) {
    setBannerError(null);
    setBusyId(client.id);
    try {
      await toggleClientFn({ data: { id: client.id, enabled: !client.enabled } });
      await refresh();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to update client status.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(client: ClientSummary) {
    setBannerError(null);
    setBusyId(client.id);
    try {
      await deleteClientFn({ data: { id: client.id } });
      setConfirmDeleteId(null);
      await refresh();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to delete client.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="min-h-screen bg-[#090c12] text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1c2333] bg-[#0c1019]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-semibold tracking-tight text-slate-100">
                  Fleet Monitor
                </h1>
                <span className="rounded border border-[#242e42] bg-[#131926] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-slate-400">
                  Control Plane
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-3 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      data?.gatewayHealthy ? "bg-emerald-400" : "bg-rose-400"
                    }`}
                  />
                  Gateway {data?.gatewayHealthy ? "Healthy" : "Unreachable"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      data?.vmReachable ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  VictoriaMetrics {data?.vmReachable ? "Live" : "Offline"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data?.links.grafanaUrl && (
              <a
                href={data.links.grafanaUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#242e42] bg-[#111622] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
                Grafana
              </a>
            )}
            {data?.links.glitchtipUrl && (
              <a
                href={data.links.glitchtipUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#242e42] bg-[#111622] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white"
              >
                <Bug className="h-3.5 w-3.5 text-rose-400" />
                GlitchTip
              </a>
            )}

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                autoRefresh
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-[#242e42] bg-[#111622] text-slate-400"
              }`}
              title="Toggle 15s auto-refresh"
            >
              Auto 15s: {autoRefresh ? "ON" : "OFF"}
            </button>

            <button
              type="button"
              onClick={refresh}
              disabled={fleetQuery.isFetching}
              className="rounded-lg border border-[#242e42] bg-[#111622] p-1.5 text-slate-300 hover:bg-slate-800"
              title="Refresh now"
            >
              <RefreshCw className={`h-4 w-4 ${fleetQuery.isFetching ? "animate-spin" : ""}`} />
            </button>

            <button
              type="button"
              onClick={() => setShowOnboard(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Plus className="h-4 w-4" />
              Onboard Client
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1 rounded-lg border border-[#242e42] px-2.5 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              title={`Signed in as ${username}`}
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        {bannerError && (
          <div className="flex items-center justify-between rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {bannerError}
            </span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-rose-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <KpiCard
            label="Total Registered Clients"
            value={String(counts.total)}
            note={`${counts.activeKeys} active · ${counts.revokedKeys} revoked`}
            tone="neutral"
          />
          <KpiCard
            label="Apps Live & Up"
            value={String(counts.up)}
            note="HTTP 2xx / heartbeat ok"
            tone="good"
          />
          <KpiCard
            label="Apps Down / Alerting"
            value={String(counts.down)}
            note={counts.down > 0 ? "Requires immediate check" : "All reporting probes healthy"}
            tone={counts.down > 0 ? "bad" : "good"}
          />
          <KpiCard
            label="Active API Keys"
            value={String(counts.activeKeys)}
            note="Instant atomic reload enabled"
            tone="info"
          />
        </section>

        {/* Filter Bar */}
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              placeholder="Filter by client name, ID, or env..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-[#242e42] bg-[#111622] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", `All (${clients.length})`],
                ["up", `Up (${counts.up})`],
                ["down", `Down (${counts.down})`],
                ["nodata", "No Data"],
                ["revoked", `Revoked (${counts.revokedKeys})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  filter === key
                    ? "bg-slate-100 text-slate-900"
                    : "border border-[#1c2333] bg-[#111622] text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        {/* Client Fleet Table */}
        <section className="overflow-hidden rounded-xl border border-[#1c2333] bg-[#111622]">
          {fleetQuery.isLoading ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Loading fleet registry and live VictoriaMetrics telemetry...
            </div>
          ) : filteredClients.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
              <Server className="h-8 w-8 text-slate-600" />
              <div>
                <p className="text-sm font-medium text-slate-200">No clients match this filter</p>
                <p className="mt-1 text-xs text-slate-500">
                  Onboard a client to generate its API key, Alloy config, and SDK credentials.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOnboard(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Plus className="h-4 w-4" />
                Onboard Client
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#1c2333] bg-[#0d111b] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="px-4 py-3">Client</th>
                    <th className="px-4 py-3">Live Health</th>
                    <th className="px-4 py-3">Latency</th>
                    <th className="px-4 py-3">RAM / Disk</th>
                    <th className="px-4 py-3">SSL</th>
                    <th className="px-4 py-3">API Key</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2030]">
                  {filteredClients.map((client) => {
                    const m = client.metrics;
                    const busy = busyId === client.id;
                    const grafanaDeepDive = data
                      ? `${data.links.grafanaUrl}/d/client-detail/client-deep-dive?var-client_id=${encodeURIComponent(client.id)}`
                      : "#";

                    return (
                      <tr
                        key={client.id}
                        className="transition hover:bg-[#151c2c]/70"
                      >
                        <td className="px-4 py-3.5">
                          <div className="font-medium text-slate-100">{client.name}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] text-slate-400">
                              {client.id}
                            </span>
                            <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {client.env}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                client.tier === "enterprise"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : "bg-slate-800/60 text-slate-400"
                              }`}
                            >
                              {client.tier}
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {m.httpUp === true ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                UP
                              </span>
                            ) : m.httpUp === false ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                                <XCircle className="h-3 w-3" />
                                DOWN
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-400">
                                NO DATA
                              </span>
                            )}
                            {m.dbUp !== null && (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  m.dbUp
                                    ? "bg-emerald-500/10 text-emerald-400"
                                    : "bg-rose-500/15 text-rose-300"
                                }`}
                              >
                                DB {m.dbUp ? "OK" : "DOWN"}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 font-mono tabular-nums text-slate-300">
                          {m.latencyMs !== null ? `${m.latencyMs} ms` : "—"}
                        </td>

                        <td className="px-4 py-3.5 font-mono tabular-nums text-slate-300">
                          {m.memoryPct !== null || m.diskPct !== null ? (
                            <span>
                              {m.memoryPct !== null ? `${m.memoryPct}%` : "—"}
                              <span className="text-slate-600"> / </span>
                              <span
                                className={
                                  (m.diskPct ?? 0) >= 85
                                    ? "text-rose-400"
                                    : (m.diskPct ?? 0) >= 75
                                      ? "text-amber-300"
                                      : "text-slate-300"
                                }
                              >
                                {m.diskPct !== null ? `${m.diskPct}%` : "—"}
                              </span>
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>

                        <td className="px-4 py-3.5 font-mono tabular-nums">
                          {m.sslDaysLeft !== null ? (
                            <span
                              className={
                                m.sslDaysLeft < 14
                                  ? "font-semibold text-amber-300"
                                  : "text-emerald-300"
                              }
                            >
                              {m.sslDaysLeft}d
                            </span>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                client.enabled
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {client.enabled ? "ACTIVE" : "REVOKED"}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {client.maskedKey}
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleOpenBundle(client)}
                              className="inline-flex items-center gap-1 rounded border border-[#242e42] bg-[#0c1019] px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                              title="View / download Alloy config & .env bundle"
                            >
                              <FileCode2 className="h-3.5 w-3.5" />
                              Bundle
                            </button>

                            <a
                              href={grafanaDeepDive}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded border border-[#242e42] bg-[#0c1019] p-1.5 text-slate-400 hover:text-amber-300"
                              title="Open Grafana Client Deep-Dive"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>

                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleRotate(client)}
                              className="rounded border border-[#242e42] bg-[#0c1019] p-1.5 text-slate-400 hover:text-sky-300"
                              title="Rotate API key"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggle(client)}
                              className={`rounded border border-[#242e42] bg-[#0c1019] p-1.5 ${
                                client.enabled
                                  ? "text-slate-400 hover:text-amber-300"
                                  : "text-emerald-400 hover:text-emerald-300"
                              }`}
                              title={client.enabled ? "Revoke API key immediately" : "Re-enable API key"}
                            >
                              {client.enabled ? (
                                <ShieldOff className="h-3.5 w-3.5" />
                              ) : (
                                <Power className="h-3.5 w-3.5" />
                              )}
                            </button>

                            {confirmDeleteId === client.id ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDelete(client)}
                                className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                              >
                                Confirm
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDeleteId(client.id)}
                                className="rounded border border-[#242e42] bg-[#0c1019] p-1.5 text-slate-400 hover:text-rose-400"
                                title="Delete client"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {data?.fetchedAt && (
          <footer className="flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Registry mutations use atomic renameSync (0o644) — ingest-gateway stays strictly read-only.
            </span>
            <span className="font-mono">
              Updated {new Date(data.fetchedAt).toLocaleTimeString()}
            </span>
          </footer>
        )}
      </main>

      {showOnboard && (
        <OnboardClientModal
          defaultIngestUrl={data?.links.defaultIngestUrl || "http://localhost:8088"}
          onClose={() => setShowOnboard(false)}
          onCreate={handleCreateClient}
        />
      )}

      {activeBundle && (
        <BundleDrawer
          bundle={activeBundle.bundle}
          freshApiKey={activeBundle.freshKey}
          defaultIngestUrl={data?.links.defaultIngestUrl || "http://localhost:8088"}
          onClose={() => setActiveBundle(null)}
          onRegenerate={async (clientId, opts: BundleOptions) =>
            renderBundleFn({ data: { id: clientId, options: opts } })
          }
          onTestPing={async (clientId) => testClientPingFn({ data: { id: clientId } })}
        />
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note: string;
  tone: "neutral" | "good" | "bad" | "info";
}) {
  const valueClass =
    tone === "good"
      ? "text-emerald-400"
      : tone === "bad"
        ? "text-rose-400"
        : tone === "info"
          ? "text-sky-400"
          : "text-slate-100";

  return (
    <div className="rounded-xl border border-[#1c2333] bg-[#111622] px-4 py-3.5">
      <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${valueClass}`}>
        {value}
      </p>
      <p className="mt-1 text-[11px] text-slate-500">{note}</p>
    </div>
  );
}
