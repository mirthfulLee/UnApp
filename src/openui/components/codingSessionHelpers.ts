import { z } from "zod/v4";

// 100% isomorphic helper & schema module for UnApp Coding Session OpenUI blocks.
// ZERO React DOM or browser imports — safe to import from both Node (`bridge/`, `tests/`) and browser (`src/`).

export const DEFAULT_DIFF_MAX_LINES = 40;
export const DEFAULT_DIFF_PREVIEW_LINES = 40;

export type CodingSessionStatus =
  | "running"
  | "completed"
  | "waiting_approval"
  | "stopped"
  | "failed"
  | "idle";

export type CodingAgentTone = "codex" | "claude" | "antigravity" | "custom";

export type DiffFileStatus = "M" | "A" | "D" | "R" | "U";

export type DiffLineKind = "hunk" | "add" | "del" | "context" | "meta";

export type TestRunStatus = "passed" | "failed" | "running" | "skipped";

// --- Tolerant Zod v4 Schemas (safe under partial/missing/malformed LLM args) ---

export const CodingQuickActionSchema = z.object({
  label: z.string().optional().catch(""),
  instruction: z.string().optional().catch(undefined),
  actionKind: z.string().optional().catch(undefined),
  requiresApproval: z.boolean().optional().catch(false),
});

export const CodingSessionCardSchema = z.object({
  codingSessionId: z.string().optional().catch(""),
  title: z.string().optional().catch(""),
  agent: z.string().optional().catch(undefined),
  model: z.string().optional().catch(undefined),
  repo: z.string().optional().catch(undefined),
  branch: z.string().optional().catch(undefined),
  worktree: z.union([z.boolean(), z.string()]).optional().catch(undefined),
  status: z.string().optional().catch("running"),
  turn: z.union([z.number(), z.string()]).optional().catch(undefined),
  summary: z.string().optional().catch(undefined),
  quickActions: z.array(z.any()).optional().catch([]),
  pendingApprovalAction: z.string().optional().catch(undefined),
  approvalProposalId: z.string().optional().catch(undefined),
});

export const CodeDiffFileSchema = z.object({
  path: z.string().optional().catch(""),
  status: z.string().optional().catch("M"),
  additions: z.number().optional().catch(undefined),
  deletions: z.number().optional().catch(undefined),
  diff: z.string().optional().catch(""),
  oldPath: z.string().optional().catch(undefined),
  language: z.string().optional().catch(undefined),
  defaultExpanded: z.boolean().optional().catch(undefined),
});

export const CodeDiffViewerSchema = z.object({
  files: z.array(z.any()).optional().catch([]),
  title: z.string().optional().catch(undefined),
  summary: z.string().optional().catch(undefined),
  totalAdditions: z.number().optional().catch(undefined),
  totalDeletions: z.number().optional().catch(undefined),
  maxCollapsedLines: z.number().optional().catch(undefined),
  codingSessionId: z.string().optional().catch(undefined),
});

export const TestRunItemSchema = z.object({
  command: z.string().optional().catch(""),
  status: z.string().optional().catch("passed"),
  passed: z.number().optional().catch(undefined),
  total: z.number().optional().catch(undefined),
  failed: z.number().optional().catch(undefined),
  duration: z.string().optional().catch(undefined),
  durationMs: z.number().optional().catch(undefined),
  errorSummary: z.string().optional().catch(undefined),
  label: z.string().optional().catch(undefined),
});

export const TestRunSummarySchema = z.object({
  runs: z.array(z.any()).optional().catch([]),
  title: z.string().optional().catch(undefined),
  summary: z.string().optional().catch(undefined),
  codingSessionId: z.string().optional().catch(undefined),
});

// --- Normalized View-Model Types ---

export interface CodingQuickActionData {
  label: string;
  instruction: string;
  actionKind?: string;
  requiresApproval?: boolean;
}

export interface CodingSessionCardData {
  codingSessionId: string;
  shortSessionId: string;
  title: string;
  agent?: string;
  agentTone: CodingAgentTone;
  model?: string;
  repo?: string;
  branch?: string;
  worktreeLabel?: string;
  isWorktree: boolean;
  status: CodingSessionStatus;
  turnLabel?: string;
  summary?: string;
  quickActions: CodingQuickActionData[];
  pendingApprovalAction?: string;
  approvalProposalId?: string;
}

export interface CodeDiffFileData {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  diff: string;
  language?: string;
  defaultExpanded?: boolean;
}

