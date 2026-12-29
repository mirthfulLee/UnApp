import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  isForbiddenStorageKey,
} from "../src/storage/adapter.ts";
import {
  blankWorkspace,
  isCurrentSchemaWorkspace,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
} from "../src/model.ts";
import { isPlainRecord, stripForbiddenKeys, wordSet } from "../src/ui/guards.ts";

export {
  DEFAULT_SCOPE_ID,
  DEFAULT_WORKSPACE_KEY,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
  isForbiddenStorageKey,
};
export const DEFAULT_PA_ID = "default";

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const ALLOWED_WORKSPACE_KEY_RE = /^workspace\.[a-zA-Z0-9_-]{1,32}$/;

const FORBIDDEN_PAYLOAD_FIELDS = wordSet(
  "oauth oauthToken oauthTokens googleToken googleAuth accessToken access_token refreshToken refresh_token idToken id_token authToken auth_token antigravityAuthToken cookie cookies unapp_session sessionCookie signingKey vaultKey vault_key UNAPP_ACCESS_TOKEN mcpGrants mcpGrant mcpAuth previewToken oneTimeToken outbox preparing sessionQueue apiKey api_key openaiApiKey githubToken GITHUB_TOKEN runtimeConfig writeToken confirmToken",
);
const HARNESS_FORBIDDEN_FIELDS = new Set([
  ...FORBIDDEN_PAYLOAD_FIELDS,
  ...wordSet("rows records items emails messages credentials tokens payload"),
]);

export function normalizeSafeId(raw: unknown, fallback: string, label: string): string {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string" || !SAFE_ID_RE.test(raw))
    throw new Error(`Invalid ${label}`);
  return raw;
}

export function normalizeWorkspaceKey(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_WORKSPACE_KEY;
  if (typeof raw !== "string" || !ALLOWED_WORKSPACE_KEY_RE.test(raw))
    throw new Error("Invalid workspaceKey");
  return raw;
}

export function sanitizeWorkspacePayload(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) throw new Error("Workspace payload must be an object");
  const cleaned = stripForbiddenKeys(raw, FORBIDDEN_PAYLOAD_FIELDS) as Record<
    string,
    unknown
  >;
  if (!Array.isArray(cleaned.tasks) || !Array.isArray(cleaned.events))
    throw new Error("Workspace payload missing tasks or events");
  return cleaned;
}

function sanitizeOptionalObject(
  raw: unknown,
  label: string,
  forbidden: ReadonlySet<string>,
): unknown {
  if (raw === undefined || raw === null) return null;
  if (!isPlainRecord(raw)) throw new Error(`${label} payload must be an object`);
  return stripForbiddenKeys(raw, forbidden);
}

export const sanitizeUiChoicesPayload = (raw: unknown): unknown =>
  sanitizeOptionalObject(raw, "uiChoices", FORBIDDEN_PAYLOAD_FIELDS);
export const sanitizeDatasetsPayload = (raw: unknown): Record<string, unknown> | null =>
  sanitizeOptionalObject(raw, "datasets", FORBIDDEN_PAYLOAD_FIELDS) as Record<
    string,
    unknown
  > | null;
export const sanitizeHarnessPayload = (raw: unknown): unknown =>
  sanitizeOptionalObject(raw, "harness", HARNESS_FORBIDDEN_FIELDS);

export const resolveWorkspaceDbPath = (): string =>
  process.env.UNAPP_WORKSPACE_DB?.trim() ||
  join(homedir(), ".local", "share", "unapp", "workspace.sqlite");

export type WorkspacePartition = {
  scopeId?: string;
  paId?: string;
  workspaceKey?: string;
};
type ResolvedPartition = Required<WorkspacePartition>;

export type WorkspaceSnapshotRow = ResolvedPartition & {
  exists: boolean;
  version: number;
  updatedAt: string | null;
  workspace: Record<string, unknown> | null;
  uiChoices: unknown;
  datasets: Record<string, unknown>;
  harness: unknown;
  legacyReset?: boolean;
};

export type WriteWorkspaceInput = WorkspacePartition & {
  workspace?: unknown;
  uiChoices?: unknown;
  datasets?: unknown;
  harness?: unknown;
  expectedVersion?: number;
  activate?: boolean;
};

