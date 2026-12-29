import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { SaxesParser } from "saxes";
import { resolveScopedLocalPath } from "./executionPolicy.ts";
import { parseZipArchive, ZipArchiveError } from "./zipArchive.ts";

// R81: Multi-Format Office/PDF Document Ingestion Engine (Pure TS + node:zlib + saxes).
// Supports .pdf, .docx, .xlsx, .pptx, .csv, .tsv, .md, .txt, .json, and source code files.

export const MAX_DOCUMENT_INGEST_BYTES = 15 * 1024 * 1024; // 15 MiB binary cap
export const MAX_PROMPT_DIGEST_CHARS = 12_000;
export const MAX_TABLES_RETURNED = 12;
export const MAX_ROWS_PER_TABLE = 200;
export const MAX_COLUMNS_PER_TABLE = 40;
export const MAX_PDF_PAGES_PARSED = 120;
export const MAX_PDF_STREAM_UNCOMPRESSED = 6 * 1024 * 1024;

export type IngestedDocumentKind =
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "csv"
  | "tsv"
  | "markdown"
  | "text"
  | "json"
  | "code";

export type InferredColumnType = "number" | "string" | "date" | "boolean";

export type NumericColumnStats = {
  column: string;
  count: number;
  min: number;
  max: number;
  sum: number;
  avg: number;
};

export type IngestedTable = {
  name: string;
  headers: string[];
  columnTypes: InferredColumnType[];
  numericStats: NumericColumnStats[];
  totalRows: number;
  rows: Array<Array<string | number | boolean | null>>;
  truncated: boolean;
};

export type IngestedPdfPage = {
  pageNumber: number;
  text: string;
};

export type IngestedSlide = {
  slideNumber: number;
  title?: string;
  bullets: string[];
  tables: string[][][];
  notes?: string;
};

export type IngestedDocument = {
  kind: IngestedDocumentKind;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pageOrSheetCount: number;
  summaryLabel: string;
  title?: string;
  promptDigest: string;
  tables: IngestedTable[];
  pages?: IngestedPdfPage[];
  slides?: IngestedSlide[];
  headings?: string[];
  isLikelyScanned?: boolean;
  warnings?: string[];
  truncated: boolean;
};

export class DocumentIngestError extends Error {
  readonly code:
    | "invalid_input"
    | "unsupported_format"
    | "too_large"
    | "zip_bomb"
    | "xml_unsafe"
    | "corrupt_file"
    | "policy_denied";
  readonly status: number;

  constructor(code: DocumentIngestError["code"], status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const RICH_DOCUMENT_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".csv",
  ".tsv",
]);

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".css",
  ".scss",
  ".sql",
  ".yml",
  ".yaml",
  ".toml",
  ".xml",
  ".sh",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".log": "text/plain",
};

export function isRichDocumentFile(filename: string): boolean {
  return RICH_DOCUMENT_EXTENSIONS.has(extname(filename).toLowerCase());
}

export function detectDocumentKind(
  filename: string,
  mimeType?: string,
): IngestedDocumentKind | null {
  const ext = extname(filename).toLowerCase();
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();

  if (ext === ".pdf" || mime === "application/pdf") return "pdf";
  if (
    ext === ".docx" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (
    ext === ".xlsx" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "xlsx";
  }
  if (
    ext === ".pptx" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return "pptx";
  }
  if (ext === ".csv" || mime === "text/csv") return "csv";
  if (ext === ".tsv" || mime === "text/tab-separated-values") return "tsv";
  if (ext === ".md" || ext === ".markdown" || mime === "text/markdown") {
    return "markdown";
  }
  if (ext === ".json" || mime === "application/json") return "json";
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if (ext === ".txt" || ext === ".log" || mime.startsWith("text/")) return "text";
  return null;
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .trim();
  return (base || "document").slice(0, 140);
}

function cleanText(raw: string): string {
  return raw
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function assertSafeXml(xmlText: string, label: string): void {
  // Reject DOCTYPE / ENTITY declarations (prevents XXE & billion-laughs attacks)
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new DocumentIngestError(
      "xml_unsafe",
      400,
      `Blocked: XML part "${label}" contains forbidden DOCTYPE or ENTITY declaration.`,
    );
  }
}

type XmlNode = {
  name: string;
  local: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
};

function parseSafeXmlTree(xmlText: string, label: string): XmlNode {
  assertSafeXml(xmlText, label);
  const root: XmlNode = { name: "#root", local: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const parser = new SaxesParser({ xmlns: false });
  parser.on("opentag", (tag) => {
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(tag.attributes)) {
      attrs[k] = typeof v === "string" ? v : String(v);
    }
    const colon = tag.name.indexOf(":");
    const node: XmlNode = {
      name: tag.name,
      local: colon >= 0 ? tag.name.slice(colon + 1) : tag.name,
      attrs,
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  });
  parser.on("text", (text) => {
    if (text) stack[stack.length - 1].children.push(text);
  });
  parser.on("cdata", (text) => {
    if (text) stack[stack.length - 1].children.push(text);
  });
  parser.on("closetag", () => {
    if (stack.length > 1) stack.pop();
  });
  parser.on("error", (err) => {
    throw new DocumentIngestError(
      "corrupt_file",
      400,
      `Malformed XML in "${label}": ${err.message}`,
    );
  });
  parser.write(xmlText).close();
  return root;
}

function findDescendants(node: XmlNode, localName: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.local === localName) out.push(child);
    findDescendants(child, localName, out);
  }
  return out;
}

function findChildElements(node: XmlNode, localName?: string): XmlNode[] {
  const out: XmlNode[] = [];
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (!localName || child.local === localName) out.push(child);
  }
  return out;
}

function collectText(node: XmlNode): string {
  let out = "";
  for (const child of node.children) {
    if (typeof child === "string") out += child;
    else out += collectText(child);
  }
  return out;
}

function parseRelsMap(xmlText: string | undefined, label: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!xmlText) return map;
  const tree = parseSafeXmlTree(xmlText, label);
  for (const rel of findDescendants(tree, "Relationship")) {
    const id = rel.attrs.Id;
    const target = rel.attrs.Target;
    if (id && target) map.set(id, target);
  }
  return map;
}

function resolveZipTarget(baseDir: string, target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  if (target.startsWith("/")) return cleaned;
  const combined = baseDir ? `${baseDir}/${cleaned}` : cleaned;
  const parts: string[] = [];
  for (const seg of combined.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

// --- Tabular Type Inference & Numeric Summary Stats ---

const DATE_LIKE_RE =
  /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}年\d{1,2}月\d{1,2}日?)$/;

