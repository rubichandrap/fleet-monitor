import { useState, type FormEvent } from "react";
import { AlertCircle, Plus, X } from "lucide-react";
import type {
  ClientEnv,
  ClientTier,
  CreateClientInput,
  DbExporterType,
  TargetOs,
} from "../lib/types";

interface OnboardClientModalProps {
  defaultIngestUrl: string;
  onClose: () => void;
  onCreate: (input: CreateClientInput) => Promise<void>;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 62);
}

export function OnboardClientModal({
  defaultIngestUrl,
  onClose,
  onCreate,
}: OnboardClientModalProps) {
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [env, setEnv] = useState<ClientEnv>("production");
  const [tier, setTier] = useState<ClientTier>("standard");
  const [targetOs, setTargetOs] = useState<TargetOs>("linux");
  const [dbType, setDbType] = useState<DbExporterType>("none");
  const [dbConnection, setDbConnection] = useState("");
  const [ingestUrl, setIngestUrl] = useState(defaultIngestUrl);
  const [appUrl, setAppUrl] = useState("https://127.0.0.1:443/health");
  const [appLogPath, setAppLogPath] = useState("/var/log/app/*.log");
  const [sentryDsn, setSentryDsn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleNameChange(next: string) {
    setName(next);
    if (!idTouched) {
      const slug = slugify(next);
      setId(slug);
      if (slug) {
        setAppLogPath(
          targetOs === "windows" ? `C:\\logs\\${slug}\\*.log` : `/var/log/${slug}/*.log`
        );
      }
    }
  }

  function handleOsChange(nextOs: TargetOs) {
    setTargetOs(nextOs);
    const slug = id || "app";
    setAppLogPath(nextOs === "windows" ? `C:\\logs\\${slug}\\*.log` : `/var/log/${slug}/*.log`);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onCreate({
        id,
        name: name || id,
        env,
        tier,
        targetOs,
        dbType,
        dbConnection: dbConnection.trim() || undefined,
        ingestUrl: ingestUrl.trim() || defaultIngestUrl,
        appUrl: appUrl.trim(),
        appName: `${id}-app`,
        appLogPath: appLogPath.trim(),
        sentryDsn: sentryDsn.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to onboard client.");
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#242e42] bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1c2333] px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Onboard New Client</h2>
            <p className="text-xs text-slate-400">
              Generates a cryptographic Bearer API key and ready-to-deploy Alloy & SDK bundle.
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

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Client Display Name *
              </label>
              <input
                type="text"
                required
                autoFocus
                placeholder="Acme Corp Production"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Client ID (slug) *
              </label>
              <input
                type="text"
                required
                pattern="[a-z0-9][a-z0-9_-]{1,62}"
                placeholder="acme-corp"
                value={id}
                onChange={(e) => {
                  setIdTouched(true);
                  setId(e.target.value.toLowerCase());
                }}
                className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Environment</label>
              <select
                value={env}
                onChange={(e) => setEnv(e.target.value as ClientEnv)}
                className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500/70"
              >
                <option value="production">production</option>
                <option value="staging">staging</option>
                <option value="development">development</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">Tier / SLA</label>
              <select
                value={tier}
                onChange={(e) => setTier(e.target.value as ClientTier)}
                className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500/70"
              >
                <option value="standard">standard</option>
                <option value="enterprise">enterprise</option>
              </select>
            </div>
          </div>

          <div className="border-t border-[#1c2333] pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Agent Bundle Configuration
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Target OS</label>
                <select
                  value={targetOs}
                  onChange={(e) => handleOsChange(e.target.value as TargetOs)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500/70"
                >
                  <option value="linux">Linux (systemd / Docker)</option>
                  <option value="windows">Windows Server (Service)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Database Exporter
                </label>
                <select
                  value={dbType}
                  onChange={(e) => setDbType(e.target.value as DbExporterType)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500/70"
                >
                  <option value="none">None (host + HTTP/SSL + logs only)</option>
                  <option value="postgres">PostgreSQL</option>
                  <option value="mysql">MySQL / MariaDB</option>
                  <option value="mssql">Microsoft SQL Server (MSSQL)</option>
                  <option value="redis">Redis</option>
                </select>
              </div>

              {dbType !== "none" && (
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Database Connection String (optional — placeholder used if blank)
                  </label>
                  <input
                    type="text"
                    placeholder={
                      dbType === "postgres"
                        ? "postgresql://monitor_readonly:PASS@127.0.0.1:5432/postgres?sslmode=disable"
                        : dbType === "mssql"
                          ? "sqlserver://monitor_readonly:PASS@127.0.0.1:1433?encrypt=disable"
                          : dbType === "mysql"
                            ? "monitor_readonly:PASS@(127.0.0.1:3306)/"
                            : "127.0.0.1:6379"
                    }
                    value={dbConnection}
                    onChange={(e) => setDbConnection(e.target.value)}
                    className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Central Ingest URL
                </label>
                <input
                  type="url"
                  required
                  value={ingestUrl}
                  onChange={(e) => setIngestUrl(e.target.value)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500/70"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Local App Health URL
                </label>
                <input
                  type="url"
                  required
                  value={appUrl}
                  onChange={(e) => setAppUrl(e.target.value)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500/70"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  App Log File Path
                </label>
                <input
                  type="text"
                  required
                  value={appLogPath}
                  onChange={(e) => setAppLogPath(e.target.value)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-emerald-500/70"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  GlitchTip SENTRY_DSN (optional)
                </label>
                <input
                  type="text"
                  placeholder="https://key@errors.monitor.yourdomain.com/1"
                  value={sentryDsn}
                  onChange={(e) => setSentryDsn(e.target.value)}
                  className="w-full rounded-lg border border-[#242e42] bg-[#0b0f18] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
                />
              </div>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-[#1c2333] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#242e42] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {submitting ? "Creating..." : "Create Client & Generate Bundle"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
