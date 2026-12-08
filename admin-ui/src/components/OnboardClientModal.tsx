import { useEffect, useState, type FormEvent } from "react";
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

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !submitting) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [submitting, onClose]);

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

  const inputCls =
    "w-full rounded-lg border border-[#2a354b] bg-[#090c12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 transition focus:border-emerald-400 focus:outline-none";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboard-modal-title"
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#263147] bg-[#101520] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#1c2434] px-6 py-4">
          <div>
            <h2 id="onboard-modal-title" className="text-base font-semibold text-slate-50">
              Onboard New Client
            </h2>
            <p className="text-xs text-slate-400">
              Mints a per-client Bearer API key and generates its Alloy + SDK deployment bundle.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="client-name" className="mb-1 block text-xs font-medium text-slate-200">
                Client Display Name *
              </label>
              <input
                id="client-name"
                type="text"
                required
                autoFocus
                placeholder="Acme Corp Production"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                className={inputCls}
              />
            </div>

            <div>
              <label htmlFor="client-id" className="mb-1 block text-xs font-medium text-slate-200">
                Client ID (slug) *
              </label>
              <input
                id="client-id"
                type="text"
                required
                pattern="[a-z0-9][a-z0-9_-]{1,62}"
                placeholder="acme-corp"
                value={id}
                onChange={(e) => {
                  setIdTouched(true);
                  setId(e.target.value.toLowerCase());
                }}
                className={`${inputCls} font-mono`}
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Lowercase letters, digits, hyphens, or underscores.
              </p>
            </div>

            <div>
              <label htmlFor="client-env" className="mb-1 block text-xs font-medium text-slate-200">
                Environment
              </label>
              <select
                id="client-env"
                value={env}
                onChange={(e) => setEnv(e.target.value as ClientEnv)}
                className={inputCls}
              >
                <option value="production">production</option>
                <option value="staging">staging</option>
                <option value="development">development</option>
              </select>
            </div>

            <div>
              <label htmlFor="client-tier" className="mb-1 block text-xs font-medium text-slate-200">
                Tier / SLA
              </label>
              <select
                id="client-tier"
                value={tier}
                onChange={(e) => setTier(e.target.value as ClientTier)}
                className={inputCls}
              >
                <option value="standard">standard</option>
                <option value="enterprise">enterprise</option>
              </select>
            </div>
          </div>

          <div className="border-t border-[#1c2434] pt-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Agent Bundle Configuration
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="target-os" className="mb-1 block text-xs font-medium text-slate-200">
                  Target OS
                </label>
                <select
                  id="target-os"
                  value={targetOs}
                  onChange={(e) => handleOsChange(e.target.value as TargetOs)}
                  className={inputCls}
                >
                  <option value="linux">Linux (systemd / Docker)</option>
                  <option value="windows">Windows Server (Service)</option>
                </select>
              </div>

              <div>
                <label htmlFor="db-type" className="mb-1 block text-xs font-medium text-slate-200">
                  Database Exporter
                </label>
                <select
                  id="db-type"
                  value={dbType}
                  onChange={(e) => setDbType(e.target.value as DbExporterType)}
                  className={inputCls}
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
                  <label htmlFor="db-conn" className="mb-1 block text-xs font-medium text-slate-200">
                    Database Connection String (optional)
                  </label>
                  <input
                    id="db-conn"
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
                    className={`${inputCls} font-mono text-xs`}
                  />
                </div>
              )}

              <div>
                <label htmlFor="ingest-url" className="mb-1 block text-xs font-medium text-slate-200">
                  Central Ingest URL
                </label>
                <input
                  id="ingest-url"
                  type="url"
                  required
                  value={ingestUrl}
                  onChange={(e) => setIngestUrl(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>

              <div>
                <label htmlFor="app-url" className="mb-1 block text-xs font-medium text-slate-200">
                  Local App Health URL
                </label>
                <input
                  id="app-url"
                  type="url"
                  required
                  value={appUrl}
                  onChange={(e) => setAppUrl(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>

              <div>
                <label htmlFor="log-path" className="mb-1 block text-xs font-medium text-slate-200">
                  App Log File Path
                </label>
                <input
                  id="log-path"
                  type="text"
                  required
                  value={appLogPath}
                  onChange={(e) => setAppLogPath(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>

              <div>
                <label htmlFor="sentry-dsn" className="mb-1 block text-xs font-medium text-slate-200">
                  GlitchTip SENTRY_DSN (optional)
                </label>
                <input
                  id="sentry-dsn"
                  type="text"
                  placeholder="https://key@errors.monitor.yourdomain.com/1"
                  value={sentryDsn}
                  onChange={(e) => setSentryDsn(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              </div>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-[#1c2434] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#2a354b] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {submitting ? "Creating..." : "Create Client & Generate Bundle"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