export interface CodeDiffViewerData {
  title?: string;
  summary?: string;
  files: CodeDiffFileData[];
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  maxCollapsedLines: number;
  codingSessionId?: string;
}

export interface TestRunItemData {
  command: string;
  label?: string;
  status: TestRunStatus;
  passed?: number;
  total?: number;
  failed?: number;
  duration?: string;
  errorSummary?: string;
}

export interface TestRunSummaryData {
  title?: string;
  summary?: string;
  runs: TestRunItemData[];
  allPassed: boolean;
  passedRuns: number;
  failedRuns: number;
  runningRuns: number;
  totalRuns: number;
  totalCasesPassed: number;
  totalCases: number;
  hasCaseCounts: boolean;
  codingSessionId?: string;
}

export interface ParsedDiffLine {
  kind: DiffLineKind;
  raw: string;
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  sectionHeading?: string;
  lines: ParsedDiffLine[];
}

export interface ParsedUnifiedDiff {
  hunks: ParsedDiffHunk[];
  lines: ParsedDiffLine[];
  metaLines: string[];
  additions: number;
  deletions: number;
  hasHunks: boolean;
}

export interface DiffCollapseResult {
  isCollapsed: boolean;
  needsCollapse: boolean;
  visibleLines: ParsedDiffLine[];
  hiddenCount: number;
  totalLines: number;
}

export interface CodingSessionFollowupInput {
  codingSessionId: string;
  instruction: string;
  presetKind?: string;
  repo?: string;
  branch?: string;
  agent?: string;
  model?: string;
  requiresApproval?: boolean;
  approvalProposalId?: string;
}

export interface CodingSessionFollowupPayload {
  kind: "coding_session_followup";
  codingSessionId: string;
  instruction: string;
  endpoint: string;
  prompt: string;
  context: {
    kind: "coding_session_followup";
    codingSessionId: string;
    instruction: string;
    targetEndpoint?: string;
    presetKind?: string;
    repo?: string;
    branch?: string;
    agent?: string;
    model?: string;
    requiresApproval?: boolean;
    approvalProposalId?: string;
  };
}

// --- OpenUI Sub-Element Unwrapping ---

function unwrapNodeProps(item: unknown): Record<string, unknown> | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;
  if (rec.type === "element" && rec.props && typeof rec.props === "object") {
    return rec.props as Record<string, unknown>;
  }
  return rec;
}

function asTrimmedString(val: unknown): string | undefined {
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return String(val);
  }
  return undefined;
}

function asFiniteNonNegInt(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
    return Math.round(val);
  }
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    return Number.parseInt(val.trim(), 10);
  }
  return undefined;
}

// --- Status & Metadata Normalization ---

export function normalizeCodingSessionStatus(raw: unknown): CodingSessionStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
  switch (s) {
    case "running":
    case "active":
    case "in_progress":
    case "working":
    case "streaming":
      return "running";
    case "completed":
    case "done":
    case "succeeded":
    case "success":
    case "finished":
      return "completed";
    case "waiting_approval":
    case "needs_approval":
    case "pending_approval":
    case "awaiting_approval":
    case "approval":
    case "confirm":
      return "waiting_approval";
    case "stopped":
    case "cancelled":
    case "canceled":
    case "aborted":
    case "paused":
    case "terminated":
      return "stopped";
    case "failed":
    case "error":
    case "errored":
      return "failed";
    case "idle":
    case "ready":
    case "waiting":
      return "idle";
    default:
      return "running";
  }
}

export function normalizeCodingAgentMeta(
  rawAgent?: string,
  rawModel?: string,
): { agent?: string; model?: string; tone: CodingAgentTone } {
  const agent = asTrimmedString(rawAgent);
  const model = asTrimmedString(rawModel);
  const probe = `${agent ?? ""} ${model ?? ""}`.toLowerCase();
  if (probe.includes("codex") || probe.includes("openai") || probe.includes("gpt-")) {
    return { agent: agent ?? "Codex", model, tone: "codex" };
  }
  if (probe.includes("claude") || probe.includes("anthropic")) {
    return { agent: agent ?? "Claude Code", model, tone: "claude" };
  }
  if (probe.includes("antigravity") || probe.includes("gemini")) {
    return { agent: agent ?? "Antigravity", model, tone: "antigravity" };
  }
  return { agent, model, tone: "custom" };
}

