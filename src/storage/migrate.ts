import { currentId } from "../identity.ts";
import { clearTemplates } from "../templates.ts";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  choicesStorageKeyFor,
  harnessStorageKeyFor,
  isAllowedMigrationKey,
  isForbiddenStorageKey,
  workspaceStorageKeyFor,
  type MigrationReport,
  type StorageKey,
} from "./adapter.ts";
import type { FetchLike } from "./server.ts";

export type CollectedMigration = {
  workspace?: unknown;
  uiChoices?: unknown;
  harness?: unknown;
  includedKeys: string[];
  skippedKeys: string[];
};

export function collectBrowserMigrationPayload(
  paId = currentId,
  localStore: Storage | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : undefined,
  sessionStore: Storage | undefined = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : undefined,
): CollectedMigration {
  const includedKeys: string[] = [];
  const skippedKeys: string[] = [];
  let workspace: unknown;
  let uiChoices: unknown;
  let harness: unknown;

  const wsKey = workspaceStorageKeyFor(paId);
  const choicesKey = choicesStorageKeyFor(paId);
  const harnessKey = harnessStorageKeyFor(paId);

  if (localStore) {
    for (let i = 0; i < localStore.length; i += 1) {
      const key = localStore.key(i);
      if (!key) continue;
      if (isForbiddenStorageKey(key) || !isAllowedMigrationKey(key, paId)) {
        skippedKeys.push(key);
        continue;
      }
      const raw = localStore.getItem(key);
      if (raw === null) continue;
      try {
        const parsed = JSON.parse(raw);
        if (key === wsKey) workspace = parsed;
        else if (key === choicesKey) uiChoices = parsed;
        else if (key === harnessKey) harness = parsed;
        else continue;
        includedKeys.push(key);
      } catch {
        skippedKeys.push(key);
      }
    }
  }

  if (sessionStore) {
    for (let i = 0; i < sessionStore.length; i += 1) {
      const key = sessionStore.key(i);
      if (key) skippedKeys.push(`session:${key}`);
    }
  }

  return { workspace, uiChoices, harness, includedKeys, skippedKeys };
}

export async function migrateBrowserToServer(
  opts: Partial<StorageKey> & {
    baseUrl?: string;
    fetchImpl?: FetchLike;
    activate?: boolean;
    clearVolatileCaches?: boolean;
  } = {},
): Promise<MigrationReport> {
  const scopeId = opts.scopeId ?? DEFAULT_SCOPE_ID;
  const paId = opts.paId ?? currentId;
  const workspaceKey = opts.workspaceKey ?? DEFAULT_WORKSPACE_KEY;
  const baseUrl = (opts.baseUrl ?? "").replace(/\/$/, "");
  const fetchImpl = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const collected = collectBrowserMigrationPayload(paId);
  const fail = (error: string): MigrationReport => ({
    ok: false,
    scopeId,
    paId,
    workspaceKey,
    version: 0,
    migratedKeys: [],
    skippedKeys: collected.skippedKeys,
    rebuildCaches: [],
    error,
  });

  try {
    const res = await fetchImpl(`${baseUrl}/api/workspace/migrate`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-personal-agent": "1" },
      body: JSON.stringify({
        scopeId,
        paId,
        workspaceKey,
        ...(collected.workspace !== undefined ? { workspace: collected.workspace } : {}),
        ...(collected.uiChoices !== undefined ? { uiChoices: collected.uiChoices } : {}),
        ...(collected.harness !== undefined ? { harness: collected.harness } : {}),
        activate: opts.activate !== false,
      }),
    });
    if (!res.ok) return fail(`HTTP ${res.status}`);
    const serverReport = (await res.json()) as MigrationReport;
    if (opts.clearVolatileCaches !== false) {
      try {
        clearTemplates();
      } catch {
        /* ignore */
      }
    }
    return {
      ...serverReport,
      migratedKeys: Array.from(
        new Set([...collected.includedKeys, ...(serverReport.migratedKeys ?? [])]),
      ),
      skippedKeys: Array.from(
        new Set([...collected.skippedKeys, ...(serverReport.skippedKeys ?? [])]),
      ),
      rebuildCaches: serverReport.rebuildCaches ?? ["templates.2", "semantic.1"],
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "migration failed");
  }
}
