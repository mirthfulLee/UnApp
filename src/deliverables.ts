import { isElementNode } from "@openuidev/lang-core";
import type { CanvasTask } from "./model.ts";
import {
  getUnAppOpenUIParser,
  stripOpenUIModeDirective,
  walkOpenUINodes,
} from "./openui/runtime.ts";
import { scrubSensitiveText } from "./shareSnapshot.ts";

// Isomorphic R81 Portable Deliverables contract, capability detector, and canvas extractor.
// ZERO Node or React DOM imports — safe for both browser (`src/`) and Node (`bridge/`).

export const EXPORTABLE_DELIVERABLE_FORMATS = [
  "xlsx",
  "pptx",
  "pdf",
  "md",
  "csv",
] as const;
export type ExportableDeliverableFormat =
  (typeof EXPORTABLE_DELIVERABLE_FORMATS)[number];

export type CanvasExportFormat = "html" | ExportableDeliverableFormat;

export type DeliverableMetricSpec = {
  label: string;
  value: string;
  delta?: string;
  hint?: string;
};

export type DeliverableTableSpec = {
  name: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
};

export type DeliverableSectionSpec = {
  heading: string;
  body: string[];
  bullets?: string[];
};

export type DeliverableSlideSpec = {
  title: string;
  subtitle?: string;
  bullets?: string[];
  metrics?: DeliverableMetricSpec[];
  table?: {
    headers: string[];
    rows: Array<Array<string | number | boolean | null>>;
  };
  notes?: string;
};

export type DeliverablePayload = {
  taskId?: string;
  title: string;
  subtitle?: string;
  format: ExportableDeliverableFormat;
  generatedAt?: string;
  openuiLang?: string;
  markdown?: string;
  metrics?: DeliverableMetricSpec[];
  tables?: DeliverableTableSpec[];
  sections?: DeliverableSectionSpec[];
  slides?: DeliverableSlideSpec[];
};

export type DeliverableArtifactMeta = {
  id: string;
  filename: string;
  format: ExportableDeliverableFormat;
  mimeType: string;
  sizeBytes: number;
  metaLabel: string;
  downloadPath: string;
  createdAt: string;
  expiresAt: string;
  savedPath?: string;
};

export type StructuredCanvasContent = {
  title: string;
  subtitle?: string;
  metrics: DeliverableMetricSpec[];
  tables: DeliverableTableSpec[];
  sections: DeliverableSectionSpec[];
  slides: DeliverableSlideSpec[];
  hasStructuredTableData: boolean;
  hasMultiBlockOrSections: boolean;
};

export const DELIVERABLE_MIME_TYPES: Record<ExportableDeliverableFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

function unwrapElementArray(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (isElementNode(item)) {
      out.push((item.props ?? {}) as Record<string, unknown>);
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      out.push(item as Record<string, unknown>);
    }
  }
  return out;
}

function parseMarkdownTables(markdown: string): DeliverableTableSpec[] {
  const lines = markdown.split(/\r?\n/);
  const tables: DeliverableTableSpec[] = [];
  let i = 0;
  while (i < lines.length - 1) {
    const headerLine = lines[i].trim();
    const sepLine = lines[i + 1].trim();
    if (
      headerLine.includes("|") &&
      /^\|?[\s:-]+\|[\s|:-]*$/.test(sepLine)
    ) {
      const splitRow = (line: string) =>
        line
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => scrubSensitiveText(c.trim()));
      const headers = splitRow(headerLine).filter((_, idx, arr) =>
        arr.length > 1 || arr[idx] !== "",
      );
      const rows: Array<Array<string | number | boolean | null>> = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().includes("|")) {
        const rawRow = splitRow(lines[j].trim());
        if (rawRow.some((c) => c !== "")) {
          rows.push(
            headers.map((_, colIdx) => {
              const cell = rawRow[colIdx] ?? "";
              const num = Number(cell.replace(/[,¥$€£%\s]/g, ""));
              if (
                cell !== "" &&
                /^[¥$€£+-]?[\d,.]+%?$/.test(cell) &&
                Number.isFinite(num)
              ) {
                return num;
              }
              return cell;
            }),
          );
        }
        j += 1;
      }
      if (headers.length >= 2 && rows.length > 0) {
        tables.push({
          name: `Table ${tables.length + 1}`,
          headers,
          rows,
        });
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return tables;
}

function parseMarkdownSections(markdown: string): {
  headingCount: number;
  sections: DeliverableSectionSpec[];
} {
  const lines = markdown.split(/\r?\n/);
  const sections: DeliverableSectionSpec[] = [];
  let headingCount = 0;
  let current: DeliverableSectionSpec | null = null;
  let inCode = false;

  const ensureCurrent = () => {
    if (!current) {
      current = { heading: "Overview", body: [], bullets: [] };
      sections.push(current);
    }
    return current;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      ensureCurrent().body.push(scrubSensitiveText(rawLine));
      continue;
    }
    const hm = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (hm) {
      headingCount += 1;
      current = {
        heading: scrubSensitiveText(hm[2]),
        body: [],
        bullets: [],
      };
      sections.push(current);
      continue;
    }
    // Skip raw markdown table lines (captured separately in tables)
    if (trimmed.includes("|") && /^\|?.+\|.+\|?$/.test(trimmed)) continue;
    const bm = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bm) {
      const sec = ensureCurrent();
      sec.bullets = sec.bullets ?? [];
      sec.bullets.push(scrubSensitiveText(bm[1].replace(/\*\*/g, "")));
      continue;
    }
    if (trimmed) {
      ensureCurrent().body.push(scrubSensitiveText(trimmed.replace(/\*\*/g, "")));
    }
  }

  return {
    headingCount,
    sections: sections.filter(
      (s) => s.body.length > 0 || (s.bullets && s.bullets.length > 0),
    ),
  };
}

