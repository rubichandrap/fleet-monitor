import { useState } from "react";
import {
  Check,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  Send,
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
  defaultIngestUrl,
  onClose,
  onRegenerate,
  onTestPing,
}: BundleDrawerProps) {
  const [bundle, setBundle] = useState(initialBundle);
  const [tab, setTab] = useState<"alloy" | "env" | "install">("alloy");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [targetOs, setTargetOs] = useState<TargetOs>("linux");
  const [dbType, setDbType] = useState<DbExporterType>("none");
  const [ingestUrl, setIngestUrl] = useState(defaultIngestUrl);
  const [appUrl, setAppUrl] = useState("https://127.0.0.1:443/health");
  const [appLogPath, setAppLogPath] = useState(`/var/log/${initialBundle.clientId}/*.log`);
  const [sentryDsn, setSentryDsn] = useState("");
  const [regenerating, setRegenerating] = useState(false);

  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<TestPingResult | null>(null);

  async function copy(id: string, text: string) {
    await navigator.clipboard.writeText(text);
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

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-3xl flex-col border-l border-[#242e42] bg-[#0e131e] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#1c2333] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-100">{bundle.clientName}</h2>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                {bundle.clientId}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Deployment bundle, Alloy config, and live connectivity test
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Fresh API key banner */}
          {freshApiKey && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
              <div className="mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <KeyRound className="h-4 w-4" />
                  <span>New API Key Generated (active immediately)</span>
                </div>
                <button
                  type="button"
                  onClick={() => copy("fresh-key", freshApiKey)}
                  className="inline-flex items-center gap-1 rounded bg-emerald-600/30 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-600/50"
                >
                  {copiedId === "fresh-key" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === "fresh-key" ? "Copied" : "Copy Key"}
                </button>
              </div>
              <code className="block break-all rounded bg-[#090c12] px-3 py-2 font-mono text-xs text-emerald-200">
                {freshApiKey}
              </code>
            </div>
          )}

          {/* Live Test Ping Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1c2333] bg-[#111622] px-4 py-3">
            <div>
              <p className="text-xs font-medium text-slate-200">Verify End-to-End Ingestion</p>
              <p className="text-xs text-slate-400">
                Sends a live authenticated heartbeat via ingest-gateway to VictoriaMetrics & Loki.
              </p>
            </div>
            <button
              type="button"
              onClick={handlePing}
              disabled={pinging}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {pinging ? "Sending..." : "Send Test Ping"}
            </button>
            {pingResult && (
              <div
                className={`w-full rounded border px-3 py-2 font-mono text-xs ${
                  pingResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                }`}
              >
                {pingResult.ok ? "PASS" : "FAILED"} · HTTP {pingResult.status} ({pingResult.latencyMs}
                ms) — {pingResult.detail}
              </div>
            )}
          </div>

          {/* Customize Bundle Bar */}
          <div className="rounded-lg border border-[#1c2333] bg-[#111622] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Customize Rendered Bundle
              </span>
              <button
                type="button"
                onClick={handleRegenerate}
                disabled={regenerating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? "animate-spin" : ""}`} />
                Regenerate Preview
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <select
                value={targetOs}
                onChange={(e) => setTargetOs(e.target.value as TargetOs)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-200 outline-none"
              >
                <option value="linux">OS: Linux</option>
                <option value="windows">OS: Windows</option>
              </select>
              <select
                value={dbType}
                onChange={(e) => setDbType(e.target.value as DbExporterType)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 text-xs text-slate-200 outline-none"
              >
                <option value="none">DB: None</option>
                <option value="postgres">DB: PostgreSQL</option>
                <option value="mysql">DB: MySQL / MariaDB</option>
                <option value="mssql">DB: SQL Server (MSSQL)</option>
                <option value="redis">DB: Redis</option>
              </select>
              <input
                type="text"
                placeholder="Ingest URL"
                value={ingestUrl}
                onChange={(e) => setIngestUrl(e.target.value)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none"
              />
              <input
                type="text"
                placeholder="App health URL"
                value={appUrl}
                onChange={(e) => setAppUrl(e.target.value)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none"
              />
              <input
                type="text"
                placeholder="Log path"
                value={appLogPath}
                onChange={(e) => setAppLogPath(e.target.value)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none"
              />
              <input
                type="text"
                placeholder="GlitchTip SENTRY_DSN"
                value={sentryDsn}
                onChange={(e) => setSentryDsn(e.target.value)}
                className="rounded-lg border border-[#242e42] bg-[#090c12] px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none"
              />
            </div>
          </div>

          {/* Tabs */}
          <div>
            <div className="mb-3 flex items-center justify-between border-b border-[#1c2333]">
              <div className="flex gap-1">
                {(
                  [
                    ["alloy", "config.alloy"],
                    ["env", ".env.monitoring"],
                    ["install", "Install Commands"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTab(key)}
                    className={`border-b-2 px-3.5 py-2 text-xs font-medium transition ${
                      tab === key
                        ? "border-emerald-500 text-emerald-400"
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
                    className="inline-flex items-center gap-1 rounded border border-[#242e42] px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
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
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                </div>
              )}
            </div>

            {tab === "alloy" && (
              <pre className="max-h-[420px] overflow-auto rounded-lg border border-[#1c2333] bg-[#080b10] p-4 font-mono text-xs leading-relaxed text-slate-300">
                {bundle.alloyConfig}
              </pre>
            )}

            {tab === "env" && (
              <pre className="max-h-[420px] overflow-auto rounded-lg border border-[#1c2333] bg-[#080b10] p-4 font-mono text-xs leading-relaxed text-slate-300">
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
                    className="rounded-lg border border-[#1c2333] bg-[#080b10] p-3.5"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
                        <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                        {item.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => copy(item.id, item.cmd)}
                        className="inline-flex items-center gap-1 rounded border border-[#242e42] px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800"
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
