import { lang } from "./i18n.ts";
import { apiFetch, getActiveDesktopLink } from "./desktopLinkClient.ts";

export type CompanionBootDeviceItem = {
  id: string;
  name: string;
  platform: "ios" | "android" | "mobile-web" | "desktop" | "unknown";
  createdAt: string;
  lastSeenAt: string;
  authMethod?: "pairing_code" | "ticket" | "approval_match" | "access_key";
};

export type CompanionBootInfoResponse = {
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
  device?: CompanionBootDeviceItem;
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
): Promise<CompanionBootInfoResponse | null> {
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
    return (await res.json()) as CompanionBootInfoResponse;
  } catch {
    return null;
  }
}
