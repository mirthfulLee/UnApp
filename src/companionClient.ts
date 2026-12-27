import { lang } from "./i18n.ts";
import { notifyAuthRequired } from "./authClient.ts";

export type CompanionAddressItem = {
  id: string;
  kind: "lan" | "tailscale";
  interfaceName: string;
  ip: string;
  port: number;
  url: string;
};

export type CompanionDeviceItem = {
  id: string;
  name: string;
  platform: "ios" | "android" | "mobile-web" | "desktop" | "unknown";
  createdAt: string;
  lastSeenAt: string;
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

export type CompanionInfoResponse = {
  ok: boolean;
  mode: "desktop" | "companion";
  isDesktopHost: boolean;
  paired: boolean;
  requiresPairing: boolean;
  appName: string;
  desktopName?: string;
  device?: CompanionDeviceItem;
};

export type CompanionStatusResponse = {
  ok: boolean;
  enabled: boolean;
  listening: boolean;
  port: number;
  actualPort: number | null;
  error: string | null;
  desktopName: string;
  addresses: CompanionAddressItem[];
  activePairing: CompanionActivePairingInfo | null;
  devices: CompanionDeviceItem[];
  detail?: string;
};

export type CompanionPairResponse =
  | {
      ok: true;
      device: CompanionDeviceItem;
      deviceToken: string;
      desktopName: string;
    }
  | {
      ok: false;
      error:
        | "invalid_input"
        | "invalid_code"
        | "invalid_ticket"
        | "pairing_expired"
        | "pairing_locked"
        | "network";
      remainingAttempts?: number;
      invalidated?: boolean;
      retryAfterSec?: number;
    };

export function readCompanionBootMeta(): boolean {
  try {
    if (typeof document === "undefined") return false;
    if (
      document
        .querySelector('meta[name="unapp-companion"]')
        ?.getAttribute("content")
        ?.trim() === "1"
    ) {
      return true;
    }
    if (typeof location !== "undefined" && location.search) {
      return new URLSearchParams(location.search).has("pair");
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

export async function fetchCompanionInfo(): Promise<CompanionInfoResponse | null> {
  try {
    const res = await fetch("/api/companion/info", {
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
    return (await res.json()) as CompanionInfoResponse;
  } catch {
    return null;
  }
}

export async function submitCompanionPairing(payload: {
  ticket?: string;
  code?: string;
  deviceName?: string;
}): Promise<CompanionPairResponse> {
  try {
    const res = await fetch("/api/companion/pair", {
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

export async function disconnectSelfCompanion(): Promise<boolean> {
  try {
    const res = await fetch("/api/companion/disconnect", {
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
