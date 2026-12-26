import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  AgentQuotaStatus,
  AgentQuotaWindow,
  AgentTokenUsageSummary,
  AgentUsageEntry,
  AgentsUsageSnapshot,
  HostCliUsageSummary,
  UsageRange,
} from "../src/protocol.ts";
import { client as defaultCodexClient } from "./codex.ts";
import { buildAppServerArgs } from "./codexAppServer.ts";
import { resolveAgyClient } from "./antigravity.ts";
import {
  AGENT_CATALOG,
  allProviderStatuses,
  isTestDemoEnabled,
  normalizeAgentId,
  type UnifiedAgentId,
} from "./providers/index.ts";
import { createIsolatedCwd, spawnSandboxedProcess } from "./sandboxRunner.ts";

export type {
  AgentQuotaStatus,
  AgentQuotaWindow,
  AgentTokenUsageSummary,
  AgentUsageEntry,
  AgentsUsageSnapshot,
  HostCliUsageSummary,
  UsageRange,
};

const QUOTA_CACHE_TTL_MS = 60_000;
const ANTIGRAVITY_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_PROVIDER_TIMEOUT_MS = 1_800;
const MAX_PROVIDER_TIMEOUT_MS = 3_500;
const ANTIGRAVITY_LIVE_TIMEOUT_MS = 12_000;
const MAX_SCAN_FILES = 40;
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const LEDGER_RETENTION_DAYS = 90;
const LEDGER_MAX_BUCKETS = 2_000;
const DAY_MS = 24 * 60 * 60 * 1000;

type UsageLedgerBucket = {
  day: string;
  agentId: string;
  modelId: string;
  requests: number;
  errorRequests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  totalDurationMs: number;
  lastUsedAt: number;
};

type UsageLedgerFile = {
  version: 1;
  updatedAt: number;
  buckets: UsageLedgerBucket[];
};

export type QuotaProbeResult = {
  quotaStatus: AgentQuotaStatus;
  planLabel?: string;
  windows: AgentQuotaWindow[];
  updatedAt: number;
};

type QuotaCacheEntry = {
  expiresAt: number;
  result: QuotaProbeResult;
};

const quotaCache = new Map<string, QuotaCacheEntry>();
let antigravityWarmup: {
  key: string;
  promise: Promise<QuotaProbeResult>;
} | null = null;
let statusCache: {
  key: string;
  expiresAt: number;
  value: Awaited<ReturnType<typeof allProviderStatuses>>;
} | null = null;
let unsupportedAgyUsage = false;

export function clearAgentUsageCache(): void {
  quotaCache.clear();
  antigravityWarmup = null;
  statusCache = null;
  unsupportedAgyUsage = false;
}

export function normalizeUsageRange(raw: string | null | undefined): UsageRange {
  if (raw === "today" || raw === "7d" || raw === "30d") return raw;
  return "7d";
}

export function localDayKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function rangeStartMs(range: UsageRange, now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const startOfToday = d.getTime();
  if (range === "today") return startOfToday;
  const daysBack = range === "7d" ? 6 : 29;
  return startOfToday - daysBack * DAY_MS;
}

export function rangeDaySet(range: UsageRange, now = Date.now()): Set<string> {
  const days = new Set<string>();
  const count = range === "today" ? 1 : range === "7d" ? 7 : 30;
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  for (let i = 0; i < count; i += 1) {
    days.add(localDayKey(d.getTime() - i * DAY_MS));
  }
  return days;
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  const bytes = Buffer.byteLength(text, "utf8");
  return bytes > 0 ? Math.ceil(bytes / 3.5) : 0;
}

export function parseReportedUsageHeader(raw?: string | null): {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
} | null {
  if (!raw || raw === "none") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const input =
      typeof parsed.input_tokens === "number"
        ? parsed.input_tokens
        : typeof parsed.prompt_tokens === "number"
          ? parsed.prompt_tokens
          : undefined;
    const output =
      typeof parsed.output_tokens === "number"
        ? parsed.output_tokens
        : typeof parsed.completion_tokens === "number"
          ? parsed.completion_tokens
          : undefined;
    if (
      input === undefined ||
      output === undefined ||
      !Number.isFinite(input) ||
      !Number.isFinite(output) ||
      input < 0 ||
      output < 0
    ) {
      return null;
    }
    const cached =
      typeof parsed.cached_input_tokens === "number" &&
      Number.isFinite(parsed.cached_input_tokens) &&
      parsed.cached_input_tokens >= 0
        ? Math.round(parsed.cached_input_tokens)
        : 0;
    return {
      inputTokens: Math.round(input),
      outputTokens: Math.round(output),
      cachedInputTokens: Math.min(Math.round(input), cached),
    };
  } catch {
    return null;
  }
}

// ── Privacy scrubbing ──────────────────────────────────────────────────────

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SECRET_TOKEN_RE =
  /\b(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{20,}|gh[pousr]_[a-zA-Z0-9]{16,}|xox[baprs]-[a-zA-Z0-9-]{10,}|Bearer\s+[a-zA-Z0-9._~+/=-]{8,}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{6,})\b/gi;
