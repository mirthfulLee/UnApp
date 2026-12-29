import { z } from "zod/v4";
import { CONTROL_MARKUP_RE, safeIdSchema, stripControlMarkup } from "./ui/guards.ts";
import type { Row } from "./studio.ts";

export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // 15 MiB Office/PDF ingestion cap
export const MAX_TEXT_READ_BYTES = 64 * 1024; // 64 KB local read cap
export const MAX_WIRE_EXCERPT_CHARS = 1200; // safe per-attachment wire excerpt cap
export const MAX_DOCUMENT_DIGEST_WIRE_CHARS = 8000; // bounded server-ingested document digest

export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
]);

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const ALLOWED_TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".csv",
  ".tsv",
  ".json",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".css",
  ".yml",
  ".yaml",
  ".toml",
  ".sql",
  ".log",
]);

const MAX_WIRE_EXCERPT_CAP = MAX_WIRE_EXCERPT_CHARS;

export type AttachmentKind = "image" | "text" | "document";

export type WireDocumentTableSummary = {
  name: string;
  headers: string[];
  totalRows: number;
  numericStats?: Array<{
    column: string;
    count: number;
    min: number;
    max: number;
    sum: number;
    avg: number;
  }>;
};

export type DraftAttachment = {
  id: string;
  name: string;
  ext: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  truncated: boolean;
  objectUrl?: string;
  width?: number;
  height?: number;
  /** Strictly memory-only full read text (up to 64 KB). Never persisted. */
  textContent?: string;
  /** Strictly bounded wire excerpt (up to 1200 chars). Never persisted. */
  excerpt?: string;
  /** Optional server-ingested document metadata (R81). Never persisted with raw binary. */
  docKind?: string;
  pageOrSheetCount?: number;
  summaryLabel?: string;
  promptDigest?: string;
  tablesSummary?: WireDocumentTableSummary[];
  /** Strictly UI-only ephemeral parsing/warning state. Never sent on wire. */
  parsing?: boolean;
  isLikelyScanned?: boolean;
  warnings?: string[];
};

export type EphemeralAttachmentMeta = {
  name: string;
  ext: string;
  mime: string;
  size: number;
  truncated: boolean;
};

export const wireDocumentTableSummarySchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  headers: z.array(z.string().max(80)).max(40),
  totalRows: z.number().int().min(0).max(1_000_000),
  numericStats: z
    .array(
      z.strictObject({
        column: z.string().max(80),
        count: z.number().int().min(0),
        min: z.number(),
        max: z.number(),
        sum: z.number(),
        avg: z.number(),
      }),
    )
    .max(24)
    .optional(),
});

export const attachmentWireSchema = z.strictObject({
  id: safeIdSchema(64, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !CONTROL_MARKUP_RE.test(v), "Invalid attachment name"),
  kind: z.enum(["image", "text", "document"]),
  mime: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i),
  size: z.number().int().min(0).max(50 * 1024 * 1024),
  truncated: z.boolean(),
  width: z.number().int().min(1).max(20000).optional(),
  height: z.number().int().min(1).max(20000).optional(),
  excerpt: z
    .string()
    .max(MAX_WIRE_EXCERPT_CAP)
    .refine(
      (v) => !/[\p{Cc}\p{Cf}]/u.test(v.replace(/[\r\n\t]/g, "")),
      "Invalid control characters in attachment excerpt",
    )
    .optional(),
  docKind: z
    .enum(["pdf", "docx", "xlsx", "pptx", "csv", "tsv", "markdown", "text", "json", "code"])
    .optional(),
  pageOrSheetCount: z.number().int().min(0).max(10_000).optional(),
  summaryLabel: z.string().trim().max(120).optional(),
  promptDigest: z
    .string()
    .max(MAX_DOCUMENT_DIGEST_WIRE_CHARS)
    .refine(
      (v) => !/[\p{Cc}\p{Cf}]/u.test(v.replace(/[\r\n\t]/g, "")),
      "Invalid control characters in document promptDigest",
    )
    .optional(),
  tablesSummary: z.array(wireDocumentTableSummarySchema).max(12).optional(),
});
export type WireAttachment = z.infer<typeof attachmentWireSchema>;

function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  return stripControlMarkup(base, 120) || "attachment";
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function revokeAttachmentUrl(att: DraftAttachment): void {
  if (att.objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(att.objectUrl);
    } catch {
      /* ignore */
    }
  }
}

export function revokeAttachmentUrls(list: readonly DraftAttachment[]): void {
  for (const att of list) revokeAttachmentUrl(att);
}

