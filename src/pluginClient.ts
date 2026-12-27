import { notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { lang, local } from "./i18n.ts";
import type {
  ArticleDetailResult,
  MailMessageDetail,
  MailMessageSummary,
  PlaceDetailResult,
  PlaceSearchItem,
  ProductDetailResult,
  ProductSearchItem,
  RoutePlanResult,
  SearchResultItem,
  WeatherForecastResult,
} from "./servicePluginTypes.ts";

export type PluginCallResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number };

export async function invokeZeroTokenPlugin<T = unknown>(
  pluginId: string,
  method: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<PluginCallResult<T>> {
  try {
    const combinedSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(20_000)])
      : AbortSignal.timeout(20_000);
    const res = await apiFetch("/api/plugins/invoke", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      body: JSON.stringify({ pluginId, method, op: "invoke", args }),
      signal: combinedSignal,
    });
    if (res.status === 401) {
      notifyAuthRequired();
      return {
        ok: false,
        status: 401,
        error: local("Sign-in required to load live details.", "需要登录后再获取详情。"),
      };
    }
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      data?: T;
      detail?: string;
      code?: string;
    };
    if (!res.ok || body.ok === false || body.data === undefined) {
      if (res.status === 403 || body.code === "plugin_disabled") {
        return {
          ok: false,
          status: res.status,
          error: local(
            "This service is turned off. Turn it on in Service Market to continue.",
            "该服务暂未开启，可在服务市场中开启后使用。",
          ),
        };
      }
      if (body.code === "not_configured") {
        return {
          ok: false,
          status: res.status,
          error: local(
            "Connect your account in Service Market to load this service.",
            "请先在服务市场中完成该服务的账号连接。",
          ),
        };
      }
      return {
        ok: false,
        status: res.status,
        error: local(
          "Could not load details right now. Please try again shortly.",
          "暂时无法获取详情，请稍后再试。",
        ),
      };
    }
    return { ok: true, data: body.data };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, error: "" };
    }
    return {
      ok: false,
      error: local(
        "Could not reach the service right now. Please try again shortly.",
        "服务连接暂时不可用，请稍后重试。",
      ),
    };
  }
}

export type ProductSearchResponse = {
  query: string;
  items: ProductSearchItem[];
  source: string;
  directLinks?: Record<string, string>;
};

export type PlaceSearchResponse = {
  query: string;
  items: PlaceSearchItem[];
  source: string;
};

export type ArticleSearchResponse = {
  query: string;
  items: SearchResultItem[];
  source?: string;
};

export type MailListResponse = {
  mailbox?: string;
  readOnly?: boolean;
  items: MailMessageSummary[];
  source?: string;
};

