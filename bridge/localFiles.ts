import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import { wordSet } from "../src/ui/guards.ts";
import {
  DocumentIngestError,
  ingestDocumentBuffer,
  isRichDocumentFile,
  MAX_DOCUMENT_INGEST_BYTES,
} from "./documentIngest.ts";

export const MAX_TEXT_FILE_BYTES = 256 * 1024;
export const MAX_EXCERPT_CHARS = 16_000;
const MAX_WALK_DEPTH = 6;
const MAX_WALK_FILES = 400;

const SKIP_WALK_DIRS = wordSet("node_modules dist .next .turbo coverage");
const SENSITIVE_NAMES = wordSet(
  ".git authorized_keys known_hosts .npmrc .pypirc .netrc .git-credentials .aws .ssh secrets.json credentials.json services.json",
);
const BINARY_EXTENSIONS = wordSet(
  ".png .jpg .jpeg .gif .webp .bmp .ico .zip .tar .gz .bz2 .xz .7z .rar .exe .dll .so .dylib .bin .wasm .sqlite .sqlite3 .db .mp3 .mp4 .mov .avi .wav .flac .woff .woff2 .ttf .otf .eot .class .pyc .o .a",
);

export class LocalFilesError extends Error {
  readonly code:
    | "invalid_root"
    | "invalid_path"
    | "traversal"
    | "symlink_escape"
    | "sensitive"
    | "not_found"
    | "not_file"
    | "not_dir"
    | "binary"
    | "too_large"
    | "unsupported_ext"
    | "already_exists"
    | "conflict";
  constructor(code: LocalFilesError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type LocalFilesContext = {
  rootReal: string;
  rootLabel: string;
  mode: "custom" | "sample";
};

export const isSensitiveSegment = (name: string): boolean =>
  SENSITIVE_NAMES.has(name.toLowerCase()) ||
  /^\.env($|\.)/i.test(name) ||
  /\.(key|pem|p12|pfx|crt|cer|der|jks|keystore)$/i.test(name) ||
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i.test(name);

export const isBinaryExtension = (filePath: string) =>
  BINARY_EXTENSIONS.has(extname(filePath).toLowerCase());

export function isProbablyBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096);
  if (!len) return false;
  let ctrl = 0;
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
    if (buf[i] < 9 || (buf[i] > 13 && buf[i] < 32)) ctrl += 1;
  }
  return ctrl / len > 0.1;
}

const toPosixRel = (root: string, target: string) =>
  relative(root, target).split(sep).join("/");
const inRoot = (root: string, candidate: string) =>
  candidate === root || candidate.startsWith(root + sep);
const hasSensitive = (rel: string) =>
  rel.split("/").some((p) => p && isSensitiveSegment(p));

export function resolveWorkspaceRoot(
  sampleDir: string,
  envRoot = process.env.UNAPP_LOCAL_FILES_ROOT,
): LocalFilesContext {
  const raw = envRoot?.trim();
  const useCustom = Boolean(raw);
  let rootReal: string;
  try {
    rootReal = realpathSync(useCustom ? raw! : sampleDir);
    if (!statSync(rootReal).isDirectory())
      throw new LocalFilesError(
        "invalid_root",
        "Configured workspace root is not a directory.",
      );
  } catch (err) {
    if (err instanceof LocalFilesError) throw err;
    throw new LocalFilesError(
      "invalid_root",
      "Configured workspace root is not accessible.",
    );
  }
  return {
    rootReal,
    rootLabel: (useCustom ? basename(rootReal) || "workspace" : "sample-workspace").slice(
      0,
      64,
    ),
    mode: useCustom ? "custom" : "sample",
  };
}

function verifyLink(
  ctx: LocalFilesContext,
  fullPath: string,
  throwOnErr: boolean,
): string | null {
  let resolved: string;
  try {
    resolved = realpathSync(fullPath);
  } catch {
    if (throwOnErr)
      throw new LocalFilesError("symlink_escape", "Blocked: broken or escaped symlink.");
    return null;
  }
  if (!inRoot(ctx.rootReal, resolved)) {
    if (throwOnErr)
      throw new LocalFilesError(
        "symlink_escape",
        "Blocked: symlink escapes workspace root.",
      );
    return null;
  }
  if (hasSensitive(toPosixRel(ctx.rootReal, resolved))) {
    if (throwOnErr)
      throw new LocalFilesError(
        "sensitive",
        "Blocked: symlink targets a sensitive path.",
      );
    return null;
  }
  return resolved;
}