function parseNumericCell(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  // Allow optional leading currency symbol, thousands commas, trailing %
  const stripped = trimmed
    .replace(/^[¥$€£]/, "")
    .replace(/%$/, "")
    .replace(/,/g, "")
    .trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(stripped)) return null;
  const n = Number(stripped);
  return Number.isFinite(n) ? n : null;
}

function parseBooleanCell(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  if (typeof val !== "string") return null;
  const lower = val.trim().toLowerCase();
  if (lower === "true" || lower === "yes") return true;
  if (lower === "false" || lower === "no") return false;
  return null;
}

export function buildIngestedTable(
  name: string,
  rawHeaders: string[],
  rawRows: Array<Array<string | number | boolean | null>>,
): IngestedTable {
  const colCount = Math.min(
    MAX_COLUMNS_PER_TABLE,
    Math.max(
      rawHeaders.length,
      ...rawRows.slice(0, 50).map((r) => r.length),
      0,
    ),
  );
  const headers: string[] = [];
  for (let c = 0; c < colCount; c += 1) {
    const h = (rawHeaders[c] ?? "").trim();
    headers.push(h || `Col ${c + 1}`);
  }

  const totalRows = rawRows.length;
  const boundedRows = rawRows.slice(0, MAX_ROWS_PER_TABLE).map((row) => {
    const out: Array<string | number | boolean | null> = [];
    for (let c = 0; c < colCount; c += 1) {
      const v = row[c];
      out.push(v === undefined || v === "" ? null : v);
    }
    return out;
  });

  const columnTypes: InferredColumnType[] = [];
  const numericStats: NumericColumnStats[] = [];

  for (let c = 0; c < colCount; c += 1) {
    let nonEmpty = 0;
    let numCount = 0;
    let boolCount = 0;
    let dateCount = 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;

    // Scan up to 5000 rows for accurate full-sheet statistics
    const scanLimit = Math.min(rawRows.length, 5000);
    for (let r = 0; r < scanLimit; r += 1) {
      const cell = rawRows[r]?.[c];
      if (cell === null || cell === undefined || cell === "") continue;
      nonEmpty += 1;
      const b = parseBooleanCell(cell);
      if (b !== null && typeof cell !== "number") {
        boolCount += 1;
        continue;
      }
      if (typeof cell === "string" && DATE_LIKE_RE.test(cell.trim())) {
        dateCount += 1;
        continue;
      }
      const n = parseNumericCell(cell);
      if (n !== null) {
        numCount += 1;
        if (n < min) min = n;
        if (n > max) max = n;
        sum += n;
      }
    }

    let colType: InferredColumnType = "string";
    if (nonEmpty > 0) {
      if (numCount / nonEmpty >= 0.8) {
        colType = "number";
      } else if (dateCount / nonEmpty >= 0.8) {
        colType = "date";
      } else if (boolCount / nonEmpty >= 0.8) {
        colType = "boolean";
      }
    }
    columnTypes.push(colType);

    if (colType === "number" && numCount > 0) {
      const round2 = (x: number) => Math.round(x * 10000) / 10000;
      numericStats.push({
        column: headers[c],
        count: numCount,
        min: round2(min),
        max: round2(max),
        sum: round2(sum),
        avg: round2(sum / numCount),
      });
    }
  }

  // Coerce bounded row values to inferred types for cleaner OpenUI Chart/DataTable binding
  const normalizedRows = boundedRows.map((row) =>
    row.map((val, c) => {
      if (val === null) return null;
      if (columnTypes[c] === "number") {
        const n = parseNumericCell(val);
        return n !== null ? n : val;
      }
      if (columnTypes[c] === "boolean") {
        const b = parseBooleanCell(val);
        return b !== null ? b : val;
      }
      return typeof val === "string" ? val.trim() : val;
    }),
  );

  return {
    name,
    headers,
    columnTypes,
    numericStats,
    totalRows,
    rows: normalizedRows,
    truncated: totalRows > MAX_ROWS_PER_TABLE || rawHeaders.length > MAX_COLUMNS_PER_TABLE,
  };
}

function formatTableDigest(table: IngestedTable, maxSampleRows = 12): string {
  const lines: string[] = [];
  lines.push(
    `### Table: ${table.name} (${table.totalRows} rows × ${table.headers.length} cols)`,
  );
  lines.push(
    `Columns: ${table.headers
      .map((h, i) => `${h} (${table.columnTypes[i] ?? "string"})`)
      .join(", ")}`,
  );
  if (table.numericStats.length > 0) {
    lines.push("Summary stats:");
    for (const st of table.numericStats) {
      lines.push(
        `- ${st.column}: count=${st.count}, sum=${st.sum}, avg=${st.avg}, min=${st.min}, max=${st.max}`,
      );
    }
  }
  const sample = table.rows.slice(0, maxSampleRows);
  if (table.headers.length > 0 && sample.length > 0) {
    const esc = (v: unknown) =>
      String(v ?? "")
        .replace(/\|/g, "\\|")
        .replace(/\r?\n/g, " ")
        .slice(0, 80);
    lines.push(`| ${table.headers.map(esc).join(" | ")} |`);
    lines.push(`| ${table.headers.map(() => "---").join(" | ")} |`);
    for (const row of sample) {
      lines.push(`| ${table.headers.map((_, i) => esc(row[i])).join(" | ")} |`);
    }
    if (table.totalRows > sample.length) {
      lines.push(`_(+${table.totalRows - sample.length} more rows omitted from preview)_`);
    }
  }
  return lines.join("\n");
}

// --- 1. CSV / TSV Parser (RFC 4180) ---

