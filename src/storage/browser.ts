import { currentId } from "../identity.ts";
import type { DatasetMap } from "../ui/datasets.ts";
import type { ServiceCapability } from "../ui/protocol.ts";
import type { Workspace } from "../model.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  choicesStorageKeyFor,
  harnessStorageKeyFor,
  resolveStorageKey,
  revokeDatasetsInMap,
  workspaceStorageKeyFor,
  type SaveResult,
  type StorageAdapter,
  type StorageKey,
  type StoredWorkspaceEnvelope,
} from "./adapter.ts";

function safeGetStorage(): Storage | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function readJsonItem<T>(store: Storage | undefined, key: string): T | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export class BrowserStorageAdapter implements StorageAdapter {
  readonly kind = "browser" as const;
  private readonly defaultKey: StorageKey;
  private version = 0;

  constructor(key: Partial<StorageKey> = {}) {
    this.defaultKey = {
      scopeId: key.scopeId ?? DEFAULT_SCOPE_ID,
      paId: key.paId ?? currentId,
      workspaceKey: key.workspaceKey ?? DEFAULT_WORKSPACE_KEY,
    };
  }

  private resolveKey = (key?: Partial<StorageKey>) =>
    resolveStorageKey(this.defaultKey, key);

  private writeItems(
    entries: Array<[string, unknown]>,
    fallbackError = "browser save failed",
  ): SaveResult {
    const store = safeGetStorage();
    if (!store) return { ok: false, error: "localStorage unavailable" };
    try {
      for (const [k, v] of entries) store.setItem(k, JSON.stringify(v));
      this.version += 1;
      return {
        ok: true,
        version: this.version,
        updatedAt: new Date().toISOString(),
        source: "browser",
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : fallbackError,
      };
    }
  }

  async loadWorkspace(key?: Partial<StorageKey>): Promise<StoredWorkspaceEnvelope> {
    const resolved = this.resolveKey(key);
    const store = safeGetStorage();
    if (!store)
      return {
        exists: false,
        workspace: null,
        uiChoices: null,
        datasets: {},
        version: 0,
        source: "browser",
      };
    const workspace = readJsonItem<Workspace>(
      store,
      workspaceStorageKeyFor(resolved.paId),
    );
    const uiChoices = readJsonItem<unknown>(store, choicesStorageKeyFor(resolved.paId));
    const harness = readJsonItem<unknown>(store, harnessStorageKeyFor(resolved.paId));
    const datasets: Record<string, DatasetMap> = {};
    for (const task of Array.isArray(workspace?.tasks) ? workspace.tasks : []) {
      const ds = (task as { datasets?: DatasetMap }).datasets;
      if (ds && typeof ds === "object") datasets[task.id] = ds;
    }
    return {
      exists: workspace !== null || uiChoices !== null || harness !== null,
      workspace,
      uiChoices,
      harness,
      datasets,
      version: this.version,
      source: "browser",
    };
  }

  async saveWorkspace(
    workspace: Workspace,
    opts?: Partial<StorageKey> & {
      expectedVersion?: number;
      uiChoices?: unknown;
    },
  ): Promise<SaveResult> {
    const { paId } = this.resolveKey(opts);
    const entries: Array<[string, unknown]> = [[workspaceStorageKeyFor(paId), workspace]];
    if (opts?.uiChoices !== undefined)
      entries.push([choicesStorageKeyFor(paId), opts.uiChoices]);
    return this.writeItems(entries);
  }

  async loadUiChoices(key?: Partial<StorageKey>): Promise<unknown | null> {
    return readJsonItem(
      safeGetStorage(),
      choicesStorageKeyFor(this.resolveKey(key).paId),
    );
  }

  async saveUiChoices(choices: unknown, opts?: Partial<StorageKey>): Promise<SaveResult> {
    return this.writeItems(
      [[choicesStorageKeyFor(this.resolveKey(opts).paId), choices]],
      "choices save failed",
    );
  }

  async loadHarness(key?: Partial<StorageKey>): Promise<unknown | null> {
    return readJsonItem(
      safeGetStorage(),
      harnessStorageKeyFor(this.resolveKey(key).paId),
    );
  }

  async saveHarness(harness: unknown, opts?: Partial<StorageKey>): Promise<SaveResult> {
    return this.writeItems([[harnessStorageKeyFor(this.resolveKey(opts).paId), harness]]);
  }

  async loadDatasets(taskId: string): Promise<DatasetMap | undefined> {
    return (await this.loadWorkspace()).datasets[taskId];
  }

  async saveDatasets(taskId: string, datasets: DatasetMap): Promise<void> {
    const env = await this.loadWorkspace();
    const task = env.workspace?.tasks?.find((t) => t.id === taskId);
    if (!env.workspace || !task) return;
    (task as { datasets?: DatasetMap }).datasets = structuredClone(datasets);
    await this.saveWorkspace(env.workspace);
  }

  async revokeCapability(capability: ServiceCapability): Promise<void> {
    const env = await this.loadWorkspace();
    if (!env.workspace || !Array.isArray(env.workspace.tasks)) return;
    let changed = false;
    for (const task of env.workspace.tasks) {
      const dsMap = (task as { datasets?: DatasetMap }).datasets;
      if (!dsMap) continue;
      if (revokeDatasetsInMap(dsMap, capability, `Capability revoked: ${capability}`))
        changed = true;
    }
    if (changed) await this.saveWorkspace(env.workspace);
  }
}