export function resolveSafeTarget(
  ctx: LocalFilesContext,
  rawRelPath: string,
  opts: { allowRoot?: boolean } = {},
): { realPath: string; relPath: string } {
  const input = rawRelPath.trim();
  if (!input || input === ".") {
    if (opts.allowRoot) return { realPath: ctx.rootReal, relPath: "" };
    throw new LocalFilesError("invalid_path", "File path is required.");
  }
  if (/[\0\r\n]/.test(input))
    throw new LocalFilesError(
      "invalid_path",
      "Path contains invalid control characters.",
    );
  if (
    input.includes("\\") ||
    input.startsWith("/") ||
    input.startsWith("~") ||
    /^[a-zA-Z]:/.test(input) ||
    isAbsolute(input)
  )
    throw new LocalFilesError("traversal", "Blocked: absolute paths are not allowed.");
  const segments = input.split("/").filter(Boolean);
  if (!segments.length) {
    if (opts.allowRoot) return { realPath: ctx.rootReal, relPath: "" };
    throw new LocalFilesError("invalid_path", "File path is required.");
  }
  let current = ctx.rootReal;
  for (const seg of segments) {
    if (seg === ".." || seg === ".")
      throw new LocalFilesError("traversal", "Blocked: path traversal is not allowed.");
    if (isSensitiveSegment(seg))
      throw new LocalFilesError(
        "sensitive",
        "Blocked: sensitive file or directory is denied.",
      );
    const next = join(current, seg);
    let lst;
    try {
      lst = lstatSync(next);
    } catch {
      throw new LocalFilesError("not_found", "Requested path does not exist.");
    }
    if (lst.isSymbolicLink()) verifyLink(ctx, next, true);
    current = next;
  }
  let realPath: string;
  try {
    realPath = realpathSync(current);
  } catch {
    throw new LocalFilesError("not_found", "Requested path does not exist.");
  }
  if (!inRoot(ctx.rootReal, realPath))
    throw new LocalFilesError(
      "symlink_escape",
      "Blocked: resolved path escapes workspace root.",
    );
  const relPath = toPosixRel(ctx.rootReal, realPath);
  if (relPath && hasSensitive(relPath))
    throw new LocalFilesError(
      "sensitive",
      "Blocked: sensitive file or directory is denied.",
    );
  return { realPath, relPath };
}