export function formatShortCodingSessionId(rawId?: string): string {
  const clean = asTrimmedString(rawId);
  if (!clean) return "";
  if (clean.length <= 12) return clean;
  // UUID format: take first 8 hex chars
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(clean)) {
    return clean.slice(0, 8);
  }
  // Prefixed IDs like `cs_9f4b2a1e7c0d` -> `cs_9f4b2a1e`
  const prefixMatch = /^([a-z]{1,6}[_-])([a-zA-Z0-9]+)$/.exec(clean);
  if (prefixMatch) {
    return `${prefixMatch[1]}${prefixMatch[2].slice(0, 8)}`;
  }
  return `${clean.slice(0, 10)}…`;
}

export function formatTurnBadge(rawTurn?: number | string): string | undefined {
  if (typeof rawTurn === "number" && Number.isFinite(rawTurn) && rawTurn >= 0) {
    return `Turn ${Math.round(rawTurn)}`;
  }
  const str = asTrimmedString(rawTurn);
  if (!str) return undefined;
  if (/^\d+$/.test(str)) return `Turn ${str}`;
  return str;
}

export function formatDurationLabel(
  duration?: string,
  durationMs?: number,
): string | undefined {
  const clean = asTrimmedString(duration);
  if (clean) return clean;
  if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) {
    if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
    if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
    const mins = Math.floor(durationMs / 60_000);
    const secs = Math.round((durationMs % 60_000) / 1000);
    return `${mins}m ${secs}s`;
  }
  return undefined;
}

export function normalizeDiffFileStatus(raw: unknown): DiffFileStatus {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "M" || s === "MODIFIED") return "M";
  if (s === "A" || s === "ADDED" || s === "NEW") return "A";
  if (s === "D" || s === "DELETED" || s === "REMOVED") return "D";
  if (s === "R" || s === "RENAMED" || s.startsWith("R")) return "R";
  if (s === "U" || s === "UNTRACKED" || s === "??") return "U";
  return "M";
}

export function normalizeTestRunStatus(
  raw: unknown,
  counts?: { passed?: number; failed?: number; total?: number },
): TestRunStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "pass" || s === "passed" || s === "ok" || s === "success" || s === "succeeded") {
    return "passed";
  }
  if (s === "fail" || s === "failed" || s === "error" || s === "errored") {
    return "failed";
  }
  if (s === "running" || s === "pending" || s === "in_progress") {
    return "running";
  }
  if (s === "skip" || s === "skipped" || s === "ignored") {
    return "skipped";
  }
  if (typeof counts?.failed === "number" && counts.failed > 0) return "failed";
  if (
    typeof counts?.passed === "number" &&
    typeof counts?.total === "number" &&
    counts.total > 0 &&
    counts.passed < counts.total
  ) {
    return "failed";
  }
  return "passed";
}

// --- Unified Diff Parser & Collapse Computation ---

const HUNK_HEADER_RE =
  /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(?:\s*(.*))?$/;

const DIFF_FILE_META_PREFIXES = [
  "diff --git ",
  "index ",
  "old mode ",
  "new mode ",
  "deleted file mode ",
  "new file mode ",
  "similarity index ",
  "rename from ",
  "rename to ",
  "Binary files ",
];

function isDiffFileMetaLine(line: string): boolean {
  if (line.startsWith("--- ") || line.startsWith("+++ ")) return true;
  return DIFF_FILE_META_PREFIXES.some((prefix) => line.startsWith(prefix));
}

/**
 * Parses a Unified Diff string into structured hunks and classified lines
 * (`hunk`, `add`, `del`, `context`, `meta`) with accurate old/new line numbers.
 * Tolerates both standard `git diff` patches and compact LLM-generated `+`/`-` diffs without `@@` headers.
 */