export function toWireAttachment(att: DraftAttachment): WireAttachment {
  return attachmentWireSchema.parse({
    id: att.id,
    name: cleanName(att.name),
    kind: att.kind,
    mime: att.mime,
    size: att.size,
    truncated: att.truncated || (att.textContent?.length ?? 0) > MAX_WIRE_EXCERPT_CAP,
    ...(att.width ? { width: att.width } : {}),
    ...(att.height ? { height: att.height } : {}),
    ...(att.kind === "text" && att.excerpt
      ? { excerpt: att.excerpt.slice(0, MAX_WIRE_EXCERPT_CAP) }
      : {}),
    ...(att.kind === "document" && att.docKind ? { docKind: att.docKind } : {}),
    ...(att.kind === "document" && att.pageOrSheetCount !== undefined
      ? { pageOrSheetCount: att.pageOrSheetCount }
      : {}),
    ...(att.kind === "document" && att.summaryLabel
      ? { summaryLabel: att.summaryLabel.slice(0, 120) }
      : {}),
    ...(att.kind === "document" && att.promptDigest
      ? { promptDigest: att.promptDigest.slice(0, MAX_DOCUMENT_DIGEST_WIRE_CHARS) }
      : {}),
    ...(att.kind === "document" && att.tablesSummary?.length
      ? { tablesSummary: att.tablesSummary.slice(0, 12) }
      : {}),
  });
}

/** Lightweight desensitized summary for transcripts/fallback text. Zero file content or base64. */
export function formatAttachmentSummary(list: readonly DraftAttachment[]): string {
  return list
    .map((a) => `${a.name} (${a.mime}, ${fmtBytes(a.size)})`)
    .join(", ");
}

// --- Memory-only Ephemeral Dataset Store (NEVER persisted to localStorage/sessionStorage/SQLite) ---

type EphemeralEntry = {
  rows: Row[];
  meta: EphemeralAttachmentMeta;
  revision: number;
};

const ephemeralStore = new Map<string, EphemeralEntry>();
const ephemeralListeners = new Set<() => void>();

function notifyEphemeral() {
  for (const fn of ephemeralListeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

export function subscribeEphemeralStore(listener: () => void): () => void {
  ephemeralListeners.add(listener);
  return () => ephemeralListeners.delete(listener);
}

export function setEphemeralMiniRows(
  taskId: string,
  rows: Row[],
  meta: EphemeralAttachmentMeta,
): void {
  const prev = ephemeralStore.get(taskId);
  ephemeralStore.set(taskId, {
    rows: rows.map((r) => ({ id: r.id, values: { ...r.values } })),
    meta: { ...meta },
    revision: (prev?.revision ?? 0) + 1,
  });
  notifyEphemeral();
}

export function getEphemeralMiniRows(taskId: string): Row[] | undefined {
  return ephemeralStore.get(taskId)?.rows;
}

export function getEphemeralMiniMeta(taskId: string): EphemeralAttachmentMeta | undefined {
  return ephemeralStore.get(taskId)?.meta;
}

export function getEphemeralRevision(taskId: string): number {
  return ephemeralStore.get(taskId)?.revision ?? 0;
}

export function updateEphemeralMiniRows(
  taskId: string,
  updater: (rows: Row[]) => Row[],
): boolean {
  const prev = ephemeralStore.get(taskId);
  if (!prev) return false;
  const nextRows = updater(prev.rows.map((r) => ({ id: r.id, values: { ...r.values } })));
  ephemeralStore.set(taskId, {
    ...prev,
    rows: nextRows,
    revision: prev.revision + 1,
  });
  notifyEphemeral();
  return true;
}

export function clearEphemeralMiniRows(taskId?: string): void {
  if (taskId) ephemeralStore.delete(taskId);
  else ephemeralStore.clear();
  notifyEphemeral();
}

export function routeAttachmentArchetype(
  attachments: readonly DraftAttachment[],
  text: string,
): { archetype: "doc" | "chart"; attachment: DraftAttachment } | undefined {
  if (!attachments.length) return undefined;
  const trimmed = text.trim().toLowerCase();
  // Explicit external or unrelated command should not be hijacked
  if (/\b(send email|book|buy|directions|github repo)\b|发送邮件|买|导航|路线/.test(trimmed)) {
    return undefined;
  }
  const csvAtt = attachments.find(
    (a) =>
      a.kind === "text" &&
      Boolean(a.textContent) &&
      (a.ext === ".csv" || a.ext === ".tsv" || (a.ext === ".json" && /chart|metric|kpi|trend|图表|指标|趋势|^$/.test(trimmed))),
  );
  if (csvAtt) return { archetype: "chart", attachment: csvAtt };

  const docAtt = attachments.find(
    (a) =>
      a.kind === "text" &&
      Boolean(a.textContent) &&
      (a.ext === ".md" || a.ext === ".markdown" || a.ext === ".txt"),
  );
  if (docAtt) return { archetype: "doc", attachment: docAtt };

  return undefined;
}
