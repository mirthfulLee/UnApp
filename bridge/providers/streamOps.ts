import { classifyMultiTurnEvolution } from "../../src/pappEvolution.ts";
import {
  applyOpenUIPatch,
  classifyStreamedOutput,
  detectOpenUIEvolutionMode,
  extractOpenUIMeta,
  stripOpenUIModeDirective,
  type OpenUICanvasEvolutionMode,
} from "../../src/openui/runtime.ts";
import { smartTruncate } from "../../src/smartTruncate.ts";
import { BridgeError } from "../codex.ts";
import {
  STATIC_OPENUI_SYSTEM_PREFIX,
  buildOpenUIPrompt,
} from "../openuiPrompt.ts";
import {
  STATIC_STREAM_PREFIX,
  buildPrefixStablePrompt,
  type PrefixStablePromptResult,
} from "../promptOptimizer.ts";
import {
  parsePureIntent,
  type Command,
  type InitialDatasetRow,
  type Intent,
  type PAQuestion,
} from "../../src/protocol.ts";
import {
  normalizePaQuestions,
  sanitizeInitialRows,
} from "../../src/paQuestions.ts";
import { normalizePaNote } from "../pappLlmSchemas.ts";
import {
  applyStreamEvent,
  createStreamSession,
  finalizeStreamSpec,
  streamEventSchema,
  validateStreamOp,
  type StreamEvent,
} from "../../src/ui/stream.ts";
import {
  intentToStreamEvents,
  type ModelProviderId,
  type StreamContext,
  type StreamEmit,
} from "./types.ts";

export const STREAM_SYSTEM_PROMPT = STATIC_OPENUI_SYSTEM_PREFIX;

export function buildOptimizedStreamPrompt(
  data: Command,
  env: NodeJS.ProcessEnv = process.env,
): PrefixStablePromptResult {
  if (data.app) {
    return buildPrefixStablePrompt({
      mode: "stream",
      data,
      staticPrefixOverride: STATIC_STREAM_PREFIX,
      env,
    });
  }
  const openui = buildOpenUIPrompt(data, env);
  return {
    mode: "stream",
    staticPrefix: openui.staticPrefix,
    dynamicSuffix: openui.dynamicSuffix,
    fullPrompt: openui.fullPrompt,
    selectedPlugins: [],
    archetypeHint: { matched: false },
    bytes: openui.bytes,
    estimatedTokens: openui.estimatedTokens,
  };
}

export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json|ndjson)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Extracts a parsed JSON object from model text that may contain Markdown fences
 * or brief leading/trailing prose around a JSON object. Returns `undefined` when
 * no valid JSON object is present.
 */
export function extractJsonObjectFromModelText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const tryParseObj = (candidate: string): unknown => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      /* ignore */
    }
    return undefined;
  };

  // 1. Direct or fully fenced JSON
  const stripped = stripCodeFences(trimmed);
  const direct = tryParseObj(stripped);
  if (direct !== undefined) return direct;

  // 2. Embedded fenced ```json ... ``` blocks
  for (const block of extractEmbeddedJsonBlocks(trimmed)) {
    const parsed = tryParseObj(block);
    if (parsed !== undefined) return parsed;
  }

  // 3. Balanced top-level `{ ... }` extraction when model added brief preamble/epilogue prose
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const span = trimmed.slice(firstBrace, lastBrace + 1);
    const parsed = tryParseObj(span);
    if (parsed !== undefined) return parsed;
  }

  return undefined;
}

function extractEmbeddedJsonBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fenceRe = /```(?:json|ndjson)?\s*\n([\s\S]*?)\n```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(text)) !== null) {
    const inner = m[1]?.trim();
    if (inner) blocks.push(inner);
  }
  return blocks;
}

function looksLikeStructuredJsonOrOp(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return true;
  }
  const firstLine = trimmed.split("\n")[0]?.trim() ?? "";
  if (firstLine.startsWith("{") && firstLine.endsWith("}")) {
    return true;
  }
  return false;
}

