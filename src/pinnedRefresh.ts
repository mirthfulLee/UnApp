import { hydrateMiniMcpDataset, readMiniBinding } from "./data/store.ts";
import type { PinRefreshInterval, PinRefreshMeta, Task } from "./model.ts";
import type { Mini, MiniMcpConnector, Row, Spec } from "./studio.ts";
import type { DatasetSource } from "./ui/datasets.ts";
import type { ServiceCapability } from "./ui/protocol.ts";

export type MiniTask = Extract<Task, { kind: "mini" }>;

export const PIN_REFRESH_INTERVALS: readonly PinRefreshInterval[] = [
  "off",
  "1m",
  "5m",
  "15m",
];

const INTERVAL_MS: Record<PinRefreshInterval, number | null> = {
  off: null,
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
};

const MAX_FINGERPRINT_ROWS = 200;

export type PinRowFingerprint = {
  fingerprint: string;
  rowHashes: Record<string, string>;
};

export type PinDiffResult = {
  changed: boolean;
  changedCount: number;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
};

export type PinUnreadEntry = {
  count: number;
  changed: boolean;
  lastRefreshedAt: string;
  lastError?: string;
};

export type PinnedRefreshOutcome = {
  taskId: string;
  ok: boolean;
  rows?: Row[];
  connector?: MiniMcpConnector;
  fingerprint?: PinRowFingerprint;
  refreshedAt: string;
  error?: string;
};

export type PinnedConnectorFetcher = (
  task: MiniTask,
  spec: Spec,
) => Promise<{ rows: Row[]; connector?: MiniMcpConnector }>;

export function intervalToMs(
  interval: PinRefreshInterval | undefined,
  customOverrideMs?: number,
): number | null {
  const effective = interval ?? "off";
  if (effective === "off") return null;
  if (
    typeof customOverrideMs === "number" &&
    Number.isFinite(customOverrideMs) &&
    customOverrideMs >= 50
  ) {
    return Math.floor(customOverrideMs);
  }
  return INTERVAL_MS[effective];
}

export function getPinRefreshInterval(task: Task): PinRefreshInterval {
  const raw = task.pin?.refresh?.interval;
  return raw === "1m" || raw === "5m" || raw === "15m" ? raw : "off";
}

export function readTestRefreshIntervalOverride(): number | undefined {
  try {
    const raw = (
      globalThis as unknown as { __UNAPP_PIN_REFRESH_MS__?: unknown }
    ).__UNAPP_PIN_REFRESH_MS__;
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 50) {
      return Math.floor(raw);
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function sanitizeRowKey(rawId: string, idx: number): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return cleaned || `row_${idx}`;
}

export function computeRowFingerprints(rows: readonly Row[]): PinRowFingerprint {
  const rowHashes: Record<string, string> = {};
  const entries: string[] = [];
  const limit = Math.min(rows.length, MAX_FINGERPRINT_ROWS);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    const key = sanitizeRowKey(row.id, i);
    const keys = Object.keys(row.values ?? {}).sort();
    const canonical = keys.map((k) => `${k}=${String(row.values[k] ?? "")}`).join("\u001f");
    const digest = hashString(`${key}\u001e${canonical}`);
    rowHashes[key] = digest;
    entries.push(`${key}:${digest}`);
  }
  entries.sort();
  return {
    fingerprint: hashString(entries.join("\n")),
    rowHashes,
  };
}

export function diffRowFingerprints(
  prev: Record<string, string> | undefined,
  next: Record<string, string>,
): PinDiffResult {
  if (!prev) {
    return {
      changed: false,
      changedCount: 0,
      addedCount: 0,
      modifiedCount: 0,
      removedCount: 0,
    };
  }
  let addedCount = 0;
  let modifiedCount = 0;
  let removedCount = 0;
  for (const [k, hash] of Object.entries(next)) {
    if (!(k in prev)) addedCount++;
    else if (prev[k] !== hash) modifiedCount++;
  }
  for (const k of Object.keys(prev)) {
    if (!(k in next)) removedCount++;
  }
  const changedCount = addedCount + modifiedCount;
  const changed = changedCount > 0 || removedCount > 0;
  return { changed, changedCount, addedCount, modifiedCount, removedCount };
}

export function isRefreshablePinnedTask(task: Task): task is MiniTask {
  if (!task.pin || task.archived || task.kind !== "mini" || !task.mcpConnector) {
    return false;
  }
  const ds = task.datasets?.[task.mcpConnector.datasetId];
  if (ds?.status === "revoked") return false;
  return true;
}

