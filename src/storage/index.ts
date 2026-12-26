import { currentId, purgePaLocalStorage } from "../identity.ts";
import type { Workspace } from "../model.ts";
import { standardSoul } from "../personal.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  type MigrationReport,
  type SaveResult,
  type StorageAdapter,
  type StorageKey,
  type StorageStatus,
  type StoredWorkspaceEnvelope,
} from "./adapter.ts";
import { BrowserStorageAdapter } from "./browser.ts";
import { ServerStorageAdapter, type FetchLike } from "./server.ts";

export * from "./adapter.ts";
export { BrowserStorageAdapter } from "./browser.ts";
export { ServerStorageAdapter } from "./server.ts";
export { collectBrowserMigrationPayload, migrateBrowserToServer } from "./migrate.ts";

export type StoragePreference = "auto" | "sqlite" | "browser";
export const STORAGE_MODE_KEY = "personal-agent.storage-mode.1";

const SAFE_SCOPE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const parsePref = (raw: string | null | undefined): StoragePreference | undefined => {
  const v = raw?.trim().toLowerCase();
  return v === "sqlite" || v === "server"
    ? "sqlite"
    : v === "browser" || v === "local"
      ? "browser"
      : undefined;
};

export function resolveStorageConfig(): {
  preference: StoragePreference;
  scopeId: string;
  explicitScope: boolean;
} {
  let preference: StoragePreference = "auto";
  let scopeId = DEFAULT_SCOPE_ID;
  let explicitScope = false;

  try {
    if (typeof location !== "undefined" && location.search) {
      const params = new URLSearchParams(location.search);
      preference = parsePref(params.get("storage")) ?? preference;
      const rawScope = params.get("scope")?.trim();
      if (rawScope && SAFE_SCOPE_RE.test(rawScope)) {
        scopeId = rawScope;
        explicitScope = true;
      }
    }
  } catch {
    /* ignore */
  }

  try {
    const g = globalThis as unknown as {
      __UNAPP_STORAGE__?: string;
      __UNAPP_STORAGE_SCOPE__?: string;
    };
    if (preference === "auto" && typeof g.__UNAPP_STORAGE__ === "string") {
      preference = parsePref(g.__UNAPP_STORAGE__) ?? preference;
    }
    if (
      scopeId === DEFAULT_SCOPE_ID &&
      typeof g.__UNAPP_STORAGE_SCOPE__ === "string" &&
      SAFE_SCOPE_RE.test(g.__UNAPP_STORAGE_SCOPE__)
    ) {
      scopeId = g.__UNAPP_STORAGE_SCOPE__;
    }
  } catch {
    /* ignore */
  }

  try {
    if (
      preference === "auto" &&
      typeof localStorage !== "undefined" &&
      localStorage.getItem(STORAGE_MODE_KEY) === "sqlite"
    ) {
      preference = "sqlite";
    }
  } catch {
    /* ignore */
  }

  return { preference, scopeId, explicitScope };
}

/**
 * Returns true if a Workspace contains user-authored data (tasks, events, goal,
 * scenes, or personal memory) so automatic background hydration never overwrites
 * non-empty local browser data with an empty remote snapshot.
 */
