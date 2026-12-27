import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { IncomingMessage } from "node:http";

export const ACCESS_COOKIE_NAME = "unapp_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_SEC = Math.floor(SESSION_TTL_MS / 1000);
const DEFAULT_RATE_LIMIT_MAX = 5;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const SAFE_SCOPE_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export class AccessAuthConfigError extends Error {
  readonly code = "unsafe_bind_without_token" as const;
  constructor(message: string) {
    super(message);
    this.name = "AccessAuthConfigError";
  }
}

export function isLoopbackHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "127.0.0.1" || host === "::1" || host === "localhost") return true;
  const m = host.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  return m.slice(1).every((n) => Number(n) <= 255);
}

export function isLoopbackRemoteAddress(addr?: string): boolean {
  if (!addr) return false;
  const clean = addr.trim().toLowerCase();
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "::ffff:127.0.0.1" ||
    isLoopbackHost(clean.replace(/^::ffff:/, ""))
  );
}

export function isPrivateOrTailscaleHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopbackHost(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".ts.net")) return true;
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const [a, b, c, d] = parts.map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return false;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    // Tailscale CGNAT range 100.64.0.0/10
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function isAccessAuthRequired(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(env.UNAPP_ACCESS_TOKEN?.trim());
}

export function configuredWorkspaceScope(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env.UNAPP_WORKSPACE_SCOPE?.trim();
  if (!raw) return null;
  return SAFE_SCOPE_RE.test(raw) ? raw : null;
}

export function resolveEffectiveWorkspaceScope(
  env: NodeJS.ProcessEnv = process.env,
  authenticated = false,
): string | null {
  const explicit = configuredWorkspaceScope(env);
  if (explicit) return explicit;
  if (isAccessAuthRequired(env) && authenticated) return "owner";
  return null;
}

export function parseAllowedOrigins(
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const out = new Set<string>();
  const raw = env.UNAPP_ALLOWED_ORIGINS?.trim();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (
        (u.protocol === "http:" || u.protocol === "https:") &&
        !u.username &&
        !u.password
      ) {
        out.add(u.origin);
      }
    } catch {
      /* ignore malformed entry */
    }
  }
  return out;
}

export function isMultiDeviceEnvEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    isAccessAuthRequired(env) ||
      (env.UNAPP_BIND_HOST?.trim() && !isLoopbackHost(env.UNAPP_BIND_HOST)) ||
      env.UNAPP_ALLOWED_ORIGINS?.trim() ||
      env.UNAPP_PORT?.trim(),
  );
}

