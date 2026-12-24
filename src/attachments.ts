import { z } from "zod/v4";
import { local } from "./i18n.ts";
import { CONTROL_MARKUP_RE, safeIdSchema, stripControlMarkup } from "./ui/guards.ts";
import type { Row, Spec } from "./studio.ts";

export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_TEXT_READ_BYTES = 64 * 1024; // 64 KB local read cap
export const MAX_WIRE_EXCERPT_CHARS = 1200; // safe per-attachment wire excerpt cap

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

const BLOCKED_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".xhtml",
  ".svg",
  ".xml",
  ".exe",
  ".dmg",
  ".sh",
  ".bat",
  ".cmd",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
]);

const BLOCKED_MIMES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/x-msdownload",
]);

export type AttachmentKind = "image" | "text";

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
};

export type EphemeralAttachmentMeta = {
  name: string;
  ext: string;
  mime: string;
  size: number;
  truncated: boolean;
};

export const attachmentWireSchema = z.strictObject({
  id: safeIdSchema(64, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !CONTROL_MARKUP_RE.test(v), "Invalid attachment name"),
  kind: z.enum(["image", "text"]),
  mime: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i),
  size: z.number().int().min(0).max(50 * 1024 * 1024),
  truncated: z.boolean(),
  width: z.number().int().min(1).max(20000).optional(),
  height: z.number().int().min(1).max(20000).optional(),
  excerpt: z
    .string()
    .max(MAX_WIRE_EXCERPT_CHARS)
    .refine(
      (v) => !/[\p{Cc}\p{Cf}]/u.test(v.replace(/[\r\n\t]/g, "")),
      "Invalid control characters in attachment excerpt",
    )
    .optional(),
});
export type WireAttachment = z.infer<typeof attachmentWireSchema>;

export function fileExtension(name: string): string {
  const clean = name.trim().toLowerCase();
  const idx = clean.lastIndexOf(".");
  return idx > 0 ? clean.slice(idx) : "";
}

export function sanitizeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = stripControlMarkup(base, 120);
  return cleaned || "attachment";
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function classifyAttachmentFile(file: {
  name: string;
  type?: string;
  size: number;
}): { ok: true; kind: AttachmentKind; mime: string; ext: string } | { ok: false; error: string } {
  const safeName = sanitizeAttachmentName(file.name);
  const ext = fileExtension(safeName);
  const rawMime = (file.type ?? "").trim().toLowerCase().split(";")[0];

  if (BLOCKED_EXTENSIONS.has(ext) || BLOCKED_MIMES.has(rawMime)) {
    return {
      ok: false,
      error: local(
        `Blocked file type "${safeName}". Executable, HTML, and SVG files are not allowed.`,
        `已拒绝「${safeName}」：不支持 HTML、SVG 或可执行文件。`,
      ),
    };
  }

  if (ALLOWED_IMAGE_MIMES.has(rawMime)) {
    if (file.size > MAX_IMAGE_BYTES) {
      return {
        ok: false,
        error: local(
          `Image "${safeName}" exceeds the 2 MB limit (${formatAttachmentBytes(file.size)}).`,
          `图片「${safeName}」超过 2 MB 上限（当前 ${formatAttachmentBytes(file.size)}）。`,
        ),
      };
    }
    return { ok: true, kind: "image", mime: rawMime, ext: ext || `.${rawMime.split("/")[1]}` };
  }

  const imageExtMap: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
  };
  if (!rawMime && Object.hasOwn(imageExtMap, ext)) {
    if (file.size > MAX_IMAGE_BYTES) {
      return {
        ok: false,
        error: local(
          `Image "${safeName}" exceeds the 2 MB limit (${formatAttachmentBytes(file.size)}).`,
          `图片「${safeName}」超过 2 MB 上限（当前 ${formatAttachmentBytes(file.size)}）。`,
        ),
      };
    }
    return { ok: true, kind: "image", mime: imageExtMap[ext], ext };
  }

  if (ALLOWED_TEXT_EXTENSIONS.has(ext)) {
    const mime =
      rawMime && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(rawMime)
        ? rawMime
        : ext === ".md" || ext === ".markdown"
          ? "text/markdown"
          : ext === ".csv"
            ? "text/csv"
            : ext === ".tsv"
              ? "text/tab-separated-values"
              : ext === ".json"
                ? "application/json"
                : "text/plain";
    return { ok: true, kind: "text", mime, ext };
  }

  return {
    ok: false,
    error: local(
      `Unsupported file "${safeName}". Supported: PNG/JPEG/WebP/GIF images (≤2 MB) and plain text/data files (.md, .txt, .csv, .tsv, .json, .ts, .py, .rs, etc.).`,
      `不支持的文件「${safeName}」。仅支持 PNG/JPEG/WebP/GIF 图片（≤2 MB）以及纯文本/数据文件（.md、.txt、.csv、.tsv、.json、.ts、.py、.rs 等）。`,
    ),
  };
}

