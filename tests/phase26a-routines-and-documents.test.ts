import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { buildZipArchive, parseZipArchive, ZipArchiveError } from "../bridge/zipArchive.ts";
import {
  DocumentIngestError,
  ingestDocumentBuffer,
  ingestLinkedFolderDocument,
} from "../bridge/documentIngest.ts";
import {
  readExcerpt,
  resolveWorkspaceRoot,
} from "../bridge/localFiles.ts";
import {
  detectCanvasExportFormats,
  extractStructuredDeliverableFromCanvas,
} from "../src/deliverables.ts";
import {
  buildContentDisposition,
  DeliverableStore,
  generateCsvBuffer,
  generateDeliverableBuffer,
  generateMarkdownBuffer,
  generatePdfBuffer,
  generatePptxBuffer,
  generateXlsxBuffer,
} from "../bridge/deliverables.ts";
import {
  UNAPP_COMPONENT_NAMES,
  unappSpecLibrary,
} from "../src/openui/spec.ts";
import {
  classifyStreamedOutput,
  getUnAppOpenUIParser,
} from "../src/openui/runtime.ts";
import {
  buildOpenUIPrompt,
  STATIC_OPENUI_SYSTEM_PREFIX,
} from "../bridge/openuiPrompt.ts";
import {
  computeNextRoutineRunAt,
  extractRoutineIntent,
  formatRoutineCadence,
  parseRoutineAgentOutput,
  type RoutineSseEvent,
} from "../src/routines.ts";
import {
  RoutineScheduler,
} from "../bridge/routineScheduler.ts";
import { BridgeConcurrencyScheduler } from "../bridge/concurrencyScheduler.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import {
  blankWorkspace,
  UNAPP_WORKSPACE_SCHEMA_VERSION,
  type CanvasTask,
  type Workspace,
} from "../src/model.ts";
import { startDesktopServer } from "../bridge/desktopServer.ts";
import { updateRuntimeSettings } from "../bridge/runtimeConfig.ts";
import { validateIntentPayloadGuards } from "../bridge/http.ts";

// --- Fixture Builders ---

