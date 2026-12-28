import { smartTruncate } from "./smartTruncate.ts";

export type PAppRouteScreen = "home" | "detail" | "route" | "reader" | "compare" | string;
export type PAppRouteTravelMode = "driving" | "cycling" | "walking";
export type PAppRouteEntry = {
  kind: PAppRouteScreen;
  title: string;
  key: string;
  itemId?: string;
  url?: string;
  excerpt?: string;
  travelMode?: PAppRouteTravelMode;
  itemIds?: string[];
  scrollTop?: number;
  params?: Record<string, string | number | boolean>;
};
export type PAppRouteHistory = { entries: PAppRouteEntry[]; index: number };
export type PAppActiveRouteSummary = {
  screen: string;
  title: string;
  itemId?: string;
  mode?: PAppRouteTravelMode;
  breadcrumbs: string[];
  canGoBack: boolean;
  canGoForward: boolean;
};
export type PAppRouteCapabilities = { canGoBack: boolean; canGoForward: boolean };
export type PAppRouteHandle = PAppRouteCapabilities & {
  goBack: () => boolean;
  goForward: () => boolean;
  activeScreen?: string;
  activeTitle?: string;
};

export const MAX_PAPP_ROUTE_HISTORY = 24;
const CTRL_RE = /[\p{Cc}\p{Cf}<>]/gu;
const SCREEN_ID_RE = /^[a-z][a-zA-Z0-9_-]{0,31}$/;
const cleanTitle = (raw: string | undefined, fb: string) =>
  smartTruncate((raw ?? "").replace(CTRL_RE, "").replace(/\s+/g, " ").trim(), 48) || fb;
const cleanScroll = (v?: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
const clampIdx = (len: number, idx: number) => Math.max(0, Math.min(len - 1, idx));

export function buildRouteEntryKey(input: Omit<PAppRouteEntry, "key"> & { key?: string }): string {
  if (input.key?.trim()) return input.key.trim().slice(0, 120);
  if (input.kind === "home") return "home";
  if (input.kind === "detail" || input.kind === "route") return `${input.kind}:${input.itemId ?? ""}`;
  if (input.kind === "reader") return `reader:${input.url ?? input.itemId ?? input.title}`;
  if (input.kind === "compare") return `compare:${[...(input.itemIds ?? [])].sort().join(",")}`;
  return `${input.kind}:${input.itemId ?? input.url ?? input.title}`;
}

const cloneEntry = (e: PAppRouteEntry): PAppRouteEntry => ({
  ...e,
  ...(e.itemIds ? { itemIds: e.itemIds.slice() } : {}),
  ...(e.params ? { params: { ...e.params } } : {}),
  scrollTop: cleanScroll(e.scrollTop),
});

export const createPAppRouteHistory = (rootTitle = "Overview"): PAppRouteHistory => ({
  entries: [{ kind: "home", title: cleanTitle(rootTitle, "Overview"), key: "home", scrollTop: 0 }],
  index: 0,
});

export function normalizePAppRouteHistory(raw: unknown, rootTitle = "Overview"): PAppRouteHistory {
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { entries?: unknown; index?: unknown }) : null;
  if (!rec || !Array.isArray(rec.entries) || !rec.entries.length) return createPAppRouteHistory(rootTitle);
  const entries: PAppRouteEntry[] = [];
  for (const item of rec.entries.slice(0, MAX_PAPP_ROUTE_HISTORY)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    const kind = typeof e.kind === "string" && SCREEN_ID_RE.test(e.kind) ? e.kind : "home";
    const title = cleanTitle(typeof e.title === "string" ? e.title : undefined, kind === "home" ? rootTitle : kind);
    const travelMode = e.travelMode === "driving" || e.travelMode === "cycling" || e.travelMode === "walking" ? e.travelMode : undefined;
    const itemIds = Array.isArray(e.itemIds)
      ? e.itemIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 12)
      : undefined;
    const base: Omit<PAppRouteEntry, "key"> & { key?: string } = {
      kind,
      title,
      ...(typeof e.key === "string" ? { key: e.key } : {}),
      ...(typeof e.itemId === "string" && e.itemId.trim() ? { itemId: e.itemId.trim().slice(0, 48) } : {}),
      ...(typeof e.url === "string" && e.url.trim() ? { url: e.url.trim().slice(0, 400) } : {}),
      ...(typeof e.excerpt === "string" && e.excerpt.trim() ? { excerpt: e.excerpt.trim().slice(0, 400) } : {}),
      ...(travelMode ? { travelMode } : {}),
      ...(itemIds?.length ? { itemIds } : {}),
      scrollTop: cleanScroll(typeof e.scrollTop === "number" ? e.scrollTop : 0),
    };
    entries.push({ ...base, key: buildRouteEntryKey(base) });
  }
  if (!entries.length) return createPAppRouteHistory(rootTitle);
  if (entries[0].kind !== "home") entries.unshift({ kind: "home", title: cleanTitle(rootTitle, "Overview"), key: "home", scrollTop: 0 });
  const rawIdx = typeof rec.index === "number" && Number.isInteger(rec.index) ? rec.index : entries.length - 1;
  return { entries, index: clampIdx(entries.length, rawIdx) };
}

export const currentPAppRoute = (h: PAppRouteHistory): PAppRouteEntry =>
  h.entries[h.index] ?? h.entries[0] ?? { kind: "home", title: "Overview", key: "home", scrollTop: 0 };