export function parseDelimitedText(
  text: string,
  delimiter: "," | "\t",
): string[][] {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\r") {
      if (cleaned[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
  }
  return rows;
}

function ingestDelimited(
  filename: string,
  buf: Buffer,
  kind: "csv" | "tsv",
): IngestedDocument {
  const text = buf.toString("utf8");
  const delimiter = kind === "tsv" ? "\t" : ",";
  const matrix = parseDelimitedText(text, delimiter);
  const headers = matrix[0] ?? [];
  const dataRows = matrix.slice(1);
  const table = buildIngestedTable(
    filename.replace(/\.(?:csv|tsv)$/i, "") || "Sheet1",
    headers,
    dataRows,
  );
  const digest = formatTableDigest(table, 18);
  const truncated = table.truncated || digest.length > MAX_PROMPT_DIGEST_CHARS;
  return {
    kind,
    filename,
    mimeType: MIME_BY_EXT[`.${kind}`] ?? "text/csv",
    sizeBytes: buf.byteLength,
    pageOrSheetCount: 1,
    summaryLabel: `${table.totalRows} rows · ${table.headers.length} cols`,
    title: table.name,
    promptDigest: digest.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables: [table],
    truncated,
  };
}

// --- 2. XLSX Parser (OOXML SpreadsheetML) ---

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function excelSerialToIsoDate(serial: number): string {
  // Excel epoch: 1899-12-30 (accounting for Excel's 1900 leap-year bug)
  const utcMs = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(utcMs);
  if (!Number.isFinite(d.getTime())) return String(serial);
  return d.toISOString().slice(0, 10);
}

const EXCEL_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function extractDateStyleIndices(stylesXml: string | undefined): Set<number> {
  const dateStyles = new Set<number>();
  if (!stylesXml) return dateStyles;
  try {
    const tree = parseSafeXmlTree(stylesXml, "xl/styles.xml");
    const customDateFmts = new Set<number>();
    for (const nf of findDescendants(tree, "numFmt")) {
      const id = Number(nf.attrs.numFmtId);
      const code = (nf.attrs.formatCode ?? "").toLowerCase();
      if (Number.isFinite(id) && /[ymd]/.test(code) && !/0\.0/.test(code)) {
        customDateFmts.add(id);
      }
    }
    const cellXfs = findDescendants(tree, "cellXfs")[0];
    if (cellXfs) {
      const xfs = findChildElements(cellXfs, "xf");
      xfs.forEach((xf, idx) => {
        const fmtId = Number(xf.attrs.numFmtId);
        if (EXCEL_DATE_FMT_IDS.has(fmtId) || customDateFmts.has(fmtId)) {
          dateStyles.add(idx);
        }
      });
    }
  } catch {
    /* ignore non-critical styles parse error */
  }
  return dateStyles;
}

function ingestXlsx(filename: string, buf: Buffer): IngestedDocument {
  let zip;
  try {
    zip = parseZipArchive(buf);
  } catch (err) {
    if (err instanceof ZipArchiveError) {
      throw new DocumentIngestError(
        err.code === "zip_bomb" || err.code === "too_many_entries"
          ? "zip_bomb"
          : "corrupt_file",
        400,
        err.message,
      );
    }
    throw err;
  }

  // Shared strings table
  const sharedStrings: string[] = [];
  const ssEntry = zip.get("xl/sharedStrings.xml");
  if (ssEntry) {
    const ssTree = parseSafeXmlTree(ssEntry.data.toString("utf8"), "xl/sharedStrings.xml");
    for (const si of findDescendants(ssTree, "si")) {
      sharedStrings.push(collectText(si));
    }
  }

  const dateStyleIndices = extractDateStyleIndices(
    zip.get("xl/styles.xml")?.data.toString("utf8"),
  );

  // Workbook sheets & relationships
  const workbookEntry = zip.get("xl/workbook.xml");
  if (!workbookEntry) {
    throw new DocumentIngestError("corrupt_file", 400, "Missing xl/workbook.xml in .xlsx file.");
  }
  const wbTree = parseSafeXmlTree(workbookEntry.data.toString("utf8"), "xl/workbook.xml");
  const relsMap = parseRelsMap(
    zip.get("xl/_rels/workbook.xml.rels")?.data.toString("utf8"),
    "xl/_rels/workbook.xml.rels",
  );

  const sheetSpecs: Array<{ name: string; path: string }> = [];
  const sheetNodes = findDescendants(wbTree, "sheet");
  sheetNodes.forEach((sn, idx) => {
    const name = sn.attrs.name?.trim() || `Sheet${idx + 1}`;
    const rid = sn.attrs["r:id"] ?? sn.attrs.id;
    const relTarget = rid ? relsMap.get(rid) : undefined;
    const resolved = relTarget
      ? resolveZipTarget("xl", relTarget)
      : `xl/worksheets/sheet${idx + 1}.xml`;
    sheetSpecs.push({ name, path: resolved });
  });

  if (sheetSpecs.length === 0) {
    throw new DocumentIngestError("corrupt_file", 400, "No worksheets found in .xlsx file.");
  }

  const tables: IngestedTable[] = [];
  const digestParts: string[] = [`# Spreadsheet: ${filename}`];
  let totalRowsAll = 0;
  let anyTruncated = sheetSpecs.length > MAX_TABLES_RETURNED;

  for (const spec of sheetSpecs.slice(0, MAX_TABLES_RETURNED)) {
    const sheetEntry = zip.get(spec.path);
    if (!sheetEntry) continue;
    const sheetTree = parseSafeXmlTree(sheetEntry.data.toString("utf8"), spec.path);
    const rowNodes = findDescendants(sheetTree, "row");
    const matrix: Array<Array<string | number | boolean | null>> = [];

    for (const rowNode of rowNodes) {
      const rowArr: Array<string | number | boolean | null> = [];
      let nextCol = 0;
      for (const cell of findChildElements(rowNode, "c")) {
        const ref = cell.attrs.r ?? "";
        const colMatch = /^([A-Z]+)/i.exec(ref);
        const colIdx = colMatch ? colLettersToIndex(colMatch[1].toUpperCase()) : nextCol;
        nextCol = colIdx + 1;
        if (colIdx >= MAX_COLUMNS_PER_TABLE) continue;

        const cellType = cell.attrs.t ?? "n";
        const styleIdx = cell.attrs.s ? Number(cell.attrs.s) : -1;
        let value: string | number | boolean | null = null;

        if (cellType === "inlineStr") {
          const isNode = findChildElements(cell, "is")[0];
          value = isNode ? collectText(isNode) : collectText(cell);
        } else {
          const vNode = findChildElements(cell, "v")[0];
          const rawVal = vNode ? collectText(vNode) : "";
          if (rawVal === "") {
            value = null;
          } else if (cellType === "s") {
            const ssIdx = Number(rawVal);
            value = Number.isInteger(ssIdx) ? (sharedStrings[ssIdx] ?? "") : rawVal;
          } else if (cellType === "b") {
            value = rawVal === "1" || rawVal.toLowerCase() === "true";
          } else if (cellType === "str" || cellType === "e") {
            value = rawVal;
          } else {
            const num = Number(rawVal);
            if (Number.isFinite(num)) {
              value =
                dateStyleIndices.has(styleIdx) && num > 20000 && num < 80000
                  ? excelSerialToIsoDate(num)
                  : num;
            } else {
              value = rawVal;
            }
          }
        }
        while (rowArr.length <= colIdx) rowArr.push(null);
        rowArr[colIdx] = value;
      }
      if (rowArr.some((c) => c !== null && c !== "")) {
        matrix.push(rowArr);
      }
    }

    const rawHeaders = (matrix[0] ?? []).map((v) => String(v ?? ""));
    const rawDataRows = matrix.slice(1);
    const table = buildIngestedTable(spec.name, rawHeaders, rawDataRows);
    totalRowsAll += table.totalRows;
    if (table.truncated) anyTruncated = true;
    tables.push(table);
    digestParts.push(formatTableDigest(table, 12));
  }

  const fullDigest = digestParts.join("\n\n");
  if (fullDigest.length > MAX_PROMPT_DIGEST_CHARS) anyTruncated = true;

  return {
    kind: "xlsx",
    filename,
    mimeType: MIME_BY_EXT[".xlsx"],
    sizeBytes: buf.byteLength,
    pageOrSheetCount: sheetSpecs.length,
    summaryLabel: `${sheetSpecs.length} ${sheetSpecs.length === 1 ? "sheet" : "sheets"} · ${totalRowsAll} rows`,
    title: filename.replace(/\.xlsx$/i, ""),
    promptDigest: fullDigest.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables,
    truncated: anyTruncated,
  };
}

// --- 3. DOCX Parser (OOXML WordprocessingML) ---

function extractDocxParagraphText(pNode: XmlNode): string {
  const parts: string[] = [];
  const walk = (n: XmlNode) => {
    for (const child of n.children) {
      if (typeof child === "string") continue;
      if (child.local === "t") {
        parts.push(collectText(child));
      } else if (child.local === "tab") {
        parts.push("\t");
      } else if (child.local === "br" || child.local === "cr") {
        parts.push("\n");
      } else if (child.local !== "pPr" && child.local !== "rPr") {
        walk(child);
      }
    }
  };
  walk(pNode);
  return parts.join("").trim();
}

function getDocxHeadingLevel(pNode: XmlNode): { headingLevel: number; isList: boolean } {
  const pPr = findChildElements(pNode, "pPr")[0];
  if (!pPr) return { headingLevel: 0, isList: false };
  const isList = findChildElements(pPr, "numPr").length > 0;
  const pStyle = findChildElements(pPr, "pStyle")[0];
  const val = (pStyle?.attrs["w:val"] ?? pStyle?.attrs.val ?? "").trim();
  if (/^title$/i.test(val)) return { headingLevel: 1, isList };
  const m = /^(?:heading|标题|h)\s*([1-6])$/i.exec(val);
  if (m) return { headingLevel: Number(m[1]), isList };
  return { headingLevel: 0, isList };
}

function ingestDocx(filename: string, buf: Buffer): IngestedDocument {
  let zip;
  try {
    zip = parseZipArchive(buf);
  } catch (err) {
    if (err instanceof ZipArchiveError) {
      throw new DocumentIngestError(
        err.code === "zip_bomb" || err.code === "too_many_entries"
          ? "zip_bomb"
          : "corrupt_file",
        400,
        err.message,
      );
    }
    throw err;
  }

  const docEntry = zip.get("word/document.xml");
  if (!docEntry) {
    throw new DocumentIngestError("corrupt_file", 400, "Missing word/document.xml in .docx file.");
  }

  const tree = parseSafeXmlTree(docEntry.data.toString("utf8"), "word/document.xml");
  const body = findDescendants(tree, "body")[0];
  if (!body) {
    throw new DocumentIngestError("corrupt_file", 400, "Missing w:body in .docx document.");
  }

  const mdBlocks: string[] = [];
  const headings: string[] = [];
  const tables: IngestedTable[] = [];
  let pageEstimate = 1;
  let tableIdx = 0;

  for (const child of body.children) {
    if (typeof child === "string") continue;
    if (child.local === "p") {
      if (findDescendants(child, "br").some((b) => b.attrs["w:type"] === "page")) {
        pageEstimate += 1;
      }
      const text = extractDocxParagraphText(child);
      if (!text) continue;
      const { headingLevel, isList } = getDocxHeadingLevel(child);
      if (headingLevel > 0) {
        headings.push(text);
        mdBlocks.push(`${"#".repeat(Math.min(6, headingLevel))} ${text}`);
      } else if (isList) {
        mdBlocks.push(`- ${text}`);
      } else {
        mdBlocks.push(text);
      }
    } else if (child.local === "tbl") {
      tableIdx += 1;
      const rows: string[][] = [];
      for (const tr of findChildElements(child, "tr")) {
        const rowCells: string[] = [];
        for (const tc of findChildElements(tr, "tc")) {
          const cellParas = findChildElements(tc, "p")
            .map(extractDocxParagraphText)
            .filter(Boolean);
          rowCells.push(cellParas.join(" "));
        }
        if (rowCells.some((c) => c !== "")) rows.push(rowCells);
      }
      if (rows.length > 0) {
        const headers = rows[0];
        const dataRows = rows.slice(1);
        const table = buildIngestedTable(`Table ${tableIdx}`, headers, dataRows);
        if (tables.length < MAX_TABLES_RETURNED) tables.push(table);
        mdBlocks.push(formatTableDigest(table, 12));
      }
    }
  }

  const digest = cleanText(mdBlocks.join("\n\n"));
  const truncated = digest.length > MAX_PROMPT_DIGEST_CHARS;
  const title = headings[0] || filename.replace(/\.docx$/i, "");

  return {
    kind: "docx",
    filename,
    mimeType: MIME_BY_EXT[".docx"],
    sizeBytes: buf.byteLength,
    pageOrSheetCount: Math.max(pageEstimate, Math.ceil(digest.length / 2800) || 1),
    summaryLabel: `${headings.length} headings · ${tables.length} ${tables.length === 1 ? "table" : "tables"}`,
    title,
    promptDigest: digest.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables,
    headings,
    truncated,
  };
}

// --- 4. PPTX Parser (OOXML PresentationML) ---

function extractDrawingParagraphs(node: XmlNode): string[] {
  const lines: string[] = [];
  for (const p of findDescendants(node, "p")) {
    const texts = findDescendants(p, "t").map((t) => collectText(t));
    const joined = texts.join("").trim();
    if (joined) lines.push(joined);
  }
  return lines;
}

function ingestPptx(filename: string, buf: Buffer): IngestedDocument {
  let zip;
  try {
    zip = parseZipArchive(buf);
  } catch (err) {
    if (err instanceof ZipArchiveError) {
      throw new DocumentIngestError(
        err.code === "zip_bomb" || err.code === "too_many_entries"
          ? "zip_bomb"
          : "corrupt_file",
        400,
        err.message,
      );
    }
    throw err;
  }

  const presEntry = zip.get("ppt/presentation.xml");
  const presRels = parseRelsMap(
    zip.get("ppt/_rels/presentation.xml.rels")?.data.toString("utf8"),
    "ppt/_rels/presentation.xml.rels",
  );

  const slidePaths: string[] = [];
  if (presEntry) {
    const presTree = parseSafeXmlTree(presEntry.data.toString("utf8"), "ppt/presentation.xml");
    for (const sldId of findDescendants(presTree, "sldId")) {
      const rid = sldId.attrs["r:id"] ?? sldId.attrs.id;
      const target = rid ? presRels.get(rid) : undefined;
      if (target) slidePaths.push(resolveZipTarget("ppt", target));
    }
  }
  if (slidePaths.length === 0) {
    // Fallback: enumerate ppt/slides/slideN.xml numerically
    const found = Array.from(zip.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
        const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
        return na - nb;
      });
    slidePaths.push(...found);
  }

  if (slidePaths.length === 0) {
    throw new DocumentIngestError("corrupt_file", 400, "No slides found in .pptx archive.");
  }

  const slides: IngestedSlide[] = [];
  const tables: IngestedTable[] = [];
  const digestParts: string[] = [`# Presentation: ${filename}`];

  slidePaths.forEach((slidePath, idx) => {
    const entry = zip.get(slidePath);
    if (!entry) return;
    const slideNum = idx + 1;
    const tree = parseSafeXmlTree(entry.data.toString("utf8"), slidePath);

    let title: string | undefined;
    const bullets: string[] = [];
    const slideTables: string[][][] = [];

    for (const sp of findDescendants(tree, "sp")) {
      const ph = findDescendants(sp, "ph")[0];
      const phType = (ph?.attrs.type ?? "").toLowerCase();
      const lines = extractDrawingParagraphs(sp);
      if (lines.length === 0) continue;
      if ((phType === "title" || phType === "ctrtitle") && !title) {
        title = lines.join(" ");
      } else {
        bullets.push(...lines);
      }
    }

    // Extract DrawingML tables (<a:tbl>)
    for (const tbl of findDescendants(tree, "tbl")) {
      const matrix: string[][] = [];
      for (const tr of findChildElements(tbl, "tr")) {
        const row: string[] = [];
        for (const tc of findChildElements(tr, "tc")) {
          row.push(extractDrawingParagraphs(tc).join(" "));
        }
        if (row.some((c) => c !== "")) matrix.push(row);
      }
      if (matrix.length > 0) {
        slideTables.push(matrix);
        if (tables.length < MAX_TABLES_RETURNED) {
          tables.push(
            buildIngestedTable(
              `Slide ${slideNum} Table`,
              matrix[0],
              matrix.slice(1),
            ),
          );
        }
      }
    }

    if (!title && bullets.length > 0) {
      title = bullets.shift();
    }

    // Speaker notes via slide relationships
    let notes: string | undefined;
    const slideBase = basename(slidePath);
    const relsPath = `ppt/slides/_rels/${slideBase}.rels`;
    const slideRels = parseRelsMap(
      zip.get(relsPath)?.data.toString("utf8"),
      relsPath,
    );
    for (const target of slideRels.values()) {
      if (/notesSlide/i.test(target)) {
        const notesPath = resolveZipTarget("ppt/slides", target);
        const notesEntry = zip.get(notesPath);
        if (notesEntry) {
          const notesTree = parseSafeXmlTree(notesEntry.data.toString("utf8"), notesPath);
          const noteLines = extractDrawingParagraphs(notesTree).filter(
            (l) => !/^\d+$/.test(l),
          );
          if (noteLines.length > 0) {
            notes = noteLines.join("\n");
          }
        }
        break;
      }
    }

    slides.push({
      slideNumber: slideNum,
      ...(title ? { title } : {}),
      bullets,
      tables: slideTables,
      ...(notes ? { notes } : {}),
    });

    const slideLines: string[] = [
      `## Slide ${slideNum}${title ? `: ${title}` : ""}`,
    ];
    for (const b of bullets) slideLines.push(`- ${b}`);
    for (const t of slideTables) {
      if (t[0]) {
        slideLines.push(`| ${t[0].join(" | ")} |`);
        slideLines.push(`| ${t[0].map(() => "---").join(" | ")} |`);
        for (const r of t.slice(1)) {
          slideLines.push(`| ${r.join(" | ")} |`);
        }
      }
    }
    if (notes) slideLines.push(`> Speaker notes: ${notes}`);
    digestParts.push(slideLines.join("\n"));
  });

  const digest = cleanText(digestParts.join("\n\n"));
  const truncated = digest.length > MAX_PROMPT_DIGEST_CHARS;

  return {
    kind: "pptx",
    filename,
    mimeType: MIME_BY_EXT[".pptx"],
    sizeBytes: buf.byteLength,
    pageOrSheetCount: slides.length,
    summaryLabel: `${slides.length} ${slides.length === 1 ? "slide" : "slides"}`,
    title: slides[0]?.title || filename.replace(/\.pptx$/i, ""),
    promptDigest: digest.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables,
    slides,
    truncated,
  };
}