export function isAllowedRequestHost(
  hostHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  opts?: { allowPrivateHost?: boolean; allowCompanionHost?: boolean },
): boolean {
  if (!hostHeader || /[\s\r\n\0/@]/.test(hostHeader)) return false;
  if (!opts?.allowPrivateHost && !opts?.allowCompanionHost && !isMultiDeviceEnvEnabled(env)) {
    return hostHeader === "127.0.0.1:4217";
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    return false;
  }
  if (opts?.allowCompanionHost && parsed.hostname.length > 0 && parsed.hostname.length <= 253) {
    return true;
  }
  if (isPrivateOrTailscaleHost(parsed.hostname)) return true;
  const configuredBind = env.UNAPP_BIND_HOST?.trim().toLowerCase();
  if (
    configuredBind &&
    configuredBind !== "0.0.0.0" &&
    configuredBind !== "::" &&
    parsed.hostname.toLowerCase() === configuredBind.replace(/^\[|\]$/g, "")
  ) {
    return true;
  }
  for (const origin of parseAllowedOrigins(env)) {
    try {
      if (new URL(origin).host === hostHeader) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  opts?: { allowPrivateHost?: boolean; allowCompanionHost?: boolean },
): boolean {
  if (!originHeader || !hostHeader) return false;
  if (!opts?.allowPrivateHost && !opts?.allowCompanionHost && !isMultiDeviceEnvEnabled(env)) {
    return hostHeader === "127.0.0.1:4217" && originHeader === "http://127.0.0.1:4217";
  }
  if (!isAllowedRequestHost(hostHeader, env, opts)) return false;
  if (
    originHeader === `http://${hostHeader}` ||
    originHeader === `https://${hostHeader}`
  ) {
    return true;
  }
  return parseAllowedOrigins(env).has(originHeader);
}

export function assertAccessPolicy(
  env: NodeJS.ProcessEnv = process.env,
  previewHost?: string | boolean,
): void {
  const envBind = env.UNAPP_BIND_HOST?.trim();
  const nonLoopbackEnv = Boolean(envBind && !isLoopbackHost(envBind));
  const nonLoopbackPreview =
    previewHost === true ||
    (typeof previewHost === "string" &&
      previewHost.trim().length > 0 &&
      !isLoopbackHost(previewHost));
  if ((nonLoopbackEnv || nonLoopbackPreview) && !isAccessAuthRequired(env)) {
    throw new AccessAuthConfigError(
      "Fail-closed: refusing to expose non-loopback bind host without UNAPP_ACCESS_TOKEN.",
    );
  }
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function constantTimeTokenEqual(
  submitted: string,
  expected: string,
): boolean {
  if (!submitted || !expected) return false;
  return timingSafeEqual(sha256Digest(submitted), sha256Digest(expected));
}

function extractCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(/;\s*/)) {
    if (part.startsWith(name + "=")) {
      return part.slice(name.length + 1);
    }
  }
  return null;
}

export type SessionPayload = {
  sid: string;
  iat: number;
  exp: number;
  v: 1;
};

export type LoginResult =
  | { ok: true; status: 200; cookie: string; sid: string; exp: number }
  | { ok: false; status: 400 | 401 | 429; error: "invalid_input" | "invalid_token" | "rate_limited"; retryAfterSec?: number };

export class AccessAuthManager {
  private readonly signingKey: Buffer;
  private readonly revokedSids = new Map<string, number>();
  private readonly failedAttempts = new Map<string, number[]>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(opts?: {
    signingKey?: Buffer;
    maxAttempts?: number;
    windowMs?: number;
  }) {
    this.signingKey = opts?.signingKey ?? randomBytes(32);
    this.maxAttempts = opts?.maxAttempts ?? DEFAULT_RATE_LIMIT_MAX;
    this.windowMs = opts?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  }

  private sign(payloadB64: string): string {
    return createHmac("sha256", this.signingKey)
      .update(payloadB64, "utf8")
      .digest("base64url");
  }

  private pruneRevoked(nowMs: number): void {
    for (const [sid, exp] of this.revokedSids) {
      if (exp <= nowMs) this.revokedSids.delete(sid);
    }
  }

  private checkRateLimit(
    clientKey: string,
    nowMs: number,
  ): { allowed: boolean; retryAfterSec: number } {
    const existing = this.failedAttempts.get(clientKey) ?? [];
    const recent = existing.filter((ts) => nowMs - ts < this.windowMs);
    if (recent.length > 0) this.failedAttempts.set(clientKey, recent);
    else this.failedAttempts.delete(clientKey);
    if (recent.length >= this.maxAttempts) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - nowMs) / 1000),
      );
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  private recordFailure(clientKey: string, nowMs: number): void {
    const recent = (this.failedAttempts.get(clientKey) ?? []).filter(
      (ts) => nowMs - ts < this.windowMs,
    );
    recent.push(nowMs);
    this.failedAttempts.set(clientKey, recent);
  }

  issueSession(nowMs = Date.now()): { cookie: string; sid: string; exp: number } {
    const sid = randomBytes(16).toString("base64url");
    const exp = nowMs + SESSION_TTL_MS;
    const payload: SessionPayload = { sid, iat: nowMs, exp, v: 1 };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    );
    const sig = this.sign(payloadB64);
    const value = `${payloadB64}.${sig}`;
    const cookie = `${ACCESS_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SEC}`;
    return { cookie, sid, exp };
  }

  clearSessionCookie(): string {
    return `${ACCESS_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  }

  parseSession(
    req: Pick<IncomingMessage, "headers">,
    nowMs = Date.now(),
  ): SessionPayload | null {
    const raw = extractCookieValue(req.headers.cookie, ACCESS_COOKIE_NAME);
    if (!raw || raw.length > 1024) return null;
    const dot = raw.indexOf(".");
    if (dot <= 0 || dot !== raw.lastIndexOf(".")) return null;
    const payloadB64 = raw.slice(0, dot);
    const providedSig = raw.slice(dot + 1);
    const expectedSig = this.sign(payloadB64);
    const a = Buffer.from(providedSig, "utf8");
    const b = Buffer.from(expectedSig, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, "base64url").toString("utf8"),
      ) as Partial<SessionPayload>;
      if (
        parsed.v !== 1 ||
        typeof parsed.sid !== "string" ||
        parsed.sid.length < 8 ||
        typeof parsed.iat !== "number" ||
        typeof parsed.exp !== "number" ||
        parsed.exp <= nowMs
      ) {
        return null;
      }
      this.pruneRevoked(nowMs);
      if (this.revokedSids.has(parsed.sid)) return null;
      return parsed as SessionPayload;
    } catch {
      return null;
    }
  }

  isAuthenticated(
    req: Pick<IncomingMessage, "headers">,
    env: NodeJS.ProcessEnv = process.env,
    nowMs = Date.now(),
  ): boolean {
    if (!isAccessAuthRequired(env)) return true;
    return this.parseSession(req, nowMs) !== null;
  }

  login(
    req: Pick<IncomingMessage, "headers"> & { socket?: { remoteAddress?: string } },
    submittedToken: unknown,
    env: NodeJS.ProcessEnv = process.env,
    nowMs = Date.now(),
  ): LoginResult {
    const clientKey = req.socket?.remoteAddress || "loopback";
    const rl = this.checkRateLimit(clientKey, nowMs);
    if (!rl.allowed) {
      return {
        ok: false,
        status: 429,
        error: "rate_limited",
        retryAfterSec: rl.retryAfterSec,
      };
    }
    const expected = env.UNAPP_ACCESS_TOKEN?.trim() ?? "";
    if (!expected) {
      const issued = this.issueSession(nowMs);
      return { ok: true, status: 200, ...issued };
    }
    if (
      typeof submittedToken !== "string" ||
      !submittedToken.trim() ||
      submittedToken.length > 512
    ) {
      this.recordFailure(clientKey, nowMs);
      return { ok: false, status: 400, error: "invalid_input" };
    }
    if (!constantTimeTokenEqual(submittedToken.trim(), expected)) {
      this.recordFailure(clientKey, nowMs);
      return { ok: false, status: 401, error: "invalid_token" };
    }
    this.failedAttempts.delete(clientKey);
    const issued = this.issueSession(nowMs);
    return { ok: true, status: 200, ...issued };
  }

  logout(req: Pick<IncomingMessage, "headers">, nowMs = Date.now()): string {
    const session = this.parseSession(req, nowMs);
    if (session) {
      this.revokedSids.set(session.sid, session.exp);
    }
    return this.clearSessionCookie();
  }

  reset(): void {
    this.revokedSids.clear();
    this.failedAttempts.clear();
  }
}

export const accessAuth = new AccessAuthManager();
