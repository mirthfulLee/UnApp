import { currentId } from "../identity.ts";
import { notifyAuthRequired } from "../authClient.ts";
import { apiFetch as desktopApiFetch } from "../desktopLinkClient.ts";
import type { DatasetMap } from "../ui/datasets.ts";
import type { ServiceCapability } from "../ui/protocol.ts";
import type { Workspace } from "../model.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  resolveStorageKey,
  revokeDatasetsInMap,
  type SaveResult,
  type StorageAdapter,
  type StorageKey,
  type StorageStatus,
  type StoredWorkspaceEnvelope,
} from "./adapter.ts";
import { BrowserStorageAdapter } from "./browser.ts";

export type FetchLike = typeof fetch;

export type ServerStorageOptions = Partial<StorageKey> & {
  baseUrl?: string;
  fallback?: BrowserStorageAdapter;
  fetchImpl?: FetchLike;
};

const partitionId = (key: StorageKey) =>
  `${key.scopeId}::${key.paId}::${key.workspaceKey}`;
const isUnavailableStatus = (status: number) =>
  status === 404 || status === 502 || status === 503;

export class ServerStorageAdapter implements StorageAdapter {
  readonly kind = "server" as const;
  private readonly defaultKey: StorageKey;
  private readonly baseUrl: string;
  private readonly fallback: BrowserStorageAdapter;
  private readonly fetchImpl?: FetchLike;
  private readonly versions = new Map<string, number>();
  private readonly writeChains = new Map<string, Promise<unknown>>();
  private fallbackActive = false;

  constructor(opts: ServerStorageOptions = {}) {
    this.defaultKey = {
      scopeId: opts.scopeId ?? DEFAULT_SCOPE_ID,
      paId: opts.paId ?? currentId,
      workspaceKey: opts.workspaceKey ?? DEFAULT_WORKSPACE_KEY,
    };
    this.baseUrl = (opts.baseUrl ?? "").replace(/\/$/, "");
    this.fallback = opts.fallback ?? new BrowserStorageAdapter(this.defaultKey);
    this.fetchImpl = opts.fetchImpl;
  }

  get isFallbackActive(): boolean {
    return this.fallbackActive;
  }
  getVersion(key?: Partial<StorageKey>): number {
    return this.versions.get(partitionId(this.resolveKey(key))) ?? 0;
  }
  setVersion(version: number, key?: Partial<StorageKey>): void {
    this.versions.set(partitionId(this.resolveKey(key)), version);
  }

  private resolveKey = (key?: Partial<StorageKey>) =>
    resolveStorageKey(this.defaultKey, key);

