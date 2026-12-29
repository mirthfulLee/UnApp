import {
  createParser,
  isElementNode,
  mergeStatements,
  parseMessage,
  type ElementNode,
  type ParseResult,
} from "@openuidev/lang-core";
import { normalizePaQuestions, type PAQuestion } from "../paQuestions.ts";
import type { TaskExecutionTrace } from "../liveActivity.ts";
import { smartTruncate } from "../smartTruncate.ts";
import {
  UNAPP_CANVAS_MOODS,
  UNAPP_COMPONENT_NAMES,
  unappLibraryJSONSchema,
  type UnAppCanvasMood,
} from "./spec.ts";

// Isomorphic OpenUI Lang 1.0 stream classifier, incremental patch merger, and metadata extractor.
// ZERO React DOM imports.

export type ClassifiedOutput =
  | {
      kind: "openui";
      program: string;
      title?: string;
      subtitle?: string;
      mood?: UnAppCanvasMood;
      paNote?: string;
      paQuestions?: PAQuestion[];
      isPatch: boolean;
    }
  | {
      kind: "markdown";
      markdown: string;
      title?: string;
      paNote?: string;
      paQuestions?: PAQuestion[];
    };

export type OpenUICanvasMeta = {
  title?: string;
  subtitle?: string;
  mood?: UnAppCanvasMood;
  paNote?: string;
  statementCount: number;
  hasRoot: boolean;
  errorCount: number;
  incomplete: boolean;
};

let cachedParser: ReturnType<typeof createParser> | null = null;
export function getUnAppOpenUIParser() {
  if (!cachedParser) {
    cachedParser = createParser(unappLibraryJSONSchema, "root");
  }
  return cachedParser;
}

const META_TRAILER_RE = /\n?<!--\s*unapp-meta\s*:\s*(\{[\s\S]*?\})\s*-->\s*$/i;
const META_PARTIAL_TRAILER_RE = /\n?<!--\s*unapp-meta[\s\S]*$/i;
const OPENUI_FENCE_START_RE = /^```(?:openui-lang|openui)\s*\r?\n/i;
const OPENUI_EMBEDDED_FENCE_RE = /```(?:openui-lang|openui)\s*\r?\n([\s\S]*?)(?:\r?\n```|$)/i;
const OPENUI_STMT_START_RE =
  /^(?:root|\$[a-zA-Z_][a-zA-Z0-9_]*|[a-z][a-zA-Z0-9_]*)\s*=\s*(?:Canvas|Stack|Grid|Split|Tabs|Tab|Section|Collapsible|Sources|SourceItem|Markdown|Callout|CodeBlock|ScenarioPicks|ScenarioPick|ComparisonArena|CompareItem|Spec|Rating|EntityCard|MetricBento|Metric|Chart|Series|DataTable|Timeline|TimelineStep|SpatialMap|MapPin|Checklist|CheckItem|DraftEditor|Form|FormControl|Input|Select|SelectItem|Slider|Switch|Button|TaskProgress|TaskStep|ActionConfirmCard|ActionField|ComputerUseViewport|DeliverableCard|DeliverableGroup|Query|Mutation|Action|\[|\{|"|true\b|false\b|null\b|-?\d|@[A-Z]|\$[a-zA-Z_])/;
const OPENUI_FIRST_LINE_CANVAS_RE = /^\s*(?:root\s*=\s*Canvas\s*\(|\$[a-zA-Z_][a-zA-Z0-9_]*\s*=)/;

function extractMetaTrailer(
  raw: string,
  opts: { streaming?: boolean; lang?: "en" | "zh" } = {},
): {
  body: string;
  paQuestions?: PAQuestion[];
  paNote?: string;
} {
  let body = raw;
  let paQuestions: PAQuestion[] | undefined;
  let paNote: string | undefined;

  const fullMatch = META_TRAILER_RE.exec(body);
  if (fullMatch) {
    body = body.slice(0, fullMatch.index).trimEnd();
    try {
      const parsed = JSON.parse(fullMatch[1]) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.paQuestions !== undefined) {
          const norm = normalizePaQuestions(parsed.paQuestions, opts.lang);
          if (norm.length > 0) paQuestions = norm.slice(0, 2);
        }
        if (typeof parsed.paNote === "string" && parsed.paNote.trim()) {
          paNote = parsed.paNote.trim().slice(0, 140);
        }
      }
    } catch {
      /* ignore malformed meta trailer */
    }
  } else if (opts.streaming && META_PARTIAL_TRAILER_RE.test(body)) {
    body = body.replace(META_PARTIAL_TRAILER_RE, "").trimEnd();
  }

  return {
    body,
    ...(paQuestions ? { paQuestions } : {}),
    ...(paNote ? { paNote } : {}),
  };
}

function stripOuterOpenUIFence(raw: string): { text: string; wasFenced: boolean } {
  const trimmed = raw.trimStart();
  if (OPENUI_FENCE_START_RE.test(trimmed)) {
    let inner = trimmed.replace(OPENUI_FENCE_START_RE, "");
    inner = inner.replace(/\r?\n```\s*$/, "");
    return { text: inner.trim(), wasFenced: true };
  }
  const embedded = OPENUI_EMBEDDED_FENCE_RE.exec(trimmed);
  if (embedded && embedded[1]) {
    const before = trimmed.slice(0, embedded.index).trim();
    // Only extract embedded fence when preamble is brief (<= 200 chars) and inner looks like OpenUI
    if (before.length <= 200) {
      return { text: embedded[1].trim(), wasFenced: true };
    }
  }
  return { text: trimmed, wasFenced: false };
}

