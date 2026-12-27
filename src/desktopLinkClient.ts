const SAVED_LINKS_KEY = "unapp.desktop-links.v1";
const ACTIVE_LINK_ID_KEY = "unapp.active-desktop-link.v1";
const DEFAULT_COMPANION_PORT = 4218;
const MAX_SAVED_LINKS = 16;

export type SavedDesktopAuthMethod =
  | "pairing_code"
  | "ticket"
  | "approval_match"
  | "access_key";

export type SavedDesktopLink = {
  id: string;
  origin: string;
  desktopName: string;
  hostId: string;
  hostTag: string;
  deviceId: string;
  deviceToken: string;
  authMethod?: SavedDesktopAuthMethod;
  lastConnectedAt: string;
};

export type NormalizedDesktopLinkResult =
  | {
      ok: true;
      candidates: string[];
      extractedTicket?: string;
      mixedContentBlocked?: boolean;
      inputHost: string;
    }
  | {
      ok: false;
      error: "empty" | "invalid_url" | "unsupported_scheme" | "mixed_content";
      candidates: [];
    };

const linkListeners = new Set<(active: SavedDesktopLink | null) => void>();

function currentPageOrigin(): string {
  try {
    return typeof location !== "undefined" ? location.origin : "";
  } catch {
    return "";
  }
}

function currentPageProtocol(): string {
  try {
    return typeof location !== "undefined" ? location.protocol : "http:";
  } catch {
    return "http:";
  }
}

function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isIpv6Literal(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "");
  return clean.includes(":") && /^[0-9a-fA-F:]+$/.test(clean);
}

function isLoopbackName(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items));
}

/**
 * Smart normalization for user-entered desktop links:
 * - "192.168.31.20:4218" / "100.88.1.9:4218" -> ["http://192.168.31.20:4218"]
 * - "192.168.31.20" -> ["http://192.168.31.20:4218", "http://192.168.31.20"]
 * - "unapp.myhome.dev" -> ["https://unapp.myhome.dev", "http://unapp.myhome.dev"]
 * - "mac.tailnet.ts.net:4218" -> ["http://mac.tailnet.ts.net:4218", "https://mac.tailnet.ts.net:4218"]
 * - "[fd7a:115c::1]:4218" -> ["http://[fd7a:115c::1]:4218"]
 * - "https://unapp.myhome.dev/?pair=xyz" -> origin + extractedTicket "xyz"
 */
