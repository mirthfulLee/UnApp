import { lang } from "./i18n.ts";
import { notifyAuthRequired } from "./authClient.ts";
import {
  apiFetch,
  getActiveDesktopLink,
  normalizeDesktopLinkInput,
} from "./desktopLinkClient.ts";

export type CompanionAddressItem = {
  id: string;
  kind: "lan" | "tailscale" | "custom";
  interfaceName: string;
  ip: string;
  port: number;
  url: string;
};

export type CompanionAuthMethodItem =
  | "pairing_code"
  | "ticket"
  | "approval_match"
  | "access_key";

export type CompanionDeviceItem = {
  id: string;
  name: string;
  platform: "ios" | "android" | "mobile-web" | "desktop" | "unknown";
  createdAt: string;
  lastSeenAt: string;
  authMethod?: CompanionAuthMethodItem;
};

export type CompanionActivePairingInfo = {
  id: string;
  code: string;
  codeFormatted: string;
  expiresAt: string;
  expiresAtMs: number;
  ttlMs: number;
  pairUrl: string;
  qrSvg: string;
  selectedAddressId: string | null;
};

export type CompanionPendingMatchItem = {
  id: string;
  deviceName: string;
  platform: CompanionDeviceItem["platform"];
  matchCode: string;
  matchCodeFormatted: string;
  sourceAddress: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
};

export type CompanionChallengeInfo = {
  ok: true;
  protocol: "unapp-companion-v1";
  appName: "UnApp";
  desktopName: string;
  hostId: string;
  hostTag: string;
  challengeId: string;
  nonce: string;
  expiresAt: string;
  expiresAtMs: number;
  methods: Array<"approval_match" | "pairing_code" | "access_key">;
  hasAccessKey: boolean;
  pairingActive: boolean;
};

export type CompanionInfoResponse = {
  ok: boolean;
  mode: "desktop" | "companion";
  isDesktopHost: boolean;
  paired: boolean;
  requiresPairing: boolean;
  appName: string;
  desktopName?: string;
  hostId?: string;
  hostTag?: string;
  hasAccessKey?: boolean;
  device?: CompanionDeviceItem;
};

export type CompanionStatusResponse = {
  ok: boolean;
  enabled: boolean;
  listening: boolean;
  port: number;
  actualPort: number | null;
  externalUrl?: string;
  error: string | null;
  desktopName: string;
  hostId: string;
  hostTag: string;
  hasAccessKey: boolean;
  addresses: CompanionAddressItem[];
  activePairing: CompanionActivePairingInfo | null;
  pendingMatches: CompanionPendingMatchItem[];
  devices: CompanionDeviceItem[];
  detail?: string;
};

export type CompanionPairResponse =
  | {
      ok: true;
      device: CompanionDeviceItem;
      deviceToken: string;
      desktopName: string;
      hostId?: string;
      hostTag?: string;
    }
  | {
      ok: false;
      error:
        | "invalid_input"
        | "invalid_code"
        | "invalid_ticket"
        | "invalid_key"
        | "access_key_not_configured"
        | "challenge_expired"
        | "pairing_expired"
        | "pairing_locked"
        | "network";
      remainingAttempts?: number;
      invalidated?: boolean;
      retryAfterSec?: number;
    };

export type CompanionMatchRequestResponse =
  | {
      ok: true;
      requestId: string;
      pollToken: string;
      matchCode: string;
      matchCodeFormatted: string;
      expiresAt: string;
      expiresAtMs: number;
      hostId: string;
      hostTag: string;
      desktopName: string;
    }
  | {
      ok: false;
      error: "invalid_input" | "challenge_expired" | "pairing_locked" | "network";
      retryAfterSec?: number;
    };

export type CompanionMatchPollResponse =
  | {
      ok: true;
      state: "pending";
      expiresAtMs: number;
    }
  | {
      ok: true;
      state: "approved";
      device: CompanionDeviceItem;
      deviceToken: string;
      desktopName: string;
      hostId: string;
      hostTag: string;
    }
  | {
      ok: false;
      state: "denied" | "expired" | "error";
      error:
        | "invalid_input"
        | "invalid_poll_token"
        | "match_not_found"
        | "match_denied"
        | "match_expired"
        | "network";
    };

export type ProbeDesktopLinkResult =
  | {
      ok: true;
      origin: string;
      challenge: CompanionChallengeInfo;
      extractedTicket?: string;
    }
  | {
      ok: false;
      error:
        | "empty"
        | "invalid_url"
        | "unsupported_scheme"
        | "mixed_content"
        | "not_unapp"
        | "unreachable";
    };

export function isExplicitCompanionShellUrl(): boolean {
  try {
    if (typeof location === "undefined" || !location.search) return false;
    const v = new URLSearchParams(location.search).get("companion")?.trim();
    return v === "1" || v === "true";
  } catch {
    return false;
  }
}