// --- 5. PDF Parser (Pure-TS PDF 1.x text, FlateDecode, ToUnicode CMap, UTF-16BE / CJK) ---

function decodePdfLiteralString(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === "n") {
        bytes.push(0x0a);
        i += 1;
      } else if (next === "r") {
        bytes.push(0x0d);
        i += 1;
      } else if (next === "t") {
        bytes.push(0x09);
        i += 1;
      } else if (next === "b") {
        bytes.push(0x08);
        i += 1;
      } else if (next === "f") {
        bytes.push(0x0c);
        i += 1;
      } else if (next === "(" || next === ")" || next === "\\") {
        bytes.push(next.charCodeAt(0));
        i += 1;
      } else if (next === "\r" || next === "\n") {
        i += next === "\r" && raw[i + 2] === "\n" ? 2 : 1;
      } else if (/[0-7]/.test(next)) {
        let oct = next;
        if (i + 2 < raw.length && /[0-7]/.test(raw[i + 2])) oct += raw[i + 2];
        if (i + 3 < raw.length && /[0-7]/.test(raw[i + 3])) oct += raw[i + 3];
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
      } else {
        bytes.push(next.charCodeAt(0));
        i += 1;
      }
    } else {
      bytes.push(raw.charCodeAt(i) & 0xff);
    }
  }
  const b = Buffer.from(bytes);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    return decodeUtf16Be(b.subarray(2));
  }
  return b.toString("utf8");
}