export function normalizeDesktopLinkInput(
  rawInput: string,
  opts?: { pageProtocol?: string },
): NormalizedDesktopLinkResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "empty", candidates: [] };
  }
  if (/[\s\r\n\0]/.test(trimmed) || trimmed.length > 1024) {
    return { ok: false, error: "invalid_url", candidates: [] };
  }

  const pageProtocol = opts?.pageProtocol ?? currentPageProtocol();
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !hasScheme) {
    // Could be host:port (like "192.168.1.2:4218" or "unapp.local:4218") or IPv6 ("fd7a::1") or bad scheme ("javascript:alert(1)")
    const prefix = trimmed.split(":")[0].toLowerCase();
    const looksLikeBadScheme =
      /^[a-z][a-z0-9+.-]*$/.test(prefix) &&
      !trimmed.includes(".") &&
      !isIpv6Literal(trimmed) &&
      !/^localhost:\d+/i.test(trimmed) &&
      !/^[a-z0-9-]+:\d+$/i.test(trimmed);
    if (looksLikeBadScheme) {
      return { ok: false, error: "unsupported_scheme", candidates: [] };
    }
  }

  let candidateToParse = trimmed;
  if (!hasScheme) {
    if (isIpv6Literal(trimmed) && !trimmed.startsWith("[")) {
      candidateToParse = `http://[${trimmed}]`;
    } else {
      candidateToParse = `http://${trimmed}`;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateToParse);
  } catch {
    return { ok: false, error: "invalid_url", candidates: [] };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "unsupported_scheme", candidates: [] };
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    return { ok: false, error: "invalid_url", candidates: [] };
  }

  // Extract ?pair=<ticket> when user pastes a full pairing URL
  const rawPair = parsed.searchParams.get("pair")?.trim();
  const extractedTicket = rawPair && rawPair.length >= 8 ? rawPair : undefined;

  const hostname = parsed.hostname;
  const hostWithBrackets =
    hostname.includes(":") && !hostname.startsWith("[")
      ? `[${hostname}]`
      : hostname;
  const explicitPort = parsed.port;
  const isIpOrLocal =
    isIpv4Literal(hostname) || isIpv6Literal(hostname) || isLoopbackName(hostname);

  let candidates: string[];
  if (hasScheme) {
    const portSuffix = explicitPort ? `:${explicitPort}` : "";
    const origin = `${parsed.protocol}//${hostWithBrackets}${portSuffix}`;
    if (
      pageProtocol === "https:" &&
      parsed.protocol === "http:" &&
      !isLoopbackName(hostname)
    ) {
      return { ok: false, error: "mixed_content", candidates: [] };
    }
    candidates = [origin];
  } else if (isIpOrLocal) {
    if (explicitPort) {
      candidates = [`http://${hostWithBrackets}:${explicitPort}`];
    } else {
      candidates = [
        `http://${hostWithBrackets}:${DEFAULT_COMPANION_PORT}`,
        `http://${hostWithBrackets}`,
      ];
    }
    if (pageProtocol === "https:" && !isLoopbackName(hostname)) {
      return { ok: false, error: "mixed_content", candidates: [] };
    }
  } else {
    // Domain name without scheme
    if (explicitPort) {
      if (explicitPort === "443") {
        candidates = [`https://${hostWithBrackets}`];
      } else if (explicitPort === "80") {
        if (pageProtocol === "https:") {
          return { ok: false, error: "mixed_content", candidates: [] };
        }
        candidates = [`http://${hostWithBrackets}`];
      } else if (pageProtocol === "https:") {
        candidates = [`https://${hostWithBrackets}:${explicitPort}`];
      } else {
        candidates = [
          `http://${hostWithBrackets}:${explicitPort}`,
          `https://${hostWithBrackets}:${explicitPort}`,
        ];
      }
    } else {
      // Domain without scheme and without non-standard port: prefer https:// then fallback http://
      candidates =
        pageProtocol === "https:"
          ? [`https://${hostWithBrackets}`]
          : [`https://${hostWithBrackets}`, `http://${hostWithBrackets}`];
    }
  }

  return {
    ok: true,
    candidates: dedupeStrings(candidates),
    inputHost: explicitPort ? `${hostWithBrackets}:${explicitPort}` : hostWithBrackets,
    ...(extractedTicket ? { extractedTicket } : {}),
  };
}

function readRawLinks(): SavedDesktopLink[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(SAVED_LINKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is SavedDesktopLink =>
          Boolean(x) &&
          typeof x === "object" &&
          typeof x.id === "string" &&
          typeof x.origin === "string" &&
          typeof x.desktopName === "string" &&
          typeof x.hostId === "string" &&
          typeof x.hostTag === "string" &&
          typeof x.deviceId === "string" &&
          typeof x.deviceToken === "string",
      )
      .slice(0, MAX_SAVED_LINKS);
  } catch {
    return [];
  }
}

function writeRawLinks(links: SavedDesktopLink[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      SAVED_LINKS_KEY,
      JSON.stringify(links.slice(0, MAX_SAVED_LINKS)),
    );
  } catch {
    /* ignore storage quota errors */
  }
}

function emitLinkChange(): void {
  const active = getActiveDesktopLink();
  for (const fn of linkListeners) fn(active);
}

export function onDesktopLinkChange(
  fn: (active: SavedDesktopLink | null) => void,
): () => void {
  linkListeners.add(fn);
  return () => linkListeners.delete(fn);
}

export function listSavedDesktopLinks(): SavedDesktopLink[] {
  return readRawLinks();
}

export function getActiveDesktopLinkId(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const id = localStorage.getItem(ACTIVE_LINK_ID_KEY)?.trim();
    return id || null;
  } catch {
    return null;
  }
}

export function getActiveDesktopLink(): SavedDesktopLink | null {
  const activeId = getActiveDesktopLinkId();
  if (!activeId) return null;
  return readRawLinks().find((item) => item.id === activeId) ?? null;
}