export function parseUnifiedDiff(rawDiff: string | undefined | null): ParsedUnifiedDiff {
  if (typeof rawDiff !== "string" || !rawDiff.trim()) {
    return {
      hunks: [],
      lines: [],
      metaLines: [],
      additions: 0,
      deletions: 0,
      hasHunks: false,
    };
  }

  const normalized = rawDiff.replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  // Trim a single trailing empty line produced by final newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const hunks: ParsedDiffHunk[] = [];
  const allLines: ParsedDiffLine[] = [];
  const metaLines: string[] = [];
  let currentHunk: ParsedDiffHunk | null = null;
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;
  let hasHunks = false;

  const ensureFallbackHunk = (): ParsedDiffHunk => {
    if (!currentHunk) {
      currentHunk = {
        header: "",
        oldStart: 1,
        oldCount: 0,
        newStart: 1,
        newCount: 0,
        lines: [],
      };
      hunks.push(currentHunk);
    }
    return currentHunk;
  };

  for (const raw of rawLines) {
    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      hasHunks = true;
      const oldStart = Number.parseInt(hunkMatch[1], 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3], 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      const sectionHeading = hunkMatch[5]?.trim() || undefined;
      oldLine = oldStart;
      newLine = newStart;
      const hunkLine: ParsedDiffLine = {
        kind: "hunk",
        raw,
        content: raw,
      };
      currentHunk = {
        header: raw,
        oldStart,
        oldCount,
        newStart,
        newCount,
        ...(sectionHeading ? { sectionHeading } : {}),
        lines: [hunkLine],
      };
      hunks.push(currentHunk);
      allLines.push(hunkLine);
      continue;
    }

    if (!currentHunk && isDiffFileMetaLine(raw)) {
      metaLines.push(raw);
      continue;
    }

    if (raw.startsWith("\\ No newline at end of file")) {
      const target = ensureFallbackHunk();
      const entry: ParsedDiffLine = {
        kind: "meta",
        raw,
        content: raw,
      };
      target.lines.push(entry);
      allLines.push(entry);
      continue;
    }

    // Guard against file header markers appearing mid-patch in multi-file snippets
    if (isDiffFileMetaLine(raw)) {
      metaLines.push(raw);
      continue;
    }

    const target = ensureFallbackHunk();

    if (raw.startsWith("+")) {
      additions += 1;
      const entry: ParsedDiffLine = {
        kind: "add",
        raw,
        content: raw.slice(1),
        newLineNumber: newLine,
      };
      newLine += 1;
      target.lines.push(entry);
      allLines.push(entry);
    } else if (raw.startsWith("-")) {
      deletions += 1;
      const entry: ParsedDiffLine = {
        kind: "del",
        raw,
        content: raw.slice(1),
        oldLineNumber: oldLine,
      };
      oldLine += 1;
      target.lines.push(entry);
      allLines.push(entry);
    } else {
      const content = raw.startsWith(" ") ? raw.slice(1) : raw;
      const entry: ParsedDiffLine = {
        kind: "context",
        raw,
        content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      oldLine += 1;
      newLine += 1;
      target.lines.push(entry);
      allLines.push(entry);
    }
  }

  return {
    hunks,
    lines: allLines,
    metaLines,
    additions,
    deletions,
    hasHunks,
  };
}

/**
 * Computes graceful collapse window for long Unified Diffs.
 */
export function computeDiffCollapse(
  lines: ParsedDiffLine[],
  opts?: { maxLines?: number; previewLines?: number; expanded?: boolean },
): DiffCollapseResult {
  const totalLines = lines.length;
  const maxLines =
    typeof opts?.maxLines === "number" && Number.isFinite(opts.maxLines) && opts.maxLines > 0
      ? Math.round(opts.maxLines)
      : DEFAULT_DIFF_MAX_LINES;
  const previewLines =
    typeof opts?.previewLines === "number" &&
    Number.isFinite(opts.previewLines) &&
    opts.previewLines > 0
      ? Math.min(maxLines, Math.round(opts.previewLines))
      : maxLines;

  const needsCollapse = totalLines > maxLines;
  if (!needsCollapse || opts?.expanded) {
    return {
      isCollapsed: false,
      needsCollapse,
      visibleLines: lines,
      hiddenCount: 0,
      totalLines,
    };
  }

  const visibleLines = lines.slice(0, previewLines);
  return {
    isCollapsed: true,
    needsCollapse: true,
    visibleLines,
    hiddenCount: totalLines - visibleLines.length,
    totalLines,
  };
}

// --- Resilient Component Props Normalizers ---