export function hasMeaningfulWorkspaceData(ws: Workspace | null | undefined): boolean {
  if (!ws || typeof ws !== "object") return false;
  if (Array.isArray(ws.tasks) && ws.tasks.length > 0) return true;
  if (Array.isArray(ws.events) && ws.events.length > 0) return true;
  if (typeof ws.goal === "string" && ws.goal.trim().length > 0) return true;
  const personal = ws.personal;
  if (personal && typeof personal === "object") {
    if (Array.isArray(personal.scenes) && personal.scenes.length > 0) return true;
    const pMem = personal.personal;
    if (pMem && typeof pMem === "object") {
      if (Array.isArray(pMem.prefs) && pMem.prefs.length > 0) return true;
      if (pMem.soul && !standardSoul(pMem.soul)) return true;
      if (
        pMem.evolution &&
        Array.isArray(pMem.evolution.current) &&
        pMem.evolution.current.length > 0
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Decides whether a workspace snapshot should be persisted to `/api/workspace/state`
 * SQLite. Distinguishes:
 * - Initial startup BEFORE server hydration completes (`hydrated: false`): MUST NOT
 *   overwrite non-empty server DB state with an empty initial workspace.
 * - Hydrated session where the user intentionally deleted all PApps (`userMutated`
 *   or `forceEmpty`): MUST persist the empty workspace immediately so browser reload
 *   never resurrects deleted PApps from SQLite.
 */
export function shouldPersistWorkspaceToServer(
  ws: Workspace | null | undefined,
  opts: {
    hydrated: boolean;
    userMutated: boolean;
    forceEmpty?: boolean;
  },
): boolean {
  if (!ws || !Array.isArray(ws.tasks) || !Array.isArray(ws.events)) return false;
  if (!opts.hydrated) return false;
  if (opts.forceEmpty || opts.userMutated) return true;
  return hasMeaningfulWorkspaceData(ws);
}

export type StorageControllerState = {
  mode: "browser" | "server";
  scopeId: string;
  paId: string;
  serverAvailable: boolean;
  serverEnabled: boolean;
  version: number;
  conflict: boolean;
};

export type StorageControllerOptions = {
  paId?: string;
  scopeId?: string;
  preference?: StoragePreference;
  fetchImpl?: FetchLike;
  baseUrl?: string;
};

export class StorageController {
  private readonly paId: string;
  private readonly explicitScopeId?: string;
  private readonly explicitPreference?: StoragePreference;
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl?: string;
  private browser: BrowserStorageAdapter;
  private server: ServerStorageAdapter;
  private activeAdapter: StorageAdapter;
  private state: StorageControllerState;
  private listeners = new Set<(state: StorageControllerState) => void>();
  private initialized = false;

  constructor(opts: StorageControllerOptions = {}) {
    const resolved = resolveStorageConfig();
    this.paId = opts.paId ?? currentId;
    this.explicitScopeId = opts.scopeId;
    this.explicitPreference = opts.preference;
    this.fetchImpl = opts.fetchImpl;
    this.baseUrl = opts.baseUrl;
    const scopeId = opts.scopeId ?? resolved.scopeId;
    const baseKey: StorageKey = {
      scopeId,
      paId: this.paId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    };
    this.browser = new BrowserStorageAdapter(baseKey);
    this.server = new ServerStorageAdapter({
      ...baseKey,
      fallback: this.browser,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      ...(this.baseUrl ? { baseUrl: this.baseUrl } : {}),
    });
    this.activeAdapter = this.browser;
    this.state = {
      mode: "browser",
      scopeId,
      paId: this.paId,
      serverAvailable: false,
      serverEnabled: false,
      version: 0,
      conflict: false,
    };
  }

  get adapter(): StorageAdapter {
    return this.activeAdapter;
  }
  get snapshot(): StorageControllerState {
    return { ...this.state };
  }

  subscribe(fn: (state: StorageControllerState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.snapshot;
    for (const fn of this.listeners) fn(snap);
  }

  private setBrowserMode(): void {
    this.activeAdapter = this.browser;
    this.state.mode = "browser";
  }

  private setStoragePrefFlag(enabled: boolean): void {
    try {
      if (typeof localStorage === "undefined") return;
      if (enabled) localStorage.setItem(STORAGE_MODE_KEY, "sqlite");
      else localStorage.removeItem(STORAGE_MODE_KEY);
    } catch {
      /* ignore */
    }
  }

  private rebuildAdapters(scopeId: string): StorageKey {
    const baseKey: StorageKey = {
      scopeId,
      paId: this.paId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    };
    this.browser = new BrowserStorageAdapter(baseKey);
    this.server = new ServerStorageAdapter({
      ...baseKey,
      fallback: this.browser,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      ...(this.baseUrl ? { baseUrl: this.baseUrl } : {}),
    });
    return baseKey;
  }

  /**
   * Automatically activates silent background SQLite persistence whenever the
   * local server reports `available: true`, strictly partitioned by `paId`:
   * - If SQLite has meaningful state for this PA, hydrates from SQLite.
   * - If SQLite has no state (or only an empty snapshot) while local browser
   *   storage already has non-empty data for this PA, safely uploads local
   *   data to SQLite once and NEVER overwrites non-empty local data with empty state.
   */
  private async connectAndHydrate(
    baseKey: StorageKey,
  ): Promise<StoredWorkspaceEnvelope | null> {
    const status = await this.server.checkStatus(baseKey.scopeId);
    if (!status?.available) {
      this.setBrowserMode();
      this.state.serverAvailable = false;
      this.state.serverEnabled = false;
      this.emit();
      return null;
    }

    this.state.serverAvailable = true;
    this.state.serverEnabled = status.enabled;

    const env = await this.server.loadWorkspace(baseKey);
    if (env.source !== "server") {
      this.setBrowserMode();
      this.emit();
      return null;
    }

    this.activeAdapter = this.server;
    this.state.mode = "server";
    this.state.version = env.version;

    const serverHasData =
      env.exists && hasMeaningfulWorkspaceData(env.workspace);

    if (serverHasData) {
      this.state.serverEnabled = true;
      this.emit();
      return env;
    }

    const localEnv = await this.browser.loadWorkspace(baseKey);
    const localHasData = hasMeaningfulWorkspaceData(localEnv.workspace);
    const localHasAux = Boolean(localEnv.uiChoices || localEnv.harness);

    if (localHasData || (!env.exists && localHasAux)) {
      if (localEnv.workspace && Array.isArray(localEnv.workspace.tasks) && Array.isArray(localEnv.workspace.events)) {
        const pushRes = await this.server.saveWorkspace(localEnv.workspace, {
          ...baseKey,
          expectedVersion: env.version,
          ...(localEnv.uiChoices !== null && localEnv.uiChoices !== undefined
            ? { uiChoices: localEnv.uiChoices }
            : {}),
          activate: true,
        });
        if (pushRes.ok && pushRes.source === "server") {
          this.state.version = pushRes.version;
          this.state.serverEnabled = true;
        }
      } else if (localEnv.uiChoices !== null && localEnv.uiChoices !== undefined) {
        const pushRes = await this.server.saveUiChoices(localEnv.uiChoices, {
          ...baseKey,
          expectedVersion: env.version,
        });
        if (pushRes.ok && pushRes.source === "server") {
          this.state.version = pushRes.version;
        }
      }
      if (localEnv.harness !== null && localEnv.harness !== undefined) {
        const pushRes = await this.server.saveHarness(localEnv.harness, {
          ...baseKey,
        });
        if (pushRes.ok && pushRes.source === "server") {
          this.state.version = pushRes.version;
        }
      }
      this.emit();
      return null;
    }

    // Server has a non-empty aux record (uiChoices/harness) or empty workspace while local is also empty
    if (env.exists && (env.uiChoices || env.harness)) {
      this.state.serverEnabled = true;
      this.emit();
      return env;
    }

    this.emit();
    return null;
  }

  async init(): Promise<StoredWorkspaceEnvelope | null> {
    if (this.initialized) return null;
    this.initialized = true;
    const resolved = resolveStorageConfig();
    const preference = this.explicitPreference ?? resolved.preference;
    const scopeId = this.explicitScopeId ?? resolved.scopeId;
    this.state.scopeId = scopeId;
    const baseKey = this.rebuildAdapters(scopeId);

    // Honor explicit browser-only opt-out (`?storage=browser`).
    if (preference === "browser") {
      this.setBrowserMode();
      this.emit();
      return null;
    }

    return this.connectAndHydrate(baseKey);
  }

  async applyUnifiedScope(
    scopeId: string,
  ): Promise<StoredWorkspaceEnvelope | null> {
    if (!SAFE_SCOPE_RE.test(scopeId)) return null;
    this.initialized = true;
    this.state.scopeId = scopeId;
    const baseKey = this.rebuildAdapters(scopeId);
    return this.connectAndHydrate(baseKey);
  }

  private async runServerSave(
    op: () => Promise<SaveResult>,
    allowBrowserFallback = false,
  ): Promise<SaveResult | null> {
    if (this.state.mode !== "server") return null;
    const res = await op();
    if (res.ok) {
      this.state.version = res.version;
      this.state.conflict = false;
      if (res.source === "server") this.state.serverEnabled = true;
      if (allowBrowserFallback && res.source === "browser") this.setBrowserMode();
      this.emit();
    } else if (res.conflict) {
      this.state.conflict = true;
      this.emit();
    }
    return res;
  }

  persistWorkspace = (workspace: Workspace) =>
    this.runServerSave(
      () =>
        this.server.saveWorkspace(workspace, {
          ...(this.state.version === 0 || !this.state.serverEnabled
            ? { activate: true }
            : {}),
        }),
      true,
    );
  persistUiChoices = (choices: unknown) =>
    this.runServerSave(() => this.server.saveUiChoices(choices));
  persistHarness = (harness: unknown) =>
    this.runServerSave(() => this.server.saveHarness(harness));

  async deletePaWorkspace(paId: string): Promise<void> {
    purgePaLocalStorage(paId);
    if (this.state.serverAvailable || this.state.mode === "server") {
      await this.server.deletePaWorkspace(paId, this.state.scopeId);
    }
  }

  async probeServer(): Promise<StorageStatus | null> {
    const status = await this.server.checkStatus(this.state.scopeId);
    this.state.serverAvailable = Boolean(status?.available);
    this.state.serverEnabled = Boolean(status?.enabled);
    this.emit();
    return status;
  }

  async migrateToServer(): Promise<MigrationReport> {
    const { migrateBrowserToServer } = await import("./migrate.ts");
    const report = await migrateBrowserToServer({
      scopeId: this.state.scopeId,
      paId: this.paId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
      activate: true,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      ...(this.baseUrl ? { baseUrl: this.baseUrl } : {}),
    });
    if (report.ok) {
      this.server.setVersion(report.version);
      this.activeAdapter = this.server;
      this.state.mode = "server";
      this.state.serverAvailable = true;
      this.state.serverEnabled = true;
      this.state.version = report.version;
      this.state.conflict = false;
      this.setStoragePrefFlag(true);
      this.emit();
    }
    return report;
  }

  async setServerMode(enabled: boolean, currentWorkspace?: Workspace): Promise<boolean> {
    const status = await this.server.setServerEnabled(enabled, this.state.scopeId);
    if (!status) return false;
    this.state.serverAvailable = status.available;
    this.state.serverEnabled = status.enabled;
    if (enabled) {
      this.activeAdapter = this.server;
      this.state.mode = "server";
      const loaded = await this.server.loadWorkspace();
      this.state.version = loaded.version;
      if (!loaded.exists && currentWorkspace) {
        const res = await this.server.saveWorkspace(currentWorkspace, {
          activate: true,
        });
        if (res.ok) this.state.version = res.version;
      }
    } else {
      this.setBrowserMode();
      this.state.conflict = false;
    }
    this.setStoragePrefFlag(enabled);
    this.emit();
    return true;
  }
}

export function createStorageController(
  opts: StorageControllerOptions = {},
): StorageController {
  return new StorageController(opts);
}

export const storageController = new StorageController();
