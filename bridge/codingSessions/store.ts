import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  CodingBackendSessionRef,
  CodingPendingAction,
  CodingSessionRecord,
  CodingSessionStatus,
  CodingSessionTurnSummary,
  CodingWorktreeMode,
  ListCodingSessionsFilter,
} from "./types.ts";

export function resolveCodingSessionsDataDir(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const custom =
    env.UNAPP_CODING_SESSIONS_DATA_DIR?.trim() ||
    env.UNAPP_DATA_DIR?.trim();
  if (custom) return resolve(custom);
  return join(homedir(), ".local", "share", "unapp");
}

export function resolveCodingSessionsDbPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const custom = env.UNAPP_CODING_SESSIONS_DB?.trim();
  if (custom) return custom === ":memory:" ? ":memory:" : resolve(custom);
  return join(resolveCodingSessionsDataDir(env), "coding-sessions.sqlite");
}

export type CodingSessionStoreOptions = {
  dbPath?: string;
  jsonFallbackPath?: string;
  env?: NodeJS.ProcessEnv;
};

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToRecord(row: Record<string, unknown>): CodingSessionRecord {
  return {
    codingSessionId: String(row.coding_session_id ?? ""),
    ...(typeof row.task_id === "string" && row.task_id ? { taskId: row.task_id } : {}),
    title: String(row.title ?? ""),
    agentId: String(row.agent_id ?? "codex"),
    ...(typeof row.model === "string" && row.model ? { model: row.model } : {}),
    ...(typeof row.effort === "string" && row.effort
      ? { effort: row.effort as CodingSessionRecord["effort"] }
      : {}),
    backendSessionRef: parseJsonSafe<CodingBackendSessionRef | null>(
      row.backend_session_ref_json,
      null,
    ),
    repoRoot: String(row.repo_root ?? ""),
    cwd: String(row.cwd ?? ""),
    worktreeMode:
      row.worktree_mode === "git-worktree"
        ? ("git-worktree" as CodingWorktreeMode)
        : ("in-place" as CodingWorktreeMode),
    worktreePath:
      typeof row.worktree_path === "string" && row.worktree_path
        ? row.worktree_path
        : null,
    branchName:
      typeof row.branch_name === "string" && row.branch_name
        ? row.branch_name
        : null,
    baseCommit:
      typeof row.base_commit === "string" && row.base_commit
        ? row.base_commit
        : null,
    status: (String(row.status ?? "idle") as CodingSessionStatus) || "idle",
    turns: parseJsonSafe<CodingSessionTurnSummary[]>(row.turns_json, []),
    pendingAction: parseJsonSafe<CodingPendingAction | null>(
      row.pending_action_json,
      null,
    ),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

/**
 * Persistent SQLite store (via Node built-in `node:sqlite`) for `CodingSessionRecord`.
 * Optionally mirrors to a JSON file if `jsonFallbackPath` is configured, ensuring
 * session metadata, backend session handles, worktree paths, and turn summaries survive
 * process restarts.
 */
export class CodingSessionStore {
  readonly dbPath: string;
  readonly jsonFallbackPath?: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(opts: CodingSessionStoreOptions = {}) {
    this.dbPath = opts.dbPath ?? resolveCodingSessionsDbPath(opts.env);
    this.jsonFallbackPath = opts.jsonFallbackPath;
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS coding_sessions (
        coding_session_id TEXT PRIMARY KEY,
        task_id TEXT,
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        model TEXT,
        effort TEXT,
        backend_session_ref_json TEXT,
        repo_root TEXT NOT NULL,
        cwd TEXT NOT NULL,
        worktree_mode TEXT NOT NULL,
        worktree_path TEXT,
        branch_name TEXT,
        base_commit TEXT,
        status TEXT NOT NULL,
        turns_json TEXT NOT NULL,
        pending_action_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_coding_sessions_task_id
        ON coding_sessions (task_id);
      CREATE INDEX IF NOT EXISTS idx_coding_sessions_updated_at
        ON coding_sessions (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_coding_sessions_status
        ON coding_sessions (status);
    `);

    this.hydrateFromJsonIfEmpty();
  }

  private hydrateFromJsonIfEmpty(): void {
    if (!this.jsonFallbackPath || !existsSync(this.jsonFallbackPath)) return;
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM coding_sessions")
      .get() as { cnt?: number } | undefined;
    if (Number(countRow?.cnt ?? 0) > 0) return;
    try {
      const raw = JSON.parse(readFileSync(this.jsonFallbackPath, "utf8")) as unknown;
      const items = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object" && Array.isArray((raw as { sessions?: unknown }).sessions)
          ? (raw as { sessions: unknown[] }).sessions
          : [];
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as CodingSessionRecord).codingSessionId === "string"
        ) {
          this.save(item as CodingSessionRecord, { skipJsonSync: true });
        }
      }
    } catch {
      /* ignore corrupt fallback JSON */
    }
  }

  private syncJsonMirror(): void {
    if (!this.jsonFallbackPath || this.closed) return;
    try {
      mkdirSync(dirname(this.jsonFallbackPath), { recursive: true, mode: 0o700 });
      const sessions = this.list({ limit: 1000 });
      const tmp = `${this.jsonFallbackPath}.tmp.${process.pid}`;
      writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      renameSync(tmp, this.jsonFallbackPath);
    } catch {
      /* best-effort mirror */
    }
  }

  save(
    record: CodingSessionRecord,
    opts?: { skipJsonSync?: boolean },
  ): CodingSessionRecord {
    const cloned = structuredClone(record);
    this.db
      .prepare(
        `INSERT INTO coding_sessions (
           coding_session_id, task_id, title, agent_id, model, effort,
           backend_session_ref_json, repo_root, cwd, worktree_mode,
           worktree_path, branch_name, base_commit, status,
           turns_json, pending_action_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(coding_session_id) DO UPDATE SET
           task_id = excluded.task_id,
           title = excluded.title,
           agent_id = excluded.agent_id,
           model = excluded.model,
           effort = excluded.effort,
           backend_session_ref_json = excluded.backend_session_ref_json,
           repo_root = excluded.repo_root,
           cwd = excluded.cwd,
           worktree_mode = excluded.worktree_mode,
           worktree_path = excluded.worktree_path,
           branch_name = excluded.branch_name,
           base_commit = excluded.base_commit,
           status = excluded.status,
           turns_json = excluded.turns_json,
           pending_action_json = excluded.pending_action_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        cloned.codingSessionId,
        cloned.taskId ?? null,
        cloned.title,
        cloned.agentId,
        cloned.model ?? null,
        cloned.effort ?? null,
        cloned.backendSessionRef ? JSON.stringify(cloned.backendSessionRef) : null,
        cloned.repoRoot,
        cloned.cwd,
        cloned.worktreeMode,
        cloned.worktreePath ?? null,
        cloned.branchName ?? null,
        cloned.baseCommit ?? null,
        cloned.status,
        JSON.stringify(cloned.turns ?? []),
        cloned.pendingAction ? JSON.stringify(cloned.pendingAction) : null,
        cloned.createdAt,
        cloned.updatedAt,
      );
    if (!opts?.skipJsonSync) {
      this.syncJsonMirror();
    }
    return cloned;
  }

  get(codingSessionId: string): CodingSessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM coding_sessions WHERE coding_session_id = ?")
      .get(codingSessionId) as Record<string, unknown> | undefined;
    return row ? rowToRecord(row) : null;
  }

  list(filter: ListCodingSessionsFilter = {}): CodingSessionRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.taskId?.trim()) {
      clauses.push("task_id = ?");
      params.push(filter.taskId.trim());
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 50)));
    const rows = this.db
      .prepare(
        `SELECT * FROM coding_sessions ${where} ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToRecord);
  }

  delete(codingSessionId: string): boolean {
    const res = this.db
      .prepare("DELETE FROM coding_sessions WHERE coding_session_id = ?")
      .run(codingSessionId);
    const deleted = Number(res.changes ?? 0) > 0;
    if (deleted) this.syncJsonMirror();
    return deleted;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