function deriveAnswerTitle(
  markdown: string,
  fallbackTitle?: string,
  fallbackQuery?: string,
): string {
  const cleanLine = (raw: string) =>
    raw
      .replace(/^#{1,6}\s+/, "")
      .replace(/\*\*/g, "")
      .replace(/[`*_~<>]/g, "")
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^#{1,4}\s+/.test(trimmed)) {
      const candidate = smartTruncate(cleanLine(trimmed), 48);
      if (candidate.length >= 2) return candidate;
    }
  }
  if (fallbackTitle?.trim()) {
    const candidate = smartTruncate(cleanLine(fallbackTitle), 48);
    if (candidate.length >= 2) return candidate;
  }
  if (fallbackQuery?.trim()) {
    const candidate = smartTruncate(cleanLine(fallbackQuery), 48);
    if (candidate.length >= 2) return candidate;
  }
  return "Answer";
}

function sanitizeMarkdownAnswer(raw: string): string {
  return raw
    .replace(/\0/g, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, (ch) =>
      ch === "\n" || ch === "\r" || ch === "\t" ? ch : "",
    )
    .trim()
    .slice(0, 4000)
    .trim();
}

export type ModelIntentEnvelope = {
  intent: Intent;
  initialRows?: InitialDatasetRow[];
  paQuestions?: PAQuestion[];
  paNote?: string;
};

export function parseModelIntentEnvelope(
  val: unknown,
  lang?: "en" | "zh",
): ModelIntentEnvelope {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new BridgeError("invalid");
  }
  const rec = val as Record<string, unknown>;
  const intent =
    "intent" in rec
      ? parsePureIntent({ intent: rec.intent })
      : parsePureIntent({ intent: rec });
  const rawRows = rec.initialRows ?? (rec.intent && rec.rows ? rec.rows : undefined);
  const initialRows = sanitizeInitialRows(rawRows);
  const paQuestions = normalizePaQuestions(rec.paQuestions, lang).slice(0, 2);
  const paNote =
    paQuestions.length > 0 ? undefined : normalizePaNote(rec.paNote, lang);
  return {
    intent,
    ...(initialRows.length > 0 ? { initialRows } : {}),
    ...(paQuestions.length > 0 ? { paQuestions } : {}),
    ...(paNote ? { paNote } : {}),
  };
}

function tryParseIntentCandidate(
  val: unknown,
  lang?: "en" | "zh",
): ModelIntentEnvelope | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null;
  const rec = val as Record<string, unknown>;
  try {
    if ("intent" in rec || typeof rec.action === "string") {
      return parseModelIntentEnvelope(rec, lang);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Losslessly coerces model output into a validated UnApp Intent:
 * 1. Exact `{ intent, initialRows?, paQuestions? }` or bare `{ action }` JSON
 * 2. Embedded fenced JSON / NDJSON stream ops
 * 3. Plain natural-language Markdown -> wrapped cleanly as `{ action: "answer" }`
 *
 * Security redline preserved: if the model explicitly emitted a JSON/ViewSpec/Op
 * payload that violates `assertPureViewSpec` or schema guards, it still throws
 * `BridgeError("invalid")` rather than smuggling invalid JSON as text.
 */
export function coerceModelTextToIntent(
  content: string,
  opts: {
    lang: "en" | "zh";
    fallbackTitle?: string;
    fallbackQuery?: string;
  },
): ModelIntentEnvelope {
  const trimmed = content.trim();
  if (!trimmed) throw new BridgeError("invalid");
  const cleaned = stripCodeFences(trimmed);

  // 1. Direct JSON object
  if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined) {
      const env = tryParseIntentCandidate(parsed, opts.lang);
      if (env) return env;
      // If it was a single JSON op object, fall through to NDJSON op check below;
      // if it was a malformed/malicious ViewSpec/intent JSON, reject strictly!
      const rec =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      if (rec && ("intent" in rec || "action" in rec) && !("op" in rec)) {
        throw new BridgeError("invalid");
      }
    }
  }

  // 2. Try NDJSON stream ops
  const tryOps = (candidate: string): ModelIntentEnvelope | null => {
    const session = createStreamSession({
      runId: "sync",
      surfaceId: "00000000-0000-4000-8000-000000000001",
      baseRevision: 0,
      lang: opts.lang,
    });
    let seq = 1;
    applyStreamEvent(session, {
      type: "start",
      runId: session.runId,
      surfaceId: session.surfaceId,
      baseRevision: 0,
      seq,
    });
    let ops = 0;
    let sawOpLikeJson = false;
    for (const rawLine of candidate.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("```")) continue;
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        if (sawOpLikeJson) throw new BridgeError("invalid");
        return null;
      }
      const rec =
        obj && typeof obj === "object" && !Array.isArray(obj)
          ? (obj as Record<string, unknown>)
          : null;
      if (!rec) return null;
      if ("op" in rec || rec.type === "op") sawOpLikeJson = true;
      let op;
      try {
        op = validateStreamOp(rec.type === "op" && "op" in rec ? rec.op : rec);
      } catch {
        if (sawOpLikeJson) throw new BridgeError("invalid");
        return null;
      }
      if (
        !applyStreamEvent(session, {
          type: "op",
          runId: session.runId,
          surfaceId: session.surfaceId,
          baseRevision: 0,
          seq: ++seq,
          op,
        }).accepted
      ) {
        throw new BridgeError("invalid");
      }
      ops++;
    }
    if (!ops) return null;
    const finalized = finalizeStreamSpec(session);
    return {
      intent: { action: "design", spec: finalized.spec },
      ...(finalized.initialRows?.length ? { initialRows: finalized.initialRows } : {}),
      ...(finalized.paQuestions?.length ? { paQuestions: finalized.paQuestions } : {}),
      ...(finalized.paNote ? { paNote: finalized.paNote } : {}),
    };
  };

  const fromOps = tryOps(cleaned);
  if (fromOps) return fromOps;

  // 3. Embedded fenced JSON / NDJSON inside mixed prose + JSON output
  for (const block of extractEmbeddedJsonBlocks(trimmed)) {
    try {
      const parsed = JSON.parse(block);
      const env = tryParseIntentCandidate(parsed, opts.lang);
      if (env) return env;
    } catch {
      const blockOps = tryOps(block);
      if (blockOps) return blockOps;
    }
  }

  // 4. Reject raw broken/malicious JSON payloads that failed schema validation
  if (looksLikeStructuredJsonOrOp(cleaned)) {
    throw new BridgeError("invalid");
  }

  // 5. Genuine natural-language / Markdown prose -> lossless answer intent
  const safeAnswer = sanitizeMarkdownAnswer(trimmed);
  if (!safeAnswer) throw new BridgeError("invalid");
  const title = deriveAnswerTitle(
    safeAnswer,
    opts.fallbackTitle,
    opts.fallbackQuery,
  );
  return {
    intent: parsePureIntent({
      intent: {
        action: "answer",
        title,
        answer: safeAnswer,
        basis: "solo",
        evidence: "",
        reason: "",
        skills: [],
      },
    }),
  };
}

