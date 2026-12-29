import { currentId, purgePaLocalStorage } from "../identity.ts";
import {
  blankWorkspace,
  isCurrentSchemaWorkspace,
  type Workspace,
} from "../model.ts";
import { standardSoul } from "../personal.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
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

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      const v = rec[k];
      if (v !== undefined) out[k] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function computeSaveDigest(value: unknown): string {
  try {
    return JSON.stringify(canonicalize(value)) ?? "";
  } catch {
    return "";
  }
}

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
  private lastSyncedVersion: number | null = null;
  private lastSavedDigests = new Map<string, string>();
  private remoteAuthoritative = false;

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

  private digestKey(kind: "workspace" | "uiChoices" | "harness"): string {
    return `${this.state.scopeId}::${this.paId}::${kind}`;
  }

  markWorkspaceSynced(workspace: Workspace): void {
    const digest = computeSaveDigest(workspace);
    if (digest) this.lastSavedDigests.set(this.digestKey("workspace"), digest);
  }

  private primeDigests(env: {
    workspace?: Workspace | null;
    uiChoices?: unknown;
    harness?: unknown;
  }): void {
    if (env.workspace !== undefined && env.workspace !== null) {
      this.lastSavedDigests.set(
        this.digestKey("workspace"),
        computeSaveDigest(env.workspace),
      );
    }
    if (env.uiChoices !== undefined && env.uiChoices !== null) {
      this.lastSavedDigests.set(
        this.digestKey("uiChoices"),
        computeSaveDigest(env.uiChoices),
      );
    }
    if (env.harness !== undefined && env.harness !== null) {
      this.lastSavedDigests.set(
        this.digestKey("harness"),
        computeSaveDigest(env.harness),
      );
    }
  }

  /**
   * Automatically activates silent background SQLite persistence whenever the
   * local server reports `available: true`, strictly partitioned by `paId`:
   * - Server-authoritative hydration: whenever SQLite already holds a row
   *   (`exists && version > 0`), an unhydrated client (`lastSyncedVersion === null`)
   *   ALWAYS hydrates from SQLite instead of overwriting it with local state.
   * - Legacy pre-v2 rows are cleanly reset to an empty v2 workspace.
   * - Only when SQLite has no row yet (`!exists || version === 0`) will valid v2
   *   non-empty local browser data be uploaded once.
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

    // Server row exists: server SQLite is authoritative for unhydrated clients.
    if (env.exists && env.version > 0) {
      const incompatibleLegacy =
        Boolean(env.legacyReset) ||
        (env.workspace !== null && !isCurrentSchemaWorkspace(env.workspace));

      if (incompatibleLegacy) {
        const fresh = blankWorkspace();
        const resetRes = await this.server.saveWorkspace(fresh, {
          ...baseKey,
          expectedVersion: env.version,
          uiChoices: null,
          activate: true,
        });
        const nextVersion =
          resetRes.ok && resetRes.source === "server"
            ? resetRes.version
            : env.version;
        this.state.version = nextVersion;
        this.state.serverEnabled = true;
        this.lastSyncedVersion = nextVersion;
        this.lastSavedDigests.delete(this.digestKey("uiChoices"));
        this.lastSavedDigests.delete(this.digestKey("harness"));
        this.primeDigests({ workspace: fresh });
        this.emit();
        return {
          ...env,
          exists: true,
          workspace: fresh,
          uiChoices: null,
          harness: null,
          datasets: {},
          version: nextVersion,
          source: "server",
          legacyReset: true,
        };
      }

      if (this.lastSyncedVersion === null) {
        this.lastSyncedVersion = env.version;
        this.primeDigests(env);
        this.state.serverEnabled = true;
        this.emit();
        return env;
      }
    }

    // Strict cross-host isolation: when connected to a remote desktop host,
    // NEVER upload browser localStorage data from another host into an empty remote DB.
    if (this.remoteAuthoritative) {
      const fresh = blankWorkspace();
      this.lastSyncedVersion = env.version;
      this.primeDigests({ workspace: fresh });
      this.emit();
      return {
        exists: false,
        workspace: fresh,
        uiChoices: null,
        harness: null,
        datasets: {},
        version: env.version,
        updatedAt: env.updatedAt,
        source: "server",
      };
    }

    // No server row yet (version === 0): safely seed SQLite from valid v2 local data if present.
    const localEnv = await this.browser.loadWorkspace(baseKey);
    const localWorkspaceValid = isCurrentSchemaWorkspace(localEnv.workspace);
    const localHasData =
      localWorkspaceValid && hasMeaningfulWorkspaceData(localEnv.workspace);
    const localHasAux = Boolean(localEnv.uiChoices || localEnv.harness);

    if (localHasData || (!env.exists && localHasAux)) {
      if (localWorkspaceValid && localEnv.workspace) {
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
          this.lastSyncedVersion = pushRes.version;
          this.primeDigests({
            workspace: localEnv.workspace,
            uiChoices: localEnv.uiChoices,
          });
        }
      } else if (localEnv.uiChoices !== null && localEnv.uiChoices !== undefined) {
        const pushRes = await this.server.saveUiChoices(localEnv.uiChoices, {
          ...baseKey,
          expectedVersion: env.version,
        });
        if (pushRes.ok && pushRes.source === "server") {
          this.state.version = pushRes.version;
          this.lastSyncedVersion = pushRes.version;
          this.primeDigests({ uiChoices: localEnv.uiChoices });
        }
      }
      if (localEnv.harness !== null && localEnv.harness !== undefined) {
        const pushRes = await this.server.saveHarness(localEnv.harness, {
          ...baseKey,
        });
        if (pushRes.ok && pushRes.source === "server") {
          this.state.version = pushRes.version;
          this.lastSyncedVersion = pushRes.version;
          this.primeDigests({ harness: localEnv.harness });
        }
      }
      this.emit();
      return null;
    }

    this.lastSyncedVersion = env.version;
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
    this.lastSyncedVersion = null;
    this.lastSavedDigests.clear();
    this.state.scopeId = scopeId;
    const baseKey = this.rebuildAdapters(scopeId);
    return this.connectAndHydrate(baseKey);
  }

  /**
   * Resets all local sync cursors, version caches, and digests before hydrating
   * from a newly connected or switched desktop host. When `remoteAuthoritative`
   * is true, browser localStorage is never pushed to the new host.
   */
  async resetForHostSwitch(opts?: {
    scopeId?: string;
    remoteAuthoritative?: boolean;
    skipHydrate?: boolean;
  }): Promise<StoredWorkspaceEnvelope | null> {
    const scopeId =
      opts?.scopeId && SAFE_SCOPE_RE.test(opts.scopeId)
        ? opts.scopeId
        : this.state.scopeId || DEFAULT_SCOPE_ID;
    this.initialized = true;
    this.remoteAuthoritative = Boolean(opts?.remoteAuthoritative);
    this.lastSyncedVersion = null;
    this.lastSavedDigests.clear();
    this.state.scopeId = scopeId;
    this.state.version = 0;
    this.state.conflict = false;
    const baseKey = this.rebuildAdapters(scopeId);
    if (opts?.skipHydrate) {
      this.setBrowserMode();
      this.emit();
      return null;
    }
    return this.connectAndHydrate(baseKey);
  }

  private async runServerSave(
    kind: "workspace" | "uiChoices" | "harness",
    payload: unknown,
    op: () => Promise<SaveResult>,
    allowBrowserFallback = false,
  ): Promise<SaveResult | null> {
    if (this.state.mode !== "server") return null;
    const dKey = this.digestKey(kind);
    const digest = computeSaveDigest(payload);
    if (digest && this.lastSavedDigests.get(dKey) === digest) {
      return { ok: true, version: this.state.version, source: "server" };
    }
    const res = await op();
    if (res.ok) {
      this.state.version = res.version;
      this.state.conflict = false;
      if (res.source === "server") {
        this.state.serverEnabled = true;
        this.lastSyncedVersion = res.version;
        if (digest) this.lastSavedDigests.set(dKey, digest);
      }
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
      "workspace",
      workspace,
      () =>
        this.server.saveWorkspace(workspace, {
          ...(this.state.version === 0 || !this.state.serverEnabled
            ? { activate: true }
            : {}),
        }),
      true,
    );
  persistUiChoices = (choices: unknown) =>
    this.runServerSave("uiChoices", choices, () =>
      this.server.saveUiChoices(choices),
    );
  persistHarness = (harness: unknown) =>
    this.runServerSave("harness", harness, () =>
      this.server.saveHarness(harness),
    );

  async deletePaWorkspace(paId: string): Promise<void> {
    purgePaLocalStorage(paId);
    for (const kind of ["workspace", "uiChoices", "harness"] as const) {
      this.lastSavedDigests.delete(`${this.state.scopeId}::${paId}::${kind}`);
    }
    if (this.state.serverAvailable || this.state.mode === "server") {
      await this.server.deletePaWorkspace(paId, this.state.scopeId);
    }
  }

  async reloadServerWorkspace(): Promise<StoredWorkspaceEnvelope | null> {
    if (this.state.mode !== "server" && !this.state.serverAvailable) {
      return null;
    }
    const baseKey: StorageKey = {
      scopeId: this.state.scopeId,
      paId: this.paId,
      workspaceKey: DEFAULT_WORKSPACE_KEY,
    };
    const env = await this.server.loadWorkspace(baseKey);
    if (env.source !== "server" || !env.exists || !env.workspace) {
      return null;
    }
    this.state.version = env.version;
    this.state.conflict = false;
    this.lastSyncedVersion = env.version;
    this.primeDigests(env);
    this.emit();
    return env;
  }

  async probeServer(): Promise<StorageStatus | null> {
    const status = await this.server.checkStatus(this.state.scopeId);
    this.state.serverAvailable = Boolean(status?.available);
    this.state.serverEnabled = Boolean(status?.enabled);
    this.emit();
    return status;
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
      this.lastSyncedVersion = loaded.version;
      this.primeDigests(loaded);
      if (!loaded.exists && currentWorkspace) {
        const res = await this.server.saveWorkspace(currentWorkspace, {
          activate: true,
        });
        if (res.ok) {
          this.state.version = res.version;
          this.lastSyncedVersion = res.version;
          this.primeDigests({ workspace: currentWorkspace });
        }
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