export type WriteWorkspaceResult =
  | (ResolvedPartition & { ok: true; version: number; updatedAt: string })
  | (ResolvedPartition & {
      ok: false;
      conflict: true;
      currentVersion: number;
      updatedAt: string | null;
      state: WorkspaceSnapshotRow;
    });

export class WorkspaceDatabase {
  readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath = resolveWorkspaceDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:")
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS workspace_snapshots (
        scope_id TEXT NOT NULL, pa_id TEXT NOT NULL, workspace_key TEXT NOT NULL,
        workspace_json TEXT, ui_choices_json TEXT, datasets_json TEXT, harness_json TEXT,
        version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, pa_id, workspace_key)
      );
      CREATE TABLE IF NOT EXISTS workspace_meta (
        scope_id TEXT NOT NULL, meta_key TEXT NOT NULL, meta_value TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, meta_key)
      );
      CREATE TABLE IF NOT EXISTS pa_seed_records (
        scope_id TEXT NOT NULL, pa_id TEXT NOT NULL, preset_id TEXT NOT NULL,
        record_json TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, pa_id)
      );
    `);
    const cols = this.db
      .prepare("PRAGMA table_info(workspace_snapshots)")
      .all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "harness_json")) {
      this.db.exec("ALTER TABLE workspace_snapshots ADD COLUMN harness_json TEXT;");
    }
  }

  close() {
    this.db.close();
  }

  private resolvePartition(p: WorkspacePartition = {}): ResolvedPartition {
    return {
      scopeId: normalizeSafeId(p.scopeId, DEFAULT_SCOPE_ID, "scopeId"),
      paId: normalizeSafeId(p.paId, DEFAULT_PA_ID, "paId"),
      workspaceKey: normalizeWorkspaceKey(p.workspaceKey),
    };
  }

  private upsertMeta(scopeId: string, key: string, value: string, now: string) {
    this.db
      .prepare(
        `INSERT INTO workspace_meta (scope_id, meta_key, meta_value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_id, meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`,
      )
      .run(scopeId, key, value, now);
  }

  isEnabled(scopeId = DEFAULT_SCOPE_ID): boolean {
    const row = this.db
      .prepare(
        "SELECT meta_value FROM workspace_meta WHERE scope_id = ? AND meta_key = ?",
      )
      .get(normalizeSafeId(scopeId, DEFAULT_SCOPE_ID, "scopeId"), "enabled") as
      { meta_value?: string } | undefined;
    return row?.meta_value === "1";
  }

  setEnabled(scopeId = DEFAULT_SCOPE_ID, enabled: boolean) {
    this.upsertMeta(
      normalizeSafeId(scopeId, DEFAULT_SCOPE_ID, "scopeId"),
      "enabled",
      enabled ? "1" : "0",
      new Date().toISOString(),
    );
  }

  status(scopeId = DEFAULT_SCOPE_ID) {
    const scope = normalizeSafeId(scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM workspace_snapshots WHERE scope_id = ?")
      .get(scope) as { cnt?: number } | undefined;
    return {
      ok: true as const,
      available: true as const,
      driver: "node:sqlite" as const,
      scopeId: scope,
      enabled: this.isEnabled(scope),
      rowCount: Number(countRow?.cnt ?? 0),
    };
  }

  readState(partition: WorkspacePartition = {}): WorkspaceSnapshotRow {
    const key = this.resolvePartition(partition);
    const row = this.db
      .prepare(
        `SELECT workspace_json, ui_choices_json, datasets_json, harness_json, version, updated_at
         FROM workspace_snapshots WHERE scope_id = ? AND pa_id = ? AND workspace_key = ?`,
      )
      .get(key.scopeId, key.paId, key.workspaceKey) as
      Record<string, string | number | null | undefined> | undefined;
    const parseCol = (v: unknown, fallback: unknown = null) =>
      v ? JSON.parse(String(v)) : fallback;
    if (!row) {
      return {
        ...key,
        exists: false,
        version: 0,
        updatedAt: null,
        workspace: null,
        uiChoices: null,
        datasets: {},
        harness: null,
      };
    }
    const parsedWorkspace = parseCol(row.workspace_json) as
      | Record<string, unknown>
      | null;
    if (parsedWorkspace !== null && !isCurrentSchemaWorkspace(parsedWorkspace)) {
      return {
        ...key,
        exists: true,
        version: Number(row.version ?? 0),
        updatedAt: (row.updated_at as string | null) ?? null,
        workspace: blankWorkspace() as unknown as Record<string, unknown>,
        uiChoices: null,
        datasets: {},
        harness: null,
        legacyReset: true,
      };
    }
    return {
      ...key,
      exists: true,
      version: Number(row.version ?? 0),
      updatedAt: (row.updated_at as string | null) ?? null,
      workspace: parsedWorkspace,
      uiChoices: parseCol(row.ui_choices_json),
      datasets: parseCol(row.datasets_json, {}),
      harness: parseCol(row.harness_json),
    };
  }

  writeState(input: WriteWorkspaceInput): WriteWorkspaceResult {
    const key = this.resolvePartition(input);
    const ws =
      input.workspace !== undefined
        ? sanitizeWorkspacePayload(input.workspace)
        : undefined;
    const choices =
      input.uiChoices !== undefined
        ? sanitizeUiChoicesPayload(input.uiChoices)
        : undefined;
    const datasets =
      input.datasets !== undefined ? sanitizeDatasetsPayload(input.datasets) : undefined;
    const harness =
      input.harness !== undefined ? sanitizeHarnessPayload(input.harness) : undefined;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.readState(key);
      if (
        input.expectedVersion !== undefined &&
        (!Number.isInteger(input.expectedVersion) ||
          input.expectedVersion < 0 ||
          input.expectedVersion !== existing.version)
      ) {
        this.db.exec("ROLLBACK");
        return {
          ...key,
          ok: false,
          conflict: true,
          currentVersion: existing.version,
          updatedAt: existing.updatedAt,
          state: existing,
        };
      }
      const version = existing.version + 1;
      const now = new Date().toISOString();
      const toJson = (has: boolean, val: unknown, prev: unknown) => {
        const chosen = has ? val : prev;
        return chosen === null || chosen === undefined ? null : JSON.stringify(chosen);
      };
      this.db
        .prepare(
          `INSERT INTO workspace_snapshots (
             scope_id, pa_id, workspace_key, workspace_json, ui_choices_json, datasets_json, harness_json, version, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope_id, pa_id, workspace_key) DO UPDATE SET
             workspace_json = excluded.workspace_json, ui_choices_json = excluded.ui_choices_json,
             datasets_json = excluded.datasets_json, harness_json = excluded.harness_json,
             version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(
          key.scopeId,
          key.paId,
          key.workspaceKey,
          toJson(input.workspace !== undefined, ws, existing.workspace),
          toJson(input.uiChoices !== undefined, choices, existing.uiChoices),
          JSON.stringify(
            input.datasets !== undefined ? (datasets ?? {}) : (existing.datasets ?? {}),
          ),
          toJson(input.harness !== undefined, harness, existing.harness),
          version,
          now,
        );
      if (input.activate) this.upsertMeta(key.scopeId, "enabled", "1", now);
      this.db.exec("COMMIT");
      return { ...key, ok: true, version, updatedAt: now };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  deleteState(partition: WorkspacePartition = {}): {
    ok: true;
    scopeId: string;
    paId: string;
    deletedCount: number;
  } {
    const scopeId = normalizeSafeId(partition.scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const paId = normalizeSafeId(partition.paId, DEFAULT_PA_ID, "paId");
    if (partition.workspaceKey) {
      const workspaceKey = normalizeWorkspaceKey(partition.workspaceKey);
      const res = this.db
        .prepare(
          "DELETE FROM workspace_snapshots WHERE scope_id = ? AND pa_id = ? AND workspace_key = ?",
        )
        .run(scopeId, paId, workspaceKey);
      return { ok: true, scopeId, paId, deletedCount: Number(res.changes ?? 0) };
    }
    const res = this.db
      .prepare("DELETE FROM workspace_snapshots WHERE scope_id = ? AND pa_id = ?")
      .run(scopeId, paId);
    this.db
      .prepare("DELETE FROM pa_seed_records WHERE scope_id = ? AND pa_id = ?")
      .run(scopeId, paId);
    return { ok: true, scopeId, paId, deletedCount: Number(res.changes ?? 0) };
  }

  readPaSeedRecord(partition: {
    scopeId?: string;
    paId?: string;
  } = {}): Record<string, unknown> | null {
    const scopeId = normalizeSafeId(partition.scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const paId = normalizeSafeId(partition.paId, DEFAULT_PA_ID, "paId");
    const row = this.db
      .prepare(
        "SELECT record_json FROM pa_seed_records WHERE scope_id = ? AND pa_id = ?",
      )
      .get(scopeId, paId) as { record_json?: string } | undefined;
    if (!row?.record_json) return null;
    try {
      const parsed = JSON.parse(row.record_json);
      return isPlainRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  listPaSeedRecords(scopeId = DEFAULT_SCOPE_ID): Array<{
    paId: string;
    presetId: string;
    updatedAt: string;
    record: Record<string, unknown>;
  }> {
    const scope = normalizeSafeId(scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const rows = this.db
      .prepare(
        "SELECT pa_id, preset_id, record_json, updated_at FROM pa_seed_records WHERE scope_id = ? ORDER BY updated_at DESC",
      )
      .all(scope) as Array<{
      pa_id: string;
      preset_id: string;
      record_json: string;
      updated_at: string;
    }>;
    const out: Array<{
      paId: string;
      presetId: string;
      updatedAt: string;
      record: Record<string, unknown>;
    }> = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.record_json);
        if (isPlainRecord(parsed)) {
          out.push({
            paId: row.pa_id,
            presetId: row.preset_id,
            updatedAt: row.updated_at,
            record: parsed,
          });
        }
      } catch {
        /* skip malformed row */
      }
    }
    return out;
  }

  writePaSeedRecord(input: {
    scopeId?: string;
    paId: string;
    presetId: string;
    record: unknown;
  }): {
    ok: true;
    scopeId: string;
    paId: string;
    presetId: string;
    updatedAt: string;
  } {
    const scopeId = normalizeSafeId(input.scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const paId = normalizeSafeId(input.paId, DEFAULT_PA_ID, "paId");
    const presetId = normalizeSafeId(input.presetId, "custom-blank", "presetId");
    if (!isPlainRecord(input.record)) {
      throw new Error("PA seed record must be an object");
    }
    const cleaned = stripForbiddenKeys(input.record, FORBIDDEN_PAYLOAD_FIELDS);
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pa_seed_records (scope_id, pa_id, preset_id, record_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(scope_id, pa_id) DO UPDATE SET
           preset_id = excluded.preset_id,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(scopeId, paId, presetId, JSON.stringify(cleaned), updatedAt);
    return { ok: true, scopeId, paId, presetId, updatedAt };
  }

  deletePaSeedRecord(partition: {
    scopeId?: string;
    paId: string;
  }): { ok: true; scopeId: string; paId: string; deleted: boolean } {
    const scopeId = normalizeSafeId(partition.scopeId, DEFAULT_SCOPE_ID, "scopeId");
    const paId = normalizeSafeId(partition.paId, DEFAULT_PA_ID, "paId");
    const res = this.db
      .prepare("DELETE FROM pa_seed_records WHERE scope_id = ? AND pa_id = ?")
      .run(scopeId, paId);
    return { ok: true, scopeId, paId, deleted: Number(res.changes ?? 0) > 0 };
  }

  rawDumpAll() {
    return this.db
      .prepare(
        "SELECT scope_id, pa_id, workspace_key, workspace_json, ui_choices_json, datasets_json, harness_json, version, updated_at FROM workspace_snapshots",
      )
      .all() as Array<{
      scope_id: string;
      pa_id: string;
      workspace_key: string;
      workspace_json: string | null;
      ui_choices_json: string | null;
      datasets_json: string | null;
      harness_json: string | null;
      version: number;
      updated_at: string;
    }>;
  }
}

let cachedDb: WorkspaceDatabase | null = null;
let cachedPath: string | null = null;

export function getWorkspaceDb(): WorkspaceDatabase {
  const target = resolveWorkspaceDbPath();
  if (!cachedDb || cachedPath !== target) {
    try {
      cachedDb?.close();
    } catch {
      /* ignore */
    }
    cachedDb = new WorkspaceDatabase(target);
    cachedPath = target;
  }
  return cachedDb;
}