export function normalizeUsage(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const input =
    typeof r.prompt_tokens === "number"
      ? r.prompt_tokens
      : typeof r.input_tokens === "number"
        ? r.input_tokens
        : undefined;
  const output =
    typeof r.completion_tokens === "number"
      ? r.completion_tokens
      : typeof r.output_tokens === "number"
        ? r.output_tokens
        : undefined;
  if (
    input === undefined ||
    output === undefined ||
    !Number.isInteger(input) ||
    !Number.isInteger(output) ||
    input < 0 ||
    output < 0
  ) {
    return undefined;
  }
  const details =
    r.prompt_tokens_details && typeof r.prompt_tokens_details === "object"
      ? (r.prompt_tokens_details as Record<string, unknown>)
      : undefined;
  const cached =
    typeof details?.cached_tokens === "number"
      ? details.cached_tokens
      : typeof r.cached_input_tokens === "number"
        ? r.cached_input_tokens
        : typeof r.cache_read_input_tokens === "number"
          ? r.cache_read_input_tokens
          : undefined;
  const out: Record<string, number> = {
    input_tokens: input,
    output_tokens: output,
  };
  if (cached !== undefined && Number.isInteger(cached) && cached >= 0 && cached <= input)
    out.cached_input_tokens = cached;
  return JSON.stringify(out);
}