export function normalizeCodingSessionCardProps(raw: unknown): CodingSessionCardData {
  const parsed = CodingSessionCardSchema.safeParse(raw ?? {});
  const data = parsed.success ? parsed.data : {};
  const rawRec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

  const codingSessionId =
    asTrimmedString(data.codingSessionId) ??
    asTrimmedString(rawRec.sessionId) ??
    "";
  const title = asTrimmedString(data.title) ?? "";
  const agentMeta = normalizeCodingAgentMeta(data.agent, data.model);
  const repo = asTrimmedString(data.repo);
  const branch = asTrimmedString(data.branch);
  const status = normalizeCodingSessionStatus(data.status);
  const turnLabel = formatTurnBadge(data.turn);
  const summary = asTrimmedString(data.summary);
  const pendingApprovalAction = asTrimmedString(data.pendingApprovalAction);
  const approvalProposalId = asTrimmedString(data.approvalProposalId);

  let isWorktree = false;
  let worktreeLabel: string | undefined;
  if (typeof data.worktree === "boolean") {
    isWorktree = data.worktree;
    if (isWorktree) worktreeLabel = "git-worktree";
  } else if (typeof data.worktree === "string" && data.worktree.trim()) {
    isWorktree = true;
    worktreeLabel = data.worktree.trim();
  }

  const rawActions = Array.isArray(data.quickActions) ? data.quickActions : [];
  const quickActions: CodingQuickActionData[] = [];
  for (const item of rawActions) {
    if (typeof item === "string" && item.trim()) {
      const text = item.trim();
      quickActions.push({ label: text, instruction: text });
      continue;
    }
    const unwrapped = unwrapNodeProps(item);
    if (!unwrapped) continue;
    const qaParsed = CodingQuickActionSchema.safeParse(unwrapped);
    if (!qaParsed.success) continue;
    const label = asTrimmedString(qaParsed.data.label);
    const instruction = asTrimmedString(qaParsed.data.instruction) ?? label;
    if (!label || !instruction) continue;
    quickActions.push({
      label,
      instruction,
      ...(qaParsed.data.actionKind?.trim()
        ? { actionKind: qaParsed.data.actionKind.trim() }
        : {}),
      ...(qaParsed.data.requiresApproval ? { requiresApproval: true } : {}),
    });
  }

  return {
    codingSessionId,
    shortSessionId: formatShortCodingSessionId(codingSessionId),
    title,
    agent: agentMeta.agent,
    agentTone: agentMeta.tone,
    model: agentMeta.model,
    repo,
    branch,
    worktreeLabel,
    isWorktree,
    status,
    turnLabel,
    summary,
    quickActions: quickActions.slice(0, 6),
    pendingApprovalAction,
    approvalProposalId,
  };
}

export function normalizeCodeDiffViewerProps(raw: unknown): CodeDiffViewerData {
  const parsed = CodeDiffViewerSchema.safeParse(raw ?? {});
  const data = parsed.success ? parsed.data : {};

  const rawFiles = Array.isArray(data.files) ? data.files : [];
  const files: CodeDiffFileData[] = [];
  for (const item of rawFiles) {
    const unwrapped = unwrapNodeProps(item);
    if (!unwrapped) continue;
    const fileParsed = CodeDiffFileSchema.safeParse(unwrapped);
    if (!fileParsed.success) continue;
    const filePath = asTrimmedString(fileParsed.data.path);
    if (!filePath) continue;

    const diffText = typeof fileParsed.data.diff === "string" ? fileParsed.data.diff : "";
    const parsedDiff = diffText ? parseUnifiedDiff(diffText) : null;
    const additions =
      asFiniteNonNegInt(fileParsed.data.additions) ?? parsedDiff?.additions ?? 0;
    const deletions =
      asFiniteNonNegInt(fileParsed.data.deletions) ?? parsedDiff?.deletions ?? 0;

    files.push({
      path: filePath,
      ...(asTrimmedString(fileParsed.data.oldPath)
        ? { oldPath: asTrimmedString(fileParsed.data.oldPath) }
        : {}),
      status: normalizeDiffFileStatus(fileParsed.data.status),
      additions,
      deletions,
      diff: diffText,
      ...(asTrimmedString(fileParsed.data.language)
        ? { language: asTrimmedString(fileParsed.data.language) }
        : {}),
      ...(typeof fileParsed.data.defaultExpanded === "boolean"
        ? { defaultExpanded: fileParsed.data.defaultExpanded }
        : {}),
    });
  }

  const computedAdditions = files.reduce((acc, f) => acc + f.additions, 0);
  const computedDeletions = files.reduce((acc, f) => acc + f.deletions, 0);
  const totalAdditions = asFiniteNonNegInt(data.totalAdditions) ?? computedAdditions;
  const totalDeletions = asFiniteNonNegInt(data.totalDeletions) ?? computedDeletions;
  const maxCollapsedLines =
    asFiniteNonNegInt(data.maxCollapsedLines) && (data.maxCollapsedLines as number) >= 5
      ? Math.round(data.maxCollapsedLines as number)
      : DEFAULT_DIFF_MAX_LINES;

  return {
    title: asTrimmedString(data.title),
    summary: asTrimmedString(data.summary),
    files,
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
    maxCollapsedLines,
    codingSessionId: asTrimmedString(data.codingSessionId),
  };
}