export function readCompanionBootMeta(): boolean {
  try {
    if (typeof document !== "undefined") {
      if (
        document
          .querySelector('meta[name="unapp-companion"]')
          ?.getAttribute("content")
          ?.trim() === "1"
      ) {
        return true;
      }
    }
    if (typeof location !== "undefined" && location.search) {
      const qs = new URLSearchParams(location.search);
      if (qs.has("pair") || qs.get("companion") === "1" || qs.get("companion") === "true") {
        return true;
      }
    }
    if (getActiveDesktopLink() !== null) {
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function readUrlPairTicket(): string | null {
  try {
    if (typeof location === "undefined" || !location.search) return null;
    const raw = new URLSearchParams(location.search).get("pair")?.trim();
    return raw && raw.length >= 8 ? raw : null;
  } catch {
    return null;
  }
}

export function stripUrlPairTicket(): void {
  try {
    if (typeof location === "undefined" || typeof history === "undefined") return;
    const url = new URL(location.href);
    if (!url.searchParams.has("pair")) return;
    url.searchParams.delete("pair");
    const nextSearch = url.searchParams.toString();
    const clean = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    history.replaceState(null, "", clean);
  } catch {
    /* ignore */
  }
}

export async function fetchCompanionInfo(
  targetOrigin?: string | null,
  bearerToken?: string | null,
): Promise<CompanionInfoResponse | null> {
  try {
    const res = await apiFetch(
      "/api/companion/info",
      {
        method: "GET",
        headers: {
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        signal: AbortSignal.timeout(10000),
      },
      {
        targetOrigin,
        bearerToken,
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as CompanionInfoResponse;
  } catch {
    return null;
  }
}

export async function probeDesktopChallenge(
  targetOrigin?: string | null,
): Promise<
  | { ok: true; challenge: CompanionChallengeInfo }
  | { ok: false; error: "not_unapp" | "unreachable" }
> {
  try {
    const res = await apiFetch(
      "/api/companion/challenge",
      {
        method: "GET",
        headers: {
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        signal: AbortSignal.timeout(6000),
      },
      {
        targetOrigin,
        skipAuthHeader: true,
      },
    );
    if (!res.ok) {
      return { ok: false, error: "not_unapp" };
    }
    const data = (await res.json().catch(() => null)) as Partial<CompanionChallengeInfo> | null;
    if (
      !data ||
      data.ok !== true ||
      data.protocol !== "unapp-companion-v1" ||
      typeof data.hostId !== "string" ||
      !data.hostId ||
      typeof data.hostTag !== "string" ||
      data.hostTag.length !== 4 ||
      typeof data.challengeId !== "string" ||
      !data.challengeId ||
      typeof data.nonce !== "string" ||
      !data.nonce
    ) {
      return { ok: false, error: "not_unapp" };
    }
    return { ok: true, challenge: data as CompanionChallengeInfo };
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

export async function probeDesktopLinkInput(
  rawInput: string,
): Promise<ProbeDesktopLinkResult> {
  const normalized = normalizeDesktopLinkInput(rawInput);
  if (!normalized.ok) {
    return { ok: false, error: normalized.error };
  }
  let sawNotUnapp = false;
  for (const origin of normalized.candidates) {
    const probed = await probeDesktopChallenge(origin);
    if (probed.ok) {
      return {
        ok: true,
        origin,
        challenge: probed.challenge,
        ...(normalized.extractedTicket
          ? { extractedTicket: normalized.extractedTicket }
          : {}),
      };
    }
    if (probed.error === "not_unapp") sawNotUnapp = true;
  }
  return { ok: false, error: sawNotUnapp ? "not_unapp" : "unreachable" };
}

export async function submitCompanionPairing(
  payload: {
    ticket?: string;
    code?: string;
    challengeId?: string;
    proof?: string;
    deviceName?: string;
  },
  targetOrigin?: string | null,
): Promise<CompanionPairResponse> {
  try {
    const res = await apiFetch(
      "/api/companion/pair",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      },
      { targetOrigin, skipAuthHeader: true },
    );
    const data = (await res.json().catch(() => ({}))) as Partial<CompanionPairResponse>;
    if (res.ok && data.ok === true) {
      return data as Extract<CompanionPairResponse, { ok: true }>;
    }
    return {
      ok: false,
      error:
        data.ok === false && data.error
          ? data.error
          : res.status === 429
            ? "pairing_locked"
            : res.status === 410
              ? "pairing_expired"
              : "invalid_code",
      ...(data.ok === false && data.remainingAttempts !== undefined
        ? { remainingAttempts: data.remainingAttempts }
        : {}),
      ...(data.ok === false && data.invalidated ? { invalidated: true } : {}),
      ...(data.ok === false && data.retryAfterSec
        ? { retryAfterSec: data.retryAfterSec }
        : {}),
    };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function requestCompanionMatch(
  payload: { challengeId: string; deviceName?: string },
  targetOrigin?: string | null,
): Promise<CompanionMatchRequestResponse> {
  try {
    const res = await apiFetch(
      "/api/companion/match/request",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      },
      { targetOrigin, skipAuthHeader: true },
    );
    const data = (await res.json().catch(() => ({}))) as Partial<CompanionMatchRequestResponse>;
    if (res.ok && data.ok === true) {
      return data as Extract<CompanionMatchRequestResponse, { ok: true }>;
    }
    return {
      ok: false,
      error:
        data.ok === false && data.error
          ? data.error
          : res.status === 429
            ? "pairing_locked"
            : res.status === 410
              ? "challenge_expired"
              : "invalid_input",
      ...(data.ok === false && data.retryAfterSec
        ? { retryAfterSec: data.retryAfterSec }
        : {}),
    };
  } catch {
    return { ok: false, error: "network" };
  }
}

export async function pollCompanionMatch(
  payload: { requestId: string; pollToken: string },
  targetOrigin?: string | null,
): Promise<CompanionMatchPollResponse> {
  try {
    const res = await apiFetch(
      "/api/companion/match/poll",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      },
      { targetOrigin, skipAuthHeader: true },
    );
    const data = (await res.json().catch(() => ({}))) as Partial<CompanionMatchPollResponse>;
    if (res.ok && data.ok === true) {
      return data as Extract<CompanionMatchPollResponse, { ok: true }>;
    }
    return {
      ok: false,
      state:
        data.ok === false && data.state
          ? data.state
          : res.status === 403
            ? "denied"
            : "expired",
      error:
        data.ok === false && data.error
          ? data.error
          : res.status === 403
            ? "match_denied"
            : "match_expired",
    };
  } catch {
    return { ok: false, state: "error", error: "network" };
  }
}

export async function disconnectSelfCompanion(
  targetOrigin?: string | null,
  bearerToken?: string | null,
): Promise<boolean> {
  try {
    const res = await apiFetch(
      "/api/companion/disconnect",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Personal-Agent": "1",
          "X-UnApp-Language": lang,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10000),
      },
      { targetOrigin, bearerToken },
    );
    return res.ok;
  } catch {
    return false;
  }
}

// ==================== Desktop Host Management APIs (Always Same-Origin) ====================

export async function fetchCompanionStatus(): Promise<CompanionStatusResponse> {
  const res = await fetch("/api/companion/status", {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error("unauthorized");
  }
  const data = (await res.json().catch(() => ({}))) as CompanionStatusResponse;
  if (!res.ok) {
    throw new Error(data.detail || "Failed to load mobile connection status.");
  }
  return data;
}

export async function updateCompanionSettings(payload: {
  enabled?: boolean;
  port?: number;
  externalUrl?: string | null;
  accessKey?: string;
  clearAccessKey?: boolean;
}): Promise<CompanionStatusResponse> {
  const res = await fetch("/api/companion/settings", {
    method: "PUT",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error("unauthorized");
  }
  const data = (await res.json().catch(() => ({}))) as CompanionStatusResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(
      data.detail || "Unable to update mobile connection settings.",
    );
  }
  return data;
}

export async function createCompanionPairing(opts?: {
  addressId?: string;
}): Promise<{
  pairing: CompanionActivePairingInfo;
  addresses: CompanionAddressItem[];
}> {
  const res = await fetch("/api/companion/pairing", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify(opts?.addressId ? { addressId: opts.addressId } : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error("unauthorized");
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    pairing?: CompanionActivePairingInfo;
    addresses?: CompanionAddressItem[];
    detail?: string;
  };
  if (!res.ok || !data.pairing) {
    throw new Error(data.detail || "Unable to generate pairing code.");
  }
  return {
    pairing: data.pairing,
    addresses: data.addresses ?? [],
  };
}

export async function decideCompanionMatch(payload: {
  requestId: string;
  decision: "approve" | "deny";
}): Promise<{
  pendingMatches: CompanionPendingMatchItem[];
  devices: CompanionDeviceItem[];
}> {
  const res = await fetch("/api/companion/match/decide", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error("unauthorized");
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    pendingMatches?: CompanionPendingMatchItem[];
    devices?: CompanionDeviceItem[];
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(data.detail || "Unable to complete verification.");
  }
  return {
    pendingMatches: data.pendingMatches ?? [],
    devices: data.devices ?? [],
  };
}

export async function revokeCompanionDevice(
  deviceId: string,
): Promise<CompanionDeviceItem[]> {
  const res = await fetch(
    `/api/companion/devices/${encodeURIComponent(deviceId)}`,
    {
      method: "DELETE",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      signal: AbortSignal.timeout(10000),
    },
  );
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error("unauthorized");
  }
  const data = (await res.json().catch(() => ({}))) as {
    devices?: CompanionDeviceItem[];
  };
  if (!res.ok) {
    throw new Error("Unable to disconnect device.");
  }
  return data.devices ?? [];
}