function looksLikeOpenUILang(candidate: string): boolean {
  const lines = candidate
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("//") && !l.startsWith("#"));
  if (lines.length === 0) return false;

  // Fast-path: starts with `root = Canvas(` or `$var = ...`
  if (OPENUI_FIRST_LINE_CANVAS_RE.test(lines[0])) {
    if (lines[0].startsWith("root")) return true;
    // `$var = ...` is only OpenUI if another line has `=` or starts with component call or we're mid-line 1
    if (lines.length === 1) return true;
    if (lines.some((l) => OPENUI_STMT_START_RE.test(l) || /^root\s*=/.test(l))) {
      return true;
    }
  }

  // Check if lines match `id = Component(...)` using known unappLibrary component names
  let stmtMatches = 0;
  let componentCallHits = 0;
  for (const line of lines.slice(0, 12)) {
    if (/^[a-zA-Z_$][a-zA-Z0-9_]*\s*=/.test(line)) {
      stmtMatches += 1;
      const rhs = line.slice(line.indexOf("=") + 1).trim();
      const compMatch = /^([A-Z][a-zA-Z0-9_]*)\s*\(/.exec(rhs);
      if (compMatch && UNAPP_COMPONENT_NAMES.has(compMatch[1])) {
        componentCallHits += 1;
      }
    }
  }
  if (componentCallHits >= 1) return true;
  if (stmtMatches >= 2 && lines.some((l) => /^root\s*=/.test(l))) return true;
  return false;
}