/**
 * Extracts structured metrics, tables, narrative sections, and presentation slides
 * from either an OpenUI Lang 1.0 program, Markdown text, or a CanvasTask.
 */
export function extractStructuredDeliverableFromCanvas(input: {
  title?: string;
  subtitle?: string;
  openuiProgram?: string;
  openuiLang?: string;
  markdown?: string;
}): StructuredCanvasContent {
  const program = stripOpenUIModeDirective(
    input.openuiProgram ?? input.openuiLang ?? "",
  ).trim();
  const markdown = stripOpenUIModeDirective(input.markdown ?? "").trim();

  let title = scrubSensitiveText(input.title || "");
  let subtitle = input.subtitle ? scrubSensitiveText(input.subtitle) : undefined;
  const metrics: DeliverableMetricSpec[] = [];
  const tables: DeliverableTableSpec[] = [];
  const sections: DeliverableSectionSpec[] = [];
  let visualBlockCount = 0;
  let hasStructuredTableData = false;

  if (program) {
    const parsed = getUnAppOpenUIParser().parse(program);
    if (parsed.root) {
      walkOpenUINodes(parsed.root, (el) => {
        const p = (el.props ?? {}) as Record<string, unknown>;
        switch (el.typeName) {
          case "Canvas": {
            if (!title && typeof p.title === "string") {
              title = scrubSensitiveText(p.title);
            }
            if (!subtitle && typeof p.subtitle === "string") {
              subtitle = scrubSensitiveText(p.subtitle);
            }
            break;
          }
          case "MetricBento": {
            const list = unwrapElementArray(p.metrics);
            if (list.length > 0) visualBlockCount += 1;
            for (const m of list) {
              if (typeof m.label === "string" && m.value !== undefined) {
                metrics.push({
                  label: scrubSensitiveText(m.label),
                  value: scrubSensitiveText(String(m.value)),
                  ...(typeof m.delta === "string"
                    ? { delta: scrubSensitiveText(m.delta) }
                    : {}),
                  ...(typeof m.hint === "string"
                    ? { hint: scrubSensitiveText(m.hint) }
                    : {}),
                });
              }
            }
            if (list.length >= 2) hasStructuredTableData = true;
            break;
          }
          case "DataTable": {
            const cols = Array.isArray(p.columns)
              ? p.columns.map((c) => scrubSensitiveText(String(c)))
              : [];
            const rawRows = Array.isArray(p.rows) ? p.rows : [];
            const rows: Array<Array<string | number | boolean | null>> = [];
            for (const r of rawRows) {
              if (!Array.isArray(r)) continue;
              rows.push(
                r.map((cell) => {
                  if (
                    typeof cell === "number" ||
                    typeof cell === "boolean" ||
                    cell === null
                  ) {
                    return cell;
                  }
                  return scrubSensitiveText(String(cell ?? ""));
                }),
              );
            }
            if (cols.length > 0) {
              visualBlockCount += 1;
              hasStructuredTableData = true;
              tables.push({
                name:
                  typeof p.title === "string" && p.title.trim()
                    ? scrubSensitiveText(p.title)
                    : `Table ${tables.length + 1}`,
                headers: cols,
                rows,
              });
            }
            break;
          }
          case "ComparisonArena": {
            const items = unwrapElementArray(p.items);
            if (items.length > 0) {
              visualBlockCount += 1;
              hasStructuredTableData = true;
              const specKeys = new Set<string>();
              const ratingDims = new Set<string>();
              for (const it of items) {
                for (const sp of unwrapElementArray(it.specs)) {
                  if (typeof sp.label === "string") specKeys.add(sp.label.trim());
                }
                for (const rt of unwrapElementArray(it.ratings)) {
                  if (typeof rt.dimension === "string") {
                    ratingDims.add(rt.dimension.trim());
                  }
                }
              }
              const specList = Array.from(specKeys).slice(0, 6);
              const ratingList = Array.from(ratingDims).slice(0, 4);
              const headers = [
                "Name",
                "Badge",
                ...specList,
                ...ratingList,
                "Pros",
                "Tradeoffs",
              ];
              const rows = items.map((it) => {
                const spMap = new Map<string, string>();
                for (const sp of unwrapElementArray(it.specs)) {
                  if (typeof sp.label === "string") {
                    spMap.set(sp.label.trim(), scrubSensitiveText(String(sp.value ?? "")));
                  }
                }
                const rtMap = new Map<string, number>();
                for (const rt of unwrapElementArray(it.ratings)) {
                  if (typeof rt.dimension === "string" && typeof rt.score === "number") {
                    rtMap.set(rt.dimension.trim(), rt.score);
                  }
                }
                const pros = Array.isArray(it.pros)
                  ? it.pros.map((x) => scrubSensitiveText(String(x))).join("; ")
                  : "";
                const tradeoffs = Array.isArray(it.tradeoffs)
                  ? it.tradeoffs.map((x) => scrubSensitiveText(String(x))).join("; ")
                  : "";
                return [
                  scrubSensitiveText(String(it.name ?? "")),
                  scrubSensitiveText(String(it.badge ?? "")),
                  ...specList.map((k) => spMap.get(k) ?? ""),
                  ...ratingList.map((d) => rtMap.get(d) ?? null),
                  pros,
                  tradeoffs,
                ];
              });
              tables.push({
                name: "Comparison",
                headers,
                rows,
              });
            }
            break;
          }
          case "ScenarioPicks": {
            const picks = unwrapElementArray(p.picks);
            if (picks.length > 0) {
              visualBlockCount += 1;
              hasStructuredTableData = true;
              tables.push({
                name: "Scenario Picks",
                headers: ["Scenario", "Winner", "Metric", "Verdict"],
                rows: picks.map((pk) => [
                  scrubSensitiveText(String(pk.scenario ?? "")),
                  scrubSensitiveText(String(pk.winnerName ?? "")),
                  scrubSensitiveText(String(pk.metric ?? "")),
                  scrubSensitiveText(String(pk.verdict ?? "")),
                ]),
              });
            }
            break;
          }
          case "Checklist": {
            const items = unwrapElementArray(p.items);
            if (items.length > 0) {
              visualBlockCount += 1;
              hasStructuredTableData = true;
              tables.push({
                name:
                  typeof p.title === "string" && p.title.trim()
                    ? scrubSensitiveText(p.title)
                    : "Checklist",
                headers: ["Item", "Done", "Notes"],
                rows: items.map((it) => [
                  scrubSensitiveText(String(it.label ?? "")),
                  Boolean(it.defaultChecked),
                  scrubSensitiveText(String(it.hint ?? "")),
                ]),
              });
            }
            break;
          }
          case "Chart": {
            const labels = Array.isArray(p.labels)
              ? p.labels.map((l) => scrubSensitiveText(String(l)))
              : [];
            const series = unwrapElementArray(p.series);
            if (labels.length > 0 && series.length > 0) {
              visualBlockCount += 1;
              hasStructuredTableData = true;
              const headers = [
                "Category",
                ...series.map((s, idx) =>
                  typeof s.name === "string" ? scrubSensitiveText(s.name) : `Series ${idx + 1}`,
                ),
              ];
              const rows = labels.map((lbl, rowIdx) => [
                lbl,
                ...series.map((s) => {
                  const vals = Array.isArray(s.values) ? s.values : [];
                  const v = vals[rowIdx];
                  return typeof v === "number" && Number.isFinite(v) ? v : null;
                }),
              ]);
              tables.push({
                name:
                  typeof p.title === "string" && p.title.trim()
                    ? scrubSensitiveText(p.title)
                    : "Chart Data",
                headers,
                rows,
              });
            }
            break;
          }
          case "Timeline": {
            const steps = unwrapElementArray(p.steps);
            if (steps.length > 0) {
              visualBlockCount += 1;
              sections.push({
                heading:
                  typeof p.title === "string" && p.title.trim()
                    ? scrubSensitiveText(p.title)
                    : "Timeline",
                body: [],
                bullets: steps.map((st) =>
                  [st.phase, st.title, st.summary]
                    .filter((x) => typeof x === "string" && x.trim())
                    .map((x) => scrubSensitiveText(String(x)))
                    .join(" — "),
                ),
              });
            }
            break;
          }
          case "Callout": {
            if (typeof p.text === "string" && p.text.trim()) {
              visualBlockCount += 1;
              sections.push({
                heading:
                  typeof p.title === "string" && p.title.trim()
                    ? scrubSensitiveText(p.title)
                    : "Key Takeaway",
                body: [scrubSensitiveText(p.text)],
              });
            }
            break;
          }
          case "Markdown": {
            if (typeof p.text === "string" && p.text.trim()) {
              visualBlockCount += 1;
              const mdTables = parseMarkdownTables(p.text);
              if (mdTables.length > 0) {
                hasStructuredTableData = true;
                tables.push(...mdTables);
              }
              const mdSecs = parseMarkdownSections(p.text);
              sections.push(...mdSecs.sections);
            }
            break;
          }
          default:
            break;
        }
      });
    }
  }

  let mdHeadingCount = 0;
  if (markdown) {
    const mdTables = parseMarkdownTables(markdown);
    if (mdTables.length > 0) {
      hasStructuredTableData = true;
      tables.push(...mdTables);
    }
    const parsedMd = parseMarkdownSections(markdown);
    mdHeadingCount = parsedMd.headingCount;
    sections.push(...parsedMd.sections);
    if (!title && parsedMd.sections[0]?.heading && parsedMd.sections[0].heading !== "Overview") {
      title = parsedMd.sections[0].heading;
    }
  }

  // If we have metrics but no tables yet, also synthesize a Summary Metrics sheet for xlsx
  if (metrics.length >= 2 && tables.length === 0) {
    tables.push({
      name: "Summary Metrics",
      headers: ["Metric", "Value", "Delta", "Note"],
      rows: metrics.map((m) => [m.label, m.value, m.delta ?? "", m.hint ?? ""]),
    });
  }

  const finalTitle = title || "UnApp Report";

  // Build default clean 16:9 slide deck sequence
  const slides: DeliverableSlideSpec[] = [
    {
      title: finalTitle,
      subtitle: subtitle || "Generated by UnApp Personal Agent",
      notes: "Cover slide generated from UnApp canvas.",
    },
  ];
  if (metrics.length > 0) {
    slides.push({
      title: "Key Metrics & Highlights",
      metrics: metrics.slice(0, 6),
      bullets: sections[0]?.bullets?.slice(0, 4),
    });
  }
  for (const tbl of tables.slice(0, 6)) {
    slides.push({
      title: tbl.name,
      table: {
        headers: tbl.headers.slice(0, 6),
        rows: tbl.rows.slice(0, 8).map((r) => r.slice(0, 6)),
      },
    });
  }
  for (const sec of sections.slice(0, 6)) {
    const bullets = [
      ...(sec.bullets ?? []),
      ...sec.body.filter((b) => b.length > 0),
    ].slice(0, 6);
    if (bullets.length > 0) {
      slides.push({
        title: sec.heading,
        bullets,
      });
    }
  }

  const hasMultiBlockOrSections =
    visualBlockCount >= 2 ||
    tables.length > 0 ||
    metrics.length >= 2 ||
    mdHeadingCount >= 2 ||
    sections.length >= 2;

  return {
    title: finalTitle,
    ...(subtitle ? { subtitle } : {}),
    metrics,
    tables,
    sections,
    slides,
    hasStructuredTableData,
    hasMultiBlockOrSections,
  };
}