export function isCrossOriginDesktopActive(): boolean {
  const active = getActiveDesktopLink();
  if (!active) return false;
  const pageOrigin = currentPageOrigin();
  return Boolean(active.origin && (!pageOrigin || active.origin !== pageOrigin));
}

export function setActiveDesktopLink(id: string | null): SavedDesktopLink | null {
  try {
    if (typeof localStorage !== "undefined") {
      if (id) localStorage.setItem(ACTIVE_LINK_ID_KEY, id);
      else localStorage.removeItem(ACTIVE_LINK_ID_KEY);
    }
  } catch {
    /* ignore */
  }
  emitLinkChange();
  return getActiveDesktopLink();
}

export function upsertSavedDesktopLink(
  input: Omit<SavedDesktopLink, "id" | "lastConnectedAt"> & {
    id?: string;
    lastConnectedAt?: string;
    activate?: boolean;
  },
): SavedDesktopLink {
  const cleanOrigin = input.origin.trim().replace(/\/+$/, "");
  const links = readRawLinks();
  const existingIdx = links.findIndex(
    (l) =>
      (input.id && l.id === input.id) ||
      (input.hostId && l.hostId === input.hostId && l.origin === cleanOrigin) ||
      l.origin === cleanOrigin,
  );
  const nowIso = input.lastConnectedAt ?? new Date().toISOString();
  const id =
    input.id ||
    (existingIdx >= 0 ? links[existingIdx].id : `desk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);
  const entry: SavedDesktopLink = {
    id,
    origin: cleanOrigin,
    desktopName: input.desktopName || cleanOrigin,
    hostId: input.hostId,
    hostTag: input.hostTag,
    deviceId: input.deviceId,
    deviceToken: input.deviceToken,
    ...(input.authMethod ? { authMethod: input.authMethod } : {}),
    lastConnectedAt: nowIso,
  };
  const next = [entry, ...links.filter((_, idx) => idx !== existingIdx)].slice(
    0,
    MAX_SAVED_LINKS,
  );
  writeRawLinks(next);
  if (input.activate !== false) {
    setActiveDesktopLink(entry.id);
  } else {
    emitLinkChange();
  }
  return entry;
}

export function removeSavedDesktopLink(id: string): SavedDesktopLink[] {
  const next = readRawLinks().filter((l) => l.id !== id);
  writeRawLinks(next);
  if (getActiveDesktopLinkId() === id) {
    setActiveDesktopLink(null);
  } else {
    emitLinkChange();
  }
  return next;
}

export function clearDesktopLinkToken(id: string): void {
  const links = readRawLinks();
  const idx = links.findIndex((l) => l.id === id);
  if (idx === -1) return;
  links[idx] = { ...links[idx], deviceToken: "" };
  writeRawLinks(links);
  emitLinkChange();
}

export function resolveApiUrl(
  path: string,
  targetOriginOverride?: string | null,
): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (!path.startsWith("/")) return path;
  const override = targetOriginOverride?.trim().replace(/\/+$/, "");
  if (override) return `${override}${path}`;
  const active = getActiveDesktopLink();
  if (!active || !active.origin) return path;
  const pageOrigin = currentPageOrigin();
  if (pageOrigin && active.origin === pageOrigin) return path;
  return `${active.origin}${path}`;
}

export function apiFetch(
  path: string,
  init: RequestInit = {},
  opts?: { targetOrigin?: string | null; bearerToken?: string | null; skipAuthHeader?: boolean },
): Promise<Response> {
  const active = getActiveDesktopLink();
  const url = resolveApiUrl(path, opts?.targetOrigin);
  const pageOrigin = currentPageOrigin();
  const isCrossOrigin =
    /^https?:\/\//i.test(url) &&
    (!pageOrigin || !url.startsWith(pageOrigin + "/"));

  const headers = new Headers(init.headers ?? {});
  const token =
    opts?.skipAuthHeader
      ? null
      : (opts?.bearerToken ??
          (!opts?.targetOrigin && active?.deviceToken
            ? active.deviceToken
            : null));

  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const nextInit: RequestInit = {
    ...init,
    headers,
    redirect: init.redirect ?? "error",
    credentials: isCrossOrigin
      ? "omit"
      : (init.credentials ?? "same-origin"),
    ...(isCrossOrigin ? { mode: "cors" as const } : {}),
  };

  return fetch(url, nextInit);
}