  private enqueue<T>(key: StorageKey, fn: () => Promise<T>): Promise<T> {
    const id = partitionId(key);
    const next = (this.writeChains.get(id) ?? Promise.resolve()).then(fn, fn);
    this.writeChains.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  private apiFetch(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    body?: unknown,
  ) {
    const init: RequestInit = {
      method,
      credentials: "same-origin",
      headers:
        body !== undefined
          ? { "content-type": "application/json", "x-personal-agent": "1" }
          : { "x-personal-agent": "1" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    if (this.fetchImpl) {
      return this.fetchImpl(`${this.baseUrl}${path}`, init);
    }
    if (this.baseUrl) {
      return globalThis.fetch(`${this.baseUrl}${path}`, init);
    }
    return desktopApiFetch(path, init);
  }

  async checkStatus(scopeId?: string): Promise<StorageStatus | null> {
    const scope = scopeId ?? this.defaultKey.scopeId;
    try {
      const res = await this.apiFetch(
        `/api/workspace/status?scope=${encodeURIComponent(scope)}`,
        "GET",
      );
      if (res.status === 401) {
        notifyAuthRequired();
        return null;
      }
      if (!res.ok) return null;
      const body = (await res.json()) as StorageStatus & { ok?: boolean };
      if (!body.ok) return null;
      this.fallbackActive = false;
      return body;
    } catch {
      return null;
    }
  }

  async setServerEnabled(
    enabled: boolean,
    scopeId?: string,
  ): Promise<StorageStatus | null> {
    try {
      const res = await this.apiFetch("/api/workspace/mode", "POST", {
        scopeId: scopeId ?? this.defaultKey.scopeId,
        enabled,
      });
      return res.ok ? ((await res.json()) as StorageStatus) : null;
    } catch {
      return null;
    }
  }

  async loadWorkspace(key?: Partial<StorageKey>): Promise<StoredWorkspaceEnvelope> {
    const resolved = this.resolveKey(key);
    try {
      const qs = new URLSearchParams({
        scope: resolved.scopeId,
        paId: resolved.paId,
        workspaceKey: resolved.workspaceKey,
      });
      const res = await this.apiFetch(`/api/workspace/state?${qs}`, "GET");
      if (res.status === 401) {
        notifyAuthRequired();
        throw new Error("HTTP 401");
      }
      if (isUnavailableStatus(res.status)) {
        this.fallbackActive = true;
        return this.fallback.loadWorkspace(resolved);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        exists: boolean;
        version: number;
        updatedAt: string | null;
        workspace: Workspace | null;
        uiChoices: unknown | null;
        datasets: Record<string, DatasetMap>;
        harness?: unknown | null;
        legacyReset?: boolean;
      };
      this.fallbackActive = false;
      this.versions.set(partitionId(resolved), data.version ?? 0);
      return {
        exists: !!data.exists,
        workspace: data.workspace ?? null,
        uiChoices: data.uiChoices ?? null,
        harness: data.harness ?? null,
        datasets: data.datasets ?? {},
        version: data.version ?? 0,
        updatedAt: data.updatedAt ?? null,
        source: "server",
        ...(data.legacyReset ? { legacyReset: true } : {}),
      };
    } catch {
      this.fallbackActive = true;
      return this.fallback.loadWorkspace(resolved);
    }
  }

  private async fallbackSave(
    resolved: StorageKey,
    payload: { workspace?: Workspace; uiChoices?: unknown; harness?: unknown },
    defaultResult: SaveResult,
  ): Promise<SaveResult> {
    this.fallbackActive = true;
    if (payload.workspace)
      return this.fallback.saveWorkspace(payload.workspace, {
        ...resolved,
        uiChoices: payload.uiChoices,
      });
    if (payload.uiChoices !== undefined)
      return this.fallback.saveUiChoices(payload.uiChoices, resolved);
    if (payload.harness !== undefined)
      return this.fallback.saveHarness(payload.harness, resolved);
    return defaultResult;
  }

  private async putState(
    resolved: StorageKey,
    payload: {
      workspace?: Workspace;
      uiChoices?: unknown;
      datasets?: Record<string, DatasetMap>;
      harness?: unknown;
      expectedVersion?: number;
      activate?: boolean;
    },
  ): Promise<SaveResult> {
    const pid = partitionId(resolved);
    const expectedVersion = payload.expectedVersion ?? this.versions.get(pid) ?? 0;
    try {
      const res = await this.apiFetch("/api/workspace/state", "PUT", {
        scopeId: resolved.scopeId,
        paId: resolved.paId,
        workspaceKey: resolved.workspaceKey,
        expectedVersion,
        ...(payload.workspace !== undefined ? { workspace: payload.workspace } : {}),
        ...(payload.uiChoices !== undefined ? { uiChoices: payload.uiChoices } : {}),
        ...(payload.datasets !== undefined ? { datasets: payload.datasets } : {}),
        ...(payload.harness !== undefined ? { harness: payload.harness } : {}),
        ...(payload.activate ? { activate: true } : {}),
      });
      if (res.status === 409) {
        const body = (await res.json()) as {
          currentVersion: number;
          updatedAt?: string | null;
          state?: {
            exists: boolean;
            workspace: Workspace | null;
            uiChoices: unknown | null;
            datasets: Record<string, DatasetMap>;
            version: number;
            updatedAt?: string | null;
          };
        };
        return {
          ok: false,
          conflict: true,
          currentVersion: body.currentVersion,
          updatedAt: body.updatedAt ?? null,
          serverState: body.state ? { ...body.state, source: "server" } : undefined,
        };
      }
      if (res.status === 401) {
        notifyAuthRequired();
        return { ok: false, error: "HTTP 401" };
      }
      if (isUnavailableStatus(res.status)) {
        return this.fallbackSave(resolved, payload, {
          ok: true,
          version: expectedVersion,
          source: "browser",
        });
      }
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const okBody = (await res.json()) as {
        version: number;
        updatedAt: string;
      };
      this.fallbackActive = false;
      this.versions.set(pid, okBody.version);
      return {
        ok: true,
        version: okBody.version,
        updatedAt: okBody.updatedAt,
        source: "server",
      };
    } catch {
      return this.fallbackSave(resolved, payload, {
        ok: false,
        error: "Network error",
      });
    }
  }

  saveWorkspace(
    workspace: Workspace,
    opts?: Partial<StorageKey> & {
      expectedVersion?: number;
      uiChoices?: unknown;
      activate?: boolean;
    },
  ): Promise<SaveResult> {
    const resolved = this.resolveKey(opts);
    return this.enqueue(resolved, () =>
      this.putState(resolved, {
        workspace,
        uiChoices: opts?.uiChoices,
        expectedVersion: opts?.expectedVersion,
        activate: opts?.activate,
      }),
    );
  }

  async loadUiChoices(key?: Partial<StorageKey>): Promise<unknown | null> {
    return (await this.loadWorkspace(key)).uiChoices;
  }

  saveUiChoices(
    choices: unknown,
    opts?: Partial<StorageKey> & { expectedVersion?: number },
  ): Promise<SaveResult> {
    const resolved = this.resolveKey(opts);
    return this.enqueue(resolved, () =>
      this.putState(resolved, {
        uiChoices: choices,
        expectedVersion: opts?.expectedVersion,
      }),
    );
  }

  async loadHarness(key?: Partial<StorageKey>): Promise<unknown | null> {
    return (await this.loadWorkspace(key)).harness ?? null;
  }

  saveHarness(
    harness: unknown,
    opts?: Partial<StorageKey> & { expectedVersion?: number },
  ): Promise<SaveResult> {
    const resolved = this.resolveKey(opts);
    return this.enqueue(resolved, () =>
      this.putState(resolved, {
        harness,
        expectedVersion: opts?.expectedVersion,
      }),
    );
  }

  async loadDatasets(taskId: string): Promise<DatasetMap | undefined> {
    const env = await this.loadWorkspace();
    return (
      env.datasets[taskId] ??
      (
        env.workspace?.tasks?.find((t) => t.id === taskId) as
          { datasets?: DatasetMap } | undefined
      )?.datasets
    );
  }

  async saveDatasets(taskId: string, datasets: DatasetMap): Promise<void> {
    const env = await this.loadWorkspace();
    const nextDatasets: Record<string, DatasetMap> = {
      ...env.datasets,
      [taskId]: structuredClone(datasets),
    };
    const nextWorkspace = env.workspace ? structuredClone(env.workspace) : undefined;
    const task = nextWorkspace?.tasks.find((t) => t.id === taskId);
    if (task) (task as { datasets?: DatasetMap }).datasets = structuredClone(datasets);
    await this.enqueue(this.defaultKey, () =>
      this.putState(this.defaultKey, {
        workspace: nextWorkspace,
        datasets: nextDatasets,
      }),
    );
  }

  async deletePaWorkspace(
    paId: string,
    scopeId?: string,
  ): Promise<boolean> {
    const scope = scopeId ?? this.defaultKey.scopeId;
    try {
      const qs = new URLSearchParams({ scope, paId });
      const res = await this.apiFetch(`/api/workspace/state?${qs}`, "DELETE");
      if (res.status === 401) {
        notifyAuthRequired();
        return false;
      }
      return res.ok;
    } catch {
      return false;
    }
  }

  async revokeCapability(capability: ServiceCapability): Promise<void> {
    const env = await this.loadWorkspace();
    const nextDatasets = structuredClone(env.datasets);
    const nextWorkspace = env.workspace ? structuredClone(env.workspace) : undefined;
    let changed = false;
    for (const map of Object.values(nextDatasets)) {
      if (revokeDatasetsInMap(map, capability)) changed = true;
    }
    for (const task of nextWorkspace?.tasks ?? []) {
      const dsMap = (task as { datasets?: DatasetMap }).datasets;
      if (dsMap && revokeDatasetsInMap(dsMap, capability)) changed = true;
    }
    if (changed) {
      await this.enqueue(this.defaultKey, () =>
        this.putState(this.defaultKey, {
          workspace: nextWorkspace,
          datasets: nextDatasets,
        }),
      );
    }
  }
}
