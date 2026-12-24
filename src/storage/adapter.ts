import type { DatasetPersistencePort } from "../data/channel.ts";
import type { Workspace } from "../model.ts";
import { dependsOnCapability, revokeDataset, type DatasetMap } from "../ui/datasets.ts";
import type { ServiceCapability } from "../ui/protocol.ts";

export const DEFAULT_SCOPE_ID = "default";
export const DEFAULT_WORKSPACE_KEY = "workspace.1";

export type StorageKey = {
  scopeId: string;
  paId: string;
  workspaceKey: string;
};

export type StoredWorkspaceEnvelope = {
  exists: boolean;
  workspace: Workspace | null;
  uiChoices: unknown | null;
  datasets: Record<string, DatasetMap>;
  harness?: unknown | null;
  version: number;
  updatedAt?: string | null;
  source: "browser" | "server";
};

export type SaveResult =
  | { ok: true; version: number; updatedAt?: string | null; source: "browser" | "server" }
  | {
      ok: false;
      conflict: true;
      currentVersion: number;
      updatedAt?: string | null;
      serverState?: StoredWorkspaceEnvelope;
    }
  | { ok: false; conflict?: false; error: string };

export type StorageStatus = {
  available: boolean;
  enabled: boolean;
  driver: string;
  scopeId: string;
  rowCount: number;
};

export type MigrationReport = {
  ok: boolean;
  scopeId: string;
  paId: string;
  workspaceKey: string;
  version: number;
  updatedAt?: string;
  migratedKeys: string[];
  skippedKeys: string[];
  rebuildCaches: string[];
  error?: string;
};

export interface StorageAdapter extends DatasetPersistencePort {
  readonly kind: "browser" | "server";
  loadWorkspace(key?: Partial<StorageKey>): Promise<StoredWorkspaceEnvelope>;
  saveWorkspace(
    workspace: Workspace,
    opts?: Partial<StorageKey> & {
      expectedVersion?: number;
      uiChoices?: unknown;
      activate?: boolean;
    },
  ): Promise<SaveResult>;
  loadUiChoices(key?: Partial<StorageKey>): Promise<unknown | null>;
  saveUiChoices(
    choices: unknown,
    opts?: Partial<StorageKey> & { expectedVersion?: number },
  ): Promise<SaveResult>;
  loadHarness?(key?: Partial<StorageKey>): Promise<unknown | null>;
  saveHarness?(
    harness: unknown,
    opts?: Partial<StorageKey> & { expectedVersion?: number },
  ): Promise<SaveResult>;
}

const FORBIDDEN_KEY_PATTERNS: readonly RegExp[] = [
  /(?:^|\.)outbox\.1(?:\.|$)/i,
  /(?:^|\.)preparing\.1(?:\.|$)/i,
  /(?:^|\.)templates\.[12](?:\.|$)/i,
  /(?:^|\.)semantic\.1(?:\.|$)/i,
  /oauth|google|grant|token|cookie|secret|credential|session/i,
  /(?:^|[._-])(?:mcp|auth)(?:[._-]|$)/i,
];

const scopedKey = (base: string, paId: string) =>
  paId === "default" ? base : `${base}.${paId}`;

export const workspaceStorageKeyFor = (paId: string) =>
  scopedKey("personal-agent.workspace.1", paId);
export const choicesStorageKeyFor = (paId: string) =>
  scopedKey("personal-agent.ui-choices.1", paId);
export const harnessStorageKeyFor = (paId: string) =>
  scopedKey("personal-agent.harness.1", paId);

export const isAllowedMigrationKey = (key: string, paId: string) =>
  key === workspaceStorageKeyFor(paId) ||
  key === choicesStorageKeyFor(paId) ||
  key === harnessStorageKeyFor(paId);

export function isForbiddenStorageKey(key: string): boolean {
  const k = key.trim();
  return !k || FORBIDDEN_KEY_PATTERNS.some((p) => p.test(k));
}

export const resolveStorageKey = (
  base: StorageKey,
  key?: Partial<StorageKey>,
): StorageKey => ({
  scopeId: key?.scopeId ?? base.scopeId,
  paId: key?.paId ?? base.paId,
  workspaceKey: key?.workspaceKey ?? base.workspaceKey,
});

export function revokeDatasetsInMap(
  map: DatasetMap,
  capability: ServiceCapability,
  reason = "Authorization revoked",
): boolean {
  let changed = false;
  for (const [id, ds] of Object.entries(map)) {
    if (dependsOnCapability(ds, capability)) {
      map[id] = revokeDataset(ds, reason);
      changed = true;
    }
  }
  return changed;
}