function safeEntryInfo(ctx: LocalFilesContext, fullPath: string) {
  try {
    const lst = lstatSync(fullPath);
    const realPath = lst.isSymbolicLink() ? verifyLink(ctx, fullPath, false) : fullPath;
    if (!realPath) return null;
    const st = statSync(realPath);
    if (!st.isFile() && !st.isDirectory()) return null;
    return {
      realPath,
      relPath: toPosixRel(ctx.rootReal, realPath),
      kind: st.isDirectory() ? ("dir" as const) : ("file" as const),
      size: st.isFile() ? st.size : 0,
      modifiedAt: st.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

export function listFiles(
  ctx: LocalFilesContext,
  args: { dir?: string; maxEntries?: number } = {},
) {
  const maxEntries = Math.min(100, Math.max(1, args.maxEntries ?? 60));
  const target = resolveSafeTarget(ctx, args.dir ?? "", { allowRoot: true });
  if (!statSync(target.realPath).isDirectory())
    throw new LocalFilesError("not_dir", "Requested path is not a directory.");
  const items = readdirSync(target.realPath)
    .filter((name) => !isSensitiveSegment(name))
    .map((name) => {
      const info = safeEntryInfo(ctx, join(target.realPath, name));
      return (
        info && {
          path: target.relPath ? `${target.relPath}/${name}` : name,
          name,
          kind: info.kind,
          size: info.size,
          ext: info.kind === "file" ? extname(name).toLowerCase() || "(none)" : "dir",
          modifiedAt: info.modifiedAt,
        }
      );
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) =>
      a.kind !== b.kind ? (a.kind === "dir" ? -1 : 1) : a.path.localeCompare(b.path),
    )
    .slice(0, maxEntries);
  return {
    rootLabel: ctx.rootLabel,
    mode: ctx.mode,
    dir: target.relPath || ".",
    items,
  };
}

function walkSafeFiles(
  ctx: LocalFilesContext,
  startReal: string,
  startRel: string,
  onFile: (file: {
    realPath: string;
    relPath: string;
    size: number;
    modifiedAt: string;
  }) => boolean | void,
  onDir?: () => void,
) {
  let visited = 0;
  const seen = new Set<string>([startReal]);
  const visit = (dirReal: string, dirRel: string, depth: number): boolean => {
    if (depth > MAX_WALK_DEPTH || visited >= MAX_WALK_FILES) return false;
    let names: string[];
    try {
      names = readdirSync(dirReal).sort();
    } catch {
      return true;
    }
    for (const name of names) {
      if (visited >= MAX_WALK_FILES) return false;
      if (isSensitiveSegment(name) || SKIP_WALK_DIRS.has(name)) continue;
      const info = safeEntryInfo(ctx, join(dirReal, name));
      if (!info) continue;
      const rel = dirRel ? `${dirRel}/${name}` : name;
      if (info.kind === "dir") {
        if (seen.has(info.realPath)) continue;
        seen.add(info.realPath);
        onDir?.();
        if (!visit(info.realPath, rel, depth + 1)) return false;
      } else if (
        onFile({
          realPath: info.realPath,
          relPath: rel,
          size: info.size,
          modifiedAt: info.modifiedAt,
        }) === false
      ) {
        return false;
      } else {
        visited += 1;
      }
    }
    return true;
  };
  visit(startReal, startRel, 0);
}

function readSafeTextBuffer(realPath: string, size: number): Buffer {
  if (size > MAX_TEXT_FILE_BYTES)
    throw new LocalFilesError(
      "too_large",
      `Blocked: file exceeds safe text limit (${Math.round(MAX_TEXT_FILE_BYTES / 1024)} KiB).`,
    );
  if (isBinaryExtension(realPath))
    throw new LocalFilesError("binary", "Blocked: binary files cannot be read as text.");
  const fd = openSync(realPath, "r");
  try {
    const sampleSize = Math.min(size, 4096);
    const sample = Buffer.alloc(sampleSize);
    if (sampleSize > 0) readSync(fd, sample, 0, sampleSize, 0);
    if (isProbablyBinary(sample))
      throw new LocalFilesError("binary", "Blocked: binary content detected.");
  } finally {
    closeSync(fd);
  }
  return readFileSync(realPath);
}

export function searchText(
  ctx: LocalFilesContext,
  args: { query: string; dir?: string; maxMatches?: number },
) {
  const query = args.query.trim();
  if (!query) throw new LocalFilesError("invalid_path", "Search query is required.");
  const needle = query.toLowerCase();
  const maxMatches = Math.min(50, Math.max(1, args.maxMatches ?? 25));
  const target = resolveSafeTarget(ctx, args.dir ?? "", { allowRoot: true });
  if (!statSync(target.realPath).isDirectory())
    throw new LocalFilesError("not_dir", "Search directory must be a folder.");
  const matches: Array<{ path: string; line: number; snippet: string }> = [];
  walkSafeFiles(ctx, target.realPath, target.relPath, (file) => {
    if (matches.length >= maxMatches) return false;
    if (file.size > MAX_TEXT_FILE_BYTES || isBinaryExtension(file.relPath)) return true;
    let lines: string[];
    try {
      lines = readSafeTextBuffer(file.realPath, file.size)
        .toString("utf8")
        .split(/\r?\n/);
    } catch {
      return true;
    }
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().includes(needle)) {
        matches.push({
          path: file.relPath,
          line: i + 1,
          snippet: lines[i].trim().slice(0, 200),
        });
        if (matches.length >= maxMatches) return false;
      }
    }
    return true;
  });
  return { rootLabel: ctx.rootLabel, query, matches };
}

export function readExcerpt(
  ctx: LocalFilesContext,
  args: { path: string; startLine?: number; maxLines?: number },
) {
  const target = resolveSafeTarget(ctx, args.path, { allowRoot: false });
  const st = statSync(target.realPath);
  if (!st.isFile())
    throw new LocalFilesError("not_file", "Requested path is not a regular file.");
  if (isRichDocumentFile(target.realPath)) {
    if (st.size > MAX_DOCUMENT_INGEST_BYTES) {
      throw new LocalFilesError(
        "too_large",
        `Blocked: document exceeds safe limit (${Math.round(MAX_DOCUMENT_INGEST_BYTES / (1024 * 1024))} MiB).`,
      );
    }
    try {
      const doc = ingestDocumentBuffer({
        filename: basename(target.realPath),
        buffer: readFileSync(target.realPath),
      });
      const allLines = doc.promptDigest.split(/\r?\n/);
      const totalLines = allLines.length;
      const startLine = Math.min(Math.max(1, args.startLine ?? 1), Math.max(1, totalLines));
      const slice = allLines.slice(
        startLine - 1,
        startLine - 1 + Math.min(200, Math.max(1, args.maxLines ?? 120)),
      );
      let content = slice.join("\n");
      let truncated = doc.truncated || startLine - 1 + slice.length < totalLines;
      if (content.length > MAX_EXCERPT_CHARS) {
        content = content.slice(0, MAX_EXCERPT_CHARS);
        truncated = true;
      }
      return {
        path: target.relPath,
        startLine,
        endLine: startLine + Math.max(0, slice.length - 1),
        totalLines,
        truncated,
        content,
        documentMeta: {
          kind: doc.kind,
          pageOrSheetCount: doc.pageOrSheetCount,
          summaryLabel: doc.summaryLabel,
          tablesCount: doc.tables.length,
        },
      };
    } catch (err) {
      if (err instanceof DocumentIngestError) {
        throw new LocalFilesError(
          err.code === "too_large" ? "too_large" : "binary",
          err.message,
        );
      }
      throw new LocalFilesError("binary", "Failed to extract text from document.");
    }
  }
  const allLines = readSafeTextBuffer(target.realPath, st.size)
    .toString("utf8")
    .split(/\r?\n/);
  const totalLines = allLines.length;
  const startLine = Math.min(Math.max(1, args.startLine ?? 1), Math.max(1, totalLines));
  const slice = allLines.slice(
    startLine - 1,
    startLine - 1 + Math.min(200, Math.max(1, args.maxLines ?? 80)),
  );
  let content = slice.join("\n");
  let truncated = startLine - 1 + slice.length < totalLines;
  if (content.length > MAX_EXCERPT_CHARS) {
    content = content.slice(0, MAX_EXCERPT_CHARS);
    truncated = true;
  }
  return {
    path: target.relPath,
    startLine,
    endLine: startLine + Math.max(0, slice.length - 1),
    totalLines,
    truncated,
    content,
  };
}

export function workspaceSummary(ctx: LocalFilesContext) {
  let totalFiles = 0,
    totalDirs = 0,
    totalBytes = 0;
  const extCounts = new Map<string, number>();
  const allFiles: Array<{ path: string; size: number; modifiedAt: string }> = [];
  walkSafeFiles(
    ctx,
    ctx.rootReal,
    "",
    (f) => {
      totalFiles += 1;
      totalBytes += f.size;
      const ext = extname(f.relPath).toLowerCase() || "(none)";
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
      allFiles.push({
        path: f.relPath,
        size: f.size,
        modifiedAt: f.modifiedAt,
      });
    },
    () => {
      totalDirs += 1;
    },
  );
  return {
    rootLabel: ctx.rootLabel,
    mode: ctx.mode,
    totalFiles,
    totalDirs,
    totalBytes,
    languages: [...extCounts.entries()]
      .map(([ext, count]) => ({ ext, count }))
      .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext))
      .slice(0, 12),
    recentFiles: allFiles
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
      .slice(0, 12),
  };
}