function sanitizeTextContent(raw: string): string {
  return raw.replace(/\0/g, "").replace(/[\p{Cc}\p{Cf}]/gu, (ch) =>
    ch === "\n" || ch === "\r" || ch === "\t" ? ch : "",
  );
}

function probeImageSize(url: string): Promise<{ width?: number; height?: number }> {
  if (typeof Image === "undefined") return Promise.resolve({});
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth > 0 ? img.naturalWidth : undefined,
        height: img.naturalHeight > 0 ? img.naturalHeight : undefined,
      });
    };
    img.onerror = () => resolve({});
    img.src = url;
  });
}

export async function readDraftAttachment(
  file: File | Blob & { name?: string },
  existingCount: number,
): Promise<{ ok: true; attachment: DraftAttachment } | { ok: false; error: string }> {
  if (existingCount >= MAX_ATTACHMENTS) {
    return {
      ok: false,
      error: local(
        `Maximum ${MAX_ATTACHMENTS} attachments per request.`,
        `单次最多添加 ${MAX_ATTACHMENTS} 个附件。`,
      ),
    };
  }
  const rawName =
    "name" in file && typeof file.name === "string" && file.name.trim()
      ? file.name
      : file.type.startsWith("image/")
        ? `pasted-image.${(file.type.split("/")[1] || "png").replace("jpeg", "jpg")}`
        : "attachment.txt";
  const name = sanitizeAttachmentName(rawName);
  const check = classifyAttachmentFile({ name, type: file.type, size: file.size });
  if (!check.ok) return check;

  const id = `att-${crypto.randomUUID().slice(0, 12)}`;
  if (check.kind === "image") {
    const objectUrl =
      typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(file)
        : undefined;
    const dims = objectUrl ? await probeImageSize(objectUrl) : {};
    return {
      ok: true,
      attachment: {
        id,
        name,
        ext: check.ext,
        kind: "image",
        mime: check.mime,
        size: file.size,
        truncated: false,
        objectUrl,
        ...dims,
      },
    };
  }

  const truncated = file.size > MAX_TEXT_READ_BYTES;
  const slice = truncated ? file.slice(0, MAX_TEXT_READ_BYTES) : file;
  const rawText = await slice.text();
  const textContent = sanitizeTextContent(rawText);
  const excerpt = textContent.slice(0, MAX_WIRE_EXCERPT_CHARS);
  return {
    ok: true,
    attachment: {
      id,
      name,
      ext: check.ext,
      kind: "text",
      mime: check.mime,
      size: file.size,
      truncated,
      textContent,
      excerpt,
    },
  };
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
    name: sanitizeAttachmentName(att.name),
    kind: att.kind,
    mime: att.mime,
    size: att.size,
    truncated: att.truncated || (att.textContent?.length ?? 0) > MAX_WIRE_EXCERPT_CHARS,
    ...(att.width ? { width: att.width } : {}),
    ...(att.height ? { height: att.height } : {}),
    ...(att.kind === "text" && att.excerpt
      ? { excerpt: att.excerpt.slice(0, MAX_WIRE_EXCERPT_CHARS) }
      : {}),
  });
}

/** Lightweight desensitized summary for transcripts/fallback text. Zero file content or base64. */
export function formatAttachmentSummary(list: readonly DraftAttachment[]): string {
  return list
    .map((a) => `${a.name} (${a.mime}, ${formatAttachmentBytes(a.size)})`)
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

// --- Pure Declarative Safe Markdown Block Parser (ZERO HTML/XSS execution) ---

export type SafeMarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "quote"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "paragraph"; text: string };

export function parseSafeMarkdownBlocks(raw: string): SafeMarkdownBlock[] {
  const text = sanitizeTextContent(raw).replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const blocks: SafeMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]{0,20})/);
    if (fenceMatch) {
      const codeLang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", lang: codeLang, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length as 1 | 2 | 3,
        text: headingMatch[2].trim(),
      });
      i++;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", text: quoteLines.join("\n") });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(?:```|#{1,3}\s+|>|[-*+]\s+|\d+\.\s+)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length) {
      blocks.push({ type: "paragraph", text: paraLines.join(" ") });
    }
  }
  return blocks;
}