const ABS_PATH_RE =
  /(?:\/Users\/[^\s"'`]+|\/home\/[a-zA-Z0-9._-]+\/[^\s"'`]+|[A-Za-z]:\\Users\\[^\s"'`]+)/g;

export function scrubPrivacyString(raw: string, maxLen = 80): string {
  const cleaned = raw
    .replace(EMAIL_RE, "")
    .replace(SECRET_TOKEN_RE, "")
    .replace(ABS_PATH_RE, "")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function normalizeQuotaPercent(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.min(100, Math.max(0, Math.round(raw)));
}

export function normalizeResetTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
    }
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return null;
}

export function sanitizeQuotaWindow(win: AgentQuotaWindow): AgentQuotaWindow | null {
  const usedPercent = normalizeQuotaPercent(win.usedPercent);
  if (usedPercent === null) return null;
  const id = scrubPrivacyString(String(win.id || "window"), 48) || "window";
  const label = scrubPrivacyString(String(win.label || id), 64) || id;
  const group =
    typeof win.group === "string" && win.group.trim()
      ? scrubPrivacyString(win.group, 48) || undefined
      : undefined;
  const windowMinutes =
    typeof win.windowMinutes === "number" &&
    Number.isFinite(win.windowMinutes) &&
    win.windowMinutes > 0
      ? Math.round(win.windowMinutes)
      : undefined;
  const resetsAt = normalizeResetTimestampMs(win.resetsAt);
  return {
    id,
    label,
    usedPercent,
    ...(windowMinutes !== undefined ? { windowMinutes } : {}),
    resetsAt,
    ...(group ? { group } : {}),
  };
}

export function sanitizeAgentsUsageSnapshot(
  snapshot: AgentsUsageSnapshot,
): AgentsUsageSnapshot {
  return {
    range: normalizeUsageRange(snapshot.range),
    generatedAt:
      Number.isFinite(snapshot.generatedAt) && snapshot.generatedAt > 0
        ? Math.round(snapshot.generatedAt)
        : Date.now(),
    cached: Boolean(snapshot.cached),
    agents: snapshot.agents.map((entry) => {
      const windows = entry.windows
        .map((w) => sanitizeQuotaWindow(w))
        .filter((w): w is AgentQuotaWindow => w !== null);
      const planLabel =
        typeof entry.planLabel === "string"
          ? scrubPrivacyString(entry.planLabel, 32) || undefined
          : undefined;
      return {
        agentId: scrubPrivacyString(entry.agentId, 48),
        label: scrubPrivacyString(entry.label, 64) || scrubPrivacyString(entry.agentId, 48),
        available: Boolean(entry.available),
        quotaStatus:
          entry.quotaStatus === "ok" && windows.length === 0
            ? "not-reported"
            : entry.quotaStatus,
        ...(planLabel ? { planLabel } : {}),
        windows,
        unappUsage: {
          range: normalizeUsageRange(entry.unappUsage.range),
          requests: Math.max(0, Math.round(entry.unappUsage.requests || 0)),
          ...(entry.unappUsage.errorRequests
            ? { errorRequests: Math.max(0, Math.round(entry.unappUsage.errorRequests)) }
            : {}),
          inputTokens: Math.max(0, Math.round(entry.unappUsage.inputTokens || 0)),
          outputTokens: Math.max(0, Math.round(entry.unappUsage.outputTokens || 0)),
          ...(entry.unappUsage.cachedInputTokens
            ? {
                cachedInputTokens: Math.max(
                  0,
                  Math.round(entry.unappUsage.cachedInputTokens),
                ),
              }
            : {}),
          totalTokens: Math.max(0, Math.round(entry.unappUsage.totalTokens || 0)),
          ...(entry.unappUsage.totalDurationMs
            ? {
                totalDurationMs: Math.max(
                  0,
                  Math.round(entry.unappUsage.totalDurationMs),
                ),
              }
            : {}),
          lastUsedAt:
            typeof entry.unappUsage.lastUsedAt === "number" &&
            Number.isFinite(entry.unappUsage.lastUsedAt) &&
            entry.unappUsage.lastUsedAt > 0
              ? Math.round(entry.unappUsage.lastUsedAt)
              : null,
        },
        ...(entry.hostCliUsage
          ? {
              hostCliUsage: {
                range: normalizeUsageRange(entry.hostCliUsage.range),
                sessions: Math.max(0, Math.round(entry.hostCliUsage.sessions || 0)),
                inputTokens: Math.max(0, Math.round(entry.hostCliUsage.inputTokens || 0)),
                cachedInputTokens: Math.max(
                  0,
                  Math.round(entry.hostCliUsage.cachedInputTokens || 0),
                ),
                outputTokens: Math.max(0, Math.round(entry.hostCliUsage.outputTokens || 0)),
                totalTokens: Math.max(0, Math.round(entry.hostCliUsage.totalTokens || 0)),
                lastUsedAt:
                  typeof entry.hostCliUsage.lastUsedAt === "number" &&
                  Number.isFinite(entry.hostCliUsage.lastUsedAt) &&
                  entry.hostCliUsage.lastUsedAt > 0
                    ? Math.round(entry.hostCliUsage.lastUsedAt)
                    : null,
              },
            }
          : {}),
        updatedAt:
          Number.isFinite(entry.updatedAt) && entry.updatedAt > 0
            ? Math.round(entry.updatedAt)
            : Date.now(),
      };
    }),
  };
}

// ── Universal UnApp Usage Ledger (0600 local JSON) ─────────────────────────

export function usageLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.UNAPP_USAGE_LEDGER?.trim();
  if (custom) return resolve(custom);
  const runtimeCfg = env.UNAPP_RUNTIME_CONFIG?.trim();
  if (runtimeCfg) return join(dirname(resolve(runtimeCfg)), "usage-ledger.json");
  if (env.NODE_TEST_CONTEXT) {
    return join(tmpdir(), `unapp-test-usage-ledger-${process.pid}.json`);
  }
  return join(homedir(), ".config", "unapp", "usage-ledger.json");
}

function emptyLedger(now = Date.now()): UsageLedgerFile {
  return { version: 1, updatedAt: now, buckets: [] };
}

export function readUsageLedger(
  env: NodeJS.ProcessEnv = process.env,
): UsageLedgerFile {
  const filePath = usageLedgerPath(env);
  if (!existsSync(filePath)) return emptyLedger();
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<UsageLedgerFile>;
    if (!raw || raw.version !== 1 || !Array.isArray(raw.buckets)) return emptyLedger();
    const buckets: UsageLedgerBucket[] = [];
    for (const item of raw.buckets) {
      if (!item || typeof item !== "object") continue;
      const b = item as Partial<UsageLedgerBucket>;
      if (
        typeof b.day !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(b.day) ||
        typeof b.agentId !== "string" ||
        !b.agentId.trim()
      ) {
        continue;
      }
      buckets.push({
        day: b.day,
        agentId: b.agentId.trim().slice(0, 48),
        modelId:
          typeof b.modelId === "string" && b.modelId.trim()
            ? b.modelId.trim().slice(0, 120)
            : "default",
        requests: Math.max(0, Math.round(Number(b.requests) || 0)),
        errorRequests: Math.max(0, Math.round(Number(b.errorRequests) || 0)),
        inputTokens: Math.max(0, Math.round(Number(b.inputTokens) || 0)),
        outputTokens: Math.max(0, Math.round(Number(b.outputTokens) || 0)),
        cachedInputTokens: Math.max(0, Math.round(Number(b.cachedInputTokens) || 0)),
        totalDurationMs: Math.max(0, Math.round(Number(b.totalDurationMs) || 0)),
        lastUsedAt: Math.max(0, Math.round(Number(b.lastUsedAt) || 0)),
      });
    }
    return {
      version: 1,
      updatedAt:
        typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
          ? Math.round(raw.updatedAt)
          : Date.now(),
      buckets,
    };
  } catch {
    return emptyLedger();
  }
}

function writeUsageLedger(
  ledger: UsageLedgerFile,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const filePath = usageLedgerPath(env);
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore on filesystems that disallow chmod */
  }
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, JSON.stringify(ledger, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    /* ignore */
  }
  renameSync(tmpPath, filePath);
}

export type RecordUnappUsageInput = {
  agentId: string;
  modelId?: string;
  ok: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reportedUsageHeader?: string | null;
  promptText?: string;
  responseText?: string;
  durationMs?: number;
  now?: number;
  env?: NodeJS.ProcessEnv;
};

export function recordUnappUsage(input: RecordUnappUsageInput): void {
  try {
    const env = input.env ?? process.env;
    const now = input.now ?? Date.now();
    const agentId = (
      normalizeAgentId(input.agentId) ?? input.agentId.trim()
    ).slice(0, 48);
    if (!agentId) return;
    const modelId = input.modelId?.trim().slice(0, 120) || "default";
    const day = localDayKey(now);

    const parsedHeader = parseReportedUsageHeader(input.reportedUsageHeader);
    const inputTokens = Math.max(
      0,
      Math.round(
        input.inputTokens ??
          parsedHeader?.inputTokens ??
          (input.promptText ? estimateTokensFromText(input.promptText) : 0),
      ),
    );
    const outputTokens = Math.max(
      0,
      Math.round(
        input.outputTokens ??
          parsedHeader?.outputTokens ??
          (input.responseText ? estimateTokensFromText(input.responseText) : 0),
      ),
    );
    const cachedInputTokens = Math.max(
      0,
      Math.min(
        inputTokens,
        Math.round(
          input.cachedInputTokens ?? parsedHeader?.cachedInputTokens ?? 0,
        ),
      ),
    );
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));

    const ledger = readUsageLedger(env);
    const cutoffDay = localDayKey(now - LEDGER_RETENTION_DAYS * DAY_MS);
    const retained = ledger.buckets.filter((b) => b.day >= cutoffDay);

    const existing = retained.find(
      (b) => b.day === day && b.agentId === agentId && b.modelId === modelId,
    );
    if (existing) {
      existing.requests += 1;
      if (!input.ok) existing.errorRequests += 1;
      existing.inputTokens += inputTokens;
      existing.outputTokens += outputTokens;
      existing.cachedInputTokens += cachedInputTokens;
      existing.totalDurationMs += durationMs;
      existing.lastUsedAt = Math.max(existing.lastUsedAt, now);
    } else {
      retained.push({
        day,
        agentId,
        modelId,
        requests: 1,
        errorRequests: input.ok ? 0 : 1,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        totalDurationMs: durationMs,
        lastUsedAt: now,
      });
    }

    const bounded =
      retained.length > LEDGER_MAX_BUCKETS
        ? retained
            .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
            .slice(-LEDGER_MAX_BUCKETS)
        : retained;

    writeUsageLedger(
      { version: 1, updatedAt: now, buckets: bounded },
      env,
    );
  } catch {
    /* telemetry writes must never break user requests */
  }
}

export function aggregateUnappUsageByAgent(
  ledger: UsageLedgerFile,
  range: UsageRange,
  now = Date.now(),
): Map<string, AgentTokenUsageSummary> {
  const days = rangeDaySet(range, now);
  const out = new Map<string, AgentTokenUsageSummary>();
  for (const b of ledger.buckets) {
    if (!days.has(b.day)) continue;
    const prev = out.get(b.agentId) ?? {
      range,
      requests: 0,
      errorRequests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      totalTokens: 0,
      totalDurationMs: 0,
      lastUsedAt: null,
    };
    prev.requests += b.requests;
    prev.errorRequests = (prev.errorRequests ?? 0) + b.errorRequests;
    prev.inputTokens += b.inputTokens;
    prev.outputTokens += b.outputTokens;
    prev.cachedInputTokens = (prev.cachedInputTokens ?? 0) + b.cachedInputTokens;
    prev.totalTokens = prev.inputTokens + prev.outputTokens;
    prev.totalDurationMs = (prev.totalDurationMs ?? 0) + b.totalDurationMs;
    prev.lastUsedAt =
      prev.lastUsedAt === null
        ? b.lastUsedAt || null
        : Math.max(prev.lastUsedAt, b.lastUsedAt || 0);
    out.set(b.agentId, prev);
  }
  return out;
}

function emptyUsageSummary(range: UsageRange): AgentTokenUsageSummary {
  return {
    range,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    lastUsedAt: null,
  };
}

// ── Provider Window Parsers ────────────────────────────────────────────────

function codexWindowLabel(minutes?: number, fallback = "Limit"): string {
  if (minutes === 300) return "5h";
  if (minutes === 10080) return "7d";
  if (minutes && minutes >= 1440 && minutes % 1440 === 0) {
    return `${minutes / 1440}d`;
  }
  if (minutes && minutes >= 60 && minutes % 60 === 0) {
    return `${minutes / 60}h`;
  }
  return fallback;
}

function parseCodexSingleWindow(
  raw: unknown,
  fallbackId: string,
): AgentQuotaWindow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const usedPercent = normalizeQuotaPercent(
    r.usedPercent ?? r.used_percent,
  );
  if (usedPercent === null) return null;
  const rawMinutes = r.windowDurationMins ?? r.window_minutes;
  const windowMinutes =
    typeof rawMinutes === "number" && Number.isFinite(rawMinutes) && rawMinutes > 0
      ? Math.round(rawMinutes)
      : undefined;
  const resetsAt = normalizeResetTimestampMs(r.resetsAt ?? r.resets_at);
  const id =
    windowMinutes === 300
      ? "5h"
      : windowMinutes === 10080
        ? "7d"
        : fallbackId;
  return sanitizeQuotaWindow({
    id,
    label: codexWindowLabel(windowMinutes, fallbackId),
    usedPercent,
    ...(windowMinutes !== undefined ? { windowMinutes } : {}),
    resetsAt,
  });
}

export function parseCodexRateLimitsPayload(raw: unknown): {
  windows: AgentQuotaWindow[];
  planLabel?: string;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { windows: [] };
  }
  const root = raw as Record<string, unknown>;
  const rl =
    root.rateLimits && typeof root.rateLimits === "object"
      ? (root.rateLimits as Record<string, unknown>)
      : root.rate_limits && typeof root.rate_limits === "object"
        ? (root.rate_limits as Record<string, unknown>)
        : root;
  const windows: AgentQuotaWindow[] = [];
  const primary = parseCodexSingleWindow(rl.primary, "primary");
  if (primary) windows.push(primary);
  const secondary = parseCodexSingleWindow(rl.secondary, "secondary");
  if (secondary && !windows.some((w) => w.id === secondary.id)) {
    windows.push(secondary);
  }
  windows.sort((a, b) => (a.windowMinutes ?? 999999) - (b.windowMinutes ?? 999999));
  const rawPlan = rl.planType ?? rl.plan_type ?? root.planType ?? root.plan_type;
  const planLabel =
    typeof rawPlan === "string" && rawPlan.trim()
      ? scrubPrivacyString(rawPlan, 32) || undefined
      : undefined;
  return { windows, ...(planLabel ? { planLabel } : {}) };
}

export function parseAntigravityUsageStdout(stdout: string): {
  windows: AgentQuotaWindow[];
  sawModelTurn: boolean;
} {
  let sawModelTurn = false;
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (
      (typeof obj.num_turns === "number" && obj.num_turns > 0) ||
      (typeof obj.conversation_id === "string" && obj.conversation_id.trim().length > 0)
    ) {
      sawModelTurn = true;
    }
    if (obj.status !== "SUCCESS") continue;
    const cmd = obj.command as Record<string, unknown> | undefined;
    if (!cmd || cmd.name !== "usage") continue;
    const data = cmd.data as Record<string, unknown> | undefined;
    if (!data || !Array.isArray(data.groups)) continue;

    const windows: AgentQuotaWindow[] = [];
    for (const rawGroup of data.groups) {
      if (!rawGroup || typeof rawGroup !== "object") continue;
      const g = rawGroup as Record<string, unknown>;
      const groupName =
        typeof g.name === "string" && g.name.trim()
          ? scrubPrivacyString(g.name, 48)
          : "";
      const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
      if (!groupName) continue;
      const activeBuckets = rawBuckets.filter(
        (b): b is Record<string, unknown> =>
          Boolean(b && typeof b === "object" && (b as Record<string, unknown>).disabled !== true),
      );
      for (const b of activeBuckets) {
        const fraction = b.remaining_fraction;
        if (typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
        const usedPercent = normalizeQuotaPercent((1 - fraction) * 100);
        if (usedPercent === null) continue;
        const rawWin = typeof b.window === "string" ? b.window : "";
        const windowMinutes =
          rawWin === "5h" ? 300 : rawWin === "weekly" ? 10080 : undefined;
        const rawId =
          typeof b.id === "string" && b.id.trim()
            ? b.id.trim()
            : `${groupName}-${rawWin || "quota"}`;
        const winShort =
          windowMinutes === 300
            ? "5h"
            : windowMinutes === 10080
              ? "7d"
              : typeof b.name === "string"
                ? scrubPrivacyString(b.name, 32)
                : "";
        const label =
          activeBuckets.length > 1 && winShort
            ? `${groupName} · ${winShort}`
            : groupName;
        const sanitized = sanitizeQuotaWindow({
          id: rawId,
          label,
          group: groupName,
          usedPercent,
          ...(windowMinutes !== undefined ? { windowMinutes } : {}),
          resetsAt: normalizeResetTimestampMs(b.reset_time),
        });
        if (sanitized) windows.push(sanitized);
      }
    }
    return { windows, sawModelTurn };
  }
  return { windows: [], sawModelTurn };
}

export function parseClaudeOAuthUsageResponse(raw: unknown): AgentQuotaWindow[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const r = raw as Record<string, unknown>;
  const windows: AgentQuotaWindow[] = [];
  const parseWin = (
    item: unknown,
    id: string,
    label: string,
    windowMinutes: number,
  ) => {
    if (!item || typeof item !== "object") return;
    const w = item as Record<string, unknown>;
    const rawPct = w.utilization ?? w.used_percentage ?? w.usedPercent;
    const usedPercent = normalizeQuotaPercent(rawPct);
    if (usedPercent === null) return;
    const sanitized = sanitizeQuotaWindow({
      id,
      label,
      usedPercent,
      windowMinutes,
      resetsAt: normalizeResetTimestampMs(w.resets_at ?? w.resetsAt),
    });
    if (sanitized) windows.push(sanitized);
  };
  parseWin(r.five_hour, "5h", "5h", 300);
  parseWin(r.seven_day, "7d", "7d", 10080);
  return windows;
}

// ── Bounded Local Transcript Scanners (< 80ms) ─────────────────────────────

function collectRecentJsonlFiles(
  rootDir: string,
  maxFiles = MAX_SCAN_FILES,
  minMtimeMs = 0,
): { path: string; mtimeMs: number; size: number }[] {
  if (!existsSync(rootDir)) return [];
  const found: { path: string; mtimeMs: number; size: number }[] = [];
  const stack: { dir: string; depth: number }[] = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > 5) continue;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = statSync(full);
          if (st.mtimeMs >= minMtimeMs) {
            found.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          /* ignore */
        }
      }
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles);
}

export function scanCodexLocalSessions(opts: {
  codexHome?: string;
  range: UsageRange;
  now?: number;
  maxFiles?: number;
}): {
  hostCliUsage?: HostCliUsageSummary;
  fallbackQuota?: { windows: AgentQuotaWindow[]; planLabel?: string; at: number };
} {
  const now = opts.now ?? Date.now();
  const codexHome = opts.codexHome ?? join(homedir(), ".codex");
  const sessionsDir = join(codexHome, "sessions");
  const minMs = rangeStartMs(opts.range, now);
  const files = collectRecentJsonlFiles(
    sessionsDir,
    opts.maxFiles ?? MAX_SCAN_FILES,
    0,
  );
  if (files.length === 0) return {};

  let sessions = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let lastUsedAt: number | null = null;
  let fallbackQuota:
    | { windows: AgentQuotaWindow[]; planLabel?: string; at: number }
    | undefined;

  for (const f of files) {
    if (f.size > MAX_SCAN_FILE_BYTES) continue;
    const inRange = f.mtimeMs >= minMs;
    if (!inRange && fallbackQuota) continue;
    let content: string;
    try {
      content = readFileSync(f.path, "utf8");
    } catch {
      continue;
    }
    let sessionHadUsage = false;
    let fileLastTotal: {
      input: number;
      cached: number;
      output: number;
      ts: number;
    } | null = null;
    let fileDeltaInput = 0;
    let fileDeltaCached = 0;
    let fileDeltaOutput = 0;

    for (const line of content.split("\n")) {
      if (!line.includes("token_count")) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const payload =
        parsed.payload && typeof parsed.payload === "object"
          ? (parsed.payload as Record<string, unknown>)
          : null;
      if (!payload || payload.type !== "token_count") continue;
      const lineTs =
        typeof parsed.timestamp === "string"
          ? Date.parse(parsed.timestamp)
          : f.mtimeMs;
      const ts = Number.isFinite(lineTs) ? lineTs : f.mtimeMs;

      if (!fallbackQuota && payload.rate_limits) {
        const rl = parseCodexRateLimitsPayload(payload.rate_limits);
        if (rl.windows.length > 0) {
          fallbackQuota = { ...rl, at: ts };
        }
      }

      if (!inRange || ts < minMs) continue;
      const info =
        payload.info && typeof payload.info === "object"
          ? (payload.info as Record<string, unknown>)
          : null;
      if (!info) continue;
      const lastU =
        info.last_token_usage && typeof info.last_token_usage === "object"
          ? (info.last_token_usage as Record<string, unknown>)
          : null;
      const totalU =
        info.total_token_usage && typeof info.total_token_usage === "object"
          ? (info.total_token_usage as Record<string, unknown>)
          : null;
      if (lastU) {
        const iTok = Math.max(0, Number(lastU.input_tokens) || 0);
        const cTok = Math.max(0, Number(lastU.cached_input_tokens) || 0);
        const oTok = Math.max(0, Number(lastU.output_tokens) || 0);
        if (iTok > 0 || oTok > 0) {
          fileDeltaInput += iTok;
          fileDeltaCached += Math.min(iTok, cTok);
          fileDeltaOutput += oTok;
          sessionHadUsage = true;
          lastUsedAt = lastUsedAt === null ? ts : Math.max(lastUsedAt, ts);
        }
      } else if (totalU) {
        const iTok = Math.max(0, Number(totalU.input_tokens) || 0);
        const cTok = Math.max(0, Number(totalU.cached_input_tokens) || 0);
        const oTok = Math.max(0, Number(totalU.output_tokens) || 0);
        fileLastTotal = {
          input: iTok,
          cached: Math.min(iTok, cTok),
          output: oTok,
          ts,
        };
      }
    }

    if (sessionHadUsage) {
      sessions += 1;
      inputTokens += Math.round(fileDeltaInput);
      cachedInputTokens += Math.round(fileDeltaCached);
      outputTokens += Math.round(fileDeltaOutput);
    } else if (fileLastTotal && (fileLastTotal.input > 0 || fileLastTotal.output > 0)) {
      sessions += 1;
      inputTokens += Math.round(fileLastTotal.input);
      cachedInputTokens += Math.round(fileLastTotal.cached);
      outputTokens += Math.round(fileLastTotal.output);
      lastUsedAt =
        lastUsedAt === null
          ? fileLastTotal.ts
          : Math.max(lastUsedAt, fileLastTotal.ts);
    }
  }

  return {
    ...(sessions > 0
      ? {
          hostCliUsage: {
            range: opts.range,
            sessions,
            inputTokens,
            cachedInputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            lastUsedAt,
          },
        }
      : {}),
    ...(fallbackQuota ? { fallbackQuota } : {}),
  };
}

export function scanClaudeLocalSessions(opts: {
  claudeDir?: string;
  range: UsageRange;
  now?: number;
  maxFiles?: number;
}): HostCliUsageSummary | undefined {
  const now = opts.now ?? Date.now();
  const claudeDir = opts.claudeDir ?? join(homedir(), ".claude");
  const projectsDir = join(claudeDir, "projects");
  const minMs = rangeStartMs(opts.range, now);
  const files = collectRecentJsonlFiles(
    projectsDir,
    opts.maxFiles ?? MAX_SCAN_FILES,
    Math.max(0, minMs - DAY_MS),
  );
  if (files.length === 0) return undefined;

  let sessions = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let lastUsedAt: number | null = null;

  for (const f of files) {
    if (f.size > MAX_SCAN_FILE_BYTES) continue;
    let content: string;
    try {
      content = readFileSync(f.path, "utf8");
    } catch {
      continue;
    }
    let sessionHasTokens = false;
    const seenMessageIds = new Set<string>();
    for (const line of content.split("\n")) {
      if (!line.includes('"usage"')) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const lineTs =
        typeof parsed.timestamp === "string"
          ? Date.parse(parsed.timestamp)
          : f.mtimeMs;
      const ts = Number.isFinite(lineTs) ? lineTs : f.mtimeMs;
      if (ts < minMs) continue;

      const msg =
        parsed.message && typeof parsed.message === "object"
          ? (parsed.message as Record<string, unknown>)
          : null;
      const usage =
        msg?.usage && typeof msg.usage === "object"
          ? (msg.usage as Record<string, unknown>)
          : null;
      if (!usage) continue;
      const msgId = typeof msg?.id === "string" ? msg.id : "";
      if (msgId && seenMessageIds.has(msgId)) continue;
      if (msgId) seenMessageIds.add(msgId);

      const rawInput = Math.max(0, Number(usage.input_tokens) || 0);
      const cacheCreate = Math.max(
        0,
        Number(usage.cache_creation_input_tokens) || 0,
      );
      const cacheRead = Math.max(0, Number(usage.cache_read_input_tokens) || 0);
      const outTok = Math.max(0, Number(usage.output_tokens) || 0);
      const totalIn = rawInput + cacheCreate + cacheRead;
      if (totalIn === 0 && outTok === 0) continue;

      sessionHasTokens = true;
      inputTokens += Math.round(totalIn);
      cachedInputTokens += Math.round(cacheRead);
      outputTokens += Math.round(outTok);
      lastUsedAt = lastUsedAt === null ? ts : Math.max(lastUsedAt, ts);
    }
    if (sessionHasTokens) sessions += 1;
  }

  if (sessions === 0) return undefined;
  return {
    range: opts.range,
    sessions,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    lastUsedAt,
  };
}

// ── Live Zero-Inference Provider Probes ────────────────────────────────────

export async function probeCodexLiveQuota(
  signal: AbortSignal,
  opts?: {
    timeoutMs?: number;
    executable?: string;
    fallbackQuota?: { windows: AgentQuotaWindow[]; planLabel?: string; at: number };
    now?: number;
  },
): Promise<QuotaProbeResult> {
  const now = opts?.now ?? Date.now();
  const executable = opts?.executable ?? defaultCodexClient.executable;
  const fallback = (): QuotaProbeResult => {
    if (opts?.fallbackQuota && opts.fallbackQuota.windows.length > 0) {
      return {
        quotaStatus: "ok",
        ...(opts.fallbackQuota.planLabel
          ? { planLabel: opts.fallbackQuota.planLabel }
          : {}),
        windows: opts.fallbackQuota.windows,
        updatedAt: opts.fallbackQuota.at || now,
      };
    }
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  };

  if (!existsSync(executable)) return fallback();

  const timeoutMs = Math.min(
    MAX_PROVIDER_TIMEOUT_MS,
    Math.max(400, opts?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS),
  );
  const isolated = await createIsolatedCwd("unapp-codex-usage-");
  const probeController = new AbortController();
  const timer = setTimeout(() => probeController.abort(), timeoutMs);
  const combinedSignal = AbortSignal.any([signal, probeController.signal]);

  try {
    const handle = spawnSandboxedProcess({
      executable,
      args: buildAppServerArgs([]),
      cwd: isolated.cwd,
      env: defaultCodexClient.environment,
      signal: combinedSignal,
      stdinMode: "pipe",
    });

    const writeLine = (payload: Record<string, unknown>) => {
      if (handle.child.stdin.destroyed || handle.child.stdin.writableEnded) return;
      try {
        handle.child.stdin.write(JSON.stringify(payload) + "\n");
      } catch {
        /* ignore */
      }
    };

    try {
      const rpcResult = await new Promise<{
        accountType?: string;
        planType?: string;
        rateLimits?: unknown;
      }>((resolvePromise, rejectPromise) => {
        let settled = false;
        let accountType: string | undefined;
        let planType: string | undefined;
        let gotAccount = false;
        let gotLimits = false;
        let rateLimits: unknown;

        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          if (err) rejectPromise(err);
          else resolvePromise({ accountType, planType, rateLimits });
        };

        let buf = "";
        handle.child.stdout.setEncoding("utf8");
        handle.child.stdout.on("data", (chunk: string) => {
          buf += chunk;
          if (Buffer.byteLength(buf, "utf8") > 256 * 1024) {
            finish(new Error("response too large"));
            return;
          }
          for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (msg.id === 1) {
              if (msg.error) {
                finish(new Error("initialize failed"));
                return;
              }
              writeLine({ jsonrpc: "2.0", method: "initialized" });
              writeLine({
                jsonrpc: "2.0",
                id: 2,
                method: "account/read",
                params: {},
              });
              writeLine({
                jsonrpc: "2.0",
                id: 3,
                method: "account/rateLimits/read",
                params: {},
              });
            } else if (msg.id === 2) {
              gotAccount = true;
              const acc = (msg.result as { account?: Record<string, unknown> } | undefined)
                ?.account;
              if (acc) {
                if (typeof acc.type === "string") accountType = acc.type;
                if (typeof acc.planType === "string") planType = acc.planType;
              }
              if (accountType === "apiKey") {
                finish();
                return;
              }
              if (gotLimits) finish();
            } else if (msg.id === 3) {
              gotLimits = true;
              if (!msg.error) rateLimits = msg.result;
              if (gotAccount) finish();
            }
          }
        });

        void handle.spawnError.catch((err) => finish(err as Error));
        void handle.closed.then(() => {
          if (!settled) finish(new Error("exited early"));
        });
        combinedSignal.addEventListener("abort", () => finish(new Error("aborted")), {
          once: true,
        });

        writeLine({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: {
              name: "unapp",
              title: "UnApp Usage Probe",
              version: "0.1.0",
            },
            capabilities: {
              experimentalApi: false,
              requestAttestation: false,
              mcpServerOpenaiFormElicitation: false,
            },
          },
        });
      });

      if (rpcResult.accountType === "apiKey") {
        return { quotaStatus: "not-reported", windows: [], updatedAt: now };
      }
      const parsed = parseCodexRateLimitsPayload(rpcResult.rateLimits);
      const planLabel =
        parsed.planLabel ??
        (rpcResult.planType
          ? scrubPrivacyString(rpcResult.planType, 32) || undefined
          : undefined);
      if (parsed.windows.length > 0) {
        return {
          quotaStatus: "ok",
          ...(planLabel ? { planLabel } : {}),
          windows: parsed.windows,
          updatedAt: now,
        };
      }
      return fallback();
    } finally {
      try {
        handle.child.stdin.end();
      } catch {
        /* ignore */
      }
      handle.kill();
      await handle.closed.catch(() => undefined);
    }
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
    await isolated.cleanup().catch(() => undefined);
  }
}

export async function probeAntigravityLiveQuota(
  signal: AbortSignal,
  opts?: {
    timeoutMs?: number;
    executable?: string | null;
    env?: NodeJS.ProcessEnv;
    now?: number;
  },
): Promise<QuotaProbeResult> {
  const now = opts?.now ?? Date.now();
  const env = opts?.env ?? process.env;
  if (unsupportedAgyUsage) {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  }
  const agyClient =
    opts?.executable !== undefined
      ? { executable: opts.executable ?? "", found: Boolean(opts.executable) }
      : resolveAgyClient({ env });
  const executable = agyClient.executable;
  if (!agyClient.found || !executable || !existsSync(executable)) {
    return { quotaStatus: "unavailable", windows: [], updatedAt: now };
  }

  const rawEnvTimeout = Number(env.UNAPP_AGY_USAGE_TIMEOUT_MS);
  const timeoutMs = Math.min(
    ANTIGRAVITY_LIVE_TIMEOUT_MS,
    Math.max(
      400,
      opts?.timeoutMs ??
        (Number.isFinite(rawEnvTimeout) && rawEnvTimeout > 0
          ? rawEnvTimeout
          : DEFAULT_PROVIDER_TIMEOUT_MS),
    ),
  );

  const probeController = new AbortController();
  const timer = setTimeout(() => probeController.abort(), timeoutMs);
  timer.unref?.();
  const combinedSignal = AbortSignal.any([signal, probeController.signal]);

  try {
    const stdout = await new Promise<string>((resolvePromise, rejectPromise) => {
      let settled = false;
      const child = spawn(executable, ["usage", "--output-format", "json"], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...env,
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
          NO_COLOR: "1",
          CI: "1",
        },
        windowsHide: true,
      });

      const killChild = () => {
        try {
          if (!child.killed) child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        const force = setTimeout(() => {
          try {
            if (!child.killed) child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }, 250);
        force.unref?.();
      };

      const finish = (out: string, err?: Error) => {
        if (settled) return;
        settled = true;
        combinedSignal.removeEventListener("abort", onAbort);
        if (err) rejectPromise(err);
        else resolvePromise(out);
      };

      const onAbort = () => {
        killChild();
        finish("", new Error("timeout"));
      };
      combinedSignal.addEventListener("abort", onAbort, { once: true });

      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (Buffer.byteLength(out, "utf8") < 512 * 1024) {
          out += chunk;
        }
      });
      child.on("error", (err) => finish("", err));
      child.on("close", (code) => {
        if (code === 0 || out.includes('"command"')) finish(out);
        else finish("", new Error(`exit ${code}`));
      });
    });

    const parsed = parseAntigravityUsageStdout(stdout);
    if (parsed.sawModelTurn) {
      unsupportedAgyUsage = true;
      return { quotaStatus: "not-reported", windows: [], updatedAt: now };
    }
    if (parsed.windows.length > 0) {
      return {
        quotaStatus: "ok",
        windows: parsed.windows,
        updatedAt: now,
      };
    }
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  } catch {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeClaudeLiveQuota(
  signal: AbortSignal,
  opts?: {
    claudeDir?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    now?: number;
  },
): Promise<QuotaProbeResult> {
  const now = opts?.now ?? Date.now();
  const claudeDir = opts?.claudeDir ?? join(homedir(), ".claude");
  const credFile = join(claudeDir, ".credentials.json");
  // Strictly prompt-free: NEVER invoke macOS `security` Keychain CLI.
  // Only read silent file-based OAuth credentials when present.
  if (!existsSync(credFile)) {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  }
  let accessToken: string | null = null;
  let planLabel: string | undefined;
  try {
    const raw = JSON.parse(readFileSync(credFile, "utf8")) as {
      claudeAiOauth?: {
        accessToken?: unknown;
        expiresAt?: unknown;
        subscriptionType?: unknown;
      };
    };
    const oauth = raw.claudeAiOauth;
    if (typeof oauth?.accessToken === "string" && oauth.accessToken.trim()) {
      const expiresAt =
        typeof oauth.expiresAt === "number" ? oauth.expiresAt : undefined;
      if (!expiresAt || expiresAt > now + 30_000) {
        accessToken = oauth.accessToken.trim();
      }
    }
    if (typeof oauth?.subscriptionType === "string" && oauth.subscriptionType.trim()) {
      planLabel = scrubPrivacyString(oauth.subscriptionType, 32) || undefined;
    }
  } catch {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  }
  if (!accessToken) {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  }

  const timeoutMs = Math.min(
    MAX_PROVIDER_TIMEOUT_MS,
    Math.max(400, opts?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS),
  );
  const probeController = new AbortController();
  const timer = setTimeout(() => probeController.abort(), timeoutMs);
  const combinedSignal = AbortSignal.any([signal, probeController.signal]);
  try {
    const res = await (opts?.fetchImpl ?? fetch)(
      "https://api.anthropic.com/api/oauth/usage",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "anthropic-beta": "oauth-2025-04-20",
          Accept: "application/json",
        },
        signal: combinedSignal,
      },
    );
    if (!res.ok) {
      return { quotaStatus: "not-reported", windows: [], updatedAt: now };
    }
    const body = (await res.json()) as unknown;
    const windows = parseClaudeOAuthUsageResponse(body);
    return {
      quotaStatus: windows.length > 0 ? "ok" : "not-reported",
      ...(planLabel ? { planLabel } : {}),
      windows,
      updatedAt: now,
    };
  } catch {
    return { quotaStatus: "not-reported", windows: [], updatedAt: now };
  } finally {
    clearTimeout(timer);
  }
}

// ── Test/CI Fixture Support ────────────────────────────────────────────────

type UsageFixtureAgent = {
  quotaStatus?: AgentQuotaStatus;
  planLabel?: string;
  windows?: AgentQuotaWindow[];
  hostCliUsage?: Partial<HostCliUsageSummary>;
};

type UsageFixturePayload = {
  agents?: Record<string, UsageFixtureAgent>;
};

function readFixturePayload(env: NodeJS.ProcessEnv): UsageFixturePayload | null {
  const raw = env.UNAPP_USAGE_FIXTURE_JSON?.trim();
  if (raw) {
    try {
      const jsonText =
        raw.startsWith("{") ? raw : existsSync(raw) ? readFileSync(raw, "utf8") : "";
      if (jsonText) {
        return JSON.parse(jsonText) as UsageFixturePayload;
      }
    } catch {
      return null;
    }
  }
  if (isTestDemoEnabled(env) && env.UNAPP_USAGE_PROBE_LIVE !== "1") {
    const baseReset5h = Date.now() + 2 * 3600_000;
    const baseReset7d = Date.now() + 4 * DAY_MS;
    return {
      agents: {
        codex: {
          quotaStatus: "ok",
          planLabel: "plus",
          windows: [
            {
              id: "5h",
              label: "5h",
              usedPercent: 24,
              windowMinutes: 300,
              resetsAt: baseReset5h,
            },
            {
              id: "7d",
              label: "7d",
              usedPercent: 42,
              windowMinutes: 10080,
              resetsAt: baseReset7d,
            },
          ],
          hostCliUsage: {
            sessions: 4,
            inputTokens: 48200,
            cachedInputTokens: 32000,
            outputTokens: 6400,
            totalTokens: 54600,
            lastUsedAt: Date.now() - 120_000,
          },
        },
        antigravity: {
          quotaStatus: "ok",
          windows: [
            {
              id: "gemini-5h",
              label: "Gemini Models · 5h",
              group: "Gemini Models",
              usedPercent: 31,
              windowMinutes: 300,
              resetsAt: baseReset5h,
            },
            {
              id: "gemini-weekly",
              label: "Gemini Models · 7d",
              group: "Gemini Models",
              usedPercent: 46,
              windowMinutes: 10080,
              resetsAt: baseReset7d,
            },
          ],
        },
        claude: {
          quotaStatus: "not-reported",
          windows: [],
          hostCliUsage: {
            sessions: 2,
            inputTokens: 18500,
            cachedInputTokens: 9000,
            outputTokens: 3100,
            totalTokens: 21600,
            lastUsedAt: Date.now() - 600_000,
          },
        },
      },
    };
  }
  return null;
}

// ── Unified Snapshot Orchestrator ──────────────────────────────────────────

export type GetAgentsUsageOptions = {
  range?: UsageRange;
  refresh?: boolean;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  now?: number;
  providerTimeoutMs?: number;
  codexHome?: string;
  claudeDir?: string;
  probeCodex?: (
    signal: AbortSignal,
    fallback?: { windows: AgentQuotaWindow[]; planLabel?: string; at: number },
  ) => Promise<QuotaProbeResult>;
  probeAntigravity?: (signal: AbortSignal) => Promise<QuotaProbeResult>;
  probeClaude?: (signal: AbortSignal) => Promise<QuotaProbeResult>;
};

export async function getAgentsUsageSnapshot(
  opts: GetAgentsUsageOptions = {},
): Promise<AgentsUsageSnapshot> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const range = normalizeUsageRange(opts.range);
  const refresh = opts.refresh === true;
  const signal = opts.signal ?? new AbortController().signal;
  const providerTimeoutMs = Math.min(
    MAX_PROVIDER_TIMEOUT_MS,
    Math.max(400, opts.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS),
  );

  const ledger = readUsageLedger(env);
  const ledgerByAgent = aggregateUnappUsageByAgent(ledger, range, now);
  const statusCacheKey = `${env.UNAPP_RUNTIME_CONFIG ?? ""}|${env.UNAPP_ENABLE_TEST_DEMO ?? ""}|${env.UNAPP_AGENT ?? ""}`;
  const statusInfo =
    !refresh && statusCache && statusCache.key === statusCacheKey && statusCache.expiresAt > now
      ? statusCache.value
      : await allProviderStatuses(signal, env).then((res) => {
          statusCache = { key: statusCacheKey, expiresAt: now + QUOTA_CACHE_TTL_MS, value: res };
          return res;
        });
  const fixture = readFixturePayload(env);

  const enabledSet = new Set<string>(statusInfo.enabledAgentIds);
  const catalogById = new Map(AGENT_CATALOG.map((c) => [c.id, c]));
  const statusById = new Map(statusInfo.agents.map((a) => [a.id, a]));

  // Include enabled agents, installed/available agents, and any agent with ledger usage.
  const includedIds: string[] = [];
  const pushId = (id: string) => {
    if (!id) return;
    if (id === "demo-stream" && !isTestDemoEnabled(env)) return;
    if (!includedIds.includes(id)) includedIds.push(id);
  };
  for (const id of statusInfo.enabledAgentIds) pushId(id);
  for (const a of statusInfo.agents) {
    if (a.available || enabledSet.has(a.id)) pushId(a.id);
  }
  for (const id of ledgerByAgent.keys()) pushId(id);
  if (fixture?.agents) {
    for (const id of Object.keys(fixture.agents)) pushId(id);
  }

  let anyCacheHit = false;
  const cacheKeyPrefix = fixture ? "fixture:" : "live:";

  const readCachedOrProbe = async (
    agentId: string,
    available: boolean,
    runProbe: () => Promise<QuotaProbeResult>,
  ): Promise<QuotaProbeResult> => {
    if (!available && !fixture?.agents?.[agentId]) {
      return { quotaStatus: "unavailable", windows: [], updatedAt: now };
    }
    const key = `${cacheKeyPrefix}${agentId}`;
    const hit = quotaCache.get(key);
    if (!refresh && hit && hit.expiresAt > now) {
      anyCacheHit = true;
      return hit.result;
    }
    const result = await runProbe();
    quotaCache.set(key, { expiresAt: now + QUOTA_CACHE_TTL_MS, result });
    return result;
  };

  const entries = await Promise.all(
    includedIds.map(async (agentId): Promise<AgentUsageEntry> => {
      const status = statusById.get(agentId as UnifiedAgentId);
      const catalog = catalogById.get(agentId as UnifiedAgentId);
      const available = Boolean(status?.available);
      const label = status?.name ?? catalog?.name ?? agentId;
      const unappUsage = ledgerByAgent.get(agentId) ?? emptyUsageSummary(range);

      if (fixture) {
        const fx = fixture.agents?.[agentId];
        const quota = await readCachedOrProbe(agentId, available || Boolean(fx), async () => ({
          quotaStatus: fx?.quotaStatus ?? (available ? "not-reported" : "unavailable"),
          ...(fx?.planLabel ? { planLabel: fx.planLabel } : {}),
          windows: fx?.windows ?? [],
          updatedAt: now,
        }));
        const hostCliUsage: HostCliUsageSummary | undefined = fx?.hostCliUsage
          ? {
              range,
              sessions: fx.hostCliUsage.sessions ?? 0,
              inputTokens: fx.hostCliUsage.inputTokens ?? 0,
              cachedInputTokens: fx.hostCliUsage.cachedInputTokens ?? 0,
              outputTokens: fx.hostCliUsage.outputTokens ?? 0,
              totalTokens:
                fx.hostCliUsage.totalTokens ??
                (fx.hostCliUsage.inputTokens ?? 0) +
                  (fx.hostCliUsage.outputTokens ?? 0),
              lastUsedAt: fx.hostCliUsage.lastUsedAt ?? null,
            }
          : undefined;
        return {
          agentId,
          label,
          available: available || Boolean(fx),
          quotaStatus: quota.quotaStatus,
          ...(quota.planLabel ? { planLabel: quota.planLabel } : {}),
          windows: quota.windows,
          unappUsage,
          ...(hostCliUsage ? { hostCliUsage } : {}),
          updatedAt: quota.updatedAt,
        };
      }

      if (agentId === "codex") {
        const localScan = scanCodexLocalSessions({
          codexHome: opts.codexHome,
          range,
          now,
        });
        const quota = await readCachedOrProbe("codex", available, () =>
          opts.probeCodex
            ? opts.probeCodex(signal, localScan.fallbackQuota)
            : probeCodexLiveQuota(signal, {
                timeoutMs: providerTimeoutMs,
                fallbackQuota: localScan.fallbackQuota,
                now,
              }),
        );
        return {
          agentId,
          label,
          available,
          quotaStatus: quota.quotaStatus,
          ...(quota.planLabel ? { planLabel: quota.planLabel } : {}),
          windows: quota.windows,
          unappUsage,
          ...(localScan.hostCliUsage ? { hostCliUsage: localScan.hostCliUsage } : {}),
          updatedAt: quota.updatedAt,
        };
      }

      if (agentId === "antigravity") {
        let quota: QuotaProbeResult;
        if (!available) {
          quota = { quotaStatus: "unavailable", windows: [], updatedAt: now };
        } else if (opts.probeAntigravity) {
          quota = await readCachedOrProbe("antigravity", available, () =>
            opts.probeAntigravity!(signal),
          );
        } else {
          const cacheKey = `${cacheKeyPrefix}antigravity`;
          const hit = quotaCache.get(cacheKey);
          if (!refresh && hit && hit.expiresAt > now) {
            anyCacheHit = true;
            quota = hit.result;
          } else {
            const liveTimeout = opts.providerTimeoutMs
              ? Math.min(ANTIGRAVITY_LIVE_TIMEOUT_MS, Math.max(400, opts.providerTimeoutMs))
              : ANTIGRAVITY_LIVE_TIMEOUT_MS;
            const startOrReuseWarmup = () => {
              if (antigravityWarmup && antigravityWarmup.key === cacheKey) {
                return antigravityWarmup.promise;
              }
              const bgController = new AbortController();
              const promise = probeAntigravityLiveQuota(bgController.signal, {
                timeoutMs: liveTimeout,
                env,
                now: Date.now(),
              })
                .then((res) => {
                  const ttl =
                    res.quotaStatus === "ok"
                      ? ANTIGRAVITY_CACHE_TTL_MS
                      : QUOTA_CACHE_TTL_MS;
                  quotaCache.set(cacheKey, {
                    expiresAt: Date.now() + ttl,
                    result: res,
                  });
                  return res;
                })
                .finally(() => {
                  if (antigravityWarmup?.promise === promise) {
                    antigravityWarmup = null;
                  }
                });
              antigravityWarmup = { key: cacheKey, promise };
              return promise;
            };

            if (refresh) {
              const res = await probeAntigravityLiveQuota(signal, {
                timeoutMs: liveTimeout,
                env,
                now,
              });
              const ttl =
                res.quotaStatus === "ok"
                  ? ANTIGRAVITY_CACHE_TTL_MS
                  : QUOTA_CACHE_TTL_MS;
              quotaCache.set(cacheKey, { expiresAt: now + ttl, result: res });
              quota = res;
            } else {
              // Fast path: wait up to providerTimeoutMs while deduplicated 12s warm-up completes in background
              const warmupPromise = startOrReuseWarmup();
              quota = await new Promise<QuotaProbeResult>((resolveQuota) => {
                let settled = false;
                const finish = (res: QuotaProbeResult) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(fastTimer);
                  signal.removeEventListener("abort", onAbort);
                  resolveQuota(res);
                };
                const onAbort = () =>
                  finish({ quotaStatus: "not-reported", windows: [], updatedAt: now });
                const fastTimer = setTimeout(
                  () =>
                    finish({
                      quotaStatus: "not-reported",
                      windows: [],
                      updatedAt: now,
                    }),
                  providerTimeoutMs,
                );
                fastTimer.unref?.();
                signal.addEventListener("abort", onAbort, { once: true });
                void warmupPromise.then(
                  (res) => finish(res),
                  () =>
                    finish({
                      quotaStatus: "not-reported",
                      windows: [],
                      updatedAt: now,
                    }),
                );
              });
            }
          }
        }
        return {
          agentId,
          label,
          available,
          quotaStatus: quota.quotaStatus,
          ...(quota.planLabel ? { planLabel: quota.planLabel } : {}),
          windows: quota.windows,
          unappUsage,
          updatedAt: quota.updatedAt,
        };
      }

      if (agentId === "claude") {
        const hostCliUsage = scanClaudeLocalSessions({
          claudeDir: opts.claudeDir,
          range,
          now,
        });
        const quota = await readCachedOrProbe("claude", available, () =>
          opts.probeClaude
            ? opts.probeClaude(signal)
            : probeClaudeLiveQuota(signal, {
                claudeDir: opts.claudeDir,
                timeoutMs: providerTimeoutMs,
                now,
              }),
        );
        return {
          agentId,
          label,
          available,
          quotaStatus: quota.quotaStatus,
          ...(quota.planLabel ? { planLabel: quota.planLabel } : {}),
          windows: quota.windows,
          unappUsage,
          ...(hostCliUsage ? { hostCliUsage } : {}),
          updatedAt: quota.updatedAt,
        };
      }

      return {
        agentId,
        label,
        available,
        quotaStatus: available ? "not-reported" : "unavailable",
        windows: [],
        unappUsage,
        updatedAt: now,
      };
    }),
  );

  return sanitizeAgentsUsageSnapshot({
    range,
    generatedAt: now,
    cached: anyCacheHit && !refresh,
    agents: entries,
  });
}