const WRITABLE_TEXT_EXTENSIONS = wordSet(".md .txt");

function assertWritableExtension(filePath: string) {
  const ext = extname(filePath).toLowerCase();
  if (!WRITABLE_TEXT_EXTENSIONS.has(ext)) {
    throw new LocalFilesError(
      "unsupported_ext",
      "Blocked: controlled writes only allow .md and .txt files.",
    );
  }
}

function validateWritableSegments(rawRelPath: string): string[] {
  const input = rawRelPath.trim();
  if (!input || input === ".") {
    throw new LocalFilesError("invalid_path", "Target file path is required.");
  }
  if (/[\0\r\n]/.test(input)) {
    throw new LocalFilesError(
      "invalid_path",
      "Path contains invalid control characters.",
    );
  }
  if (
    input.includes("\\") ||
    input.startsWith("/") ||
    input.startsWith("~") ||
    /^[a-zA-Z]:/.test(input) ||
    isAbsolute(input)
  ) {
    throw new LocalFilesError("traversal", "Blocked: absolute paths are not allowed.");
  }
  const segments = input.split("/").filter(Boolean);
  if (!segments.length) {
    throw new LocalFilesError("invalid_path", "Target file path is required.");
  }
  for (const seg of segments) {
    if (seg === ".." || seg === ".") {
      throw new LocalFilesError("traversal", "Blocked: path traversal is not allowed.");
    }
    if (isSensitiveSegment(seg)) {
      throw new LocalFilesError(
        "sensitive",
        "Blocked: sensitive file or directory is denied.",
      );
    }
  }
  assertWritableExtension(segments[segments.length - 1]);
  return segments;
}

