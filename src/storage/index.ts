import { currentId } from "../identity.ts";
import type { Workspace } from "../model.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  type MigrationReport,
  type SaveResult,
  type StorageAdapter,
  type StorageStatus,
  type StoredWorkspaceEnvelope,
} from "./adapter.ts";
import { BrowserStorageAdapter } from "./browser.ts";
import { ServerStorageAdapter } from "./server.ts";
import { migrateBrowserToServer } from "./migrate.ts";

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

export type StorageControllerState = {
  mode: "browser" | "server";
  scopeId: string;
  paId: string;
  serverAvailable: boolean;
  serverEnabled: boolean;
  version: number;
  conflict: boolean;
};

class StorageController {
  private browser: BrowserStorageAdapter;
  private server: ServerStorageAdapter;
  private activeAdapter: StorageAdapter;
  private state: StorageControllerState;
  private listeners = new Set<(state: StorageControllerState) => void>();
  private initialized = false;

  constructor() {
    const { scopeId } = resolveStorageConfig();
    const baseKey = {
      scopeId,
      paId: currentId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    };
    this.browser = new BrowserStorageAdapter(baseKey);
    this.server = new ServerStorageAdapter({
      ...baseKey,
      fallback: this.browser,
    });
    this.activeAdapter = this.browser;
    this.state = {
      mode: "browser",
      scopeId,
      paId: currentId,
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

  async init(): Promise<StoredWorkspaceEnvelope | null> {
    if (this.initialized) return null;
    this.initialized = true;
    const { preference, scopeId, explicitScope } = resolveStorageConfig();
    this.state.scopeId = scopeId;
    const baseKey = { scopeId, paId: currentId, workspaceKey: DEFAULT_WORKSPACE_KEY };
    this.browser = new BrowserStorageAdapter(baseKey);
    this.server = new ServerStorageAdapter({ ...baseKey, fallback: this.browser });
    // Keep plain browser-only loads zero-network unless SQLite or explicit scope is requested.
    if (preference === "browser" || (preference === "auto" && !explicitScope)) {
      this.setBrowserMode();
      this.emit();
      return null;
    }

    const status = await this.server.checkStatus(scopeId);
    if (!status?.available) {
      this.setBrowserMode();
      this.state.serverAvailable = false;
      this.state.serverEnabled = false;
      this.emit();
      return null;
    }

    this.state.serverAvailable = true;
    this.state.serverEnabled = status.enabled;
    if (preference !== "sqlite" && !status.enabled) {
      this.setBrowserMode();
      this.emit();
      return null;
    }

    this.activeAdapter = this.server;
    this.state.mode = "server";
    const env = await this.server.loadWorkspace({
      scopeId,
      paId: currentId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    });
    if (env.source === "server") {
      this.state.version = env.version;
      this.emit();
      return env;
    }
    this.setBrowserMode();
    this.emit();
    return null;
  }

  async applyUnifiedScope(
    scopeId: string,
  ): Promise<StoredWorkspaceEnvelope | null> {
    if (!SAFE_SCOPE_RE.test(scopeId)) return null;
    this.state.scopeId = scopeId;
    const baseKey = {
      scopeId,
      paId: currentId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    };
    this.browser = new BrowserStorageAdapter(baseKey);
    this.server = new ServerStorageAdapter({
      ...baseKey,
      fallback: this.browser,
    });
    const status = await this.server.checkStatus(scopeId);
    if (!status?.available) {
      this.emit();
      return null;
    }
    this.state.serverAvailable = true;
    this.state.serverEnabled = status.enabled;
    this.activeAdapter = this.server;
    this.state.mode = "server";
    const env = await this.server.loadWorkspace(baseKey);
    if (env.source === "server") {
      this.state.version = env.version;
      this.emit();
      return env;
    }
    this.setBrowserMode();
    this.emit();
    return null;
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
      if (allowBrowserFallback && res.source === "browser") this.setBrowserMode();
      this.emit();
    } else if (res.conflict) {
      this.state.conflict = true;
      this.emit();
    }
    return res;
  }

  persistWorkspace = (workspace: Workspace) =>
    this.runServerSave(() => this.server.saveWorkspace(workspace), true);
  persistUiChoices = (choices: unknown) =>
    this.runServerSave(() => this.server.saveUiChoices(choices));
  persistHarness = (harness: unknown) =>
    this.runServerSave(() => this.server.saveHarness(harness));

  async probeServer(): Promise<StorageStatus | null> {
    const status = await this.server.checkStatus(this.state.scopeId);
    this.state.serverAvailable = Boolean(status?.available);
    this.state.serverEnabled = Boolean(status?.enabled);
    this.emit();
    return status;
  }

  async migrateToServer(): Promise<MigrationReport> {
    const report = await migrateBrowserToServer({
      scopeId: this.state.scopeId,
      paId: currentId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
      activate: true,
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

export const storageController = new StorageController();