export function parseIntentOrOpsText(
  content: string,
  lang: "en" | "zh",
  opts?: { fallbackTitle?: string; fallbackQuery?: string },
): ModelIntentEnvelope {
  return coerceModelTextToIntent(content, {
    lang,
    fallbackTitle: opts?.fallbackTitle,
    fallbackQuery: opts?.fallbackQuery,
  });
}

export class StreamOpCollector {
  private seq = 0;
  private started = false;
  private emittedOps = 0;
  private emittedTextDeltas = 0;
  private emittedCanvasMode?: OpenUICanvasEvolutionMode;
  private lineBuffer = "";
  private fullText = "";
  private measuredUsage?: string;
  private readonly validatorSession;
  private readonly providerId: ModelProviderId;
  private readonly ctx: StreamContext;
  private readonly data: Command;
  private readonly emit: StreamEmit;

  private readonly isPatchMode: boolean;
  private readonly hasExistingCanvas: boolean;

  constructor(
    providerId: ModelProviderId,
    data: Command,
    ctx: StreamContext,
    emit: StreamEmit,
  ) {
    this.providerId = providerId;
    this.data = data;
    this.ctx = ctx;
    this.emit = emit;
    this.hasExistingCanvas = Boolean(
      data.openuiContext?.program?.trim() || data.openuiContext?.markdown?.trim(),
    );
    const isMorph =
      Boolean(data.app) &&
      classifyMultiTurnEvolution(data.text, data.surfaceContext).mode === "morph";
    this.isPatchMode = Boolean(data.app) && !isMorph;
    this.validatorSession = createStreamSession({
      runId: ctx.runId,
      surfaceId: ctx.surfaceId,
      baseRevision: ctx.baseRevision,
      lang: ctx.lang,
      mode: this.isPatchMode ? "patch" : "create",
      initialSpec: this.isPatchMode ? data.app : undefined,
    });
  }

  get opCount(): number {
    return this.emittedOps;
  }

  get text(): string {
    return this.fullText;
  }

  setUsage(raw: unknown, reportUsage?: (header: string) => void): void {
    const normalized = normalizeUsage(raw);
    if (!normalized) return;
    this.measuredUsage = normalized;
    reportUsage?.(normalized);
  }

  private envBase() {
    return {
      runId: this.ctx.runId,
      surfaceId: this.ctx.surfaceId,
      baseRevision: this.ctx.baseRevision,
      seq: ++this.seq,
    };
  }

  private ensureStarted() {
    if (this.started) return;
    this.started = true;
    const startEv = streamEventSchema.parse({
      type: "start",
      ...this.envBase(),
      mode: this.isPatchMode ? "patch" : "create",
      provider: this.providerId,
    });
    if (!applyStreamEvent(this.validatorSession, startEv).accepted) {
      throw new BridgeError("invalid");
    }
    this.emit(startEv);
  }