export const searchProductsZeroToken = (
  pluginId: "shopping-compare" | "cn-shopping" | "amazon-shopping",
  query: string,
  limit = 10,
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<ProductSearchResponse>(
    pluginId,
    "search_products",
    { query, limit },
    signal,
  );

export const fetchProductDetailZeroToken = (
  pluginId: "shopping-compare" | "cn-shopping" | "amazon-shopping",
  url: string,
  title?: string,
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<ProductDetailResult>(
    pluginId,
    "product_detail",
    { url, ...(title ? { title } : {}) },
    signal,
  );

export const searchPlacesZeroToken = (
  query: string,
  limit = 8,
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<PlaceSearchResponse>(
    "maps-routing",
    "search_places",
    { query, limit },
    signal,
  );

export const fetchPlaceDetailZeroToken = (
  args: { lat: number; lng: number; osmId?: string; osmType?: string; name: string },
  signal?: AbortSignal,
) => invokeZeroTokenPlugin<PlaceDetailResult>("maps-routing", "place_detail", args, signal);

export const planRouteZeroToken = (
  args: {
    from: { lat: number; lng: number };
    to: { lat: number; lng: number };
    mode: "driving" | "cycling" | "walking";
  },
  signal?: AbortSignal,
) => invokeZeroTokenPlugin<RoutePlanResult>("maps-routing", "plan_route", args, signal);

export const fetchWeatherZeroToken = (
  args: { lat?: number; lng?: number; city?: string; unit?: "C" | "F" },
  signal?: AbortSignal,
) => invokeZeroTokenPlugin<WeatherForecastResult>("weather", "forecast", args, signal);

export const searchArticlesZeroToken = (
  pluginId: "web-search" | "social-guides" | "wikipedia" | "arxiv",
  query: string,
  limit = 8,
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<ArticleSearchResponse>(
    pluginId,
    "search",
    { query, limit, ...(pluginId === "wikipedia" ? { lang } : {}) },
    signal,
  );

export const readArticleZeroToken = (
  pluginId: "web-search" | "social-guides" | "wikipedia" | "arxiv",
  args: { url?: string; title?: string; id?: string },
  signal?: AbortSignal,
) => {
  if (pluginId === "wikipedia") {
    return invokeZeroTokenPlugin<{
      title: string;
      description?: string;
      summary: string;
      url: string;
      source?: string;
    }>("wikipedia", "detail", { title: args.title || "", lang }, signal);
  }
  if (pluginId === "arxiv") {
    return invokeZeroTokenPlugin<{
      id?: string;
      title: string;
      summary?: string;
      authors?: string[];
      published?: string;
      url?: string;
      pdfUrl?: string;
    }>("arxiv", "detail", { id: args.id || "" }, signal);
  }
  return invokeZeroTokenPlugin<ArticleDetailResult>(
    pluginId,
    "read_article",
    { url: args.url || "" },
    signal,
  );
};

export const listMailMessagesZeroToken = (
  pluginId: "imap-mail" | "apple-mail-calendar",
  limit = 12,
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<MailListResponse>(
    pluginId,
    "list_messages",
    { limit },
    signal,
  );

export const readMailMessageZeroToken = (
  pluginId: "imap-mail" | "apple-mail-calendar",
  args: { uid?: number; id: string },
  signal?: AbortSignal,
) =>
  invokeZeroTokenPlugin<MailMessageDetail>(
    pluginId,
    "read_message",
    args,
    signal,
  );

// --- Pure multi-level drilldown stack with lossless ViewState snapshots ---

export type DrilldownListSnapshot = {
  filterText?: string;
  sort?: string;
  budget?: string;
  selectedIds?: string[];
  scrollTop: number;
};

export type DrilldownEntry<TLevel extends string, TPayload = undefined> = {
  level: TLevel;
  title: string;
  payload?: TPayload;
  savedSnapshot?: DrilldownListSnapshot;
};

export type DrilldownStack<TLevel extends string, TPayload = unknown> = readonly DrilldownEntry<
  TLevel,
  TPayload
>[];

export function createDrilldownStack<TLevel extends string, TPayload = unknown>(
  rootLevel: TLevel,
  rootTitle: string,
): DrilldownStack<TLevel, TPayload> {
  return [{ level: rootLevel, title: rootTitle }];
}

export function peekDrilldown<TLevel extends string, TPayload = unknown>(
  stack: DrilldownStack<TLevel, TPayload>,
): DrilldownEntry<TLevel, TPayload> {
  return stack[stack.length - 1];
}

export function pushDrilldown<TLevel extends string, TPayload = unknown>(
  stack: DrilldownStack<TLevel, TPayload>,
  next: { level: TLevel; title: string; payload?: TPayload },
  currentSnapshot?: DrilldownListSnapshot,
): DrilldownStack<TLevel, TPayload> {
  const clonedSnap = currentSnapshot
    ? {
        ...currentSnapshot,
        scrollTop: Number.isFinite(currentSnapshot.scrollTop)
          ? Math.max(0, currentSnapshot.scrollTop)
          : 0,
        selectedIds: currentSnapshot.selectedIds?.slice(),
      }
    : undefined;
  const updated = stack.map((entry, idx) =>
    idx === stack.length - 1 && clonedSnap
      ? { ...entry, savedSnapshot: clonedSnap }
      : entry,
  );
  const entry: DrilldownEntry<TLevel, TPayload> = {
    level: next.level,
    title: next.title,
    payload: next.payload,
  };
  if (updated.length >= 8) {
    return [...updated.slice(0, -1), entry];
  }
  return [...updated, entry];
}

export function popDrilldown<TLevel extends string, TPayload = unknown>(
  stack: DrilldownStack<TLevel, TPayload>,
): {
  stack: DrilldownStack<TLevel, TPayload>;
  restoredSnapshot?: DrilldownListSnapshot;
} {
  if (stack.length <= 1) return { stack };
  const next = stack.slice(0, -1);
  const top = next[next.length - 1];
  return {
    stack: next,
    restoredSnapshot: top?.savedSnapshot
      ? {
          ...top.savedSnapshot,
          selectedIds: top.savedSnapshot.selectedIds?.slice(),
        }
      : undefined,
  };
}

export function popDrilldownTo<TLevel extends string, TPayload = unknown>(
  stack: DrilldownStack<TLevel, TPayload>,
  index: number,
): {
  stack: DrilldownStack<TLevel, TPayload>;
  restoredSnapshot?: DrilldownListSnapshot;
} {
  if (index < 0 || index >= stack.length - 1) return { stack };
  const next = stack.slice(0, index + 1);
  const top = next[next.length - 1];
  return {
    stack: next,
    restoredSnapshot: top?.savedSnapshot
      ? {
          ...top.savedSnapshot,
          selectedIds: top.savedSnapshot.selectedIds?.slice(),
        }
      : undefined,
  };
}

export type DrilldownHistory<TLevel extends string, TPayload = unknown> = {
  stack: DrilldownStack<TLevel, TPayload>;
  forward: DrilldownStack<TLevel, TPayload>;
};

export function createDrilldownHistory<TLevel extends string, TPayload = unknown>(
  rootLevel: TLevel,
  rootTitle: string,
): DrilldownHistory<TLevel, TPayload> {
  return { stack: createDrilldownStack(rootLevel, rootTitle), forward: [] };
}

export function pushDrilldownHistory<TLevel extends string, TPayload = unknown>(
  history: DrilldownHistory<TLevel, TPayload>,
  next: { level: TLevel; title: string; payload?: TPayload },
  currentSnapshot?: DrilldownListSnapshot,
): DrilldownHistory<TLevel, TPayload> {
  return {
    stack: pushDrilldown(history.stack, next, currentSnapshot),
    forward: [],
  };
}

export function goBackDrilldownHistory<TLevel extends string, TPayload = unknown>(
  history: DrilldownHistory<TLevel, TPayload>,
  currentSnapshot?: DrilldownListSnapshot,
): {
  history: DrilldownHistory<TLevel, TPayload>;
  restoredSnapshot?: DrilldownListSnapshot;
  changed: boolean;
} {
  if (history.stack.length <= 1) return { history, changed: false };
  const top = history.stack[history.stack.length - 1];
  const savedTop: DrilldownEntry<TLevel, TPayload> = currentSnapshot
    ? {
        ...top,
        savedSnapshot: {
          ...currentSnapshot,
          scrollTop: Number.isFinite(currentSnapshot.scrollTop)
            ? Math.max(0, currentSnapshot.scrollTop)
            : 0,
          selectedIds: currentSnapshot.selectedIds?.slice(),
        },
      }
    : top;
  const { stack, restoredSnapshot } = popDrilldown(history.stack);
  return {
    history: {
      stack,
      forward: [savedTop, ...history.forward].slice(0, 12),
    },
    restoredSnapshot,
    changed: true,
  };
}

export function goForwardDrilldownHistory<TLevel extends string, TPayload = unknown>(
  history: DrilldownHistory<TLevel, TPayload>,
  currentSnapshot?: DrilldownListSnapshot,
): {
  history: DrilldownHistory<TLevel, TPayload>;
  restoredSnapshot?: DrilldownListSnapshot;
  changed: boolean;
} {
  if (history.forward.length === 0) return { history, changed: false };
  const [nextEntry, ...restForward] = history.forward;
  const updatedStack = history.stack.map((e, idx) =>
    idx === history.stack.length - 1 && currentSnapshot
      ? {
          ...e,
          savedSnapshot: {
            ...currentSnapshot,
            scrollTop: Number.isFinite(currentSnapshot.scrollTop)
              ? Math.max(0, currentSnapshot.scrollTop)
              : 0,
            selectedIds: currentSnapshot.selectedIds?.slice(),
          },
        }
      : e,
  );
  return {
    history: {
      stack: [...updatedStack, nextEntry],
      forward: restForward,
    },
    restoredSnapshot: nextEntry.savedSnapshot
      ? {
          ...nextEntry.savedSnapshot,
          selectedIds: nextEntry.savedSnapshot.selectedIds?.slice(),
        }
      : undefined,
    changed: true,
  };
}

export function jumpDrilldownHistory<TLevel extends string, TPayload = unknown>(
  history: DrilldownHistory<TLevel, TPayload>,
  index: number,
  currentSnapshot?: DrilldownListSnapshot,
): {
  history: DrilldownHistory<TLevel, TPayload>;
  restoredSnapshot?: DrilldownListSnapshot;
  changed: boolean;
} {
  if (index < 0 || index >= history.stack.length - 1) return { history, changed: false };
  const updatedStack = history.stack.map((e, idx) =>
    idx === history.stack.length - 1 && currentSnapshot
      ? {
          ...e,
          savedSnapshot: {
            ...currentSnapshot,
            scrollTop: Number.isFinite(currentSnapshot.scrollTop)
              ? Math.max(0, currentSnapshot.scrollTop)
              : 0,
            selectedIds: currentSnapshot.selectedIds?.slice(),
          },
        }
      : e,
  );
  const popped = updatedStack.slice(index + 1);
  const nextStack = updatedStack.slice(0, index + 1);
  const top = nextStack[nextStack.length - 1];
  return {
    history: {
      stack: nextStack,
      forward: [...popped, ...history.forward].slice(0, 12),
    },
    restoredSnapshot: top?.savedSnapshot
      ? {
          ...top.savedSnapshot,
          selectedIds: top.savedSnapshot.selectedIds?.slice(),
        }
      : undefined,
    changed: true,
  };
}

export function isSafeInlineImageSrc(src?: string): boolean {
  if (!src) return false;
  return src.startsWith("data:image/") || src.startsWith("blob:") || src.startsWith("/");
}

export function isSafeExternalHref(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function formatDistanceLabel(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} ${local("m", "米")}`;
  return `${(meters / 1000).toFixed(1)} ${local("km", "公里")}`;
}

export function formatDurationLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return local(`${mins} min`, `约 ${mins} 分钟`);
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0
    ? local(`${hrs} h ${rem} min`, `约 ${hrs} 小时 ${rem} 分钟`)
    : local(`${hrs} h`, `约 ${hrs} 小时`);
}