function resolveNoSymlinkExistingFile(
  ctx: LocalFilesContext,
  rawRelPath: string,
): { realPath: string; relPath: string } {
  const segments = validateWritableSegments(rawRelPath);
  let current = ctx.rootReal;
  for (const seg of segments) {
    const next = join(current, seg);
    let lst;
    try {
      lst = lstatSync(next);
    } catch {
      throw new LocalFilesError("not_found", "Requested path does not exist.");
    }
    if (lst.isSymbolicLink()) {
      throw new LocalFilesError(
        "symlink_escape",
        "Blocked: symlinks cannot be written through.",
      );
    }
    current = next;
  }
  let realPath: string;
  try {
    realPath = realpathSync(current);
  } catch {
    throw new LocalFilesError("not_found", "Requested path does not exist.");
  }
  if (!inRoot(ctx.rootReal, realPath)) {
    throw new LocalFilesError(
      "symlink_escape",
      "Blocked: resolved path escapes workspace root.",
    );
  }
  const st = statSync(realPath);
  if (!st.isFile()) {
    throw new LocalFilesError("not_file", "Requested path is not a regular file.");
  }
  const relPath = toPosixRel(ctx.rootReal, realPath);
  if (!relPath || hasSensitive(relPath)) {
    throw new LocalFilesError(
      "sensitive",
      "Blocked: sensitive file or directory is denied.",
    );
  }
  return { realPath, relPath };
}

function resolveNoSymlinkNewFile(
  ctx: LocalFilesContext,
  rawRelPath: string,
): { fullPath: string; relPath: string } {
  const segments = validateWritableSegments(rawRelPath);
  const fileName = segments[segments.length - 1];
  const dirSegments = segments.slice(0, -1);
  let currentDir = ctx.rootReal;
  for (const seg of dirSegments) {
    const next = join(currentDir, seg);
    let lst;
    try {
      lst = lstatSync(next);
    } catch {
      throw new LocalFilesError(
        "not_found",
        "Target parent directory does not exist inside workspace root.",
      );
    }
    if (lst.isSymbolicLink()) {
      throw new LocalFilesError(
        "symlink_escape",
        "Blocked: symlinks cannot be used as draft parent directories.",
      );
    }
    if (!lst.isDirectory()) {
      throw new LocalFilesError("not_dir", "Target parent path is not a directory.");
    }
    currentDir = next;
  }
  const dirReal = realpathSync(currentDir);
  if (!inRoot(ctx.rootReal, dirReal)) {
    throw new LocalFilesError(
      "symlink_escape",
      "Blocked: target parent directory escapes workspace root.",
    );
  }
  const fullPath = join(dirReal, fileName);
  try {
    lstatSync(fullPath);
    throw new LocalFilesError(
      "already_exists",
      "Blocked: target draft file already exists and will not be overwritten.",
    );
  } catch (err) {
    if (err instanceof LocalFilesError) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code && code !== "ENOENT") {
      throw new LocalFilesError("invalid_path", "Unable to verify target draft path.");
    }
  }
  const relPath = toPosixRel(ctx.rootReal, fullPath);
  if (!relPath || hasSensitive(relPath)) {
    throw new LocalFilesError(
      "sensitive",
      "Blocked: sensitive file or directory is denied.",
    );
  }
  return { fullPath, relPath };
}

function assertValidWriteContent(content: string, maxChars: number): string {
  if (!content || !content.trim()) {
    throw new LocalFilesError("invalid_path", "Write content cannot be empty.");
  }
  if (content.includes("\0")) {
    throw new LocalFilesError("binary", "Blocked: null bytes are not allowed in text writes.");
  }
  if (content.length > maxChars) {
    throw new LocalFilesError(
      "too_large",
      `Blocked: write content exceeds ${maxChars} characters.`,
    );
  }
  return content;
}

function normalizeAppendText(existing: Buffer, content: string): string {
  const needsLeadingNewline =
    existing.byteLength > 0 && existing[existing.byteLength - 1] !== 0x0a;
  const trailing = content.endsWith("\n") ? content : content + "\n";
  return (needsLeadingNewline ? "\n" : "") + trailing;
}

