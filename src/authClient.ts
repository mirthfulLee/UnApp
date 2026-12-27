import { lang } from "./i18n.ts";
import { apiFetch } from "./desktopLinkClient.ts";

export type VaultSummaryInfo = {
  enabled: boolean;
  persistedMcpGrants?: number;
  persistedGoogleTokens?: number;
  scopes?: number;
  corrupted?: boolean;
};

export type AuthStatusInfo = {
  required: boolean;
  authenticated: boolean;
  mode: "loopback" | "token";
  workspaceScope: string | null;
  unifiedScope: boolean;
  vault: VaultSummaryInfo;
};

export type AuthLoginResponse =
  | ({ ok: true } & AuthStatusInfo)
  | {
      ok: false;
      error: "invalid_input" | "invalid_token" | "rate_limited" | "network";
      retryAfterSec?: number;
    };

let protectedMode = false;
const listeners = new Set<() => void>();

export function readAuthBootMeta(): "required" | "scope" | null {
  try {
    if (typeof document === "undefined") return null;
    const raw = document
      .querySelector('meta[name="unapp-auth"]')
      ?.getAttribute("content")
      ?.trim();
    if (raw === "required" || raw === "scope") {
      if (raw === "required") protectedMode = true;
      return raw;
    }
    if (typeof location !== "undefined" && location.search) {
      const q = new URLSearchParams(location.search).get("auth");
      if (q === "check" || q === "required") return "required";
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function isAuthProtected(): boolean {
  return protectedMode;
}

export function setAuthProtected(value: boolean): void {
  protectedMode = value;
}

export function onAuthRequired(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyAuthRequired(): void {
  protectedMode = true;
  for (const fn of listeners) fn();
}

export async function fetchAuthStatus(): Promise<AuthStatusInfo | null> {
  try {
    const res = await apiFetch("/api/auth/status", {
      method: "GET",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as AuthStatusInfo;
    protectedMode = Boolean(data.required);
    return data;
  } catch {
    return null;
  }
}

export async function loginWithAccessToken(
  token: string,
): Promise<AuthLoginResponse> {
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(10000),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<AuthLoginResponse>;
    if (res.ok && data.ok === true) {
      protectedMode = Boolean(data.required);
      return data as { ok: true } & AuthStatusInfo;
    }
    return {
      ok: false,
      error:
        data.ok === false && data.error
          ? data.error
          : res.status === 429
            ? "rate_limited"
            : "invalid_token",
      ...(data.ok === false && data.retryAfterSec
        ? { retryAfterSec: data.retryAfterSec }
        : {}),
    };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function logoutAccessSession(): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function clearPersistedAuthVault(): Promise<VaultSummaryInfo | null> {
  const res = await fetch("/api/auth/vault/clear", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    return null;
  }
  if (!res.ok) return null;
  const body = (await res.json()) as { ok?: boolean; vault?: VaultSummaryInfo };
  return body.vault ?? null;
}
