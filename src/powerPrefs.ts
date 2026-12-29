import { local } from "./i18n.ts";

export const ENABLE_SNAPSHOTS_KEY = "personal-agent.enable-snapshots.1";
export const ENABLE_FORK_KEY = "personal-agent.enable-fork.1";
export const SHOW_CONTEXT_USAGE_KEY = "personal-agent.show-context-usage.1";

export const DEFAULT_SHOW_CONTEXT_USAGE = true;

export type PowerFeaturePrefs = {
  enableSnapshots: boolean;
  enableFork: boolean;
};

export const DEFAULT_POWER_FEATURE_PREFS: Readonly<PowerFeaturePrefs> = {
  enableSnapshots: false,
  enableFork: false,
};

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readEnableSnapshots(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(ENABLE_SNAPSHOTS_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeEnableSnapshots(
  enabled: boolean,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = defaultStorage(),
): void {
  try {
    if (!storage) return;
    if (enabled) storage.setItem(ENABLE_SNAPSHOTS_KEY, "1");
    else storage.removeItem(ENABLE_SNAPSHOTS_KEY);
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

export function readEnableFork(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(ENABLE_FORK_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeEnableFork(
  enabled: boolean,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = defaultStorage(),
): void {
  try {
    if (!storage) return;
    if (enabled) storage.setItem(ENABLE_FORK_KEY, "1");
    else storage.removeItem(ENABLE_FORK_KEY);
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

export function readShowContextUsage(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): boolean {
  try {
    const raw = storage?.getItem(SHOW_CONTEXT_USAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return DEFAULT_SHOW_CONTEXT_USAGE;
  } catch {
    return DEFAULT_SHOW_CONTEXT_USAGE;
  }
}

export function writeShowContextUsage(
  enabled: boolean,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = defaultStorage(),
): void {
  try {
    if (!storage) return;
    storage.setItem(SHOW_CONTEXT_USAGE_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

export function readPowerFeaturePrefs(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): PowerFeaturePrefs {
  return {
    enableSnapshots: readEnableSnapshots(storage),
    enableFork: readEnableFork(storage),
  };
}

export function getCommandPaletteSearchPlaceholder(
  enableSnapshots: boolean,
): string {
  return enableSnapshots
    ? local(
        "Search commands, items, and snapshots",
        "搜索命令、记录和快照",
      )
    : local("Search commands and items", "搜索命令和记录");
}

export function getHistoryEntryLabel(enableSnapshots: boolean): string {
  return enableSnapshots
    ? local("Snapshots & history", "快照与历史")
    : local("Session history", "历史会话");
}

/**
 * Filters a Command Palette action list according to progressive power-feature
 * toggles (`enableSnapshots`, `enableFork`).
 */
export function filterActionsByPowerPrefs<T extends { id: string }>(
  actions: readonly T[],
  prefs: PowerFeaturePrefs,
): T[] {
  return actions.filter((a) => {
    if (!prefs.enableFork && (a.id === "fork" || a.id === "forkSplit")) {
      return false;
    }
    if (!prefs.enableSnapshots && a.id.startsWith("bookmark:")) {
      return false;
    }
    return true;
  });
}