function buildSampleDocxBuffer(): Buffer {
  const docXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>` +
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Q4 Product Strategy</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>Executive summary for UnApp Living Canvas rollout.</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Key Milestones</w:t></w:r></w:p>` +
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Ship Office &amp; PDF ingestion</w:t></w:r></w:p>` +
    `<w:tbl>` +
    `<w:tr><w:tc><w:p><w:r><w:t>Feature</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Score</w:t></w:r></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>R80 Routines</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Bridge</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>95</w:t></w:r></w:p></w:tc></w:tr>` +
    `<w:tr><w:tc><w:p><w:r><w:t>R81 Deliverables</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Engine</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>98</w:t></w:r></w:p></w:tc></w:tr>` +
    `</w:tbl>` +
    `</w:body></w:document>`;
  return buildZipArchive([
    { name: "[Content_Types].xml", data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    { name: "word/document.xml", data: docXml },
  ]);
}

function buildScannedEmptyPdfBuffer(): Buffer {
  // Valid PDF 1.4 with a page that draws an image/rectangle only (no BT/ET text)
  const stream = deflateSync(Buffer.from("q 100 0 0 100 50 50 cm /Im1 Do Q", "latin1"));
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  parts.push(Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "latin1"));
  parts.push(Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n", "latin1"));
  parts.push(Buffer.from("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>\nendobj\n", "latin1"));
  parts.push(Buffer.from(`4 0 obj\n<< /Filter /FlateDecode /Length ${stream.length} >>\nstream\n`, "latin1"));
  parts.push(stream);
  parts.push(Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1"));
  return Buffer.concat(parts);
}

test("R81 Document Ingestion: parses real .docx, .xlsx (multi-sheet + stats + row cap), .pptx (slides + tables + notes), .pdf (FlateDecode + CJK + scanned fallback), and .csv/.tsv", () => {
  // 1. DOCX
  const docxBuf = buildSampleDocxBuffer();
  const docxDoc = ingestDocumentBuffer({
    filename: "q4-strategy.docx",
    buffer: docxBuf,
  });
  assert.equal(docxDoc.kind, "docx");
  assert.equal(docxDoc.title, "Q4 Product Strategy");
  assert.deepEqual(docxDoc.headings, ["Q4 Product Strategy", "Key Milestones"]);
  assert.equal(docxDoc.tables.length, 1);
  assert.deepEqual(docxDoc.tables[0].headers, ["Feature", "Owner", "Score"]);
  assert.equal(docxDoc.tables[0].totalRows, 2);
  assert.equal(docxDoc.tables[0].numericStats[0]?.sum, 193);
  assert.match(docxDoc.promptDigest, /Ship Office & PDF ingestion/);

  // 2. XLSX (multi-sheet + large sheet row cap + stats)
  const bigRows = Array.from({ length: 240 }, (_, i) => [
    `Item ${i + 1}`,
    i + 1,
    i % 2 === 0,
    "2026-12-01",
  ]);
  const { buffer: xlsxBuf } = generateXlsxBuffer({
    title: "Revenue Workbook",
    format: "xlsx",
    tables: [
      {
        name: "Sales",
        headers: ["Product", "Revenue", "Active", "Date"],
        rows: [
          ["Alpha", 1200, true, "2026-12-01"],
          ["Beta", 800, false, "2026-12-02"],
          ["Gamma", 2000, true, "2026-12-03"],
        ],
      },
      {
        name: "LargeLog",
        headers: ["Name", "Amount", "Flag", "Date"],
        rows: bigRows,
      },
    ],
  });
  const xlsxDoc = ingestDocumentBuffer({
    filename: "revenue.xlsx",
    buffer: xlsxBuf,
  });
  assert.equal(xlsxDoc.kind, "xlsx");
  assert.equal(xlsxDoc.pageOrSheetCount, 2);
  assert.equal(xlsxDoc.tables.length, 2);
  assert.equal(xlsxDoc.tables[0].name, "Sales");
  assert.deepEqual(xlsxDoc.tables[0].columnTypes, [
    "string",
    "number",
    "boolean",
    "date",
  ]);
  assert.equal(xlsxDoc.tables[0].numericStats[0]?.column, "Revenue");
  assert.equal(xlsxDoc.tables[0].numericStats[0]?.sum, 4000);
  assert.equal(xlsxDoc.tables[0].numericStats[0]?.avg, 1333.3333);
  assert.equal(xlsxDoc.tables[0].numericStats[0]?.min, 800);
  assert.equal(xlsxDoc.tables[0].numericStats[0]?.max, 2000);
  // Large sheet bounded cleanly to 200 rows while computing stats across all 240 rows
  assert.equal(xlsxDoc.tables[1].totalRows, 240);
  assert.equal(xlsxDoc.tables[1].rows.length, 200);
  assert.equal(xlsxDoc.tables[1].truncated, true);
  assert.equal(xlsxDoc.tables[1].numericStats[0]?.count, 240);
  assert.equal(xlsxDoc.tables[1].numericStats[0]?.sum, (240 * 241) / 2);

  // 3. PPTX (multi-slide + table + speaker notes)
  const { buffer: pptxBuf } = generatePptxBuffer({
    title: "2026 Quarterly Review",
    subtitle: "Executive Deck",
    format: "pptx",
    slides: [
      {
        title: "2026 Quarterly Review",
        subtitle: "Executive Deck",
        notes: "Welcome everyone to Q4 review.",
      },
      {
        title: "Performance Metrics",
        metrics: [
          { label: "ARR", value: "$4.2M", delta: "+32%" },
          { label: "NPS", value: "74" },
        ],
        bullets: ["Enterprise adoption doubled", "Zero downtime in Q4"],
        notes: "Highlight enterprise retention.",
      },
      {
        title: "Regional Breakdown",
        table: {
          headers: ["Region", "Deals", "Revenue"],
          rows: [
            ["APAC", 18, 1200000],
            ["EMEA", 14, 950000],
          ],
        },
      },
    ],
  });
  const pptxDoc = ingestDocumentBuffer({
    filename: "q4-review.pptx",
    buffer: pptxBuf,
  });
  assert.equal(pptxDoc.kind, "pptx");
  assert.equal(pptxDoc.pageOrSheetCount, 3);
  assert.equal(pptxDoc.slides?.length, 3);
  assert.equal(pptxDoc.slides?.[0].title, "2026 Quarterly Review");
  assert.match(pptxDoc.slides?.[0].notes ?? "", /Welcome everyone/);
  assert.equal(pptxDoc.slides?.[1].title, "Performance Metrics");
  assert.ok(
    pptxDoc.slides?.[1].bullets.some((b) => b.includes("Enterprise adoption doubled")),
  );
  assert.match(pptxDoc.slides?.[1].notes ?? "", /Highlight enterprise retention/);
  assert.equal(pptxDoc.tables.length, 1);
  assert.deepEqual(pptxDoc.tables[0].headers, ["Region", "Deals", "Revenue"]);
  assert.equal(pptxDoc.tables[0].numericStats.find((s) => s.column === "Revenue")?.sum, 2150000);

  // 4. PDF (FlateDecode + ASCII + CJK Unicode + pagination)
  const { buffer: pdfBuf } = generatePdfBuffer({
    title: "季度产品分析报告 Q4 Report",
    subtitle: "UnApp 自动化文档测试",
    format: "pdf",
    metrics: [{ label: "月活增长", value: "+42%" }],
    sections: [
      {
        heading: "核心结论 Summary",
        body: ["这是中文段落测试 with English words and 12345 numbers."],
        bullets: ["支持多格式导入", "支持便携导出"],
      },
    ],
  });
  const pdfDoc = ingestDocumentBuffer({
    filename: "report.pdf",
    buffer: pdfBuf,
  });
  assert.equal(pdfDoc.kind, "pdf");
  assert.equal(pdfDoc.pageOrSheetCount, 1);
  assert.equal(pdfDoc.isLikelyScanned, undefined);
  assert.match(pdfDoc.title ?? "", /季度产品分析报告/);
  assert.match(pdfDoc.promptDigest, /核心结论 Summary/);
  assert.match(pdfDoc.promptDigest, /这是中文段落测试/);

  // 5. Scanned PDF without text layer -> graceful warning
  const scannedDoc = ingestDocumentBuffer({
    filename: "scan.pdf",
    buffer: buildScannedEmptyPdfBuffer(),
  });
  assert.equal(scannedDoc.kind, "pdf");
  assert.equal(scannedDoc.isLikelyScanned, true);
  assert.ok((scannedDoc.warnings?.length ?? 0) > 0);
  assert.match(scannedDoc.promptDigest, /No selectable text layer/i);

  // 6. TSV with UTF-8 BOM
  const tsvDoc = ingestDocumentBuffer({
    filename: "metrics.tsv",
    buffer: Buffer.from("\uFEFFCity\tUsers\nShanghai\t120\nTokyo\t180\n", "utf8"),
  });
  assert.equal(tsvDoc.kind, "tsv");
  assert.equal(tsvDoc.tables[0].numericStats[0]?.sum, 300);
});

test("R81 Security Guards: rejects zip bombs, ZIP traversal, XML XXE entities, and linkedFolder symlink/path traversal", () => {
  // 1. Zip bomb (tiny compressed payload expanding past maxTotalUncompressedBytes)
  const hugeZeros = Buffer.alloc(2 * 1024 * 1024, 0x41);
  const bombZip = buildZipArchive([{ name: "word/document.xml", data: hugeZeros }]);
  assert.throws(
    () =>
      parseZipArchive(bombZip, {
        maxTotalUncompressedBytes: 512 * 1024,
        maxEntryUncompressedBytes: 512 * 1024,
      }),
    (err: unknown) => err instanceof ZipArchiveError && err.code === "zip_bomb",
  );

  // 2. Entry count cap
  const manyZip = buildZipArchive(
    Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, data: "hi" })),
  );
  assert.throws(
    () => parseZipArchive(manyZip, { maxEntries: 5 }),
    (err: unknown) => err instanceof ZipArchiveError && err.code === "too_many_entries",
  );

  // 3. XXE / ENTITY rejection in OOXML
  const xxeDocx = buildZipArchive([
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
  assert.throws(
    () => ingestDocumentBuffer({ filename: "evil.docx", buffer: xxeDocx }),
    (err: unknown) => err instanceof DocumentIngestError && err.code === "xml_unsafe",
  );

  // 4. Linked folder traversal, symlink escape, sensitive file, and valid localFiles.readExcerpt on .docx
  const rootDir = mkdtempSync(join(tmpdir(), "unapp-r81-linked-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "unapp-r81-outside-"));
  try {
    writeFileSync(join(rootDir, "brief.docx"), buildSampleDocxBuffer());
    writeFileSync(join(rootDir, ".env"), "SECRET=123");
    writeFileSync(join(outsideDir, "secret.txt"), "OUTSIDE_SECRET");
    symlinkSync(join(outsideDir, "secret.txt"), join(rootDir, "escape.txt"));

    // Valid linked folder docx read
    const okDoc = ingestLinkedFolderDocument({
      rawPath: "brief.docx",
      allowedLocalDirs: [rootDir],
    });
    assert.equal(okDoc.kind, "docx");
    assert.equal(okDoc.title, "Q4 Product Strategy");

    // localFiles.readExcerpt natively reads .docx inside authorized workspace
    const lfCtx = resolveWorkspaceRoot(rootDir, rootDir);
    const excerpt = readExcerpt(lfCtx, { path: "brief.docx" });
    assert.match(excerpt.content, /Q4 Product Strategy/);
    assert.equal(excerpt.documentMeta?.kind, "docx");

    // Traversal blocked
    assert.throws(
      () =>
        ingestLinkedFolderDocument({
          rawPath: "../outside/secret.txt",
          allowedLocalDirs: [rootDir],
        }),
      (err: unknown) => err instanceof DocumentIngestError && err.code === "policy_denied",
    );

    // Symlink escape blocked
    assert.throws(
      () =>
        ingestLinkedFolderDocument({
          rawPath: "escape.txt",
          allowedLocalDirs: [rootDir],
        }),
      (err: unknown) => err instanceof DocumentIngestError && err.code === "policy_denied",
    );

    // Sensitive file (.env) blocked
    assert.throws(
      () =>
        ingestLinkedFolderDocument({
          rawPath: ".env",
          allowedLocalDirs: [rootDir],
        }),
      (err: unknown) => err instanceof DocumentIngestError && err.code === "policy_denied",
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("R81 Portable Deliverables: smart detectCanvasExportFormats, OOXML/PDF/MD/CSV generators, RFC 5987 headers, DeliverableCard spec & prompt rules", () => {
  // 1. Trivial 2-sentence plain text -> ONLY html, md, pdf (NO xlsx, csv, pptx!)
  const trivialFormats = detectCanvasExportFormats({
    title: "Quick Answer",
    mode: "markdown",
    markdown: "Tokyo is the capital of Japan. Its population exceeds 14 million.",
  });
  assert.deepEqual(trivialFormats, ["html", "md", "pdf"]);

  // 2. Multi-section Markdown without tables -> html, md, pdf, pptx (NO xlsx/csv!)
  const multiSecFormats = detectCanvasExportFormats({
    title: "Architecture Notes",
    mode: "markdown",
    markdown: "## Context\nBackground details.\n\n## Decision\nWe chose pure TypeScript.",
  });
  assert.deepEqual(multiSecFormats, ["html", "md", "pdf", "pptx"]);

  // 3. Rich OpenUI Canvas with MetricBento + DataTable + ComparisonArena -> all formats!
  const openuiProgram = [
    'root = Canvas("EV Shortlist", [kpis, tbl], "2026 commuter comparison", "ocean-indigo")',
    'kpis = MetricBento([Metric("Top Range", "610 km"), Metric("Best Value", "¥149,800")])',
    'tbl = DataTable(["Model", "Price", "Range"], [["Model A", 179800, 610], ["Model B", 149800, 520]], "Specs")',
  ].join("\n");
  const richFormats = detectCanvasExportFormats({
    title: "EV Shortlist",
    mode: "openui",
    openuiProgram,
  });
  assert.deepEqual(richFormats, ["html", "md", "pdf", "xlsx", "csv", "pptx"]);

  // 4. Extract structured deliverable from OpenUI canvas and generate all 5 formats
  const extracted = extractStructuredDeliverableFromCanvas({
    title: "EV Shortlist",
    openuiProgram,
  });
  assert.equal(extracted.metrics.length, 2);
  assert.equal(extracted.tables.length, 1);
  assert.equal(extracted.tables[0].rows.length, 2);

  // XLSX structure checks (frozen header row + bold shaded style + auto column width)
  const xlsxRes = generateDeliverableBuffer({
    title: "EV Shortlist",
    format: "xlsx",
    openuiLang: openuiProgram,
  });
  const xlsxEntries = parseZipArchive(xlsxRes.buffer);
  assert.ok(xlsxEntries.has("xl/workbook.xml"));
  assert.ok(xlsxEntries.has("xl/styles.xml"));
  const sheet1Xml = xlsxEntries.get("xl/worksheets/sheet1.xml")!.data.toString("utf8");
  assert.match(sheet1Xml, /state="frozen"/);
  assert.match(sheet1Xml, /customWidth="1"/);
  assert.match(sheet1Xml, /s="1"/);

  // PPTX 16:9 widescreen check
  const pptxRes = generateDeliverableBuffer({
    title: "EV Shortlist",
    format: "pptx",
    openuiLang: openuiProgram,
  });
  const pptxEntries = parseZipArchive(pptxRes.buffer);
  const presXml = pptxEntries.get("ppt/presentation.xml")!.data.toString("utf8");
  assert.match(presXml, /cx="12192000" cy="6858000"/);

  // PDF multi-page check (generate long report -> >1 page)
  const longSections = Array.from({ length: 28 }, (_, i) => ({
    heading: `Section ${i + 1}`,
    body: [
      `Detailed analytical findings for milestone ${i + 1} showing consistent growth across quarters.`,
    ],
  }));
  const pdfRes = generatePdfBuffer({
    title: "Long Annual Report",
    format: "pdf",
    sections: longSections,
  });
  assert.ok(pdfRes.buffer.subarray(0, 8).toString("latin1").startsWith("%PDF-1.4"));
  assert.ok(pdfRes.buffer.toString("latin1").includes("%%EOF"));
  assert.match(pdfRes.metaLabel, /^[2-9]\d* pages$/);

  // Markdown & UTF-8 BOM CSV
  const mdRes = generateMarkdownBuffer({
    title: "EV Shortlist",
    format: "md",
    openuiLang: openuiProgram,
  });
  assert.match(mdRes.buffer.toString("utf8"), /# EV Shortlist/);
  assert.match(mdRes.buffer.toString("utf8"), /\| Model \| Price \| Range \|/);

  const csvRes = generateCsvBuffer({
    title: "EV Shortlist",
    format: "csv",
    tables: [
      {
        name: "Specs",
        headers: ["Model", "Notes"],
        rows: [["Model A", 'Fast, "800V"']],
      },
    ],
  });
  const csvStr = csvRes.buffer.toString("utf8");
  assert.ok(csvStr.startsWith("\uFEFF"), "CSV should start with UTF-8 BOM");
  assert.ok(csvStr.includes('"Fast, ""800V"""'), "CSV should RFC 4180 quote commas & quotes");

  // RFC 5987 UTF-8 Content-Disposition
  const cd = buildContentDisposition("季度分析报告-2026.xlsx");
  assert.match(cd, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
  assert.ok(cd.includes(encodeURIComponent("季度分析报告-2026.xlsx")));

  // DeliverableStore TTL & cleanup
  const store = new DeliverableStore({ maxItems: 2, ttlMs: 1000, cleanupIntervalMs: 60_000 });
  try {
    const a1 = store.create({ title: "One", format: "md", markdown: "Hello 1" });
    const a2 = store.create({ title: "Two", format: "md", markdown: "Hello 2" });
    const a3 = store.create({ title: "Three", format: "md", markdown: "Hello 3" });
    assert.equal(store.size(), 2, "Bounded maxItems evicts oldest");
    assert.equal(store.get(a1.id), null);
    assert.ok(store.get(a2.id));
    assert.ok(store.get(a3.id));
    assert.equal(store.pruneExpired(Date.now() + 5000), 2);
    assert.equal(store.size(), 0);
  } finally {
    store.dispose();
  }

  // DeliverableCard & DeliverableGroup registered in OpenUI spec & parser
  assert.ok(UNAPP_COMPONENT_NAMES.has("DeliverableCard"));
  assert.ok(UNAPP_COMPONENT_NAMES.has("DeliverableGroup"));
  assert.ok(unappSpecLibrary.components["DeliverableCard"]);
  const cardProgram = [
    'root = Canvas("Export Ready", [grp])',
    'grp = DeliverableGroup([c1, c2], "Downloads")',
    'c1 = DeliverableCard("Q4 Budget", "xlsx", "q4-budget.xlsx", "2 sheets · 48 rows", "Full numeric model", "/api/deliverables/dlv_abc123456789/download")',
    'c2 = DeliverableCard("Q4 Deck", "pptx", "q4-deck.pptx", "5 slides", "Executive presentation")',
  ].join("\n");
  const parsedCard = getUnAppOpenUIParser().parse(cardProgram);
  assert.ok(parsedCard.root);
  assert.equal(
    parsedCard.meta.errors.filter((e) => e.severity !== "warning").length,
    0,
  );
  assert.equal(classifyStreamedOutput(cardProgram).kind, "openui");

  // OpenUI system prompt includes R81 & R80 guidance cleanly
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /DeliverableCard/);
  assert.match(STATIC_OPENUI_SYSTEM_PREFIX, /<unapp_no_change\/>/);
  const builtPrompt = buildOpenUIPrompt({
    lang: "zh",
    provider: "codex",
    text: "分析这份财报",
    today: "2026-12-29",
    activePlan: null,
    activeList: null,
    plans: [],
    lists: [],
    attachments: [
      {
        id: "doc_1",
        name: "q4.xlsx",
        kind: "document",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size: 12000,
        truncated: false,
        docKind: "xlsx",
        pageOrSheetCount: 2,
        summaryLabel: "2 sheets · 48 rows",
        promptDigest: "### Table: Sales\nRevenue sum=4000",
      },
    ],
  });
  assert.ok(builtPrompt.fullPrompt.includes("Revenue sum=4000"));
  assert.equal(
    validateIntentPayloadGuards({
      attachments: [
        {
          id: "doc_1",
          name: "q4.xlsx",
          kind: "document",
          mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size: 12000,
          truncated: false,
          docKind: "xlsx",
          promptDigest: "Clean digest",
        },
      ],
    }),
    true,
  );
});

test("R80 Routines Model: bilingual cadence formatter (zero cron), deterministic computeNextRoutineRunAt, and ZH/EN natural-language extraction", () => {
  // Zero cron syntax in formatted labels
  const zhDaily = formatRoutineCadence({ kind: "daily", time: "08:30" }, "zh");
  const enWeekdays = formatRoutineCadence({ kind: "weekdays", time: "09:00" }, "en");
  const zhInterval = formatRoutineCadence({ kind: "interval_hours", hours: 6 }, "zh");
  const enWeekly = formatRoutineCadence({ kind: "weekly", dayOfWeek: 1, time: "10:00" }, "en");
  for (const lbl of [zhDaily, enWeekdays, zhInterval, enWeekly]) {
    assert.ok(!lbl.includes("*"), `Label must not contain cron syntax: ${lbl}`);
  }
  assert.equal(zhDaily, "每天 08:30");
  assert.equal(enWeekdays, "Weekdays at 09:00");
  assert.equal(zhInterval, "每 6 小时");
  assert.equal(enWeekly, "Every Monday at 10:00");

  // Deterministic computeNextRoutineRunAt:
  // 2026-12-25 is Friday! Next weekday at 09:00 UTC after Fri 10:00 UTC must be Mon 2026-12-28T09:00:00.000Z
  const nextWeekday = computeNextRoutineRunAt(
    { kind: "weekdays", time: "09:00" },
    new Date("2026-12-25T10:00:00.000Z"),
    "UTC",
  );
  assert.equal(nextWeekday, "2026-12-28T09:00:00.000Z");

  // Asia/Shanghai (+08:00): 2026-12-29 08:30 CST = 2026-12-29T00:30:00.000Z
  const nextDailyCst = computeNextRoutineRunAt(
    { kind: "daily", time: "08:30" },
    new Date("2026-12-28T23:00:00.000Z"),
    "Asia/Shanghai",
  );
  assert.equal(nextDailyCst, "2026-12-29T00:30:00.000Z");

  // Interval hours
  const nextInterval = computeNextRoutineRunAt(
    { kind: "interval_hours", hours: 6 },
    new Date("2026-12-29T00:00:00.000Z"),
    "UTC",
  );
  assert.equal(nextInterval, "2026-12-29T06:00:00.000Z");

  // Natural-language extraction (ZH & EN)
  const rZhDaily = extractRoutineIntent("每天早上 8:30 更新 AI 新闻简报");
  assert.equal(rZhDaily?.action, "configure");
  if (rZhDaily?.action === "configure") {
    assert.deepEqual(rZhDaily.cadence, { kind: "daily", time: "08:30" });
  }

  const rZhWeekdays = extractRoutineIntent("每个工作日 9:00 汇总我的关注列表");
  assert.equal(rZhWeekdays?.action, "configure");
  if (rZhWeekdays?.action === "configure") {
    assert.deepEqual(rZhWeekdays.cadence, { kind: "weekdays", time: "09:00" });
  }

  const rZhWatch = extractRoutineIntent("每 6 小时盯一下索尼 A7C2 价格，跌破 12000 提醒我");
  assert.equal(rZhWatch?.action, "configure");
  if (rZhWatch?.action === "configure") {
    assert.deepEqual(rZhWatch.cadence, { kind: "interval_hours", hours: 6 });
    assert.match(rZhWatch.condition ?? "", /跌破 12000/);
  }

  const rEnDaily = extractRoutineIntent("every morning at 8:30 refresh my weather dashboard");
  assert.equal(rEnDaily?.action, "configure");
  if (rEnDaily?.action === "configure") {
    assert.deepEqual(rEnDaily.cadence, { kind: "daily", time: "08:30" });
  }

  const rEnWatch = extractRoutineIntent("every 4 hours check if RTX 5090 drops below $1800");
  assert.equal(rEnWatch?.action, "configure");
  if (rEnWatch?.action === "configure") {
    assert.deepEqual(rEnWatch.cadence, { kind: "interval_hours", hours: 4 });
    assert.match(rEnWatch.condition ?? "", /RTX 5090 drops below \$1800/i);
  }

  assert.equal(extractRoutineIntent("暂停定时更新")?.action, "pause");
  assert.equal(extractRoutineIntent("取消这个监控任务")?.action, "cancel");
  assert.equal(extractRoutineIntent("pause routine")?.action, "pause");
  assert.equal(extractRoutineIntent("stop watching")?.action, "cancel");
  assert.equal(extractRoutineIntent("What is the capital of France?"), null);

  // Structured agent output no-op parsing
  const noOp = parseRoutineAgentOutput(
    '<unapp_no_change reason="Price still ¥13,200 (above ¥12,000 target)"/>',
  );
  assert.equal(noOp.isNoChange, true);
  assert.match(noOp.noChangeReason ?? "", /13,200/);
});

test("R80 RoutineScheduler: SQLite v3 round-trip, Two-Tier No-Op gate (0 mutation), in-place OpenUI refresh + checkpoint + SSE, and strict Tier 0 safety", async () => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-r80-sched-"));
  const dbPath = join(dir, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  const concurrency = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 2 });

  try {
    const ws: Workspace = blankWorkspace();
    assert.equal(ws.schemaVersion, UNAPP_WORKSPACE_SCHEMA_VERSION);
    const initialProgram = [
      'root = Canvas("Sony A7C2 Price Watch", [kpis])',
      'kpis = MetricBento([Metric("Current Price", "¥13,200"), Metric("Target", "¥12,000")])',
    ].join("\n");
    const task: CanvasTask & {
      pin?: { kind: "app" | "task" | "view"; pinnedAt?: number };
      position?: number;
      turns?: Array<{ id: string; user: string; answer: string; at: number; author: string }>;
    } = {
      kind: "canvas",
      id: "task-watch-1",
      title: "Sony A7C2 Price Watch",
      input: "",
      note: "",
      mode: "openui",
      openuiProgram: initialProgram,
      openuiState: { currency: "CNY" },
      pin: { kind: "task", pinnedAt: 1700000000000 },
      position: 1,
      turns: [
        {
          id: "t1",
          user: "Track Sony A7C2 price",
          answer: "Created watcher",
          at: 1700000000000,
          author: "PA",
        },
      ],
    };
    ws.tasks = [task];
    ws.active = task.id;
    const saved = db.writeState({ workspace: ws });
    assert.equal(saved.ok, true);

    let probeFingerprint = "fp_v1";
    let executorCalls = 0;
    let nextExecMode: "no_change" | "update" | "mutation" = "no_change";

    const events: RoutineSseEvent[] = [];
    const scheduler = new RoutineScheduler({
      db,
      concurrencyScheduler: concurrency,
      env: { ...process.env, UNAPP_ROUTINES_DISABLE_TICK: "1" },
      sourceProbe: async () => ({
        fingerprint: probeFingerprint,
        dossierText: `Price snapshot for ${probeFingerprint}`,
      }),
      executor: async () => {
        executorCalls += 1;
        if (nextExecMode === "no_change") {
          return {
            outcome: "updated",
            rawOutput: '<unapp_no_change reason="Price unchanged at ¥13,200"/>',
          };
        }
        if (nextExecMode === "mutation") {
          return {
            outcome: "updated",
            openuiProgram:
              'root = Canvas("Sony A7C2", [ActionConfirmCard("p1", "Post Comment", "Post alert", [])])',
            proposedMutations: [
              {
                toolName: "github.comment_issue",
                args: { repo: "owner/repo", issueNumber: 1, body: "Alert" },
                summary: "Post external GitHub comment",
              },
            ],
          };
        }
        // Targeted OpenUI patch (merged via applyOpenUIPatch / mergeStatements!)
        return {
          outcome: "updated",
          mode: "openui",
          openuiProgram:
            'kpis = MetricBento([Metric("Current Price", "¥11,800", "-¥1,400"), Metric("Target", "¥12,000")])',
          digest: "Price dropped to ¥11,800 (below ¥12,000 target!)",
        };
      },
    });
    scheduler.subscribe((ev) => events.push(ev));

    try {
      // Configure routine & verify SQLite Schema v3 lossless persistence
      const configured = scheduler.configureRoutine(task.id, {
        enabled: true,
        cadence: { kind: "interval_hours", hours: 6 },
        condition: "价格低于 12000 元",
        timezone: "Asia/Shanghai",
      });
      assert.equal(configured.routine?.enabled, true);
      assert.ok(configured.routine?.nextRunAt);

      const reloaded = db.readState({});
      assert.equal(reloaded.legacyReset, undefined);
      const reloadedTask = (reloaded.workspace as Workspace).tasks[0] as CanvasTask;
      assert.equal(reloadedTask.routine?.condition, "价格低于 12000 元");
      assert.equal(reloadedTask.routine?.cadence.kind, "interval_hours");

      // Run 1: Tier 2 Agent No-Op (<unapp_no_change/>) -> ZERO canvas/history mutation!
      const r1 = await scheduler.runRoutineOnce(task.id);
      assert.equal(r1.outcome, "no_change");
      assert.equal(r1.shouldNotify, false);
      assert.equal(executorCalls, 1);
      assert.equal(r1.task.openuiProgram, initialProgram);
      assert.equal((r1.task as typeof task).turns?.length, 1);
      assert.equal(r1.routine.unreadUpdate, undefined);
      assert.equal(r1.routine.lastFingerprint, "fp_v1");

      // Run 2: Tier 1 Source Fingerprint Gate -> skips LLM executor completely!
      const r2 = await scheduler.runRoutineOnce(task.id);
      assert.equal(r2.outcome, "no_change");
      assert.equal(r2.shouldNotify, false);
      assert.equal(executorCalls, 1, "Tier 1 fingerprint match must skip LLM executor");
      assert.equal(r2.task.openuiProgram, initialProgram);
      assert.equal((r2.task as typeof task).turns?.length, 1);

      // Run 3: Meaningful change -> in-place OpenUI patch + checkpoint + turn + SSE notify!
      probeFingerprint = "fp_v2";
      nextExecMode = "update";
      const r3 = await scheduler.runRoutineOnce(task.id);
      assert.equal(r3.outcome, "updated");
      assert.equal(r3.shouldNotify, true);
      assert.equal(executorCalls, 2);
      assert.match(r3.task.openuiProgram ?? "", /¥11,800/);
      assert.match(r3.task.openuiProgram ?? "", /root = Canvas\("Sony A7C2 Price Watch"/);
      assert.deepEqual(r3.task.openuiState, { currency: "CNY" });
      assert.equal((r3.task as typeof task).pin?.kind, "task");
      assert.equal((r3.task as typeof task).turns?.length, 2);
      assert.ok(((r3.task as unknown as { checkpoints?: unknown[] }).checkpoints?.length ?? 0) >= 2);
      assert.equal(r3.routine.unreadUpdate, true);
      assert.match(r3.routine.lastChangeDigest ?? "", /11,800/);

      const updatedEvt = events.find((e) => e.outcome === "updated");
      assert.ok(updatedEvt);
      assert.equal(updatedEvt.shouldNotify, true);
      assert.equal(updatedEvt.taskId, task.id);

      // Acknowledge clears unreadUpdate
      const acked = scheduler.acknowledgeRoutineUpdate(task.id);
      assert.equal(acked.routine?.unreadUpdate, false);

      // Run 4: Strict Tier 0 unattended safety -> suspends as waiting_approval, does NOT mutate canvas!
      probeFingerprint = "fp_v3";
      nextExecMode = "mutation";
      const r4 = await scheduler.runRoutineOnce(task.id);
      assert.equal(r4.outcome, "waiting_approval");
      assert.equal(r4.shouldNotify, true);
      assert.match(r4.task.openuiProgram ?? "", /¥11,800/);
      assert.ok(!(r4.task.openuiProgram ?? "").includes("ActionConfirmCard"));
      assert.equal(r4.routine.lastOutcome, "waiting_approval");
      assert.equal(r4.routine.unreadUpdate, true);
    } finally {
      scheduler.dispose();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Stage 26A End-to-End Isolated HTTP/SSE Bridge: /api/documents/ingest, /api/deliverables/* (policy-gated save & UTF-8 download), and /api/routines/*", async () => {
  const isoDir = mkdtempSync(join(tmpdir(), "unapp-26a-http-"));
  const linkedDir = join(isoDir, "linked");
  const dbPath = join(isoDir, "workspace.sqlite");
  const cfgPath = join(isoDir, "runtime.json");

  const prevEnv = {
    UNAPP_WORKSPACE_DB: process.env.UNAPP_WORKSPACE_DB,
    UNAPP_RUNTIME_CONFIG: process.env.UNAPP_RUNTIME_CONFIG,
    UNAPP_VAULT_DISABLE: process.env.UNAPP_VAULT_DISABLE,
    UNAPP_COMPUTER_USE_MOCK: process.env.UNAPP_COMPUTER_USE_MOCK,
    UNAPP_ROUTINES_DISABLE_TICK: process.env.UNAPP_ROUTINES_DISABLE_TICK,
    UNAPP_ACCESS_TOKEN: process.env.UNAPP_ACCESS_TOKEN,
    UNAPP_PORT: process.env.UNAPP_PORT,
  };

  process.env.UNAPP_WORKSPACE_DB = dbPath;
  process.env.UNAPP_RUNTIME_CONFIG = cfgPath;
  process.env.UNAPP_VAULT_DISABLE = "1";
  process.env.UNAPP_COMPUTER_USE_MOCK = "1";
  process.env.UNAPP_ROUTINES_DISABLE_TICK = "1";
  delete process.env.UNAPP_ACCESS_TOKEN;

  let srv: Awaited<ReturnType<typeof startDesktopServer>> | null = null;
  try {
    writeFileSync(join(isoDir, "dummy.txt"), "ok");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(linkedDir, { recursive: true });
    writeFileSync(join(linkedDir, "plan.docx"), buildSampleDocxBuffer());

    updateRuntimeSettings(
      {
        allowedLocalDirs: [linkedDir],
        executionPolicy: { allowScopedWorkspaceWrites: false },
      },
      process.env,
    );

    // Seed a Canvas task in SQLite for routine & export endpoints
    const seedDb = new WorkspaceDatabase(dbPath);
    const ws = blankWorkspace();
    ws.tasks = [
      {
        kind: "canvas",
        id: "canvas-http-1",
        title: "Daily Market Pulse",
        input: "",
        note: "",
        mode: "openui",
        openuiProgram:
          'root = Canvas("Daily Market Pulse", [MetricBento([Metric("Index", "4,210")])])',
      },
    ];
    ws.active = "canvas-http-1";
    seedDb.writeState({ workspace: ws });
    seedDb.close();

    srv = await startDesktopServer({ port: 0, host: "127.0.0.1" });
    process.env.UNAPP_PORT = String(srv.port);
    const baseHeaders = {
      Origin: srv.url,
      "Sec-Fetch-Site": "same-origin",
      "X-Personal-Agent": "1",
    };

    // 1. POST /api/documents/ingest (base64 .docx)
    const ingestRes = await fetch(`${srv.url}/api/documents/ingest`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "q4-strategy.docx",
        base64: buildSampleDocxBuffer().toString("base64"),
      }),
    });
    assert.equal(ingestRes.status, 200);
    const ingestJson = (await ingestRes.json()) as {
      ok: boolean;
      document: { kind: string; title: string; tables: unknown[] };
    };
    assert.equal(ingestJson.ok, true);
    assert.equal(ingestJson.document.kind, "docx");
    assert.equal(ingestJson.document.title, "Q4 Product Strategy");
    assert.equal(ingestJson.document.tables.length, 1);

    // 2. POST /api/documents/ingest (linked folder relativePath + traversal blocked)
    const linkedRes = await fetch(`${srv.url}/api/documents/ingest`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ relativePath: "plan.docx" }),
    });
    assert.equal(linkedRes.status, 200);
    const badLinkedRes = await fetch(`${srv.url}/api/documents/ingest`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ relativePath: "../dummy.txt" }),
    });
    assert.equal(badLinkedRes.status, 403);

    // 3. POST /api/deliverables/export -> GET /api/deliverables/:id/download
    const exportRes = await fetch(`${srv.url}/api/deliverables/export`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        taskId: "canvas-http-1",
        title: "市场日报",
        format: "xlsx",
      }),
    });
    assert.equal(exportRes.status, 200);
    const exportJson = (await exportRes.json()) as {
      ok: boolean;
      artifact: { id: string; filename: string; downloadPath: string; sizeBytes: number };
    };
    assert.equal(exportJson.ok, true);
    assert.ok(exportJson.artifact.sizeBytes > 200);
    assert.equal(exportJson.artifact.filename, "市场日报.xlsx");

    const dlRes = await fetch(`${srv.url}${exportJson.artifact.downloadPath}`, {
      method: "GET",
      headers: baseHeaders,
    });
    assert.equal(dlRes.status, 200);
    const cdHeader = dlRes.headers.get("content-disposition") ?? "";
    assert.ok(cdHeader.includes("filename*=UTF-8''"));
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(parseZipArchive(dlBuf).has("xl/workbook.xml"));

    // 4. POST /api/deliverables/:id/save-to-folder -> Tier 2 approval when scoped writes disabled
    const saveTier2 = await fetch(
      `${srv.url}/api/deliverables/${exportJson.artifact.id}/save-to-folder`,
      {
        method: "POST",
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: "canvas-http-1", path: "reports/market.xlsx" }),
      },
    );
    assert.equal(saveTier2.status, 200);
    const saveTier2Json = (await saveTier2.json()) as { status: string; tier: number };
    assert.equal(saveTier2Json.status, "requires_approval");
    assert.equal(saveTier2Json.tier, 2);

    // Enable scoped writes -> Tier 1 saves directly into linked folder, then reveal works on loopback!
    updateRuntimeSettings(
      {
        allowedLocalDirs: [linkedDir],
        executionPolicy: { allowScopedWorkspaceWrites: true },
      },
      process.env,
    );
    const saveTier1 = await fetch(
      `${srv.url}/api/deliverables/${exportJson.artifact.id}/save-to-folder`,
      {
        method: "POST",
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: "canvas-http-1", path: "reports/market.xlsx" }),
      },
    );
    assert.equal(saveTier1.status, 200);
    const saveTier1Json = (await saveTier1.json()) as { status: string; tier: number };
    assert.equal(saveTier1Json.status, "executed");
    assert.equal(saveTier1Json.tier, 1);
    assert.equal(existsSync(join(linkedDir, "reports", "market.xlsx")), true);

    const revealRes = await fetch(
      `${srv.url}/api/deliverables/${exportJson.artifact.id}/reveal`,
      {
        method: "POST",
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(revealRes.status, 200);
    const revealJson = (await revealRes.json()) as { ok: boolean; revealed: boolean };
    assert.equal(revealJson.ok, true);
    assert.equal(revealJson.revealed, true);

    // 5. Routines REST CRUD + SSE ready check
    const putRoutine = await fetch(`${srv.url}/api/routines/canvas-http-1`, {
      method: "PUT",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        cadence: { kind: "daily", time: "08:30" },
        condition: "指数涨跌超过 2%",
      }),
    });
    assert.equal(putRoutine.status, 200);
    const putJson = (await putRoutine.json()) as {
      ok: boolean;
      routine: { enabled: boolean; nextRunAt: string };
    };
    assert.equal(putJson.ok, true);
    assert.equal(putJson.routine.enabled, true);
    assert.ok(putJson.routine.nextRunAt);

    const listRoutines = await fetch(`${srv.url}/api/routines`, {
      method: "GET",
      headers: baseHeaders,
    });
    assert.equal(listRoutines.status, 200);
    const listJson = (await listRoutines.json()) as {
      ok: boolean;
      routines: Array<{ taskId: string }>;
    };
    assert.equal(listJson.routines.length, 1);
    assert.equal(listJson.routines[0].taskId, "canvas-http-1");

    const ackRes = await fetch(`${srv.url}/api/routines/canvas-http-1/ack`, {
      method: "POST",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(ackRes.status, 200);

    // Verify GET /api/routines/events opens SSE stream and emits ready event
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${srv.url}/api/routines/events`, {
      method: "GET",
      headers: baseHeaders,
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    assert.match(firstText, /event: ready/);
    sseAbort.abort();
    await reader.cancel().catch(() => {});

    // Remove routine via PUT null
    const delRoutine = await fetch(`${srv.url}/api/routines/canvas-http-1`, {
      method: "PUT",
      headers: { ...baseHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ routine: null }),
    });
    assert.equal(delRoutine.status, 200);
    const delJson = (await delRoutine.json()) as { routine: null };
    assert.equal(delJson.routine, null);
  } finally {
    if (srv) await srv.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(isoDir, { recursive: true, force: true });
  }
});