function deriveMarkdownTitle(
  markdown: string,
  fallbackTitle?: string,
): string | undefined {
  const clean = (raw: string) =>
    raw
      .replace(/^#{1,6}\s+/, "")
      .replace(/\*\*/g, "")
      .replace(/[`*_~<>]/g, "")
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  for (const line of markdown.split(/\r?\n/)) {
    const t = line.trim();
    if (/^#{1,4}\s+/.test(t)) {
      const c = smartTruncate(clean(t), 48);
      if (c.length >= 2) return c;
    }
  }
  if (fallbackTitle?.trim()) {
    const c = smartTruncate(clean(fallbackTitle), 48);
    if (c.length >= 2) return c;
  }
  return undefined;
}

function extractRootCanvasProps(parseRes: ParseResult): {
  title?: string;
  subtitle?: string;
  mood?: UnAppCanvasMood;
  paNote?: string;
} {
  const root = parseRes.root;
  if (!root || !isElementNode(root) || root.typeName !== "Canvas") return {};
  const p = root.props ?? {};
  const title =
    typeof p.title === "string" && p.title.trim()
      ? smartTruncate(p.title.trim(), 72)
      : undefined;
  const subtitle =
    typeof p.subtitle === "string" && p.subtitle.trim()
      ? p.subtitle.trim().slice(0, 180)
      : undefined;
  const mood =
    typeof p.mood === "string" &&
    (UNAPP_CANVAS_MOODS as readonly string[]).includes(p.mood)
      ? (p.mood as UnAppCanvasMood)
      : undefined;
  const paNote =
    typeof p.paNote === "string" && p.paNote.trim()
      ? p.paNote.trim().slice(0, 140)
      : undefined;
  return {
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(mood ? { mood } : {}),
    ...(paNote ? { paNote } : {}),
  };
}

/**
 * Extracts title/subtitle/mood/paNote and parse health from an OpenUI Lang program.
 */
export function extractOpenUIMeta(program: string): OpenUICanvasMeta {
  const parser = getUnAppOpenUIParser();
  const parsed = parser.parse(program);
  const props = extractRootCanvasProps(parsed);
  return {
    ...props,
    statementCount: parsed.meta.statementCount,
    hasRoot: Boolean(parsed.root),
    errorCount: parsed.meta.errors.filter((e) => e.severity !== "warning").length,
    incomplete: parsed.meta.incomplete,
  };
}

/**
 * Classifies streamed or final model output into either:
 * - `openui`: OpenUI Lang 1.0 program (raw statements, `]]>openui:` envelope, or fenced block)
 * - `markdown`: Direct Layer 1 Markdown narrative (clean typography, zero wrapper card)
 */
export function classifyStreamedOutput(
  rawText: string,
  opts: {
    streaming?: boolean;
    lang?: "en" | "zh";
    fallbackTitle?: string;
  } = {},
): ClassifiedOutput {
  const { body, paQuestions, paNote: metaNote } = extractMetaTrailer(rawText, opts);
  const trimmed = body.trim();
  if (!trimmed) {
    return {
      kind: "markdown",
      markdown: "",
      ...(opts.fallbackTitle ? { title: opts.fallbackTitle } : {}),
    };
  }

  // 1. Check `]]>openui:` protocol envelope
  if (/^\s*\]\]>openui\b/i.test(trimmed)) {
    const msg = parseMessage(trimmed, { streaming: opts.streaming });
    const inner = msg.content.trim();
    const parsedMeta = inner ? extractOpenUIMeta(inner) : undefined;
    const isPatch = !/^\s*root\s*=/m.test(inner);
    return {
      kind: "openui",
      program: inner,
      ...(parsedMeta?.title ? { title: parsedMeta.title } : {}),
      ...(parsedMeta?.subtitle ? { subtitle: parsedMeta.subtitle } : {}),
      ...(parsedMeta?.mood ? { mood: parsedMeta.mood } : {}),
      ...(parsedMeta?.paNote || metaNote
        ? { paNote: parsedMeta?.paNote ?? metaNote }
        : {}),
      ...(paQuestions ? { paQuestions } : {}),
      isPatch,
    };
  }

  // 2. Strip outer ```openui-lang / ```openui fence if present
  const { text: unfenced, wasFenced } = stripOuterOpenUIFence(trimmed);

  // 3. Determine whether content is OpenUI Lang
  if (wasFenced || looksLikeOpenUILang(unfenced)) {
    const program = unfenced.trim();
    const isPatch = !/^\s*root\s*=/m.test(program);
    const meta = program ? extractOpenUIMeta(program) : undefined;
    return {
      kind: "openui",
      program,
      ...(meta?.title ? { title: meta.title } : {}),
      ...(meta?.subtitle ? { subtitle: meta.subtitle } : {}),
      ...(meta?.mood ? { mood: meta.mood } : {}),
      ...(meta?.paNote || metaNote ? { paNote: meta?.paNote ?? metaNote } : {}),
      ...(paQuestions ? { paQuestions } : {}),
      isPatch,
    };
  }

  // 4. Plain Layer 1 Narrative Markdown
  const title = deriveMarkdownTitle(trimmed, opts.fallbackTitle);
  return {
    kind: "markdown",
    markdown: trimmed,
    ...(title ? { title } : {}),
    ...(metaNote ? { paNote: metaNote } : {}),
    ...(paQuestions ? { paQuestions } : {}),
  };
}

/**
 * Applies an incoming OpenUI Lang statement patch onto an existing program using
 * `@openuidev/lang-core`'s `mergeStatements`.
 *
 * - If `incoming` does NOT define `root = ...`, merges it directly as a statement patch.
 * - If `incoming` defines `root = ...` AND still references statements defined in `existing`
 *   (i.e. `incoming` alone has unresolved refs), merges it via `mergeStatements` so referenced
 *   statements are preserved while unreachable ones are garbage-collected!
 * - If `incoming` is a completely self-contained new `root = Canvas(...)` program (morph),
 *   returns `incoming` cleanly.
 */
export function applyOpenUIPatch(
  existingProgram: string | undefined,
  incomingProgram: string,
): { program: string; merged: boolean } {
  const incoming = incomingProgram.trim();
  const existing = existingProgram?.trim();
  if (!existing || !incoming) {
    return { program: incoming || existing || "", merged: false };
  }

  const hasRoot = /^\s*root\s*=/m.test(incoming);
  if (!hasRoot) {
    return {
      program: mergeStatements(existing, incoming, "root"),
      merged: true,
    };
  }

  const parser = getUnAppOpenUIParser();
  const standalone = parser.parse(incoming);
  if (standalone.meta.unresolved.length > 0) {
    const merged = mergeStatements(existing, incoming, "root");
    const mergedParse = parser.parse(merged);
    if (
      mergedParse.meta.unresolved.length < standalone.meta.unresolved.length &&
      mergedParse.root
    ) {
      return { program: merged, merged: true };
    }
  }

  return { program: incoming, merged: false };
}

/**
 * Builds a live provisional `CanvasTask` during token-by-token streaming.
 */
export function buildProvisionalCanvasTask(opts: {
  rawStream: string;
  surfaceId: string;
  lang: "en" | "zh";
  fallbackTitle: string;
  sourceLabel: string;
  existingProgram?: string;
  existingState?: Record<string, unknown>;
}): import("../model.ts").CanvasTask {
  const cls = classifyStreamedOutput(opts.rawStream, {
    streaming: true,
    lang: opts.lang,
    fallbackTitle: opts.fallbackTitle,
  });
  if (cls.kind === "openui") {
    const program =
      cls.isPatch && opts.existingProgram
        ? applyOpenUIPatch(opts.existingProgram, cls.program).program
        : cls.program;
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: cls.title || opts.fallbackTitle,
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: program,
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }
  return {
    kind: "canvas",
    id: opts.surfaceId,
    title: cls.title || opts.fallbackTitle,
    input: "",
    note: "",
    mode: "markdown",
    markdown: cls.markdown,
    ...(opts.existingState ? { openuiState: opts.existingState } : {}),
    source: opts.sourceLabel,
  };
}

/**
 * Commits a finalized OpenUI Lang or Markdown canvas payload into a cloned Workspace.
 */
export function commitCanvasToWorkspace(opts: {
  state: import("../model.ts").Workspace;
  fresh: boolean;
  text: string;
  canvasCommit: {
    mode: "openui" | "markdown";
    openuiProgram?: string;
    markdown?: string;
    title?: string;
    executionTrace?: TaskExecutionTrace;
  };
  createdId: string;
  fallbackTitle: string;
  windowAgentId?: string;
  windowModelId?: string;
  windowEffort?: import("../protocol.ts").ReasoningEffort;
  windowLocalDir?: string;
  paQuestions?: PAQuestion[];
  paNote?: string;
  backendSession?: import("../protocol.ts").BackendSessionRef;
}): import("../model.ts").Workspace {
  const next = structuredClone(opts.state);
  const current = next.tasks.find((t) => t.id === next.active);
  const resolvedTitle = opts.canvasCommit.title?.trim() || opts.fallbackTitle;

  if (!opts.fresh && current?.kind === "canvas") {
    current.mode = opts.canvasCommit.mode;
    if (opts.canvasCommit.mode === "openui") {
      const incomingProgram = opts.canvasCommit.openuiProgram ?? "";
      current.openuiProgram = current.openuiProgram
        ? applyOpenUIPatch(current.openuiProgram, incomingProgram).program
        : incomingProgram;
      delete current.markdown;
    } else {
      current.markdown = opts.canvasCommit.markdown ?? "";
      delete current.openuiProgram;
    }
    if (opts.canvasCommit.title?.trim()) {
      current.title = opts.canvasCommit.title.trim();
    }
    if (opts.canvasCommit.executionTrace) {
      current.executionTrace = opts.canvasCommit.executionTrace;
    }
    current.input = "";
    current.note = "";
    delete current.building;
    if (opts.paQuestions?.length) {
      current.paQuestions = opts.paQuestions;
      delete current.paNote;
    } else if (opts.paNote) {
      current.paNote = opts.paNote;
      delete current.paQuestions;
    } else {
      delete current.paQuestions;
    }
    if (opts.backendSession) current.backendSession = opts.backendSession;
    next.question = "";
    return next;
  }

  const createdCanvas: import("../model.ts").Task = {
    kind: "canvas",
    id: opts.createdId,
    title: resolvedTitle,
    input: "",
    note: "",
    mode: opts.canvasCommit.mode,
    ...(opts.canvasCommit.mode === "openui"
      ? { openuiProgram: opts.canvasCommit.openuiProgram ?? "" }
      : { markdown: opts.canvasCommit.markdown ?? "" }),
    ...(opts.canvasCommit.executionTrace
      ? { executionTrace: opts.canvasCommit.executionTrace }
      : {}),
    source: "Codex",
    ...(opts.windowAgentId ? { agentId: opts.windowAgentId } : {}),
    ...(opts.windowModelId ? { modelId: opts.windowModelId } : {}),
    ...(opts.windowEffort ? { effort: opts.windowEffort } : {}),
    ...(opts.windowLocalDir ? { localDir: opts.windowLocalDir } : {}),
    ...(opts.paQuestions?.length ? { paQuestions: opts.paQuestions } : {}),
    ...(!opts.paQuestions?.length && opts.paNote ? { paNote: opts.paNote } : {}),
    ...(opts.backendSession ? { backendSession: opts.backendSession } : {}),
  };

  const existingIdx = next.tasks.findIndex((t) => t.id === opts.createdId);
  if (existingIdx >= 0) next.tasks[existingIdx] = createdCanvas;
  else next.tasks.push(createdCanvas);

  let pos = Math.max(0, ...next.tasks.map((t) => t.position ?? 0));
  for (const t of next.tasks) t.position ??= ++pos;
  delete createdCanvas.archived;
  next.active = opts.createdId;
  next.tasks = [createdCanvas, ...next.tasks.filter((t) => t.id !== opts.createdId)];
  next.goal = "";
  next.question = "";
  delete next.draftAgentId;
  delete next.draftModelId;
  delete next.draftEffort;
  delete next.draftLocalDir;
  return next;
}

/**
 * Walks an OpenUI `ElementNode` tree in depth-first order.
 */
export function walkOpenUINodes(
  node: unknown,
  visit: (el: ElementNode) => void,
): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const item of node) walkOpenUINodes(item, visit);
    return;
  }
  if (isElementNode(node)) {
    visit(node);
    if (node.props && typeof node.props === "object") {
      for (const val of Object.values(node.props)) {
        walkOpenUINodes(val, visit);
      }
    }
  }
}