function decodeUtf16Be(buf: Buffer): string {
  let out = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
  }
  return out;
}

function decodePdfHexString(
  hexRaw: string,
  cmap?: Map<string, string>,
): string {
  const cleaned = hexRaw.replace(/[^0-9a-fA-F]/g, "");
  if (!cleaned) return "";
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const upper = padded.toUpperCase();

  // Try ToUnicode CMap lookup (4-hex-digit 2-byte codes or 2-hex-digit 1-byte codes)
  if (cmap && cmap.size > 0) {
    if (upper.length % 4 === 0) {
      let mapped = "";
      let hits = 0;
      for (let i = 0; i < upper.length; i += 4) {
        const key = upper.slice(i, i + 4);
        const val = cmap.get(key);
        if (val !== undefined) {
          mapped += val;
          hits += 1;
        }
      }
      if (hits > 0 && hits * 4 === upper.length) return mapped;
    }
    let mapped1 = "";
    let hits1 = 0;
    for (let i = 0; i < upper.length; i += 2) {
      const val = cmap.get(upper.slice(i, i + 2));
      if (val !== undefined) {
        mapped1 += val;
        hits1 += 1;
      }
    }
    if (hits1 > 0 && hits1 * 2 === upper.length) return mapped1;
  }

  const buf = Buffer.from(padded, "hex");
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeUtf16Be(buf.subarray(2));
  }
  // Heuristic: if 2-byte aligned and contains high-byte non-UTF8 or null-padded ASCII (UTF-16BE CJK/Unicode)
  if (buf.length >= 2 && buf.length % 2 === 0) {
    let looksUtf16 = false;
    for (let i = 0; i < buf.length; i += 2) {
      const hi = buf[i];
      const lo = buf[i + 1];
      const cp = (hi << 8) | lo;
      if (hi === 0 && lo >= 0x20 && lo <= 0x7e) looksUtf16 = true;
      if (cp >= 0x3000 && cp <= 0x9fff) looksUtf16 = true;
      if (cp >= 0xff00 && cp <= 0xffef) looksUtf16 = true;
    }
    if (looksUtf16) {
      return decodeUtf16Be(buf);
    }
  }
  return buf.toString("utf8");
}