function currentMiniRows(task: MiniTask): Row[] {
  const ds = task.mcpConnector ? task.datasets?.[task.mcpConnector.datasetId] : undefined;
  if (ds && Array.isArray(ds.data)) return ds.data as Row[];
  const resolved = readMiniBinding(task, "records");
  if (Array.isArray(resolved.data)) return resolved.data;
  return task.rows ?? [];
}

export function shouldAutoRefreshPin(
  task: Task,
  nowMs: number,
  visibilityState: string,
  customOverrideMs?: number,
  paPaused = false,
): boolean {
  if (paPaused) return false;
  if (visibilityState !== "visible") return false;
  if (!isRefreshablePinnedTask(task)) return false;
  const ms = intervalToMs(getPinRefreshInterval(task), customOverrideMs);
  if (ms === null) return false;
  const lastRaw = task.pin?.refresh?.lastRefreshedAt;
  const lastMs = lastRaw ? Date.parse(lastRaw) : 0;
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= ms;
}

export function capturePinnedBaseline(task: MiniTask): PinRowFingerprint {
  const rows = currentMiniRows(task);
  const fp = computeRowFingerprints(rows);
  if (task.pin) {
    const prev = task.pin.refresh;
    task.pin.refresh = {
      interval: prev?.interval ?? "off",
      baselineFingerprint: fp.fingerprint,
      baselineRowHashes: fp.rowHashes,
      ...(prev?.lastRefreshedAt ? { lastRefreshedAt: prev.lastRefreshedAt } : {}),
    };
  }
  return fp;
}

export function setPinnedRefreshInterval(
  task: MiniTask,
  interval: PinRefreshInterval,
): void {
  if (!task.pin) return;
  const existing = task.pin.refresh;
  const fp =
    existing?.baselineRowHashes && existing?.baselineFingerprint
      ? {
          fingerprint: existing.baselineFingerprint,
          rowHashes: existing.baselineRowHashes,
        }
      : computeRowFingerprints(currentMiniRows(task));
  task.pin.refresh = {
    interval,
    baselineFingerprint: fp.fingerprint,
    baselineRowHashes: fp.rowHashes,
    ...(existing?.lastRefreshedAt ? { lastRefreshedAt: existing.lastRefreshedAt } : {}),
  };
}

export function applyPinnedRefreshOutcome(
  task: MiniTask,
  outcome: PinnedRefreshOutcome,
  isActive: boolean,
): PinUnreadEntry | null {
  if (!outcome.ok || !outcome.rows || !task.mcpConnector) {
    return null;
  }
  const connector = outcome.connector ?? task.mcpConnector;
  const prevHashes =
    task.pin?.refresh?.baselineRowHashes ??
    computeRowFingerprints(currentMiniRows(task)).rowHashes;
  const nextFp = outcome.fingerprint ?? computeRowFingerprints(outcome.rows);

  task.mcpConnector = connector;
  hydrateMiniMcpDataset(task, {
    datasetId: connector.datasetId as DatasetSource,
    source: connector.datasetId as DatasetSource,
    capability: connector.service as ServiceCapability,
    rows: outcome.rows,
    readKey: JSON.stringify([
      connector.service,
      connector.tool,
      connector.service === "local-files"
        ? (connector.dir ?? ".")
        : (connector.repo ?? "unapp-dev/unapp"),
      connector.mode ?? "mock",
    ]),
    schemaKind:
      connector.service === "local-files" ? "workspaceFiles" : "githubItems",
  });

  if (task.pin) {
    const prevMeta: PinRefreshMeta = task.pin.refresh ?? { interval: "off" };
    if (isActive) {
      task.pin.refresh = {
        interval: prevMeta.interval,
        baselineFingerprint: nextFp.fingerprint,
        baselineRowHashes: nextFp.rowHashes,
        lastRefreshedAt: outcome.refreshedAt,
      };
      return {
        count: 0,
        changed: false,
        lastRefreshedAt: outcome.refreshedAt,
      };
    }
    task.pin.refresh = {
      interval: prevMeta.interval,
      baselineFingerprint: prevMeta.baselineFingerprint ?? nextFp.fingerprint,
      baselineRowHashes: prevHashes,
      lastRefreshedAt: outcome.refreshedAt,
    };
  }

  const diff = diffRowFingerprints(prevHashes, nextFp.rowHashes);
  return {
    count: diff.changedCount,
    changed: diff.changed,
    lastRefreshedAt: outcome.refreshedAt,
  };
}