export const canGoBackRoute = (h: PAppRouteHistory): boolean => h.index > 0;
export const canGoForwardRoute = (h: PAppRouteHistory): boolean => h.index < h.entries.length - 1;
export const routeBreadcrumbs = (h: PAppRouteHistory) => {
  const end = clampIdx(h.entries.length, h.index);
  return h.entries.slice(0, end + 1).map((entry, index) => ({ entry, index, isCurrent: index === end }));
};

export function pushPAppRoute(
  h: PAppRouteHistory,
  nextInput: Omit<PAppRouteEntry, "key"> & { key?: string },
  opts?: { outgoingScrollTop?: number },
): PAppRouteHistory {
  const entries = h.entries.map(cloneEntry);
  const idx = clampIdx(entries.length, h.index);
  if (entries[idx] && opts?.outgoingScrollTop !== undefined) entries[idx].scrollTop = cleanScroll(opts.outgoingScrollTop);
  const next: PAppRouteEntry = {
    ...nextInput,
    title: cleanTitle(nextInput.title, nextInput.kind),
    key: buildRouteEntryKey(nextInput),
    ...(nextInput.itemIds ? { itemIds: Array.from(new Set(nextInput.itemIds)) } : {}),
    ...(nextInput.params ? { params: { ...nextInput.params } } : {}),
    scrollTop: cleanScroll(nextInput.scrollTop),
  };
  if (entries[idx]?.key === next.key) {
    entries[idx] = { ...entries[idx], ...next, scrollTop: entries[idx].scrollTop ?? 0 };
    return { entries, index: idx };
  }
  const truncated = entries.slice(0, idx + 1);
  truncated.push(next);
  while (truncated.length > MAX_PAPP_ROUTE_HISTORY) truncated.splice(1, 1);
  return { entries: truncated, index: truncated.length - 1 };
}

function moveRouteIndex(
  h: PAppRouteHistory,
  targetIndex: number,
  opts?: { outgoingScrollTop?: number },
): { history: PAppRouteHistory; entry: PAppRouteEntry; changed: boolean } {
  const idx = clampIdx(h.entries.length, h.index);
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= h.entries.length || targetIndex === idx) {
    return { history: h, entry: currentPAppRoute(h), changed: false };
  }
  const entries = h.entries.map(cloneEntry);
  if (opts?.outgoingScrollTop !== undefined) entries[idx].scrollTop = cleanScroll(opts.outgoingScrollTop);
  return { history: { entries, index: targetIndex }, entry: entries[targetIndex], changed: true };
}

export const goBackPAppRoute = (h: PAppRouteHistory, opts?: { outgoingScrollTop?: number }) =>
  moveRouteIndex(h, clampIdx(h.entries.length, h.index) - 1, opts);
export const goForwardPAppRoute = (h: PAppRouteHistory, opts?: { outgoingScrollTop?: number }) =>
  moveRouteIndex(h, clampIdx(h.entries.length, h.index) + 1, opts);
export const jumpToPAppBreadcrumb = (h: PAppRouteHistory, targetIndex: number, opts?: { outgoingScrollTop?: number }) =>
  moveRouteIndex(h, targetIndex, opts);

export function updateCurrentPAppRoute(h: PAppRouteHistory, patch: Partial<Omit<PAppRouteEntry, "kind">>): PAppRouteHistory {
  const entries = h.entries.map(cloneEntry);
  const idx = clampIdx(entries.length, h.index);
  const cur = entries[idx];
  if (!cur) return h;
  const merged = { ...cur, ...patch, title: cleanTitle(patch.title ?? cur.title, cur.kind) };
  entries[idx] = { ...merged, key: buildRouteEntryKey(merged) };
  return { entries, index: idx };
}

export function reconcilePAppRouteHistory(h: PAppRouteHistory, validIds: ReadonlySet<string>): PAppRouteHistory {
  const kept: PAppRouteEntry[] = [];
  let newIdx = 0;
  for (let i = 0; i < h.entries.length; i += 1) {
    const e = h.entries[i];
    if ((e.kind === "detail" || e.kind === "route") && e.itemId && !validIds.has(e.itemId)) continue;
    if (e.kind === "compare" && e.itemIds) {
      const nextIds = e.itemIds.filter((id) => validIds.has(id));
      if (nextIds.length < 2) continue;
      kept.push({ ...cloneEntry(e), itemIds: nextIds });
    } else kept.push(cloneEntry(e));
    if (i <= h.index) newIdx = kept.length - 1;
  }
  return kept.length ? { entries: kept, index: clampIdx(kept.length, newIdx) } : createPAppRouteHistory(h.entries[0]?.title);
}

export function summarizeActiveRoute(
  h: PAppRouteHistory,
  fallbackRoute?: { itemId: string; mode: PAppRouteTravelMode } | null,
): PAppActiveRouteSummary {
  const active = currentPAppRoute(h);
  const itemId = active.itemId ?? (active.kind === "route" ? fallbackRoute?.itemId : undefined);
  const mode = active.travelMode ?? (active.kind === "route" ? fallbackRoute?.mode : undefined);
  return {
    screen: active.kind,
    title: active.title,
    ...(itemId ? { itemId } : {}),
    ...(mode ? { mode } : {}),
    breadcrumbs: routeBreadcrumbs(h).map((b) => b.entry.title),
    canGoBack: canGoBackRoute(h),
    canGoForward: canGoForwardRoute(h),
  };
}
