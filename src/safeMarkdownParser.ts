export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "quote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "hr" }
  | { type: "paragraph"; lines: string[] };

export type InlineMarkdownToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "mark"; value: string }
  | { type: "link"; label: string; href: string };

function sanitizeSource(raw: string): string {
  return raw
    .replace(/\0/g, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, (ch) =>
      ch === "\n" || ch === "\r" || ch === "\t" ? ch : "",
    )
    .replace(/\r\n?/g, "\n");
}

export function isSafeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    /* ignore invalid URLs */
  }
  return null;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, "")))
  );
}

export function parseRichMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = sanitizeSource(raw).split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const fence = trimmed.match(/^```([a-zA-Z0-9_-]{0,24})/);
    if (fence) {
      const codeLang = fence[1] || "";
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

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4,
        text: heading[2].replace(/\s+#+\s*$/, "").trim(),
      });
      i++;
      continue;
    }

    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", lines: qLines });
      continue;
    }

    if (/^(?:[-*+•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^(?:[-*+•])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[-*+•])\s+/, ""));
        i++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (/^\d+[.、]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.、]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.、]\s+/, ""));
        i++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(?:```|#{1,4}\s+|>|(?:[-*+•])\s+|\d+[.、]\s+|(?:-{3,}|\*{3,}|_{3,})$)/.test(
        lines[i].trim(),
      ) &&
      !(
        lines[i].trim().includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length) {
      blocks.push({ type: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}

export function tokenizeRichInlineMarkdown(text: string): InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  const tokenRe =
    /(`[^`\n]{1,320}`|\[([^\]\n]{1,160})\]\(([^)\s\n]{1,512})\)|\*\*([^*\n]{1,600}?)\*\*|==([^=\n]{1,240}?)==|(?<!\*)\*([^*\n]{1,320}?)\*(?!\*))/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      tokens.push({ type: "text", value: text.slice(last, m.index) });
    }
    const full = m[0];
    if (full.startsWith("`")) {
      tokens.push({ type: "code", value: full.slice(1, -1) });
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const safeHref = isSafeHttpUrl(m[3]);
      if (safeHref) {
        tokens.push({ type: "link", label: m[2], href: safeHref });
      } else {
        tokens.push({ type: "text", value: m[2] });
      }
    } else if (m[4] !== undefined) {
      const inner = m[4].trim();
      if (inner) tokens.push({ type: "bold", value: inner });
    } else if (m[5] !== undefined) {
      const inner = m[5].trim();
      if (inner) tokens.push({ type: "mark", value: inner });
    } else if (m[6] !== undefined) {
      const inner = m[6].trim();
      if (inner) tokens.push({ type: "italic", value: inner });
    }
    last = m.index + full.length;
  }

  if (last < text.length) {
    tokens.push({ type: "text", value: text.slice(last) });
  }
  return tokens;
}