const sha256Hex = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

export function previewAppendNote(
  ctx: LocalFilesContext,
  args: { path: string; content: string },
) {
  const content = assertValidWriteContent(args.content, 16_000);
  const { realPath, relPath } = resolveNoSymlinkExistingFile(ctx, args.path);
  const st = statSync(realPath);
  const existing = readSafeTextBuffer(realPath, st.size);
  const normalized = normalizeAppendText(existing, content);
  const appendBytes = Buffer.byteLength(normalized, "utf8");
  const currentBytes = existing.byteLength;
  if (currentBytes + appendBytes > MAX_TEXT_FILE_BYTES) {
    throw new LocalFilesError(
      "too_large",
      `Blocked: appended file would exceed safe text limit (${Math.round(MAX_TEXT_FILE_BYTES / 1024)} KiB).`,
    );
  }
  return {
    path: relPath,
    rootLabel: ctx.rootLabel,
    currentBytes,
    appendBytes,
    nextBytes: currentBytes + appendBytes,
    previewText: normalized.slice(0, 2000),
    expectedSha256: sha256Hex(existing),
    expectedMtimeMs: Math.trunc(st.mtimeMs),
  };
}

export function appendNote(
  ctx: LocalFilesContext,
  args: {
    path: string;
    content: string;
    expectedSha256: string;
    expectedMtimeMs?: number;
  },
) {
  const content = assertValidWriteContent(args.content, 16_000);
  const { realPath, relPath } = resolveNoSymlinkExistingFile(ctx, args.path);
  const st = statSync(realPath);
  const existing = readSafeTextBuffer(realPath, st.size);
  const currentSha256 = sha256Hex(existing);
  const currentMtimeMs = Math.trunc(st.mtimeMs);
  if (
    currentSha256 !== args.expectedSha256 ||
    (args.expectedMtimeMs !== undefined && currentMtimeMs !== args.expectedMtimeMs)
  ) {
    throw new LocalFilesError(
      "conflict",
      "Conflict: target note was modified after preview. Re-preview before confirming.",
    );
  }
  const normalized = normalizeAppendText(existing, content);
  const bytesAppended = Buffer.byteLength(normalized, "utf8");
  if (existing.byteLength + bytesAppended > MAX_TEXT_FILE_BYTES) {
    throw new LocalFilesError(
      "too_large",
      `Blocked: appended file would exceed safe text limit (${Math.round(MAX_TEXT_FILE_BYTES / 1024)} KiB).`,
    );
  }
  appendFileSync(realPath, normalized, "utf8");
  const updated = readFileSync(realPath);
  const nextStat = statSync(realPath);
  return {
    status: "appended" as const,
    path: relPath,
    bytesAppended,
    totalBytes: updated.byteLength,
    sha256: sha256Hex(updated),
    modifiedAt: nextStat.mtime.toISOString(),
  };
}

export function previewCreateDraft(
  ctx: LocalFilesContext,
  args: { path: string; content: string },
) {
  const content = assertValidWriteContent(args.content, 32_000);
  const { relPath } = resolveNoSymlinkNewFile(ctx, args.path);
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_TEXT_FILE_BYTES) {
    throw new LocalFilesError(
      "too_large",
      `Blocked: draft exceeds safe text limit (${Math.round(MAX_TEXT_FILE_BYTES / 1024)} KiB).`,
    );
  }
  return {
    path: relPath,
    rootLabel: ctx.rootLabel,
    bytes,
    previewText: content.slice(0, 2000),
    truncated: content.length > 2000,
  };
}

export function createDraft(
  ctx: LocalFilesContext,
  args: { path: string; content: string },
) {
  const content = assertValidWriteContent(args.content, 32_000);
  const { fullPath, relPath } = resolveNoSymlinkNewFile(ctx, args.path);
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_TEXT_FILE_BYTES) {
    throw new LocalFilesError(
      "too_large",
      `Blocked: draft exceeds safe text limit (${Math.round(MAX_TEXT_FILE_BYTES / 1024)} KiB).`,
    );
  }
  try {
    writeFileSync(fullPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      throw new LocalFilesError(
        "already_exists",
        "Blocked: target draft file already exists and will not be overwritten.",
      );
    }
    throw new LocalFilesError("invalid_path", "Failed to create draft file.");
  }
  const st = statSync(fullPath);
  return {
    status: "created" as const,
    path: relPath,
    bytes,
    modifiedAt: st.mtime.toISOString(),
  };
}
