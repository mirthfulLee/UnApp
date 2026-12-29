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
import {
  detectOpenUIEvolutionMode,
  stripOpenUIModeDirective,
  type DetectedOpenUIEvolutionMode,
  type OpenUICanvasEvolutionMode,
} from "./modeDirective.ts";

export {
  detectOpenUIEvolutionMode,
  stripOpenUIModeDirective,
  type DetectedOpenUIEvolutionMode,
  type OpenUICanvasEvolutionMode,
};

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
      evolutionMode?: OpenUICanvasEvolutionMode;
    }
  | {
      kind: "markdown";
      markdown: string;
      title?: string;
      paNote?: string;
      paQuestions?: PAQuestion[];
      evolutionMode?: OpenUICanvasEvolutionMode;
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
const OPENUI_ASSIGN_HEAD_RE =
  /^\s*(root|\$[a-zA-Z_][a-zA-Z0-9_]*|[a-zA-Z_][a-zA-Z0-9_]*)\s*=/;
const DANGLING_RHS_END_RE = /(?:[([{,=:+*/-]|@[A-Za-z0-9_]*)$/;

export type SplitOpenUIStatement = {
  id: string;
  raw: string;
  rhs: string;
  balanced: boolean;
};

export type LiveOpenUIMergeResult = {
  program: string;
  merged: boolean;
  heldBase: boolean;
  isRedesign: boolean;
  updatedIds: string[];
  evolutionMode: DetectedOpenUIEvolutionMode;
};

/**
 * Extracts ordered unique top-level statement identifiers from an OpenUI Lang program.
 */
export function extractOpenUIStatementIds(program: string | undefined): string[] {
  if (!program?.trim()) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const stmt of splitOpenUIStatements(program)) {
    if (!seen.has(stmt.id)) {
      seen.add(stmt.id);
      ids.push(stmt.id);
    }
  }
  return ids;
}

/**
 * Splits an OpenUI Lang stream into top-level statement chunks while tracking
 * quote and delimiter nesting so half-typed trailing chunks are marked `balanced: false`.
 */
export function splitOpenUIStatements(text: string): SplitOpenUIStatement[] {
  const lines = text.split(/\r?\n/);
  const chunks: Array<{ id: string; lines: string[] }> = [];
  let inString = false;
  let escapeNext = false;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;

  const scanLine = (line: string) => {
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (inString) {
        if (ch === "\\") escapeNext = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === "/" && line[i + 1] === "/") break;
      if (ch === '"') {
        inString = true;
      } else if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        parenDepth -= 1;
      } else if (ch === "[") {
        bracketDepth += 1;
      } else if (ch === "]") {
        bracketDepth -= 1;
      } else if (ch === "{") {
        braceDepth += 1;
      } else if (ch === "}") {
        braceDepth -= 1;
      }
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const atTopLevel =
      !inString && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0;
    if (atTopLevel) {
      if (!trimmed || trimmed.startsWith("//")) continue;
      const head = OPENUI_ASSIGN_HEAD_RE.exec(line);
      if (head && head[1]) {
        chunks.push({ id: head[1], lines: [line] });
        scanLine(line);
        continue;
      }
    }
    if (chunks.length > 0) {
      chunks[chunks.length - 1].lines.push(line);
      scanLine(line);
    }
  }

  return chunks.map((chunk) => {
    const raw = chunk.lines.join("\n").trim();
    const eqIdx = raw.indexOf("=");
    const rhs = eqIdx >= 0 ? raw.slice(eqIdx + 1).trim() : "";

    let str = false;
    let esc = false;
    let p = 0;
    let b = 0;
    let c = 0;
    let sawNegative = false;
    for (let i = 0; i < rhs.length; i += 1) {
      const ch = rhs[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (str) {
        if (ch === "\\") esc = true;
        else if (ch === '"') str = false;
        continue;
      }
      if (ch === "/" && rhs[i + 1] === "/") {
        const nl = rhs.indexOf("\n", i);
        if (nl < 0) break;
        i = nl;
        continue;
      }
      if (ch === '"') str = true;
      else if (ch === "(") p += 1;
      else if (ch === ")") p -= 1;
      else if (ch === "[") b += 1;
      else if (ch === "]") b -= 1;
      else if (ch === "{") c += 1;
      else if (ch === "}") c -= 1;
      if (p < 0 || b < 0 || c < 0) sawNegative = true;
    }

    const isBareComponentName =
      /^[A-Z][a-zA-Z0-9_]*$/.test(rhs) && UNAPP_COMPONENT_NAMES.has(rhs);
    const balanced =
      rhs.length > 0 &&
      !str &&
      !esc &&
      !sawNegative &&
      p === 0 &&
      b === 0 &&
      c === 0 &&
      !isBareComponentName &&
      !DANGLING_RHS_END_RE.test(rhs);

    return { id: chunk.id, raw, rhs, balanced };
  });
}

/**
 * Returns true if a partial incoming stream buffer could still be the opening
 * prefix of an OpenUI Lang response (e.g. `"check"`, `"checklist = "`, `"root"`,
 * `"```openui"`, `"]]>openui"`, `"$budget"`) so we never flash an existing
 * OpenUI canvas into raw Markdown mid-token.
 */
export function looksLikeEarlyOpenUIPrefix(raw: string): boolean {
  const trimmed = raw.trimStart();
  if (!trimmed) return true;
  if (/^`{1,3}(?:openui(?:-lang)?)?(?:\s|$)/i.test(trimmed)) return true;
  if (/^\]\]?>?(?:openui\b)?/i.test(trimmed)) return true;
  if (OPENUI_ASSIGN_HEAD_RE.test(trimmed)) return true;
  // Single short identifier token before `=` has arrived (e.g. "root", "checklist", "$budget")
  if (!trimmed.includes("\n") && /^(?:root|\$?[a-zA-Z_][a-zA-Z0-9_]{0,31})\s*=?$/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Returns true when streamed text is unambiguously conversational Markdown prose
 * rather than an OpenUI Lang program or early OpenUI statement prefix.
 */
export function isDefiniteConversationalMarkdown(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (looksLikeEarlyOpenUIPrefix(trimmed)) return false;
  if (looksLikeOpenUILang(stripOuterOpenUIFence(trimmed).text)) return false;
  // Require enough signal (heading, list, sentence punctuation, newline, or multi-word prose)
  if (/^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/.test(trimmed)) return true;
  if (trimmed.includes("\n") || trimmed.length >= 20) return true;
  if (/[\s，。！？,.!?：:]/.test(trimmed)) return true;
  return false;
}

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
  const parsed = parser.parse(stripOpenUIModeDirective(program));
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
  const detectedMode = detectOpenUIEvolutionMode(body);
  const evolutionMode: OpenUICanvasEvolutionMode =
    detectedMode === "redraw" ? "redraw" : "patch";
  const directiveStripped = stripOpenUIModeDirective(body);
  const trimmed = directiveStripped.trim();
  if (!trimmed) {
    return {
      kind: "markdown",
      markdown: "",
      ...(opts.fallbackTitle ? { title: opts.fallbackTitle } : {}),
      evolutionMode,
    };
  }

  // 1. Check `]]>openui:` protocol envelope
  if (/^\s*\]\]>openui\b/i.test(trimmed)) {
    const msg = parseMessage(trimmed, { streaming: opts.streaming });
    const inner = stripOpenUIModeDirective(msg.content).trim();
    const parsedMeta = inner ? extractOpenUIMeta(inner) : undefined;
    const isPatch = evolutionMode !== "redraw" && !/^\s*root\s*=/m.test(inner);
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
      evolutionMode,
    };
  }

  // 2. Strip outer ```openui-lang / ```openui fence if present
  const { text: unfencedRaw, wasFenced } = stripOuterOpenUIFence(trimmed);
  const unfenced = stripOpenUIModeDirective(unfencedRaw).trim();

  // 3. Determine whether content is OpenUI Lang
  if (wasFenced || looksLikeOpenUILang(unfenced)) {
    const program = unfenced;
    const isPatch = evolutionMode !== "redraw" && !/^\s*root\s*=/m.test(program);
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
      evolutionMode,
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
    evolutionMode,
  };
}

/**
 * Applies an incoming OpenUI Lang statement patch onto an existing program using
 * `@openuidev/lang-core`'s `mergeStatements`.
 *
 * - In explicit `"redraw"` mode (`# mode: redraw` or `evolutionMode === "redraw"`),
 *   replaces `existingProgram` cleanly with zero old/orphan statements carried over.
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
  evolutionMode?: OpenUICanvasEvolutionMode,
): { program: string; merged: boolean } {
  const detected = evolutionMode ?? detectOpenUIEvolutionMode(incomingProgram);
  const incoming = stripOpenUIModeDirective(incomingProgram).trim();
  const existing = existingProgram
    ? stripOpenUIModeDirective(existingProgram).trim()
    : "";

  if (detected === "redraw") {
    return { program: incoming, merged: false };
  }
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
 * Live streaming OpenUI Lang resolver (R85 + R87):
 * - `"pending"`: keeps existing `baseOpenuiLang` mounted while the opening `# mode: ...`
 *   directive prefix is still arriving (zero flash / zero directive leak).
 * - `"redraw"`: immediately disconnects `baseOpenuiLang`; returns empty `""` until the
 *   fresh `root = ...` statement is parseable, then progressively streams ONLY the new
 *   program from scratch with zero old blocks mixed in.
 * - `"patch"`: merges balanced statements in place onto `baseOpenuiLang`, guarding
 *   incomplete trailing lines so untouched blocks stay continuously mounted.
 */
export function mergeLiveOpenUIStream(
  baseOpenuiLang: string | undefined,
  incomingStreamBuffer: string,
  explicitMode?: DetectedOpenUIEvolutionMode,
): LiveOpenUIMergeResult {
  const base = baseOpenuiLang ? stripOpenUIModeDirective(baseOpenuiLang).trim() : "";
  const { body } = extractMetaTrailer(incomingStreamBuffer, { streaming: true });
  const detectedMode = explicitMode ?? detectOpenUIEvolutionMode(body);

  if (detectedMode === "pending") {
    return {
      program: base,
      merged: false,
      heldBase: Boolean(base),
      isRedesign: false,
      updatedIds: [],
      evolutionMode: "pending",
    };
  }

  let cleaned = stripOpenUIModeDirective(body).trim();
  if (/^\s*\]\]>openui\b/i.test(cleaned)) {
    cleaned = stripOpenUIModeDirective(
      parseMessage(cleaned, { streaming: true }).content,
    ).trim();
  }
  cleaned = stripOpenUIModeDirective(stripOuterOpenUIFence(cleaned).text).trim();

  if (detectedMode === "redraw") {
    if (!cleaned) {
      return {
        program: "",
        merged: false,
        heldBase: false,
        isRedesign: true,
        updatedIds: [],
        evolutionMode: "redraw",
      };
    }
    const redrawStmts = splitOpenUIStatements(cleaned);
    const hasBalancedRoot = redrawStmts.some((s) => s.id === "root" && s.balanced);
    const parser = getUnAppOpenUIParser();
    const parsed = hasBalancedRoot ? parser.parse(cleaned) : undefined;
    if (!hasBalancedRoot || !parsed?.root) {
      return {
        program: "",
        merged: false,
        heldBase: false,
        isRedesign: true,
        updatedIds: [],
        evolutionMode: "redraw",
      };
    }
    return {
      program: cleaned,
      merged: false,
      heldBase: false,
      isRedesign: true,
      updatedIds: extractOpenUIStatementIds(cleaned),
      evolutionMode: "redraw",
    };
  }

  if (!cleaned) {
    return {
      program: base,
      merged: false,
      heldBase: Boolean(base),
      isRedesign: false,
      updatedIds: [],
      evolutionMode: "patch",
    };
  }
  if (!base) {
    return {
      program: cleaned,
      merged: false,
      heldBase: false,
      isRedesign: false,
      updatedIds: [],
      evolutionMode: "patch",
    };
  }

  const incomingStmts = splitOpenUIStatements(cleaned);
  const readyStmts = incomingStmts.filter((s) => s.balanced);
  if (readyStmts.length === 0) {
    return {
      program: base,
      merged: false,
      heldBase: true,
      isRedesign: false,
      updatedIds: [],
      evolutionMode: "patch",
    };
  }

  const parser = getUnAppOpenUIParser();
  const readyHasRoot = readyStmts.some((s) => s.id === "root");
  const readyProgram = readyStmts.map((s) => s.raw).join("\n");
  const updatedIds = readyStmts.map((s) => s.id);

  // Partial statement patch without redefining `root = ...`
  if (!readyHasRoot) {
    const merged = mergeStatements(base, readyProgram, "root");
    const parsed = parser.parse(merged);
    if (!parsed.root || parsed.meta.incomplete) {
      return {
        program: base,
        merged: false,
        heldBase: true,
        isRedesign: false,
        updatedIds: [],
        evolutionMode: "patch",
      };
    }
    return {
      program: merged,
      merged: true,
      heldBase: false,
      isRedesign: false,
      updatedIds,
      evolutionMode: "patch",
    };
  }

  // `root = ...` is balanced in incoming: distinguish incremental root update vs full redesign
  const standalone = parser.parse(readyProgram);
  if (!standalone.root || standalone.meta.incomplete) {
    return {
      program: base,
      merged: false,
      heldBase: true,
      isRedesign: false,
      updatedIds: [],
      evolutionMode: "patch",
    };
  }

  const mergedCandidate = mergeStatements(base, readyProgram, "root");
  const mergedParsed = parser.parse(mergedCandidate);
  const baseIds = new Set(extractOpenUIStatementIds(base));
  const reusesExistingChild =
    mergedParsed.root &&
    !mergedParsed.meta.incomplete &&
    (mergedParsed.meta.unresolved.length < standalone.meta.unresolved.length ||
      (standalone.meta.unresolved.length === 0 &&
        readyStmts.length === 1 &&
        baseIds.size > 1 &&
        mergedCandidate !== readyProgram));

  if (reusesExistingChild) {
    return {
      program: mergedCandidate,
      merged: true,
      heldBase: false,
      isRedesign: false,
      updatedIds,
      evolutionMode: "patch",
    };
  }

  // Deliberate full redesign (brand-new `root = Canvas(...)` with brand-new child identifiers)
  if (standalone.meta.unresolved.length === 0) {
    return {
      program: readyProgram,
      merged: false,
      heldBase: false,
      isRedesign: true,
      updatedIds,
      evolutionMode: "patch",
    };
  }

  const orphanedSet = new Set(standalone.meta.orphaned);
  const hasReadyReferencedChild = readyStmts.some(
    (s) => s.id !== "root" && !s.id.startsWith("$") && !orphanedSet.has(s.id),
  );
  if (hasReadyReferencedChild) {
    return {
      program: readyProgram,
      merged: false,
      heldBase: false,
      isRedesign: true,
      updatedIds,
      evolutionMode: "patch",
    };
  }

  // New `root` references only brand-new children that haven't arrived yet -> keep `base` visible
  return {
    program: base,
    merged: false,
    heldBase: true,
    isRedesign: true,
    updatedIds: [],
    evolutionMode: "patch",
  };
}

/**
 * Resets stale per-canvas `$var` and widget state keys on a full `"redraw"` so
 * keys that do not belong to the brand-new program never leak across screens.
 */
export function pruneOpenUIStateForRedraw(
  prevState: Record<string, unknown> | undefined,
  nextProgram: string,
): Record<string, unknown> | undefined {
  if (!prevState || typeof prevState !== "object") return undefined;
  const cleanProgram = stripOpenUIModeDirective(nextProgram).trim();
  if (!cleanProgram) return undefined;

  const declaredVars = new Set<string>();
  for (const id of extractOpenUIStatementIds(cleanProgram)) {
    if (id.startsWith("$")) {
      declaredVars.add(id);
      declaredVars.add(id.slice(1));
    }
  }

  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(prevState)) {
    if (key === "__activeScenario") continue;
    if (key === "__checklists" && value && typeof value === "object") {
      const kept: Record<string, unknown> = {};
      for (const [cid, state] of Object.entries(value as Record<string, unknown>)) {
        if (cleanProgram.includes(`"${cid}"`)) kept[cid] = state;
      }
      if (Object.keys(kept).length > 0) next.__checklists = kept;
      continue;
    }
    if (key === "__drafts" && value && typeof value === "object") {
      const kept: Record<string, unknown> = {};
      for (const [did, text] of Object.entries(value as Record<string, unknown>)) {
        if (cleanProgram.includes(`"${did}"`)) kept[did] = text;
      }
      if (Object.keys(kept).length > 0) next.__drafts = kept;
      continue;
    }
    if (key === "__approvals" && value && typeof value === "object") {
      const kept: Record<string, unknown> = {};
      for (const [pid, receipt] of Object.entries(value as Record<string, unknown>)) {
        if (cleanProgram.includes(`"${pid}"`)) kept[pid] = receipt;
      }
      if (Object.keys(kept).length > 0) next.__approvals = kept;
      continue;
    }
    if (!key.startsWith("__") && declaredVars.has(key)) {
      next[key] = value;
    }
  }

  return Object.keys(next).length > 0 ? next : undefined;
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
  existingMarkdown?: string;
  existingState?: Record<string, unknown>;
  canvasMode?: DetectedOpenUIEvolutionMode;
}): import("../model.ts").CanvasTask {
  const existingProgram = opts.existingProgram
    ? stripOpenUIModeDirective(opts.existingProgram).trim()
    : "";
  const existingMarkdown = opts.existingMarkdown
    ? stripOpenUIModeDirective(opts.existingMarkdown).trim()
    : "";
  const detectedMode = opts.canvasMode ?? detectOpenUIEvolutionMode(opts.rawStream);

  // Pending directive line (e.g. `#`, `# mode`, `# mode: red`): keep existing canvas mounted with zero flash
  if (detectedMode === "pending") {
    if (existingProgram) {
      const meta = extractOpenUIMeta(existingProgram);
      return {
        kind: "canvas",
        id: opts.surfaceId,
        title: meta.title || opts.fallbackTitle,
        input: "",
        note: "",
        mode: "openui",
        openuiProgram: existingProgram,
        ...(opts.existingState ? { openuiState: opts.existingState } : {}),
        source: opts.sourceLabel,
      };
    }
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: opts.fallbackTitle,
      input: "",
      note: "",
      mode: "markdown",
      markdown: existingMarkdown,
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }

  const strippedStream = stripOpenUIModeDirective(opts.rawStream);

  // Explicit `redraw`: immediately clear old canvas and stream ONLY the fresh screen from scratch
  if (detectedMode === "redraw") {
    if (!strippedStream.trim()) {
      return {
        kind: "canvas",
        id: opts.surfaceId,
        title: opts.fallbackTitle,
        input: "",
        note: "",
        mode: "openui",
        openuiProgram: "",
        source: opts.sourceLabel,
      };
    }

    if (looksLikeEarlyOpenUIPrefix(strippedStream)) {
      const fresh = mergeLiveOpenUIStream(undefined, opts.rawStream, "redraw");
      const meta = fresh.program ? extractOpenUIMeta(fresh.program) : undefined;
      return {
        kind: "canvas",
        id: opts.surfaceId,
        title: meta?.title || opts.fallbackTitle,
        input: "",
        note: "",
        mode: "openui",
        openuiProgram: fresh.program,
        source: opts.sourceLabel,
      };
    }

    const cls = classifyStreamedOutput(strippedStream, {
      streaming: true,
      lang: opts.lang,
      fallbackTitle: opts.fallbackTitle,
    });
    if (cls.kind === "openui") {
      const fresh = mergeLiveOpenUIStream(undefined, opts.rawStream, "redraw");
      const meta = fresh.program ? extractOpenUIMeta(fresh.program) : undefined;
      return {
        kind: "canvas",
        id: opts.surfaceId,
        title: meta?.title || cls.title || opts.fallbackTitle,
        input: "",
        note: "",
        mode: "openui",
        openuiProgram: fresh.program,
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
      source: opts.sourceLabel,
    };
  }

  // `patch` mode (default): keep existing subject mounted and stream partial updates in place
  if (existingProgram && !strippedStream.trim()) {
    const meta = extractOpenUIMeta(existingProgram);
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: meta.title || opts.fallbackTitle,
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: existingProgram,
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }

  // Never flash an existing OpenUI canvas into raw Markdown while opening tokens arrive
  if (existingProgram && looksLikeEarlyOpenUIPrefix(strippedStream)) {
    const merged = mergeLiveOpenUIStream(existingProgram, opts.rawStream, "patch");
    const meta = extractOpenUIMeta(merged.program);
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: meta.title || opts.fallbackTitle,
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: merged.program,
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }

  const cls = classifyStreamedOutput(strippedStream, {
    streaming: true,
    lang: opts.lang,
    fallbackTitle: opts.fallbackTitle,
  });

  if (cls.kind === "openui") {
    const program = existingProgram
      ? mergeLiveOpenUIStream(existingProgram, opts.rawStream, "patch").program
      : cls.program;
    const meta = program ? extractOpenUIMeta(program) : undefined;
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: meta?.title || cls.title || opts.fallbackTitle,
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: program,
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }

  // Follow-up returned pure conversational Markdown while an OpenUI canvas is active:
  // keep the existing OpenUI canvas intact and attach the reply note cleanly!
  if (existingProgram) {
    const meta = extractOpenUIMeta(existingProgram);
    const prose = isDefiniteConversationalMarkdown(cls.markdown)
      ? cls.markdown
      : undefined;
    return {
      kind: "canvas",
      id: opts.surfaceId,
      title: meta.title || opts.fallbackTitle,
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: existingProgram,
      ...(prose ? { markdown: prose } : {}),
      ...(opts.existingState ? { openuiState: opts.existingState } : {}),
      source: opts.sourceLabel,
    };
  }

  const nextMarkdown = cls.markdown.trim()
    ? cls.markdown
    : (existingMarkdown ?? cls.markdown);
  return {
    kind: "canvas",
    id: opts.surfaceId,
    title: cls.title || opts.fallbackTitle,
    input: "",
    note: "",
    mode: "markdown",
    markdown: nextMarkdown,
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
    canvasMode?: OpenUICanvasEvolutionMode;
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
  contextUsage?: import("../protocol.ts").BackendContextUsage;
}): import("../model.ts").Workspace {
  const next = structuredClone(opts.state);
  const current = next.tasks.find((t) => t.id === next.active);
  const resolvedTitle = opts.canvasCommit.title?.trim() || opts.fallbackTitle;
  const effectiveContextUsage =
    opts.contextUsage ?? opts.backendSession?.contextUsage;

  const rawIncomingProgram = opts.canvasCommit.openuiProgram ?? "";
  const rawIncomingMarkdown = opts.canvasCommit.markdown ?? "";
  const resolvedCanvasMode: OpenUICanvasEvolutionMode =
    opts.canvasCommit.canvasMode ??
    (detectOpenUIEvolutionMode(
      opts.canvasCommit.mode === "openui"
        ? rawIncomingProgram
        : rawIncomingMarkdown,
    ) === "redraw"
      ? "redraw"
      : "patch");
  const cleanIncomingProgram = stripOpenUIModeDirective(rawIncomingProgram).trim();
  const cleanIncomingMarkdown = stripOpenUIModeDirective(rawIncomingMarkdown).trim();

  if (!opts.fresh && current?.kind === "canvas") {
    if (opts.canvasCommit.mode === "openui") {
      current.mode = "openui";
      if (resolvedCanvasMode === "redraw") {
        current.openuiProgram = cleanIncomingProgram;
        const nextState = pruneOpenUIStateForRedraw(
          current.openuiState,
          cleanIncomingProgram,
        );
        if (nextState) current.openuiState = nextState;
        else delete current.openuiState;
      } else {
        current.openuiProgram = current.openuiProgram
          ? applyOpenUIPatch(current.openuiProgram, cleanIncomingProgram, "patch")
              .program
          : cleanIncomingProgram;
      }
      delete current.markdown;
    } else if (resolvedCanvasMode === "redraw") {
      current.mode = "markdown";
      current.markdown = cleanIncomingMarkdown;
      delete current.openuiProgram;
      delete current.openuiState;
    } else if (current.mode === "openui" && current.openuiProgram?.trim()) {
      // Pure conversational follow-up on an existing OpenUI canvas:
      // preserve the interactive OpenUI canvas intact and attach the answer note!
      current.markdown = cleanIncomingMarkdown;
    } else {
      current.mode = "markdown";
      current.markdown = cleanIncomingMarkdown;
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
    if (effectiveContextUsage) current.contextUsage = effectiveContextUsage;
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
      ? { openuiProgram: cleanIncomingProgram }
      : { markdown: cleanIncomingMarkdown }),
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
    ...(effectiveContextUsage ? { contextUsage: effectiveContextUsage } : {}),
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
