/**
 * Drop-in Monitoring Helper for TypeScript Browser / SPA Apps
 * (React, Vite, TanStack Start/Router, Next.js client, Vue, Svelte)
 *
 * Install Sentry browser SDK (or @sentry/react for ErrorBoundary support):
 *   npm install @sentry/browser
 *
 * SECURITY NOTE:
 *   Browsers MUST ONLY receive the public GlitchTip DSN (VITE_SENTRY_DSN /
 *   NEXT_PUBLIC_SENTRY_DSN). Never expose MONITOR_API_KEY to client-side bundles.
 */

export interface BrowserErrorTrackingOptions {
  dsn?: string;
  clientId?: string;
  env?: string;
  release?: string;
  app?: string;
}

export async function initBrowserErrorTracking(
  options: BrowserErrorTrackingOptions = {}
): Promise<void> {
  if (typeof window === "undefined" || !options.dsn) return;

  const Sentry = await import("@sentry/browser");
  Sentry.init({
    dsn: options.dsn,
    environment: options.env ?? "production",
    release: options.release ?? "1.0.0",
    tracesSampleRate: 0,
    initialScope: {
      tags: {
        client_id: options.clientId ?? "unknown-client",
        app: options.app ?? "web-frontend",
      },
    },
  });
}
