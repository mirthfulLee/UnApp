import { local } from "./i18n.ts";
import { stripControlMarkup } from "./ui/guards.ts";
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_TEXT_EXTENSIONS,
  MAX_ATTACHMENTS,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_READ_BYTES,
  MAX_WIRE_EXCERPT_CHARS,
  type AttachmentKind,
  type DraftAttachment,
} from "./attachments.ts";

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

  const docExtMimeMap: Record<string, string> = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  const docMimeToExt: Record<string, string> = {
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  };
  if (ALLOWED_DOCUMENT_EXTENSIONS.has(ext) || Object.hasOwn(docMimeToExt, rawMime)) {
    const resolvedExt = ALLOWED_DOCUMENT_EXTENSIONS.has(ext)
      ? ext
      : docMimeToExt[rawMime];
    if (file.size > MAX_DOCUMENT_BYTES) {
      return {
        ok: false,
        error: local(
          `Document "${safeName}" exceeds the 15 MB limit (${formatAttachmentBytes(file.size)}).`,
          `文档「${safeName}」超过 15 MB 上限（当前 ${formatAttachmentBytes(file.size)}）。`,
        ),
      };
    }
    const mime = docExtMimeMap[resolvedExt] || rawMime || "application/octet-stream";
    return { ok: true, kind: "document", mime, ext: resolvedExt };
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
      `Unsupported file "${safeName}". Supported: PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), CSV/TSV, Markdown/text/code, and PNG/JPEG/WebP/GIF images.`,
      `不支持的文件「${safeName}」。支持 PDF、Word（.docx）、Excel（.xlsx）、PowerPoint（.pptx）、CSV/TSV、纯文本/代码以及 PNG/JPEG/WebP/GIF 图片。`,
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
  file: File | (Blob & { name?: string }),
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

  if (check.kind === "document") {
    const docKind = check.ext.replace(/^\./, "") as "pdf" | "docx" | "xlsx" | "pptx";
    return {
      ok: true,
      attachment: {
        id,
        name,
        ext: check.ext,
        kind: "document",
        mime: check.mime,
        size: file.size,
        truncated: false,
        docKind,
        parsing: true,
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
