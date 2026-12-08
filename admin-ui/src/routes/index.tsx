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
import { ConfirmDialog } from "../components/ConfirmDialog";

export const Route = createFileRoute("/")({
  loader: async () => {
    const session = await getSessionFn();
    return { initialSession: session };
  },
  component: ControlPlanePage,
});

type StatusFilter = "all" | "up" | "down" | "nodata" | "revoked";

type PendingConfirm =
  | { kind: "rotate"; client: ClientSummary }
  | { kind: "revoke"; client: ClientSummary }
  | { kind: "delete"; client: ClientSummary };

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

function HealthBadge({ httpUp, dbUp }: { httpUp: boolean | null; dbUp: boolean | null }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {httpUp === true ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          UP
        </span>
      ) : httpUp === false ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300">
          <XCircle className="h-3 w-3" aria-hidden="true" />
          DOWN
        </span>
      ) : (
        <span className="inline-flex items-center rounded-full border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-400">
          NO DATA
        </span>
      )}
      {dbUp !== null && (
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            dbUp ? "bg-emerald-500/10 text-emerald-400" : "bg-rose-500/15 text-rose-300"
          }`}
        >
          DB {dbUp ? "OK" : "DOWN"}
        </span>
      )}
    </div>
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
    initialOptions?: BundleOptions;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [banner, setBanner] = useState<{ tone: "error" | "success"; text: string } | null>(null);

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
    let nodata = 0;
    let activeKeys = 0;
    let revokedKeys = 0;
    for (const c of clients) {
      if (c.enabled) activeKeys += 1;
      else revokedKeys += 1;
      if (c.metrics.httpUp === true) up += 1;
      else if (c.metrics.httpUp === false) down += 1;
      else nodata += 1;
    }
    return { total: clients.length, up, down, nodata, activeKeys, revokedKeys };
  }, [clients]);

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((c) => {
      if (
        q &&
        !c.id.toLowerCase().includes(q) &&
        !c.name.toLowerCase().includes(q) &&
        !c.env.toLowerCase().includes(q) &&
        !c.tier.toLowerCase().includes(q)
      ) {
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
    setBanner(null);
    const res = await createClientFn({ data: input });
    setShowOnboard(false);
    setActiveBundle({ bundle: res.bundle, freshKey: res.apiKey, initialOptions: input });
    setBanner({ tone: "success", text: `Onboarded "${res.client.name}" (${res.client.id}).` });
    await refresh();
  }

  async function handleOpenBundle(client: ClientSummary) {
    setBanner(null);
    setBusyId(client.id);
    try {
      const bundle = await renderBundleFn({ data: { id: client.id } });
      setActiveBundle({ bundle, freshKey: null });
    } catch (err) {
      setBanner({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to render bundle.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleEnable(client: ClientSummary) {
    setBanner(null);
    setBusyId(client.id);
    try {
      await toggleClientFn({ data: { id: client.id, enabled: true } });
      setBanner({ tone: "success", text: `Re-enabled API key for "${client.id}".` });
      await refresh();
    } catch (err) {
      setBanner({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to enable client.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function executeConfirmedAction() {
    if (!pendingConfirm) return;
    const { kind, client } = pendingConfirm;
    setBanner(null);
    setBusyId(client.id);
    try {
      if (kind === "rotate") {
        const res = await rotateClientKeyFn({ data: { id: client.id } });
        setPendingConfirm(null);
        setActiveBundle({ bundle: res.bundle, freshKey: res.apiKey });
        setBanner({ tone: "success", text: `Rotated API key for "${client.id}".` });
      } else if (kind === "revoke") {
        await toggleClientFn({ data: { id: client.id, enabled: false } });
        setPendingConfirm(null);
        setBanner({ tone: "success", text: `Revoked API key for "${client.id}".` });
      } else if (kind === "delete") {
        await deleteClientFn({ data: { id: client.id } });
        setPendingConfirm(null);
        setBanner({ tone: "success", text: `Deleted client "${client.id}".` });
      }
      await refresh();
    } catch (err) {
      setPendingConfirm(null);
      setBanner({
        tone: "error",
        text: err instanceof Error ? err.message : "Action failed.",
      });
    } finally {
      setBusyId(null);
    }
  }

  const statSegments: Array<{
    key: StatusFilter;
    label: string;
    value: number;
    valueCls: string;
  }> = [
    { key: "all", label: "Clients", value: counts.total, valueCls: "text-slate-50" },
    {
      key: "up",
      label: "Live Up",
      value: counts.up,
      valueCls: counts.up > 0 ? "text-emerald-400" : "text-slate-400",
    },
    {
      key: "down",
      label: "Down",
      value: counts.down,
      valueCls: counts.down > 0 ? "text-rose-400" : "text-slate-400",
    },
    { key: "nodata", label: "No Data", value: counts.nodata, valueCls: "text-slate-300" },
    {
      key: "revoked",
      label: "Revoked",
      value: counts.revokedKeys,
      valueCls: counts.revokedKeys > 0 ? "text-amber-300" : "text-slate-400",
    },
  ];

  return (
    <div className="min-h-screen bg-[#0a0d14] text-slate-100">
      {/* Compact Header */}
      <header className="sticky top-0 z-30 border-b border-[#1b2232] bg-[#0c1019]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold tracking-tight text-slate-50">
                  Fleet Monitor
                </h1>
                <span className="hidden text-xs text-slate-500 sm:inline">/ Control Plane</span>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      data?.gatewayHealthy ? "bg-emerald-400" : "bg-rose-400"
                    }`}
                  />
                  Gateway
                </span>
                <span className="inline-flex items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      data?.vmReachable ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  Metrics
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {data?.links.grafanaUrl && (
              <a
                href={data.links.grafanaUrl}
                target="_blank"
                rel="noreferrer"
                className="hidden items-center gap-1.5 rounded-lg border border-[#242f45] bg-[#101520] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white md:inline-flex"
              >
                <ExternalLink className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                Grafana
              </a>
            )}
            {data?.links.glitchtipUrl && (
              <a
                href={data.links.glitchtipUrl}
                target="_blank"
                rel="noreferrer"
                className="hidden items-center gap-1.5 rounded-lg border border-[#242f45] bg-[#101520] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white md:inline-flex"
              >
                <Bug className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                GlitchTip
              </a>
            )}

            <button
              type="button"
              onClick={() => setShowOnboard(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Onboard</span>
              <span className="hidden sm:inline">Client</span>
            </button>

            <button
              type="button"
              aria-label={`Sign out (${username})`}
              title={`Sign out (${username})`}
              onClick={onLogout}
              className="rounded-lg border border-[#242f45] bg-[#101520] p-1.5 text-slate-400 hover:text-slate-100"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6">
        {banner && (
          <div
            role={banner.tone === "error" ? "alert" : "status"}
            className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs ${
              banner.tone === "error"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              {banner.tone === "error" ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              )}
              {banner.text}
            </span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-current opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Unified Interactive Fleet Summary Bar (replaces duplicated KPI cards + filter pills) */}
        <section
          aria-label="Fleet status filters"
          className="grid grid-cols-2 divide-y divide-[#1b2232] overflow-hidden rounded-xl border border-[#1b2232] bg-[#101520] sm:grid-cols-5 sm:divide-x sm:divide-y-0"
        >
          {statSegments.map((seg) => {
            const selected = filter === seg.key;
            return (
              <button
                key={seg.key}
                type="button"
                aria-pressed={selected}
                onClick={() => setFilter(seg.key)}
                className={`flex items-baseline justify-between px-4 py-3 text-left transition sm:block ${
                  selected ? "bg-[#172033]" : "hover:bg-[#141b2a]"
                }`}
              >
                <span
                  className={`text-[11px] font-medium uppercase tracking-wider ${
                    selected ? "text-emerald-300" : "text-slate-400"
                  }`}
                >
                  {seg.label}
                </span>
                <span
                  className={`block font-mono text-xl font-semibold tabular-nums sm:mt-1 ${seg.valueCls}`}
                >
                  {seg.value}
                </span>
              </button>
            );
          })}
        </section>

        {/* Search & Refresh Toolbar */}
        <section className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filter clients"
              placeholder="Filter by client name, ID, env, or tier..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-[#242f45] bg-[#101520] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            {data?.links.grafanaUrl && (
              <a
                href={data.links.grafanaUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[#242f45] bg-[#101520] px-2.5 py-1.5 text-xs text-slate-300 md:hidden"
              >
                <ExternalLink className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                Grafana
              </a>
            )}
            <button
              type="button"
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                autoRefresh
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-[#242f45] bg-[#101520] text-slate-400"
              }`}
            >
              Auto 15s: {autoRefresh ? "ON" : "OFF"}
            </button>
            <button
              type="button"
              aria-label="Refresh fleet data"
              onClick={refresh}
              disabled={fleetQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#242f45] bg-[#101520] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${fleetQuery.isFetching ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </section>

        {/* Client Fleet Directory */}
        <section className="overflow-hidden rounded-xl border border-[#1b2232] bg-[#101520]">
          {fleetQuery.isLoading ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Loading client registry and live telemetry...
            </div>
          ) : fleetQuery.isError ? (
            <div className="flex flex-col items-center gap-3 p-10 text-center">
              <AlertTriangle className="h-7 w-7 text-rose-400" />
              <p className="text-sm text-rose-200">Unable to load fleet registry.</p>
              <button
                type="button"
                onClick={refresh}
                className="rounded-lg border border-[#2a354b] px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                Retry
              </button>
            </div>
          ) : filteredClients.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
              <Server className="h-8 w-8 text-slate-600" />
              <div>
                <p className="text-sm font-medium text-slate-200">
                  {clients.length === 0 ? "No clients onboarded yet" : "No clients match this filter"}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {clients.length === 0
                    ? "Add your first client to generate its API key and Alloy bundle."
                    : "Clear your search or switch the status filter above."}
                </p>
              </div>
              {clients.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setShowOnboard(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  <Plus className="h-4 w-4" />
                  Onboard Client
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setFilter("all");
                  }}
                  className="rounded-lg border border-[#2a354b] px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Desktop Dense Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1b2232] bg-[#0c1019] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <th className="px-4 py-3">Client</th>
                      <th className="px-4 py-3">Health</th>
                      <th className="px-4 py-3 text-right">Latency</th>
                      <th className="px-4 py-3 text-right">RAM / Disk</th>
                      <th className="px-4 py-3 text-right">SSL</th>
                      <th className="px-4 py-3">API Key</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#181f2e]">
                    {filteredClients.map((client) => {
                      const m = client.metrics;
                      const busy = busyId === client.id;
                      const grafanaDeepDive = data
                        ? `${data.links.grafanaUrl}/d/client-detail/client-deep-dive?var-client_id=${encodeURIComponent(client.id)}`
                        : "#";

                      return (
                        <tr key={client.id} className="transition hover:bg-[#151c2c]/60">
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-100">{client.name}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px] text-slate-400">
                                {client.id}
                              </span>
                              <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {client.env}
                              </span>
                              {client.tier === "enterprise" && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  enterprise
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <HealthBadge httpUp={m.httpUp} dbUp={m.dbUp} />
                          </td>

                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                            {m.latencyMs !== null ? `${m.latencyMs} ms` : "—"}
                          </td>

                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                            {m.memoryPct !== null || m.diskPct !== null ? (
                              <span>
                                {m.memoryPct !== null ? `${m.memoryPct}%` : "—"}
                                <span className="text-slate-600"> / </span>
                                <span
                                  className={
                                    (m.diskPct ?? 0) >= 85
                                      ? "font-semibold text-rose-400"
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

                          <td className="px-4 py-3 text-right font-mono tabular-nums">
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

                          <td className="px-4 py-3">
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

                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleOpenBundle(client)}
                                className="inline-flex items-center gap-1 rounded border border-[#2a354b] bg-[#0c1019] px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:border-emerald-400/60 hover:text-emerald-300"
                              >
                                <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Bundle
                              </button>

                              <a
                                href={grafanaDeepDive}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`Open ${client.name} in Grafana`}
                                title="Open in Grafana"
                                className="rounded border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-400 hover:text-amber-300"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>

                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Rotate API key for ${client.name}`}
                                title="Rotate API key"
                                onClick={() => setPendingConfirm({ kind: "rotate", client })}
                                className="rounded border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-400 hover:text-sky-300"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                              </button>

                              {client.enabled ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Revoke API key for ${client.name}`}
                                  title="Revoke API key"
                                  onClick={() => setPendingConfirm({ kind: "revoke", client })}
                                  className="rounded border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-400 hover:text-amber-300"
                                >
                                  <ShieldOff className="h-3.5 w-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Enable API key for ${client.name}`}
                                  title="Re-enable API key"
                                  onClick={() => handleEnable(client)}
                                  className="rounded border border-emerald-500/30 bg-emerald-500/10 p-1.5 text-emerald-300 hover:bg-emerald-500/20"
                                >
                                  <Power className="h-3.5 w-3.5" />
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Delete ${client.name}`}
                                title="Delete client"
                                onClick={() => setPendingConfirm({ kind: "delete", client })}
                                className="rounded border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-400 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Stacked Reflow (zero horizontal clipping) */}
              <div className="divide-y divide-[#181f2e] md:hidden">
                {filteredClients.map((client) => {
                  const m = client.metrics;
                  const busy = busyId === client.id;
                  const grafanaDeepDive = data
                    ? `${data.links.grafanaUrl}/d/client-detail/client-deep-dive?var-client_id=${encodeURIComponent(client.id)}`
                    : "#";

                  return (
                    <div key={client.id} className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-100">
                            {client.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[11px] text-slate-400">{client.id}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {client.env}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                client.enabled
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {client.enabled ? "ACTIVE" : "REVOKED"}
                            </span>
                          </div>
                        </div>
                        <HealthBadge httpUp={m.httpUp} dbUp={m.dbUp} />
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#0b0f18] px-3 py-2 font-mono text-[11px] tabular-nums">
                        <div>
                          <span className="block font-sans text-[10px] text-slate-500">Latency</span>
                          <span className="text-slate-200">
                            {m.latencyMs !== null ? `${m.latencyMs}ms` : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="block font-sans text-[10px] text-slate-500">RAM / Disk</span>
                          <span className="text-slate-200">
                            {m.memoryPct !== null ? `${m.memoryPct}%` : "—"} /{" "}
                            {m.diskPct !== null ? `${m.diskPct}%` : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="block font-sans text-[10px] text-slate-500">SSL</span>
                          <span className="text-slate-200">
                            {m.sslDaysLeft !== null ? `${m.sslDaysLeft}d` : "—"}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleOpenBundle(client)}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#2a354b] bg-[#0c1019] px-3 py-1.5 text-xs font-medium text-slate-100"
                        >
                          <FileCode2 className="h-3.5 w-3.5" />
                          Bundle
                        </button>
                        <a
                          href={grafanaDeepDive}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#242f45] bg-[#0c1019] px-3 py-1.5 text-xs text-slate-300"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
                          Grafana
                        </a>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Rotate key for ${client.name}`}
                          onClick={() => setPendingConfirm({ kind: "rotate", client })}
                          className="rounded-lg border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-300"
                        >
                          <KeyRound className="h-4 w-4" />
                        </button>
                        {client.enabled ? (
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Revoke key for ${client.name}`}
                            onClick={() => setPendingConfirm({ kind: "revoke", client })}
                            className="rounded-lg border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-300"
                          >
                            <ShieldOff className="h-4 w-4" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Enable key for ${client.name}`}
                            onClick={() => handleEnable(client)}
                            className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1.5 text-emerald-300"
                          >
                            <Power className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Delete ${client.name}`}
                          onClick={() => setPendingConfirm({ kind: "delete", client })}
                          className="rounded-lg border border-[#242f45] bg-[#0c1019] p-1.5 text-slate-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {data?.fetchedAt && (
          <footer className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>
              Showing {filteredClients.length} of {clients.length} clients ({counts.activeKeys}{" "}
              active keys)
            </span>
            <span className="font-mono">
              Synced {new Date(data.fetchedAt).toLocaleTimeString()}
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
          initialOptions={activeBundle.initialOptions}
          defaultIngestUrl={data?.links.defaultIngestUrl || "http://localhost:8088"}
          onClose={() => setActiveBundle(null)}
          onRegenerate={async (clientId, opts: BundleOptions) =>
            renderBundleFn({ data: { id: clientId, options: opts } })
          }
          onTestPing={async (clientId) => testClientPingFn({ data: { id: clientId } })}
        />
      )}

      {pendingConfirm && (
        <ConfirmDialog
          title={
            pendingConfirm.kind === "rotate"
              ? `Rotate API key for ${pendingConfirm.client.name}?`
              : pendingConfirm.kind === "revoke"
                ? `Revoke API key for ${pendingConfirm.client.name}?`
                : `Delete ${pendingConfirm.client.name}?`
          }
          description={
            pendingConfirm.kind === "rotate"
              ? `The current key for "${pendingConfirm.client.id}" stops working immediately. A new key and updated Alloy bundle will open right away.`
              : pendingConfirm.kind === "revoke"
                ? `All telemetry pushes from "${pendingConfirm.client.id}" will be rejected with HTTP 403 immediately. You can re-enable the key later.`
                : `Removes "${pendingConfirm.client.id}" from config/clients.json permanently. Historical metrics and logs remain in VictoriaMetrics and Loki.`
          }
          confirmLabel={
            pendingConfirm.kind === "rotate"
              ? "Rotate Key"
              : pendingConfirm.kind === "revoke"
                ? "Revoke Key"
                : "Delete Client"
          }
          variant={pendingConfirm.kind === "delete" ? "danger" : "warn"}
          busy={busyId === pendingConfirm.client.id}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={executeConfirmedAction}
        />
      )}
    </div>
  );
}