// --- Local Attachment -> Archetype Row Parsers ---

const opt = (spec: Spec, fieldId: string, idx = 0) => {
  const f = spec.fields.find((x) => x.id === fieldId);
  return f?.options[idx] ?? f?.options[0] ?? "";
};

export function parseMarkdownToDocRows(
  fileName: string,
  rawText: string,
  spec: Spec,
): Row[] {
  const clean = sanitizeTextContent(rawText).replace(/\r\n?/g, "\n");
  const lines = clean.split("\n");
  type Section = { heading: string; levelIdx: number; lines: string[] };
  const sections: Section[] = [];
  let current: Section | null = null;
  let inFence = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      if (!current) {
        current = { heading: fileName.replace(/\.[^.]+$/, ""), levelIdx: 0, lines: [] };
        sections.push(current);
      }
      current.lines.push(line);
      continue;
    }
    const hm = !inFence ? line.trim().match(/^(#{1,3})\s+(.+)$/) : null;
    if (hm) {
      current = {
        heading: hm[2].trim().slice(0, 120),
        levelIdx: Math.min(2, hm[1].length - 1),
        lines: [],
      };
      sections.push(current);
      continue;
    }
    if (!current) {
      if (!line.trim()) continue;
      current = {
        heading: fileName.replace(/\.[^.]+$/, "") || "Document",
        levelIdx: 0,
        lines: [],
      };
      sections.push(current);
    }
    current.lines.push(line);
  }

  if (!sections.length) {
    sections.push({
      heading: fileName.replace(/\.[^.]+$/, "") || "Document",
      levelIdx: 0,
      lines: [clean.trim() || "(empty)"],
    });
  }

  return sections.slice(0, 60).map((sec, idx) => {
    const content = sec.lines.join("\n").trim().slice(0, 3800) || sec.heading;
    const tagIdx = content.includes("```")
      ? 2
      : content.includes("\n>") || content.startsWith(">")
        ? 3
        : idx === 0
          ? 0
          : 1;
    return {
      id: `doc-sec-${idx + 1}`,
      values: {
        heading: sec.heading.slice(0, 140),
        level: opt(spec, "level", sec.levelIdx),
        status: opt(spec, "status", idx === 0 ? 2 : 0),
        tag: opt(spec, "tag", tagIdx),
        content,
        annotation: "",
      },
    };
  });
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseCsvToChartRows(
  fileName: string,
  rawText: string,
  spec: Spec,
): Row[] {
  const clean = sanitizeTextContent(rawText).replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];

  const catOptions = spec.fields.find((f) => f.id === "category")?.options ?? ["General"];
  const statusOptions = spec.fields.find((f) => f.id === "status")?.options ?? ["On Track"];

  const mapCategory = (rawCat: string, fallbackIdx: number): string => {
    const trimmed = rawCat.trim();
    const direct = catOptions.find((o) => o.toLowerCase() === trimmed.toLowerCase());
    if (direct) return direct;
    let hash = 0;
    for (let i = 0; i < trimmed.length; i++) hash = (hash * 31 + trimmed.charCodeAt(i)) | 0;
    return catOptions[Math.abs(hash || fallbackIdx) % catOptions.length];
  };

  // Handle JSON array of objects if a .json metrics file is dropped
  if (fileName.toLowerCase().endsWith(".json")) {
    try {
      const parsed = JSON.parse(clean);
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).items)
          ? ((parsed as Record<string, unknown>).items as unknown[])
          : null;
      if (arr && arr.length) {
        const rows: Row[] = [];
        for (let idx = 0; idx < Math.min(arr.length, 80); idx++) {
          const item = arr[idx];
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item as Record<string, unknown>;
          const numEntries = Object.entries(rec).filter(
            ([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0,
          );
          if (!numEntries.length) continue;
          const value = Number(numEntries[0][1]);
          const target = numEntries[1] ? Number(numEntries[1][1]) : undefined;
          const label = String(
            rec.label ?? rec.name ?? rec.metric ?? rec.title ?? `Row ${idx + 1}`,
          ).slice(0, 100);
          const period = String(
            rec.period ?? rec.date ?? rec.month ?? rec.week ?? `P${idx + 1}`,
          ).slice(0, 40);
          const rawCat = String(rec.category ?? rec.group ?? rec.type ?? "");
          const ratio = target && target > 0 ? value / target : 1;
          const status =
            ratio < 0.8
              ? (statusOptions[2] ?? statusOptions[0])
              : ratio < 0.95
                ? (statusOptions[1] ?? statusOptions[0])
                : statusOptions[0];
          rows.push({
            id: `chart-pt-${idx + 1}`,
            values: {
              label,
              category: mapCategory(rawCat, idx),
              period,
              value: String(Number(value.toFixed(2))),
              ...(target !== undefined ? { target: String(Number(target.toFixed(2))) } : {}),
              status,
              notes: rawCat ? `${rawCat} · ${fileName}` : fileName,
            },
          });
        }
        if (rows.length) return rows;
      }
    } catch {
      return [];
    }
  }

  const lines = clean
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const delimiter = fileName.toLowerCase().endsWith(".tsv") || lines[0].includes("\t") ? "\t" : ",";
  const headers = splitDelimitedLine(lines[0], delimiter);
  const dataLines = lines.slice(1, 81).map((l) => splitDelimitedLine(l, delimiter));

  const isNumericCol = (colIdx: number) => {
    let valid = 0;
    for (const row of dataLines) {
      const cell = (row[colIdx] ?? "").replace(/[,$%]/g, "").trim();
      if (cell && Number.isFinite(Number(cell)) && Number(cell) >= 0) valid++;
    }
    return valid > 0 && valid >= Math.ceil(dataLines.length * 0.5);
  };

  const lowerHeaders = headers.map((h) => h.toLowerCase());
  const numCols = headers.map((_, idx) => idx).filter(isNumericCol);
  if (!numCols.length) return [];

  const valueCol =
    numCols.find((i) => /value|amount|revenue|sales|count|score|metric|数值|金额|销量|指标/.test(lowerHeaders[i])) ??
    numCols[0];
  const targetCol = numCols.find(
    (i) => i !== valueCol && /target|goal|budget|plan|目标|预算/.test(lowerHeaders[i]),
  );
  const textCols = headers.map((_, idx) => idx).filter((i) => !numCols.includes(i));
  const labelCol =
    textCols.find((i) => /label|name|metric|item|title|名称|指标|项目/.test(lowerHeaders[i])) ??
    textCols[0] ??
    0;
  const periodCol =
    textCols.find(
      (i) => i !== labelCol && /period|date|month|week|day|quarter|time|周期|日期|月份/.test(lowerHeaders[i]),
    ) ??
    textCols.find((i) => /period|date|month|week|day|quarter|time|周期|日期|月份/.test(lowerHeaders[i]));
  const catCol = textCols.find(
    (i) => i !== labelCol && i !== periodCol && /category|group|dept|type|region|维度|分类|部门/.test(lowerHeaders[i]),
  );

  const rows: Row[] = [];
  for (let idx = 0; idx < dataLines.length; idx++) {
    const cells = dataLines[idx];
    const rawNum = (cells[valueCol] ?? "").replace(/[,$%]/g, "").trim();
    const num = Number(rawNum);
    if (!Number.isFinite(num) || num < 0) continue;
    const rawTarget =
      targetCol !== undefined ? (cells[targetCol] ?? "").replace(/[,$%]/g, "").trim() : "";
    const targetNum = rawTarget && Number.isFinite(Number(rawTarget)) && Number(rawTarget) >= 0
      ? Number(rawTarget)
      : undefined;
    const label = stripControlMarkup(cells[labelCol] || `Point ${idx + 1}`, 100) || `Point ${idx + 1}`;
    const period = stripControlMarkup(
      periodCol !== undefined ? cells[periodCol] || `P${idx + 1}` : `P${idx + 1}`,
      40,
    ) || `P${idx + 1}`;
    const rawCat = catCol !== undefined ? stripControlMarkup(cells[catCol] || "", 40) : "";
    const ratio = targetNum && targetNum > 0 ? num / targetNum : 1;
    const status =
      ratio < 0.8
        ? (statusOptions[2] ?? statusOptions[0])
        : ratio < 0.95
          ? (statusOptions[1] ?? statusOptions[0])
          : statusOptions[0];
    rows.push({
      id: `chart-pt-${idx + 1}`,
      values: {
        label,
        category: mapCategory(rawCat || label, idx),
        period,
        value: String(Number(num.toFixed(2))),
        ...(targetNum !== undefined ? { target: String(Number(targetNum.toFixed(2))) } : {}),
        status,
        notes: [rawCat, headers[valueCol], fileName].filter(Boolean).join(" · ").slice(0, 140),
      },
    });
  }
  return rows;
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