  pushRawOp(rawOp: unknown): boolean {
    if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) return false;
    const rec = rawOp as Record<string, unknown>;
    const candidate = rec.type === "op" && "op" in rec ? rec.op : rec;
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate) ||
      !("op" in (candidate as Record<string, unknown>))
    ) {
      return false;
    }
    let checkedOp;
    try {
      checkedOp = validateStreamOp(candidate);
    } catch {
      throw new BridgeError("invalid");
    }
    this.ensureStarted();
    const opEv = streamEventSchema.parse({
      type: "op",
      ...this.envBase(),
      op: checkedOp,
    });
    if (!applyStreamEvent(this.validatorSession, opEv).accepted) {
      throw new BridgeError("invalid");
    }
    this.emittedOps++;
    this.emit(opEv);
    return true;
  }

  processLine(rawLine: string): boolean {
    const line = rawLine.trim();
    if (!line || line.startsWith("```")) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const rec = parsed as Record<string, unknown>;
    if ("intent" in rec && !("op" in rec)) return false;
    return this.pushRawOp(rec);
  }

  pushText(chunk: string): void {
    if (!chunk) return;
    this.fullText += chunk;
    this.lineBuffer += chunk;
    const trimmedSoFar = this.fullText.trimStart();
    const looksJsonStream =
      trimmedSoFar.startsWith("{") ||
      trimmedSoFar.startsWith("```json") ||
      trimmedSoFar.startsWith("```ndjson");
    if (!looksJsonStream && this.emittedOps === 0) {
      this.ensureStarted();
      if (this.hasExistingCanvas && !this.emittedCanvasMode) {
        const detected = detectOpenUIEvolutionMode(this.fullText);
        if (detected === "patch" || detected === "redraw") {
          this.emittedCanvasMode = detected;
          const modeEv = streamEventSchema.parse({
            type: "canvas_mode",
            ...this.envBase(),
            mode: detected,
          });
          if (applyStreamEvent(this.validatorSession, modeEv).accepted) {
            this.emit(modeEv);
          }
        }
      }
      const deltaEv = streamEventSchema.parse({
        type: "text_delta",
        ...this.envBase(),
        delta: chunk,
      });
      if (applyStreamEvent(this.validatorSession, deltaEv).accepted) {
        this.emittedTextDeltas++;
        this.emit(deltaEv);
      }
    }
    for (
      let nl = this.lineBuffer.indexOf("\n");
      nl !== -1;
      nl = this.lineBuffer.indexOf("\n")
    ) {
      const completeLine = this.lineBuffer.slice(0, nl);
      this.lineBuffer = this.lineBuffer.slice(nl + 1);
      if (this.emittedTextDeltas === 0) {
        this.processLine(completeLine);
      }
    }
  }

  finish(
    opts: {
      structuredResult?: unknown;
      fallbackText?: string;
      signal?: AbortSignal;
    } = {},
  ): void {
    if (opts.signal?.aborted) return;
    if (this.lineBuffer.trim() && this.emittedTextDeltas === 0) {
      this.processLine(this.lineBuffer);
      this.lineBuffer = "";
    }
    if (this.emittedOps > 0) {
      const commitEv: StreamEvent = streamEventSchema.parse({
        type: "commit",
        ...this.envBase(),
        ...(this.measuredUsage ? { usage: this.measuredUsage } : {}),
        ...(this.validatorSession.draft.initialRows?.length
          ? { initialRows: this.validatorSession.draft.initialRows }
          : {}),
        ...(this.validatorSession.draft.paQuestions?.length
          ? { paQuestions: this.validatorSession.draft.paQuestions }
          : {}),
        ...(this.validatorSession.draft.paNote
          ? { paNote: this.validatorSession.draft.paNote }
          : {}),
      });
      if (!applyStreamEvent(this.validatorSession, commitEv).accepted) {
        throw new BridgeError("invalid");
      }
      this.emit(commitEv);
      return;
    }

    let envelope: ModelIntentEnvelope | undefined;
    const tryCandidate = (val: unknown) => {
      if (envelope || val === undefined || val === null) return;
      if (typeof val === "string") {
        const cleaned = stripCodeFences(val);
        if (!cleaned) return;
        const parsed = JSON.parse(cleaned);
        envelope = parseModelIntentEnvelope(parsed, this.ctx.lang);
        return;
      }
      if (typeof val === "object") {
        envelope = parseModelIntentEnvelope(val, this.ctx.lang);
      }
    };

    try {
      tryCandidate(opts.structuredResult);
    } catch {
      throw new BridgeError("invalid");
    }

    if (envelope) {
      for (const ev of intentToStreamEvents(
        envelope.intent,
        this.ctx,
        this.providerId,
        this.measuredUsage,
        {
          ...(envelope.initialRows?.length ? { initialRows: envelope.initialRows } : {}),
          ...(envelope.paQuestions?.length ? { paQuestions: envelope.paQuestions } : {}),
          ...(envelope.paNote ? { paNote: envelope.paNote } : {}),
        },
      )) {
        if (opts.signal?.aborted) return;
        this.emit(ev);
      }
      return;
    }

    const textCandidate = (opts.fallbackText ?? this.fullText).trim();
    if (!textCandidate) throw new BridgeError("invalid");

    // Preserve JSON intent / NDJSON op compatibility (and strict security rejection of malformed JSON specs)
    const stripped = stripCodeFences(textCandidate);
    if (looksLikeStructuredJsonOrOp(stripped)) {
      const legacyEnv = coerceModelTextToIntent(textCandidate, {
        lang: this.ctx.lang,
        fallbackTitle: this.data.surfaceContext?.title,
        fallbackQuery: this.data.text,
      });
      for (const ev of intentToStreamEvents(
        legacyEnv.intent,
        this.ctx,
        this.providerId,
        this.measuredUsage,
        {
          ...(legacyEnv.initialRows?.length ? { initialRows: legacyEnv.initialRows } : {}),
          ...(legacyEnv.paQuestions?.length ? { paQuestions: legacyEnv.paQuestions } : {}),
          ...(legacyEnv.paNote ? { paNote: legacyEnv.paNote } : {}),
        },
      )) {
        if (opts.signal?.aborted) return;
        this.emit(ev);
      }
      return;
    }

    // Phase 22A + R87: Explicit Dual-Mode OpenUI Lang 1.0 or Direct Narrative Markdown commit
    const rawDetectedMode = detectOpenUIEvolutionMode(textCandidate);
    const resolvedCanvasMode: OpenUICanvasEvolutionMode =
      this.emittedCanvasMode ??
      (rawDetectedMode === "redraw" ? "redraw" : "patch");
    const classified = classifyStreamedOutput(textCandidate, {
      streaming: false,
      lang: this.ctx.lang,
      fallbackTitle:
        this.data.surfaceContext?.title || smartTruncate(this.data.text, 48),
    });

    const evolutionMode = this.hasExistingCanvas
      ? resolvedCanvasMode === "redraw"
        ? ("morph" as const)
        : ("refine" as const)
      : undefined;
    const proactiveSnapshotTitle =
      this.hasExistingCanvas &&
      resolvedCanvasMode === "redraw" &&
      this.data.enableSnapshots === true
        ? smartTruncate(
            this.data.surfaceContext?.title ||
              extractOpenUIMeta(this.data.openuiContext?.program ?? "").title ||
              (this.ctx.lang === "zh" ? "重绘前版本" : "Before redraw"),
            28,
          )
        : undefined;

    this.ensureStarted();
    if (classified.kind === "openui") {
      const merged =
        resolvedCanvasMode === "redraw"
          ? {
              program: stripOpenUIModeDirective(classified.program).trim(),
              merged: false,
            }
          : applyOpenUIPatch(
              this.data.openuiContext?.program,
              classified.program,
              "patch",
            );
      const commitEv = streamEventSchema.parse({
        type: "commit",
        ...this.envBase(),
        openuiProgram: merged.program,
        canvasMode: resolvedCanvasMode,
        ...(evolutionMode ? { evolutionMode } : {}),
        ...(proactiveSnapshotTitle ? { proactiveSnapshotTitle } : {}),
        ...(classified.title ? { title: classified.title } : {}),
        ...(this.measuredUsage ? { usage: this.measuredUsage } : {}),
        ...(classified.paQuestions?.length
          ? { paQuestions: classified.paQuestions }
          : {}),
        ...(classified.paNote ? { paNote: classified.paNote } : {}),
      });
      if (!applyStreamEvent(this.validatorSession, commitEv).accepted) {
        throw new BridgeError("invalid");
      }
      this.emit(commitEv);
      return;
    }

    const commitEv = streamEventSchema.parse({
      type: "commit",
      ...this.envBase(),
      markdown: stripOpenUIModeDirective(classified.markdown).trim(),
      canvasMode: resolvedCanvasMode,
      ...(evolutionMode ? { evolutionMode } : {}),
      ...(proactiveSnapshotTitle ? { proactiveSnapshotTitle } : {}),
      ...(classified.title ? { title: classified.title } : {}),
      ...(this.measuredUsage ? { usage: this.measuredUsage } : {}),
      ...(classified.paQuestions?.length
        ? { paQuestions: classified.paQuestions }
        : {}),
      ...(classified.paNote ? { paNote: classified.paNote } : {}),
    });
    if (!applyStreamEvent(this.validatorSession, commitEv).accepted) {
      throw new BridgeError("invalid");
    }
    this.emit(commitEv);
  }
}