async function defaultReadOnlyConnectorFetcher(
  task: MiniTask,
  spec: Spec,
): Promise<{ rows: Row[]; connector?: MiniMcpConnector }> {
  const connector = task.mcpConnector;
  if (!connector) throw new Error("missing_connector");
  const [{ mcpRpc, callMcpTool }, connectorsMod] = await Promise.all([
    import("./mcpClient.ts"),
    import("./connectors.ts"),
  ]);
  const statuses = await mcpRpc<
    Array<{ id: string; connected: boolean; grant: string }>
  >({ op: "status" });
  const link = statuses.find((s) => s.id === connector.service);
  if (!link?.connected || link.grant === "none") {
    throw new Error("connector_not_authorized");
  }

  if (connector.service === "local-files") {
    const dirArg = connector.dir && connector.dir !== "." ? { dir: connector.dir } : {};
    const listRes = await callMcpTool("list_files", { ...dirArg, maxEntries: 60 });
    const summaryRes = await callMcpTool("workspace_summary", {}).catch(() => undefined);
    return {
      rows: connectorsMod.mapLocalFilesToInboxRows(listRes, summaryRes, spec),
      connector: {
        ...connector,
        mode: listRes.mode,
        dir: listRes.dir,
        rootLabel: listRes.rootLabel,
      },
    };
  }

  const repo = connector.repo?.trim() || "unapp-dev/unapp";
  const mode = connector.mode === "live" ? "live" : "mock";
  if (connector.tool === "list_prs") {
    const res = await callMcpTool("list_prs", { repo, state: "all", limit: 15, mode });
    return {
      rows: connectorsMod.mapGitHubPrsToBoardRows(res, spec),
      connector: {
        ...connector,
        mode: res.mode,
        repo: res.repo,
        authenticated: res.authenticated,
      },
    };
  }
  const res = await callMcpTool("list_issues", { repo, state: "all", limit: 15, mode });
  return {
    rows: connectorsMod.mapGitHubIssuesToInboxRows(res, spec),
    connector: {
      ...connector,
      mode: res.mode,
      repo: res.repo,
      authenticated: res.authenticated,
    },
  };
}

export class PinnedRefreshCoordinator {
  private readonly inFlight = new Set<string>();
  private batchRunning = false;

  get isBatchRunning(): boolean {
    return this.batchRunning;
  }

  isTaskRefreshing(taskId: string): boolean {
    return this.inFlight.has(taskId);
  }

  async refreshTask(
    task: MiniTask,
    fetcher: PinnedConnectorFetcher = defaultReadOnlyConnectorFetcher,
    nowIso = () => new Date().toISOString(),
  ): Promise<PinnedRefreshOutcome | null> {
    if (!isRefreshablePinnedTask(task) || this.inFlight.has(task.id)) {
      return null;
    }
    const spec = task.surface?.[1]?.updateComponents?.components?.[0]?.spec;
    if (!spec) return null;
    this.inFlight.add(task.id);
    try {
      const { rows, connector } = await fetcher(task, spec);
      return {
        taskId: task.id,
        ok: true,
        rows,
        connector,
        fingerprint: computeRowFingerprints(rows),
        refreshedAt: nowIso(),
      };
    } catch (err) {
      return {
        taskId: task.id,
        ok: false,
        refreshedAt: nowIso(),
        error: err instanceof Error ? err.message : "refresh_failed",
      };
    } finally {
      this.inFlight.delete(task.id);
    }
  }

  async refreshBatch(
    tasks: readonly MiniTask[],
    fetcher: PinnedConnectorFetcher = defaultReadOnlyConnectorFetcher,
    nowIso = () => new Date().toISOString(),
  ): Promise<PinnedRefreshOutcome[]> {
    if (this.batchRunning) return [];
    const eligible = tasks.filter(
      (t) => isRefreshablePinnedTask(t) && !this.inFlight.has(t.id),
    );
    if (!eligible.length) return [];
    this.batchRunning = true;
    try {
      const settled = await Promise.allSettled(
        eligible.map((t) => this.refreshTask(t, fetcher, nowIso)),
      );
      const out: PinnedRefreshOutcome[] = [];
      for (const item of settled) {
        if (item.status === "fulfilled" && item.value) {
          out.push(item.value);
        }
      }
      return out;
    } finally {
      this.batchRunning = false;
    }
  }
}