/**
 * Smart Format Capability Detection (R81):
 * - Always supports 'html', 'md', 'pdf'.
 * - Includes 'xlsx' & 'csv' ONLY when canvas has structured tabular/comparison/metric/checklist data.
 * - Includes 'pptx' when canvas has structured multi-block OpenUI content or multi-section headings
 *   (omits xlsx/csv/pptx on trivial 2-sentence plain text answers!).
 */
export function detectCanvasExportFormats(
  taskOrInput:
    | Pick<CanvasTask, "title" | "mode" | "openuiProgram" | "markdown">
    | { title?: string; openuiProgram?: string; openuiLang?: string; markdown?: string },
): CanvasExportFormat[] {
  const extracted = extractStructuredDeliverableFromCanvas({
    title: taskOrInput.title,
    openuiProgram:
      "openuiProgram" in taskOrInput ? taskOrInput.openuiProgram : undefined,
    openuiLang: "openuiLang" in taskOrInput ? taskOrInput.openuiLang : undefined,
    markdown: taskOrInput.markdown,
  });

  const formats: CanvasExportFormat[] = ["html", "md", "pdf"];
  if (extracted.hasStructuredTableData) {
    formats.push("xlsx", "csv");
  }
  if (extracted.hasMultiBlockOrSections) {
    formats.push("pptx");
  }
  return formats;
}

export function sanitizeDeliverableFilename(
  rawTitle: string,
  format: ExportableDeliverableFormat,
): string {
  const cleaned = rawTitle
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  const base = cleaned || "unapp-deliverable";
  const ext = `.${format}`;
  return base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`;
}
