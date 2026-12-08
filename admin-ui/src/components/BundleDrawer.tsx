import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import type {
  BundleOptions,
  DbExporterType,
  RenderedBundle,
  TargetOs,
  TestPingResult,
} from "../lib/types";

interface BundleDrawerProps {
  bundle: RenderedBundle;
  freshApiKey?: string | null;
  initialOptions?: BundleOptions;
  defaultIngestUrl: string;
  onClose: () => void;
  onRegenerate: (clientId: string, opts: BundleOptions) => Promise<RenderedBundle>;
  onTestPing: (clientId: string) => Promise<TestPingResult>;
}

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function BundleDrawer({
  bundle: initialBundle,
  freshApiKey,
  initialOptions,
  defaultIngestUrl,
  onClose,
  onRegenerate,
  onTestPing,
}: BundleDrawerProps) {
  const [bundle, setBundle] = useState(initialBundle);
  const [tab, setTab] = useState<"alloy" | "env" | "install">("alloy");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showCustomize, setShowCustomize] = useState(false);

  const [targetOs, setTargetOs] = useState<TargetOs>(initialOptions?.targetOs ?? "linux");
  const [dbType, setDbType] = useState<DbExporterType>(initialOptions?.dbType ?? "none");
  const [ingestUrl, setIngestUrl] = useState(initialOptions?.ingestUrl ?? defaultIngestUrl);
  const [appUrl, setAppUrl] = useState(initialOptions?.appUrl ?? "https://127.0.0.1:443/health");
  const [appLogPath, setAppLogPath] = useState(
    initialOptions?.appLogPath ?? `/var/log/${initialBundle.clientId}/*.log`
  );
  const [sentryDsn, setSentryDsn] = useState(initialOptions?.sentryDsn ?? "");
  const [regenerating, setRegenerating] = useState(false);

  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<TestPingResult | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
  }

  async function handleRegenerate() {
    setRegenerating(true);
    try {
      const next = await onRegenerate(bundle.clientId, {
        targetOs,
        dbType,
        ingestUrl,
        appUrl,
        appLogPath,
        sentryDsn: sentryDsn.trim() || undefined,
      });
      setBundle(next);
    } finally {
      setRegenerating(false);
    }
  }

  async function handlePing() {
    setPinging(true);
    setPingResult(null);
    try {
      const res = await onTestPing(bundle.clientId);
      setPingResult(res);
    } finally {
      setPinging(false);
    }
  }

  const fieldCls =
    "w-full rounded-lg border border-[#2a354b] bg-[#090c12] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none";

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bundle-drawer-title"
        className="flex h-full w-full max-w-3xl flex-col border-l border-[#242f45] bg-[#0e131e] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#1c2434] px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="bundle-drawer-title" className="truncate text-base font-semibold text-slate-50">
                {bundle.clientName}
              </h2>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                {bundle.clientId}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Agent config, app credentials, and live ingestion verification
            </p>
          </div>
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {/* Fresh API key banner */}
          {freshApiKey && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>New API Key Active Immediately</span>
                </div>
                <button
                  type="button"
                  onClick={() => copy("fresh-key", freshApiKey)}
                  className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/30"
                >
                  {copiedId === "fresh-key" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === "fresh-key" ? "Copied" : "Copy Key"}
                </button>
              </div>
              <code className="block break-all rounded bg-[#080b10] px-3 py-2 font-mono text-xs text-emerald-200">
                {freshApiKey}
              </code>
            </div>
          )}

          {/* Action strip: Live test ping + Customize toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1c2434] bg-[#111622] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePing}
                disabled={pinging}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {pinging ? "Testing..." : "Send Test Ping"}
              </button>
              <button
                type="button"
                aria-expanded={showCustomize}
                onClick={() => setShowCustomize((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a354b] bg-[#0a0d14] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Customize OS / DB / URLs
                {showCustomize ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              {targetOs === "windows" ? "Windows" : "Linux"} · DB: {dbType}
            </span>

            {pingResult && (
              <div
                role="status"
                className={`w-full rounded border px-3 py-2 font-mono text-xs ${
                  pingResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-200"
                }`}
              >
                {pingResult.ok ? "PASS" : "FAILED"} · HTTP {pingResult.status} ({pingResult.latencyMs}
                ms) — {pingResult.detail}
              </div>
            )}
          </div>

          {/* Collapsible 2-column labeled customization form (zero clipped URLs) */}
          {showCustomize && (
            <div className="space-y-3 rounded-lg border border-[#1c2434] bg-[#111622] p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="drawer-os" className="mb-1 block text-xs font-medium text-slate-300">
                    Target OS
                  </label>
                  <select
                    id="drawer-os"
                    value={targetOs}
                    onChange={(e) => setTargetOs(e.target.value as TargetOs)}
                    className={fieldCls}
                  >
                    <option value="linux">Linux (systemd / Docker)</option>
                    <option value="windows">Windows Server (Service)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="drawer-db" className="mb-1 block text-xs font-medium text-slate-300">
                    Database Exporter
                  </label>
                  <select
                    id="drawer-db"
                    value={dbType}
                    onChange={(e) => setDbType(e.target.value as DbExporterType)}
                    className={fieldCls}
                  >
                    <option value="none">None</option>
                    <option value="postgres">PostgreSQL</option>
                    <option value="mysql">MySQL / MariaDB</option>
                    <option value="mssql">Microsoft SQL Server (MSSQL)</option>
                    <option value="redis">Redis</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="drawer-ingest" className="mb-1 block text-xs font-medium text-slate-300">
                    Central Ingest URL
                  </label>
                  <input
                    id="drawer-ingest"
                    type="text"
                    value={ingestUrl}
                    onChange={(e) => setIngestUrl(e.target.value)}
                    className={fieldCls}
                  />
                </div>

                <div>
                  <label htmlFor="drawer-health" className="mb-1 block text-xs font-medium text-slate-300">
                    Local App Health URL
                  </label>
                  <input
                    id="drawer-health"
                    type="text"
                    value={appUrl}
                    onChange={(e) => setAppUrl(e.target.value)}
                    className={fieldCls}
                  />
                </div>

                <div>
                  <label htmlFor="drawer-log" className="mb-1 block text-xs font-medium text-slate-300">
                    App Log File Path
                  </label>
                  <input
                    id="drawer-log"
                    type="text"
                    value={appLogPath}
                    onChange={(e) => setAppLogPath(e.target.value)}
                    className={fieldCls}
                  />
                </div>

                <div>
                  <label htmlFor="drawer-dsn" className="mb-1 block text-xs font-medium text-slate-300">
                    GlitchTip SENTRY_DSN
                  </label>
                  <input
                    id="drawer-dsn"
                    type="text"
                    placeholder="https://key@errors.monitor.yourdomain.com/1"
                    value={sentryDsn}
                    onChange={(e) => setSentryDsn(e.target.value)}
                    className={fieldCls}
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleRegenerate}
                  disabled={regenerating}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? "animate-spin" : ""}`} />
                  {regenerating ? "Regenerating..." : "Apply to Preview"}
                </button>
              </div>
            </div>
          )}

          {/* Output Tabs */}
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#1c2434]">
              <div role="tablist" aria-label="Bundle files" className="flex gap-1">
                {(
                  [
                    ["alloy", "config.alloy"],
                    ["env", ".env.monitoring"],
                    ["install", "Install Commands"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    type="button"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={`border-b-2 px-3.5 py-2 text-xs font-medium transition ${
                      tab === key
                        ? "border-emerald-400 text-emerald-300"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab !== "install" && (
                <div className="flex items-center gap-2 pb-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      copy(tab, tab === "alloy" ? bundle.alloyConfig : bundle.envMonitoring)
                    }
                    className="inline-flex items-center gap-1 rounded border border-[#2a354b] px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                  >
                    {copiedId === tab ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === tab ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadText(
                        tab === "alloy"
                          ? `${bundle.clientId}-config.alloy`
                          : `${bundle.clientId}.env.monitoring`,
                        tab === "alloy" ? bundle.alloyConfig : bundle.envMonitoring
                      )
                    }
                    className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                </div>
              )}
            </div>

            {tab === "alloy" && (
              <pre className="max-h-[480px] overflow-auto rounded-lg border border-[#1c2434] bg-[#080b10] p-4 font-mono text-xs leading-relaxed text-slate-200">
                {bundle.alloyConfig}
              </pre>
            )}

            {tab === "env" && (
              <pre className="max-h-[480px] overflow-auto rounded-lg border border-[#1c2434] bg-[#080b10] p-4 font-mono text-xs leading-relaxed text-slate-200">
                {bundle.envMonitoring}
              </pre>
            )}

            {tab === "install" && (
              <div className="space-y-3">
                {[
                  { id: "linux", title: "Linux Server (systemd)", cmd: bundle.installLinuxCmd },
                  {
                    id: "win",
                    title: "Windows Server (PowerShell as Admin)",
                    cmd: bundle.installWindowsCmd,
                  },
                  {
                    id: "docker",
                    title: "Local Docker Test (--network host)",
                    cmd: bundle.dockerLocalCmd,
                  },
                ].map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-[#1c2434] bg-[#080b10] p-3.5"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200">
                        <Terminal className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                        {item.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => copy(item.id, item.cmd)}
                        className="inline-flex items-center gap-1 rounded border border-[#2a354b] px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        {copiedId === item.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === item.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <pre className="overflow-x-auto font-mono text-xs text-emerald-300">
                      {item.cmd}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