function parseToUnicodeCMap(streamText: string, out: Map<string, string>): void {
  // Parse beginbfchar ... endbfchar
  const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfCharRe.exec(streamText)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(m[1])) !== null) {
      const src = pm[1].toUpperCase();
      const dstBuf = Buffer.from(
        pm[2].length % 2 === 1 ? `${pm[2]}0` : pm[2],
        "hex",
      );
      out.set(src, decodeUtf16Be(dstBuf));
    }
  }
  // Parse beginbfrange ... endbfrange
  const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfRangeRe.exec(streamText)) !== null) {
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rangeRe.exec(m[1])) !== null) {
      const start = parseInt(rm[1], 16);
      const end = parseInt(rm[2], 16);
      let dst = parseInt(rm[3], 16);
      const width = rm[1].length;
      if (end - start > 512) continue;
      for (let code = start; code <= end; code += 1, dst += 1) {
        const key = code.toString(16).toUpperCase().padStart(width, "0");
        out.set(key, String.fromCodePoint(dst));
      }
    }
  }
}

function decompressPdfStream(dict: string, rawBytes: Buffer): Buffer | null {
  const isFlate = /\/Filter\s*(?:\[[^\]]*\/FlateDecode[^\]]*\]|\/FlateDecode\b)/.test(
    dict,
  );
  const isAsciiHex = /\/Filter\s*\/ASCIIHexDecode\b/.test(dict);
  if (isAsciiHex) {
    const hex = rawBytes
      .toString("latin1")
      .replace(/>.*$/, "")
      .replace(/[^0-9a-fA-F]/g, "");
    return Buffer.from(hex.length % 2 === 1 ? `${hex}0` : hex, "hex");
  }
  if (!isFlate) return rawBytes;
  try {
    return inflateSync(rawBytes, { maxOutputLength: MAX_PDF_STREAM_UNCOMPRESSED });
  } catch {
    try {
      return inflateRawSync(rawBytes, {
        maxOutputLength: MAX_PDF_STREAM_UNCOMPRESSED,
      });
    } catch {
      return null;
    }
  }
}

