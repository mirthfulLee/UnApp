import { stripControlMarkup } from "./ui/guards.ts";
import type { Row, Spec } from "./studio.ts";

function sanitizeTextContent(raw: string): string {
  return raw.replace(/\0/g, "").replace(/[\p{Cc}\p{Cf}]/gu, (ch) =>
    ch === "\n" || ch === "\r" || ch === "\t" ? ch : "",
  );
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