export function normalizeTestRunSummaryProps(raw: unknown): TestRunSummaryData {
  const parsed = TestRunSummarySchema.safeParse(raw ?? {});
  const data = parsed.success ? parsed.data : {};

  const rawRuns = Array.isArray(data.runs) ? data.runs : [];
  const runs: TestRunItemData[] = [];
  for (const item of rawRuns) {
    const unwrapped = unwrapNodeProps(item);
    if (!unwrapped) continue;
    const itemParsed = TestRunItemSchema.safeParse(unwrapped);
    if (!itemParsed.success) continue;
    const command =
      asTrimmedString(itemParsed.data.command) ??
      asTrimmedString(itemParsed.data.label);
    if (!command) continue;

    const passed = asFiniteNonNegInt(itemParsed.data.passed);
    const failed = asFiniteNonNegInt(itemParsed.data.failed);
    const total =
      asFiniteNonNegInt(itemParsed.data.total) ??
      (passed !== undefined && failed !== undefined ? passed + failed : undefined);
    const status = normalizeTestRunStatus(itemParsed.data.status, {
      passed,
      failed,
      total,
    });
    const duration = formatDurationLabel(
      itemParsed.data.duration,
      itemParsed.data.durationMs,
    );
    const errorSummary = asTrimmedString(itemParsed.data.errorSummary);
    const label = asTrimmedString(itemParsed.data.label);

    runs.push({
      command,
      ...(label && label !== command ? { label } : {}),
      status,
      ...(passed !== undefined ? { passed } : {}),
      ...(total !== undefined ? { total } : {}),
      ...(failed !== undefined ? { failed } : {}),
      ...(duration ? { duration } : {}),
      ...(errorSummary ? { errorSummary } : {}),
    });
  }

  const passedRuns = runs.filter((r) => r.status === "passed").length;
  const failedRuns = runs.filter((r) => r.status === "failed").length;
  const runningRuns = runs.filter((r) => r.status === "running").length;
  const allPassed =
    runs.length > 0 &&
    failedRuns === 0 &&
    runningRuns === 0 &&
    runs.every((r) => r.status === "passed" || r.status === "skipped");

  let totalCasesPassed = 0;
  let totalCases = 0;
  let hasCaseCounts = false;
  for (const r of runs) {
    if (r.total !== undefined) {
      hasCaseCounts = true;
      totalCases += r.total;
      totalCasesPassed += r.passed ?? (r.status === "passed" ? r.total : 0);
    }
  }

  return {
    title: asTrimmedString(data.title),
    summary: asTrimmedString(data.summary),
    runs,
    allPassed,
    passedRuns,
    failedRuns,
    runningRuns,
    totalRuns: runs.length,
    totalCasesPassed,
    totalCases,
    hasCaseCounts,
    codingSessionId: asTrimmedString(data.codingSessionId),
  };
}

// --- Same-Session Follow-up Payload Assembly ---

export function buildCodingSessionSendEndpoint(codingSessionId: string): string {
  const cleanId = codingSessionId.trim();
  if (!cleanId) return "";
  return `/api/coding-sessions/${encodeURIComponent(cleanId)}/send`;
}

/**
 * Builds the structured follow-up action payload for continuing an existing Coding Agent session
 * via canvas action callback / `@ToAssistant` context or `/api/coding-sessions/:id/send`.
 */
export function buildCodingSessionFollowupPayload(
  input: CodingSessionFollowupInput,
): CodingSessionFollowupPayload {
  const codingSessionId = input.codingSessionId.trim();
  const instruction = input.instruction.trim();
  const endpoint = buildCodingSessionSendEndpoint(codingSessionId);

  const metaParts: string[] = [];
  if (codingSessionId) metaParts.push(`codingSessionId=${codingSessionId}`);
  if (input.repo) metaParts.push(`repo=${input.repo}`);
  if (input.branch) metaParts.push(`branch=${input.branch}`);

  const prefix = metaParts.length > 0 ? `[${metaParts.join(" · ")}] ` : "";
  const prompt = `${prefix}${instruction}`;

  return {
    kind: "coding_session_followup",
    codingSessionId,
    instruction,
    endpoint,
    prompt,
    context: {
      kind: "coding_session_followup",
      codingSessionId,
      instruction,
      ...(endpoint ? { targetEndpoint: endpoint } : {}),
      ...(input.presetKind ? { presetKind: input.presetKind } : {}),
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.requiresApproval ? { requiresApproval: true } : {}),
      ...(input.approvalProposalId
        ? { approvalProposalId: input.approvalProposalId }
        : {}),
    },
  };
}

