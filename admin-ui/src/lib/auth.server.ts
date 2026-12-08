import crypto from "node:crypto";
import { getCookie, setCookie, deleteCookie } from "@tanstack/react-start/server";

const COOKIE_NAME = "fm_admin_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value).digest();
}

function getAuthConfig() {
  const user = process.env.ADMIN_USER || process.env.GRAFANA_ADMIN_USER || "admin";
  const password = process.env.ADMIN_PASSWORD || process.env.GRAFANA_ADMIN_PASSWORD || "admin";
  const secret =
    process.env.ADMIN_SESSION_SECRET ||
    crypto.createHash("sha256").update(`fleet-monitor-admin:${user}:${password}`).digest("hex");
  return { user, password, secret };
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

export function verifyCredentials(username: string, password: string): boolean {
  const cfg = getAuthConfig();
  const userMatch = crypto.timingSafeEqual(sha256(username.trim()), sha256(cfg.user));
  const passMatch = crypto.timingSafeEqual(sha256(password), sha256(cfg.password));
  return userMatch && passMatch;
}

export function createSessionToken(username: string): string {
  const { secret } = getAuthConfig();
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: Date.now() + SESSION_TTL_MS }),
    "utf8"
  ).toString("base64url");
  const sig = signPayload(payload, secret);
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined): { username: string } | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const { secret } = getAuthConfig();
  const expectedSig = signPayload(payloadB64, secret);

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      u?: string;
      exp?: number;
    };
    if (!parsed.u || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return { username: parsed.u };
  } catch {
    return null;
  }
}

export function getSession(): { authenticated: boolean; username: string | null } {
  const token = getCookie(COOKIE_NAME);
  const verified = verifySessionToken(token);
  if (!verified) {
    return { authenticated: false, username: null };
  }
  return { authenticated: true, username: verified.username };
}

export function setSessionCookie(username: string): void {
  const token = createSessionToken(username);
  const isProd = process.env.ADMIN_COOKIE_SECURE === "true";
  setCookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(): void {
  deleteCookie(COOKIE_NAME, { path: "/" });
}

export function requireSession(): { username: string } {
  const session = getSession();
  if (!session.authenticated || !session.username) {
    throw new Error("UNAUTHORIZED");
  }
  return { username: session.username };
}