function extractTextFromPdfContentStream(
  content: string,
  cmap?: Map<string, string>,
): string {
  const lines: string[] = [];
  let currentLine = "";

  const pushBreak = () => {
    if (currentLine.trim()) {
      lines.push(currentLine.trim());
    }
    currentLine = "";
  };

  // Scan BT ... ET text blocks
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  let btMatch: RegExpExecArray | null;
  while ((btMatch = btRe.exec(content)) !== null) {
    const block = btMatch[1];
    let i = 0;
    const len = block.length;
    const tokens: Array<{ type: "str" | "hex" | "arr" | "word"; val: string }> = [];

    while (i < len) {
      const ch = block[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "(") {
        let depth = 1;
        let j = i + 1;
        while (j < len && depth > 0) {
          if (block[j] === "\\") {
            j += 2;
            continue;
          }
          if (block[j] === "(") depth += 1;
          else if (block[j] === ")") depth -= 1;
          j += 1;
        }
        tokens.push({ type: "str", val: block.slice(i + 1, j - 1) });
        i = j;
        continue;
      }
      if (ch === "<" && block[i + 1] !== "<") {
        const end = block.indexOf(">", i + 1);
        if (end < 0) break;
        tokens.push({ type: "hex", val: block.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      if (ch === "[") {
        let j = i + 1;
        let arrText = "";
        while (j < len && block[j] !== "]") {
          if (block[j] === "(") {
            let depth = 1;
            let k = j + 1;
            while (k < len && depth > 0) {
              if (block[k] === "\\") {
                k += 2;
                continue;
              }
              if (block[k] === "(") depth += 1;
              else if (block[k] === ")") depth -= 1;
              k += 1;
            }
            arrText += decodePdfLiteralString(block.slice(j + 1, k - 1));
            j = k;
          } else if (block[j] === "<" && block[j + 1] !== "<") {
            const end = block.indexOf(">", j + 1);
            if (end < 0) break;
            arrText += decodePdfHexString(block.slice(j + 1, end), cmap);
            j = end + 1;
          } else if (/[-\d.]/.test(block[j])) {
            let k = j + 1;
            while (k < len && /[\d.]/.test(block[k])) k += 1;
            const kern = Number(block.slice(j, k));
            if (Number.isFinite(kern) && kern < -180) arrText += " ";
            j = k;
          } else {
            j += 1;
          }
        }
        tokens.push({ type: "arr", val: arrText });
        i = j + 1;
        continue;
      }
      // Operator or word
      let j = i + 1;
      while (j < len && !/[\s()<>\[\]\/]/.test(block[j])) j += 1;
      const word = block.slice(i, j);
      if (word === "Tj" || word === "'" || word === '"') {
        if (word === "'" || word === '"') pushBreak();
        const prev = tokens[tokens.length - 1];
        if (prev?.type === "str") currentLine += decodePdfLiteralString(prev.val);
        else if (prev?.type === "hex")
          currentLine += decodePdfHexString(prev.val, cmap);
        tokens.length = 0;
      } else if (word === "TJ") {
        const prev = tokens[tokens.length - 1];
        if (prev?.type === "arr") currentLine += prev.val;
        tokens.length = 0;
      } else if (word === "T*" || word === "Td" || word === "TD" || word === "Tm") {
        pushBreak();
        tokens.length = 0;
      } else {
        tokens.push({ type: "word", val: word });
      }
      i = j;
    }
    pushBreak();
  }

  return cleanText(lines.join("\n"));
}

function ingestPdf(filename: string, buf: Buffer): IngestedDocument {
  const headerSlice = buf.subarray(0, 1024).toString("latin1");
  if (!headerSlice.includes("%PDF-")) {
    throw new DocumentIngestError(
      "corrupt_file",
      400,
      "Invalid PDF file: missing %PDF- header.",
    );
  }

  const rawLatin1 = buf.toString("latin1");

  // Extract metadata /Title
  let title: string | undefined;
  const titleLiteral = /\/Title\s*\(((?:\\.|[^\\)]){1,240})\)/.exec(rawLatin1);
  if (titleLiteral) {
    const decoded = cleanText(decodePdfLiteralString(titleLiteral[1]));
    if (decoded) title = decoded;
  } else {
    const titleHex = /\/Title\s*<([0-9a-fA-F]{2,480})>/.exec(rawLatin1);
    if (titleHex) {
      const decoded = cleanText(decodePdfHexString(titleHex[1]));
      if (decoded) title = decoded;
    }
  }

  // Parse numbered PDF indirect objects: `N M obj ... endobj`
  const objRegex = /(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g;
  const objects = new Map<number, { body: string; startIdx: number }>();
  const streamTextByObj = new Map<number, string>();
  const cmap = new Map<string, string>();

  let objMatch: RegExpExecArray | null;
  while ((objMatch = objRegex.exec(rawLatin1)) !== null) {
    const objNum = Number(objMatch[1]);
    const body = objMatch[2];
    objects.set(objNum, { body, startIdx: objMatch.index });

    const streamKw = /\bstream\r?\n/.exec(body);
    if (streamKw) {
      const dict = body.slice(0, streamKw.index);
      const streamRelStart = streamKw.index + streamKw[0].length;
      const endStreamIdx = body.lastIndexOf("endstream");
      if (endStreamIdx > streamRelStart) {
        const absStart = objMatch.index + objMatch[0].indexOf(body) + streamRelStart;
        let absEnd = objMatch.index + objMatch[0].indexOf(body) + endStreamIdx;
        // Trim trailing CR/LF before endstream
        while (absEnd > absStart && (buf[absEnd - 1] === 0x0a || buf[absEnd - 1] === 0x0d)) {
          absEnd -= 1;
        }
        const rawStream = buf.subarray(absStart, absEnd);
        const decompressed = decompressPdfStream(dict, rawStream);
        if (decompressed) {
          const decodedLatin = decompressed.toString("latin1");
          if (decodedLatin.includes("beginbfchar") || decodedLatin.includes("beginbfrange")) {
            parseToUnicodeCMap(decodedLatin, cmap);
          }
          streamTextByObj.set(objNum, decodedLatin);
        }
      }
    }
  }

  // Map /Type /Page objects to their /Contents streams
  const pageEntries: Array<{ pageNumber: number; text: string }> = [];
  for (const [, { body }] of objects) {
    if (!/\/Type\s*\/Page\b(?!s)/.test(body)) continue;
    const refs: number[] = [];
    const singleRef = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(body);
    if (singleRef) {
      refs.push(Number(singleRef[1]));
    } else {
      const arrRef = /\/Contents\s*\[([\s\S]*?)\]/.exec(body);
      if (arrRef) {
        const rRe = /(\d+)\s+\d+\s+R/g;
        let rm: RegExpExecArray | null;
        while ((rm = rRe.exec(arrRef[1])) !== null) refs.push(Number(rm[1]));
      }
    }
    const pageParts: string[] = [];
    for (const refId of refs) {
      const st = streamTextByObj.get(refId);
      if (st) {
        const extracted = extractTextFromPdfContentStream(st, cmap);
        if (extracted) pageParts.push(extracted);
      }
    }
    pageEntries.push({
      pageNumber: pageEntries.length + 1,
      text: cleanText(pageParts.join("\n")),
    });
    if (pageEntries.length >= MAX_PDF_PAGES_PARSED) break;
  }

  // Fallback if PDF uses compressed object streams without explicit /Type /Page objects
  if (pageEntries.length === 0) {
    let idx = 0;
    for (const [, st] of streamTextByObj) {
      if (!st.includes("BT")) continue;
      const extracted = extractTextFromPdfContentStream(st, cmap);
      if (extracted) {
        idx += 1;
        pageEntries.push({ pageNumber: idx, text: extracted });
        if (pageEntries.length >= MAX_PDF_PAGES_PARSED) break;
      }
    }
  }

  const countMatch = /\/Type\s*\/Pages[\s\S]*?\/Count\s+(\d+)/.exec(rawLatin1);
  const declaredPages = countMatch ? Number(countMatch[1]) : 0;
  const pageCount = Math.max(pageEntries.length, declaredPages, 1);

  const nonEmptyChars = pageEntries.reduce((acc, p) => acc + p.text.length, 0);
  const isLikelyScanned = nonEmptyChars < 12;
  const warnings: string[] = [];

  let digest: string;
  if (isLikelyScanned) {
    warnings.push(
      "This PDF appears to contain scanned images without a selectable text layer. Consider running OCR or attaching page screenshots.",
    );
    digest = `[PDF: ${filename} (${pageCount} ${pageCount === 1 ? "page" : "pages"}) — No selectable text layer detected; likely scanned images.]`;
  } else {
    const sections = pageEntries
      .filter((p) => p.text.length > 0)
      .map((p) => `## Page ${p.pageNumber}\n${p.text}`);
    digest = cleanText(
      [title ? `# ${title}` : `# PDF: ${filename}`, ...sections].join("\n\n"),
    );
  }

  const truncated =
    digest.length > MAX_PROMPT_DIGEST_CHARS || pageCount > MAX_PDF_PAGES_PARSED;

  return {
    kind: "pdf",
    filename,
    mimeType: MIME_BY_EXT[".pdf"],
    sizeBytes: buf.byteLength,
    pageOrSheetCount: pageCount,
    summaryLabel: `${pageCount} ${pageCount === 1 ? "page" : "pages"}${isLikelyScanned ? " · scanned/no text" : ""}`,
    title: title || filename.replace(/\.pdf$/i, ""),
    promptDigest: digest.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables: [],
    pages: pageEntries,
    ...(isLikelyScanned ? { isLikelyScanned: true } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    truncated,
  };
}

// --- 6. Plain Text / Markdown / JSON / Code ---

function ingestPlainText(
  filename: string,
  buf: Buffer,
  kind: "markdown" | "text" | "json" | "code",
  mimeType: string,
): IngestedDocument {
  const raw = cleanText(buf.toString("utf8"));
  const lines = raw ? raw.split("\n") : [];
  const headings =
    kind === "markdown"
      ? lines
          .filter((l) => /^#{1,6}\s+/.test(l))
          .map((l) => l.replace(/^#{1,6}\s+/, "").trim())
      : [];
  const tables: IngestedTable[] = [];

  // If JSON is an array of flat objects, also expose as a structured IngestedTable!
  if (kind === "json") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every((it) => it && typeof it === "object" && !Array.isArray(it))
      ) {
        const keySet = new Set<string>();
        for (const item of parsed.slice(0, 50) as Record<string, unknown>[]) {
          for (const k of Object.keys(item)) keySet.add(k);
        }
        const headers = Array.from(keySet).slice(0, MAX_COLUMNS_PER_TABLE);
        const rows = (parsed as Record<string, unknown>[]).map((item) =>
          headers.map((h) => {
            const v = item[h];
            if (
              typeof v === "string" ||
              typeof v === "number" ||
              typeof v === "boolean" ||
              v === null
            ) {
              return v;
            }
            return v === undefined ? null : JSON.stringify(v);
          }),
        );
        tables.push(buildIngestedTable(filename.replace(/\.json$/i, ""), headers, rows));
      }
    } catch {
      /* treat as raw JSON text */
    }
  }

  const truncated = raw.length > MAX_PROMPT_DIGEST_CHARS;
  return {
    kind,
    filename,
    mimeType,
    sizeBytes: buf.byteLength,
    pageOrSheetCount: Math.max(1, Math.ceil(lines.length / 60)),
    summaryLabel: `${lines.length} lines`,
    title: headings[0] || filename,
    promptDigest: raw.slice(0, MAX_PROMPT_DIGEST_CHARS),
    tables,
    ...(headings.length > 0 ? { headings } : {}),
    truncated,
  };
}

// --- Public Entry Points ---

export function ingestDocumentBuffer(opts: {
  filename: string;
  mimeType?: string;
  buffer: Buffer;
}): IngestedDocument {
  const filename = sanitizeFilename(opts.filename);
  const buf = opts.buffer;
  if (!Buffer.isBuffer(buf) || buf.byteLength === 0) {
    throw new DocumentIngestError("invalid_input", 400, "Document content is empty.");
  }
  if (buf.byteLength > MAX_DOCUMENT_INGEST_BYTES) {
    throw new DocumentIngestError(
      "too_large",
      413,
      `Document exceeds maximum size limit (${Math.round(MAX_DOCUMENT_INGEST_BYTES / (1024 * 1024))} MB).`,
    );
  }
  const kind = detectDocumentKind(filename, opts.mimeType);
  if (!kind) {
    throw new DocumentIngestError(
      "unsupported_format",
      400,
      `Unsupported document format for "${filename}". Supported: .pdf, .docx, .xlsx, .pptx, .csv, .tsv, .md, .txt, .json, and code files.`,
    );
  }

  const mimeType =
    opts.mimeType?.trim() ||
    MIME_BY_EXT[extname(filename).toLowerCase()] ||
    "application/octet-stream";

  switch (kind) {
    case "pdf":
      return ingestPdf(filename, buf);
    case "docx":
      return ingestDocx(filename, buf);
    case "xlsx":
      return ingestXlsx(filename, buf);
    case "pptx":
      return ingestPptx(filename, buf);
    case "csv":
    case "tsv":
      return ingestDelimited(filename, buf, kind);
    case "markdown":
    case "text":
    case "json":
    case "code":
      return ingestPlainText(filename, buf, kind, mimeType);
  }
}

/**
 * Safely ingests a rich document (.pdf, .docx, .xlsx, .pptx, .csv, .tsv, .md, .txt, etc.)
 * located strictly inside a user-authorized linked folder (`allowedLocalDirs`),
 * enforcing `realpath` containment, symlink escape rejection, and sensitive path redlines.
 */
export function ingestLinkedFolderDocument(opts: {
  rawPath: string;
  rootDir?: string;
  allowedLocalDirs: readonly string[];
}): IngestedDocument {
  const resolved = resolveScopedLocalPath({
    rawPath: opts.rawPath,
    rootDir: opts.rootDir,
    allowedLocalDirs: opts.allowedLocalDirs,
    requireWritableExtension: false,
  });
  if (!resolved.ok) {
    throw new DocumentIngestError("policy_denied", 403, resolved.reason);
  }
  if (!resolved.exists || resolved.isDirectory) {
    throw new DocumentIngestError(
      "invalid_input",
      404,
      "Requested document does not exist or is a directory.",
    );
  }
  const st = statSync(resolved.targetPath);
  if (st.size > MAX_DOCUMENT_INGEST_BYTES) {
    throw new DocumentIngestError(
      "too_large",
      413,
      `File exceeds maximum document ingestion limit (${Math.round(MAX_DOCUMENT_INGEST_BYTES / (1024 * 1024))} MB).`,
    );
  }
  const buffer = readFileSync(resolved.targetPath);
  return ingestDocumentBuffer({
    filename: basename(resolved.targetPath),
    buffer,
  });
}