// --- Privacy Path Sanitizer for Single-File HTML Export / Share ---

export interface SanitizeCodingPathsOptions {
  /** Optional local project root directory to collapse into project-relative paths. */
  repoRoot?: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeToForwardSlashes(pathStr: string): string {
  return pathStr.replace(/\\/g, "/");
}

/**
 * Sanitizes personal local absolute paths (macOS `/Users/<name>/...`, Linux `/home/<name>/...`,
 * Windows `C:\Users\<name>\...` & `C:/Users/<name>/...`, `file:///Users/<name>/...`, WSL `/mnt/c/Users/<name>/...`)
 * into `~/...` or project-relative paths before exporting/sharing an offline HTML snapshot.
 * Public URLs (`https://...`, `http://...`) are left untouched.
 */
export function sanitizeCodingPathsForShare(
  text: string | null | undefined,
  options?: SanitizeCodingPathsOptions,
): string {
  if (typeof text !== "string" || !text) return "";

  let out = text;

  // 1. Optional repoRoot replacement into clean project-relative paths
  const rawRepoRoot = options?.repoRoot?.trim();
  if (rawRepoRoot) {
    const trimmedRoot = rawRepoRoot.replace(/[\\/]+$/, "");
    if (trimmedRoot) {
      const escapedNative = escapeRegExp(trimmedRoot);
      const posixRoot = normalizeToForwardSlashes(trimmedRoot);
      const escapedPosix = escapeRegExp(posixRoot);
      const patterns =
        escapedNative === escapedPosix
          ? [escapedNative]
          : [escapedNative, escapedPosix];

      for (const pat of patterns) {
        // Match `<repoRoot>/<relpath>` -> `<relpath>` (with normalized forward slashes)
        const withSubpathRe = new RegExp(
          `(?:file:///?)?${pat}[\\\\/]([^\\s"'<>|;,)}\\]\\r\\n]+)`,
          "gi",
        );
        out = out.replace(withSubpathRe, (_m, rel: string) =>
          normalizeToForwardSlashes(rel),
        );
        // Match exact `<repoRoot>` -> `.`
        const exactRootRe = new RegExp(
          `(?:file:///?)?${pat}(?=[\\s"'<>|;,)}\\]\\r\\n]|$)`,
          "gi",
        );
        out = out.replace(exactRootRe, ".");
      }
    }
  }

  // 2. file:///C:/Users/<name>/... or file:///Users/<name>/... or file:///home/<name>/...
  out = out.replace(
    /file:\/\/\/(?:[A-Za-z]:\/)?(?:Users|home)\/[^\\/\s"'<>|;,)}\]]+(?:\/([^\s"'<>|;,)}\]]*))?/gi,
    (_m, rest?: string) => (rest ? `~/${normalizeToForwardSlashes(rest)}` : "~"),
  );

  // 3. Windows backslash paths: C:\Users\<name>\... (and bare C:\Users\<name>)
  out = out.replace(
    /(?<![A-Za-z0-9_])[A-Za-z]:\\Users\\[^\\/\s"'<>|;,)}\]]+(?:\\([^\s"'<>|;,)}\]]*))?/gi,
    (_m, rest?: string) => (rest ? `~/${normalizeToForwardSlashes(rest)}` : "~"),
  );

  // 4. Windows forward-slash paths: C:/Users/<name>/...
  out = out.replace(
    /(?<![A-Za-z0-9_/:])[A-Za-z]:\/Users\/[^\\/\s"'<>|;,)}\]]+(?:\/([^\s"'<>|;,)}\]]*))?/gi,
    (_m, rest?: string) => (rest ? `~/${normalizeToForwardSlashes(rest)}` : "~"),
  );

  // 5. WSL Windows user paths: /mnt/c/Users/<name>/...
  out = out.replace(
    /(?<![A-Za-z0-9_/:])\/mnt\/[a-z]\/Users\/[^\\/\s"'<>|;,)}\]]+(?:\/([^\s"'<>|;,)}\]]*))?/gi,
    (_m, rest?: string) => (rest ? `~/${normalizeToForwardSlashes(rest)}` : "~"),
  );

  // 6. macOS / Linux personal home paths: /Users/<name>/..., /private/Users/<name>/..., /home/<name>/...
  // Negative lookbehind ensures URLs like https://example.com/Users/alice/foo are NOT altered.
  out = out.replace(
    /(?<![A-Za-z0-9_.:/-])\/(?:private\/)?(?:Users|home)\/[^\\/\s"'<>|;,)}\]]+(?:\/([^\s"'<>|;,)}\]]*))?/g,
    (_m, rest?: string) => (rest ? `~/${rest}` : "~"),
  );

  return out;
}

// --- Isomorphic Component Specs & Compact LLM Prompt Specification ---

export interface CodingOpenUIComponentSpecMeta {
  name: string;
  props: z.ZodObject<any>;
  description: string;
}

export const CODING_OPENUI_COMPONENT_SPECS: readonly CodingOpenUIComponentSpecMeta[] = [
  {
    name: "CodingSessionCard",
    props: CodingSessionCardSchema,
    description:
      'Independent Coding Agent session control card showing sessionId, backend/model badge (Codex/Claude Code/Antigravity), repo/branch/git-worktree tag, status ("running"|"completed"|"waiting_approval"|"stopped"|"failed"|"idle"), turn number, concise conclusion summary, optional pending approval banner, and inline same-session follow-up input + CodingQuickAction(...) buttons.',
  },
  {
    name: "CodingQuickAction",
    props: CodingQuickActionSchema,
    description:
      "Preset follow-up action chip inside CodingSessionCard.quickActions (label, instruction, actionKind, requiresApproval).",
  },
  {
    name: "CodeDiffViewer",
    props: CodeDiffViewerSchema,
    description:
      "Structured changed-files summary (+additions/-deletions bar) and collapsible Unified Diff reviewer taking CodeDiffFile(...) entries with automatic long-diff folding and 1-click path/patch copy.",
  },
  {
    name: "CodeDiffFile",
    props: CodeDiffFileSchema,
    description:
      'Single changed file inside CodeDiffViewer.files (path, status "M"|"A"|"D"|"R", additions, deletions, unified diff text, optional oldPath).',
  },
  {
    name: "TestRunSummary",
    props: TestRunSummarySchema,
    description:
      "Compact build, typecheck, and test execution matrix taking TestRunItem(...) entries. Collapses into one compact green bar when all checks pass; expands concise error excerpts for failures.",
  },
  {
    name: "TestRunItem",
    props: TestRunItemSchema,
    description:
      'Single build/test command result inside TestRunSummary.runs (command, status "passed"|"failed"|"running"|"skipped", passed, total, failed, duration, durationMs, errorSummary).',
  },
];

export const CODING_OPENUI_COMPONENT_NAMES = new Set(
  CODING_OPENUI_COMPONENT_SPECS.map((spec) => spec.name),
);

/**
 * Compact, prompt-cache-friendly OpenUI Lang syntax signature block for LLM system prompts.
 */
export const CODING_OPENUI_PROMPT_SPEC = [
  "CODING SESSION BLOCKS (Layer 4 · Independent Coding Agent Review & Continuation):",
  '- CodingSessionCard(codingSessionId, title, agent?, model?, repo?, branch?, worktree?, status?, turn?, summary?, quickActions?, pendingApprovalAction?, approvalProposalId?): Control card for an independent Coding Agent session with inline same-session follow-up composer. status: "running"|"completed"|"waiting_approval"|"stopped"|"failed"|"idle". Pass CodingQuickAction(label, instruction?, actionKind?, requiresApproval?) in quickActions (defaults to Run tests / Review edge cases / Prepare commit).',
  '- CodeDiffViewer(files, title?, summary?, totalAdditions?, totalDeletions?, maxCollapsedLines?, codingSessionId?): Changed files summary bar (+N/-M) with expandable Unified Diff rows. Each entry is CodeDiffFile(path, status?, additions?, deletions?, diff?, oldPath?, language?, defaultExpanded?) where status is "M"|"A"|"D"|"R".',
  '- TestRunSummary(runs, title?, summary?, codingSessionId?): Build/typecheck/test results matrix. Collapses to a single compact bar when all checks pass; expands concise errorSummary on failures. Each entry is TestRunItem(command, status?, passed?, total?, failed?, duration?, durationMs?, errorSummary?, label?).',
  "- Safety: Always gate high-sensitivity git mutations (e.g. `git push`, force push, tag push) via pendingApprovalAction or ActionConfirmCard; never leak personal local absolute paths when summarizing for sharing.",
].join("\n");
