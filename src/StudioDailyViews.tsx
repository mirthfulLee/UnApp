import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Copy,
  FilePlus2,
  List,
  Maximize2,
  NotebookPen,
  PanelRightOpen,
  Pencil,
  Table2,
  Trash2,
  TrendingUp,
} from "lucide-react";
import { local, tr } from "./i18n.ts";
import {
  cancelMcpWrite,
  confirmMcpWrite,
  ensureMcpReadGrant,
  previewMcpWrite,
} from "./mcpClient.ts";
import { parseSafeMarkdownBlocks } from "./attachments.ts";
import type { ControlledWritePreview } from "./services/contracts.ts";
import type { Field, Mini, Row, Spec } from "./studio.ts";
import { displayStudioValue } from "./studioFields.tsx";
import type { AdaptivePresentation, ViewportClass } from "./ui/responsive.ts";
import { IconButton, Modal } from "./ui.tsx";
import "./studioDaily.css";

const SERIES_COLORS = ["#11816a", "#4872bd", "#d38b2a", "#a06786", "#50888d"];

// --- Pure inline Markdown tokenizer (declarative React elements only) ---

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`\n]{1,120}`|\*\*[^*\n]{1,120}\*\*|==[^=\n]{1,120}==)/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(text.slice(last, m.index));
    }
    const tok = m[0];
    if (tok.startsWith("`")) {
      nodes.push(
        <code key={idx++} className="stDocInlineCode">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      nodes.push(<strong key={idx++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("==")) {
      nodes.push(
        <mark key={idx++} className="stDocMark">
          {tok.slice(2, -2)}
        </mark>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function SafeMarkdownContent({ text }: { text: string }) {
  const blocks = useMemo(() => parseSafeMarkdownBlocks(text), [text]);
  if (!blocks.length) return <p className="stDocEmptyBody">{tr("暂无")}</p>;
  return (
    <div className="stDocBodyBlocks">
      {blocks.map((block, i) => {
        if (block.type === "heading") {
          const cls = `stDocSubHead stDocH${block.level}`;
          return (
            <p key={i} className={cls} role="heading" aria-level={block.level + 2}>
              {renderInlineMarkdown(block.text)}
            </p>
          );
        }
        if (block.type === "code") {
          return (
            <pre key={i} className="stDocCodeBlock" data-code-lang={block.lang || "text"}>
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === "quote") {
          return (
            <blockquote key={i} className="stDocQuote">
              {renderInlineMarkdown(block.text)}
            </blockquote>
          );
        }
        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag key={i} className="stDocList">
              {block.items.map((item, j) => (
                <li key={j}>{renderInlineMarkdown(item)}</li>
              ))}
            </ListTag>
          );
        }
        return (
          <p key={i} className="stDocPara">
            {renderInlineMarkdown(block.text)}
          </p>
        );
      })}
    </div>
  );
}

// --- Schedule Conflict & Time Helpers ---

function parseTimeRangeMinutes(raw?: string): [number, number] | null {
  if (!raw) return null;
  const m = raw.match(/(\d{1,2}):(\d{2})(?:\s*[-–~至到]\s*(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  if (start < 0 || start >= 24 * 60) return null;
  const end =
    m[3] !== undefined && m[4] !== undefined
      ? Number(m[3]) * 60 + Number(m[4])
      : start + 60;
  return [start, Math.max(start + 15, end)];
}

export function detectScheduleConflictIds(rows: readonly Row[]): Set<string> {
  const conflicts = new Set<string>();
  const byDate = new Map<string, Array<{ id: string; start: number; end: number }>>();
  for (const r of rows) {
    const st = (r.values.status ?? "").toLowerCase();
    if (st === "conflict" || st === "冲突") conflicts.add(r.id);
    const date = r.values.date || "";
    const range = parseTimeRangeMinutes(r.values.time);
    if (!date || !range) continue;
    const list = byDate.get(date) ?? [];
    list.push({ id: r.id, start: range[0], end: range[1] });
    byDate.set(date, list);
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (list[j].start < list[i].end) {
          conflicts.add(list[i].id);
          conflicts.add(list[j].id);
        }
      }
    }
  }
  return conflicts;
}

// --- 1. Schedule Surface ---

export function ScheduleSurface({
  rows,
  allRows,
  spec,
  statusField,
  presentation,
  activeStatusFilter,
  onStatusFilterChange,
  onSelectRow,
  onOpenDetail,
  onEditRow,
  onDeleteRow,
}: {
  rows: Row[];
  allRows: Row[];
  spec: Spec;
  statusField?: Field;
  presentation: AdaptivePresentation;
  activeStatusFilter: string;
  onStatusFilterChange: (value: string) => void;
  onSelectRow?: (rowId: string) => void;
  onOpenDetail: (row: Row, mode: "drawer" | "detail") => void;
  onEditRow: (row: Row) => void;
  onDeleteRow: (row: Row) => void;
}) {
  const [groupMode, setGroupMode] = useState<"day" | "week">("week");
  const [selectedDay, setSelectedDay] = useState("");
  const conflictIds = useMemo(() => detectScheduleConflictIds(allRows), [allRows]);

  const dayGroups = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of rows) {
      const day = r.values.date || local("Unscheduled", "未定日期");
      const list = map.get(day) ?? [];
      list.push(r);
      map.set(day, list);
    }
    const entries = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [, list] of entries) {
      list.sort((a, b) => {
        const ta = parseTimeRangeMinutes(a.values.time)?.[0] ?? 9999;
        const tb = parseTimeRangeMinutes(b.values.time)?.[0] ?? 9999;
        return ta - tb;
      });
    }
    return entries;
  }, [rows]);

  const effectiveMode =
    presentation.schedule === "multi-day" ? groupMode : "day";
  const activeDay = dayGroups.some(([d]) => d === selectedDay)
    ? selectedDay
    : (dayGroups[0]?.[0] ?? "");
  const visibleGroups =
    effectiveMode === "day" && dayGroups.length > 1
      ? dayGroups.filter(([d]) => d === activeDay)
      : dayGroups;

  const statusTabs = useMemo(() => {
    const opts = statusField?.options ?? [];
    return [
      { key: "", label: local("All", "全部"), count: allRows.length },
      ...opts.map((opt) => ({
        key: opt,
        label: opt,
        count: allRows.filter((r) => r.values.status === opt).length,
      })),
    ];
  }, [statusField, allRows]);

  const renderCard = (row: Row) => {
    const isConflict = conflictIds.has(row.id);
    const title = row.values.title || row.values[spec.fields[0].id] || local("Untitled", "未命名");
    return (
      <article
        key={row.id}
        className={"stSchedCard" + (isConflict ? " conflict" : "")}
        data-row-id={row.id}
        data-schedule-conflict={isConflict ? "true" : "false"}
        onClick={() => {
          onSelectRow?.(row.id);
          onOpenDetail(row, "drawer");
        }}
      >
        <div className="stSchedTime">
          <CalendarClock size={14} />
          <strong>{row.values.time || local("TBD", "待定")}</strong>
          {isConflict && (
            <span className="stBadge stBadgeWarn" data-conflict-badge="true">
              <AlertTriangle size={12} />
              {local("Conflict", "冲突")}
            </span>
          )}
        </div>
        <div className="stSchedMain">
          <h4>{title}</h4>
          <div className="stSchedMeta">
            {row.values.category && <span className="stBadge">{row.values.category}</span>}
            {row.values.status && <span className="stBadge">{row.values.status}</span>}
            {row.values.attendees && (
              <small className="stSchedAttendees">{row.values.attendees}</small>
            )}
          </div>
          {row.values.notes && <p className="stSchedNotes">{row.values.notes}</p>}
        </div>
        <div className="stSchedActions" onClick={(e) => e.stopPropagation()}>
          <IconButton
            label={local("Agenda detail", "日程详情")}
            onClick={() => {
              onSelectRow?.(row.id);
              onOpenDetail(row, "drawer");
            }}
          >
            <PanelRightOpen size={15} />
          </IconButton>
          <IconButton label={tr("编辑记录")} onClick={() => onEditRow(row)}>
            <Pencil size={15} />
          </IconButton>
          <IconButton label={tr("删除记录")} onClick={() => onDeleteRow(row)}>
            <Trash2 size={15} />
          </IconButton>
        </div>
      </article>
    );
  };

  return (
    <section
      className={`stDailySchedule stDaily-${presentation.schedule}`}
      data-daily-view="schedule"
      data-schedule-presentation={presentation.schedule}
      aria-label={local("Schedule timeline", "日程时间线")}
    >
      <div className="stDailyToolbar">
        {statusField && (
          <div className="stStatusTabs" role="tablist" aria-label={statusField.label}>
            {statusTabs.map((tab) => {
              const isOn = activeStatusFilter === tab.key;
              return (
                <button
                  key={tab.key || "__all"}
                  type="button"
                  role="tab"
                  aria-selected={isOn}
                  className={"stTab" + (isOn ? " on" : "")}
                  onClick={() => onStatusFilterChange(isOn && tab.key ? "" : tab.key)}
                >
                  {tab.label} <small>{tab.count}</small>
                </button>
              );
            })}
          </div>
        )}
        {presentation.schedule === "multi-day" && dayGroups.length > 1 && (
          <div className="stDailyModeToggle" role="group" aria-label={local("Timeline view", "时间线视角")}>
            <button
              type="button"
              className={"stTab" + (groupMode === "week" ? " on" : "")}
              aria-pressed={groupMode === "week"}
              onClick={() => setGroupMode("week")}
            >
              {local("Multi-day", "多日分栏")}
            </button>
            <button
              type="button"
              className={"stTab" + (groupMode === "day" ? " on" : "")}
              aria-pressed={groupMode === "day"}
              onClick={() => setGroupMode("day")}
            >
              {local("Single day", "单日聚焦")}
            </button>
          </div>
        )}
      </div>

      {effectiveMode === "day" && dayGroups.length > 1 && (
        <div
          className="stDayPicker"
          role="tablist"
          aria-label={local("Select day", "切换日期")}
        >
          {dayGroups.map(([day, list]) => (
            <button
              key={day}
              type="button"
              role="tab"
              aria-selected={day === activeDay}
              data-schedule-day={day}
              className={"stTab" + (day === activeDay ? " on" : "")}
              onClick={() => setSelectedDay(day)}
            >
              {day} <small>{list.length}</small>
            </button>
          ))}
        </div>
      )}

      {visibleGroups.length ? (
        <div
          className={
            effectiveMode === "week" && visibleGroups.length > 1
              ? "stSchedColumns"
              : "stSchedStream"
          }
        >
          {visibleGroups.map(([day, list]) => (
            <section key={day} className="stSchedDay" data-day-group={day}>
              <header className="stSchedDayHead">
                <h3>{day}</h3>
                <small>
                  {list.length} {local("events", "项")}
                </small>
              </header>
              <div className="stSchedTimeline">{list.map(renderCard)}</div>
            </section>
          ))}
        </div>
      ) : (
        <p className="stEmpty">{local("No scheduled events match this view.", "当前筛选下暂无日程。")}</p>
      )}
    </section>
  );
}

// --- 2. Doc Surface ---

export function DocSurface({
  task,
  rows,
  spec,
  presentation,
  viewport,
  formDraft,
  onDraftFieldChange,
  onSaveAnnotation,
  onSelectRow,
  onOpenDetail,
  onEditRow,
  onDeleteRow,
}: {
  task: Mini;
  rows: Row[];
  spec: Spec;
  presentation: AdaptivePresentation;
  viewport: ViewportClass;
  formDraft?: Record<string, string>;
  onDraftFieldChange?: (fieldId: string, value: string) => void;
  onSaveAnnotation: (row: Row, annotation: string) => void;
  onSelectRow?: (rowId: string) => void;
  onOpenDetail: (row: Row, mode: "drawer" | "detail") => void;
  onEditRow: (row: Row) => void;
  onDeleteRow: (row: Row) => void;
}) {
  const [activeId, setActiveId] = useState<string>("");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [localNotes, setLocalNotes] = useState<Record<string, string>>({});
  const [copyStatus, setCopyStatus] = useState("");
  const [exportTool, setExportTool] = useState<"create_draft" | "append_note" | null>(null);
  const [exportPath, setExportPath] = useState("notes/doc-summary.md");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportReceipt, setExportReceipt] = useState("");
  const [pendingWrite, setPendingWrite] = useState<ControlledWritePreview | null>(null);

  const activeRow = rows.find((r) => r.id === activeId) ?? rows[0];
  const draftKey = activeRow ? `doc_note:${activeRow.id}` : "";
  const noteDraft = activeRow
    ? (formDraft && Object.hasOwn(formDraft, draftKey)
        ? formDraft[draftKey]
        : localNotes[activeRow.id] ?? activeRow.values.annotation ?? "")
    : "";

  const setNoteDraft = (val: string) => {
    if (!activeRow) return;
    setLocalNotes((prev) => ({ ...prev, [activeRow.id]: val }));
    onDraftFieldChange?.(draftKey, val);
  };

  const compileExportMarkdown = () => {
    const lines: string[] = [`# ${spec.title}`, ""];
    for (const r of rows) {
      const lvl = r.values.level ?? "";
      const prefix = lvl.startsWith("H1") || lvl.includes("一级")
        ? "##"
        : lvl.startsWith("H3") || lvl.includes("三级")
          ? "####"
          : "###";
      lines.push(`${prefix} ${r.values.heading || local("Section", "章节")}`);
      if (r.values.content) lines.push("", r.values.content);
      const note =
        (formDraft && Object.hasOwn(formDraft, `doc_note:${r.id}`)
          ? formDraft[`doc_note:${r.id}`]
          : localNotes[r.id] ?? r.values.annotation) || "";
      if (note.trim()) {
        lines.push("", `> ${local("Annotation", "批注")}: ${note.trim()}`);
      }
      lines.push("");
    }
    return lines.join("\n").trim();
  };

  const compilePlainText = () =>
    rows
      .map((r) => {
        const note = localNotes[r.id] ?? r.values.annotation ?? "";
        return [
          r.values.heading,
          r.values.content,
          note ? `${local("Note", "批注")}: ${note}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n");

  async function copyText(kind: "markdown" | "plain") {
    const payload = kind === "markdown" ? compileExportMarkdown() : compilePlainText();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload);
      }
      setCopyStatus(
        kind === "markdown"
          ? local("Copied Markdown to clipboard.", "已复制 Markdown 到剪贴板。")
          : local("Copied plain text to clipboard.", "已复制纯文本到剪贴板。"),
      );
    } catch {
      setCopyStatus(
        kind === "markdown"
          ? local("Markdown export ready (clipboard restricted).", "Markdown 已就绪（剪贴板受限）。")
          : local("Plain text ready (clipboard restricted).", "纯文本已就绪（剪贴板受限）。"),
      );
    }
  }

  async function requestExportPreview(tool: "create_draft" | "append_note") {
    setExportBusy(true);
    setExportError("");
    setExportReceipt("");
    try {
      await ensureMcpReadGrant("local-files");
      const content = compileExportMarkdown();
      const preview = await previewMcpWrite(tool, {
        path: exportPath.trim(),
        content,
      });
      setPendingWrite(preview);
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : local("Failed to prepare controlled export.", "生成受控导出预览失败。"),
      );
    } finally {
      setExportBusy(false);
    }
  }

  async function confirmExportWrite() {
    if (!pendingWrite) return;
    setExportBusy(true);
    setExportError("");
    try {
      if (pendingWrite.tool === "create_draft") {
        const res = await confirmMcpWrite("create_draft", pendingWrite.token);
        setExportReceipt(
          local(
            `Created draft ${res.path} (${res.bytes} B) via host confirmation.`,
            `已通过宿主确认新建草稿 ${res.path}（${res.bytes} 字节）。`,
          ),
        );
      } else if (pendingWrite.tool === "append_note") {
        const res = await confirmMcpWrite("append_note", pendingWrite.token);
        setExportReceipt(
          local(
            `Appended ${res.bytesAppended} B to ${res.path} (${res.totalBytes} B total).`,
            `已安全追加 ${res.bytesAppended} 字节到 ${res.path}（总计 ${res.totalBytes} 字节）。`,
          ),
        );
      }
      setPendingWrite(null);
      setExportTool(null);
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : local("Controlled export failed.", "受控导出执行失败。"),
      );
    } finally {
      setExportBusy(false);
    }
  }

  async function cancelExportWrite() {
    if (pendingWrite) {
      await cancelMcpWrite(pendingWrite.token).catch(() => {});
      setPendingWrite(null);
    }
  }

  const jumpToSection = (row: Row) => {
    setActiveId(row.id);
    onSelectRow?.(row.id);
    setOutlineOpen(false);
    const el = document.getElementById(`doc-sec-${row.id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const outlineList = (
    <nav className="stDocOutline" aria-label={local("Document outline", "文档大纲")}>
      <div className="stDocOutlineHead">
        <BookOpen size={14} />
        <strong>{local("Outline", "大纲目录")}</strong>
        <small>{rows.length}</small>
      </div>
      <ul>
        {rows.map((r) => {
          const isCurrent = activeRow?.id === r.id;
          const lvl = r.values.level ?? "";
          const indent =
            lvl.startsWith("H3") || lvl.includes("三级")
              ? " indent2"
              : lvl.startsWith("H2") || lvl.includes("二级")
                ? " indent1"
                : "";
          return (
            <li key={r.id}>
              <button
                type="button"
                className={"stDocOutlineBtn" + indent + (isCurrent ? " on" : "")}
                data-doc-toc-item={r.id}
                onClick={() => jumpToSection(r)}
              >
                <span>{r.values.heading || local("Untitled", "未命名")}</span>
                {(localNotes[r.id] || r.values.annotation) && (
                  <small className="stDocHasNote">●</small>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );

  return (
    <section
      className={`stDailyDoc stDoc-${presentation.doc}`}
      data-daily-view="doc"
      data-doc-presentation={presentation.doc}
      aria-label={local("Document reader", "长文档阅读与批注")}
    >
      <div className="stDailyToolbar">
        <div className="stDocToolbarLeft">
          {presentation.doc !== "three-pane" && (
            <button
              type="button"
              className="secondary"
              data-doc-outline-toggle="true"
              aria-expanded={outlineOpen}
              onClick={() => setOutlineOpen((v) => !v)}
            >
              <List size={14} />
              {local("Outline", "大纲")} ({rows.length})
            </button>
          )}
          {task.ephemeralSource && (
            <span className="stBadge" data-doc-ephemeral-badge="true">
              {local("Memory-only file", "仅内存会话")}: {task.ephemeralSource.name}
            </span>
          )}
        </div>
        <div className="stDocToolbarRight">
          <button
            type="button"
            className="secondary"
            data-doc-copy="plain"
            onClick={() => void copyText("plain")}
          >
            <Copy size={14} />
            {local("Copy text", "复制纯文本")}
          </button>
          <button
            type="button"
            className="secondary"
            data-doc-copy="markdown"
            onClick={() => void copyText("markdown")}
          >
            <Copy size={14} />
            {local("Copy Markdown", "复制 Markdown")}
          </button>
          <button
            type="button"
            className="secondary"
            data-doc-export-open="create_draft"
            onClick={() => {
              setExportTool("create_draft");
              setExportPath("notes/doc-draft.md");
              setExportError("");
            }}
          >
            <FilePlus2 size={14} />
            {local("New draft", "新建草稿")}
          </button>
          <button
            type="button"
            className="secondary"
            data-doc-export-open="append_note"
            onClick={() => {
              setExportTool("append_note");
              setExportPath("notes/plan.md");
              setExportError("");
            }}
          >
            <NotebookPen size={14} />
            {local("Append to note", "追加到笔记")}
          </button>
        </div>
      </div>

      {copyStatus && (
        <p className="stDocStatus" role="status" data-doc-copy-status="true">
          <CheckCircle2 size={14} />
          {copyStatus}
        </p>
      )}
      {exportReceipt && (
        <p className="stMcpReceipt" role="status" data-doc-export-receipt="true">
          <CheckCircle2 size={14} />
          {exportReceipt}
        </p>
      )}
      {exportError && (
        <p className="stMcpError" role="alert" data-doc-export-error="true">
          {exportError}
        </p>
      )}

      {exportTool && (
        <div className="stMcpComposer" data-doc-export-composer={exportTool}>
          <div className="stMcpSubHead">
            <strong>
              {exportTool === "create_draft"
                ? local("Export as new draft (local-files · two-phase confirm)", "导出为新草稿（local-files · 两阶段确认）")
                : local("Append summary to note (local-files · two-phase confirm)", "追加到已有笔记（local-files · 两阶段确认）")}
            </strong>
          </div>
          <label className="stMcpField">
            <span>{local("Relative path (.md / .txt)", "相对路径（.md / .txt）")}</span>
            <input
              type="text"
              className="field"
              data-doc-export-path="true"
              value={exportPath}
              disabled={exportBusy}
              onChange={(e) => setExportPath(e.target.value)}
            />
          </label>
          <div className="stMcpActions">
            <button
              type="button"
              className="primary"
              data-doc-export-preview="true"
              disabled={exportBusy || !exportPath.trim()}
              onClick={() => void requestExportPreview(exportTool)}
            >
              {local("Preview before confirming", "生成预览并确认")}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={exportBusy}
              onClick={() => setExportTool(null)}
            >
              {local("Cancel", "取消")}
            </button>
          </div>
        </div>
      )}

      {presentation.doc !== "three-pane" && outlineOpen && (
        <div className="stDocOutlineDrawer" data-doc-outline-drawer="true">
          {outlineList}
        </div>
      )}

      <div className="stDocLayout">
        {presentation.doc === "three-pane" && outlineList}

        <div className="stDocReader" data-doc-reader="true">
          {rows.map((row) => {
            const isSelected = activeRow?.id === row.id;
            const noteVal =
              (formDraft && Object.hasOwn(formDraft, `doc_note:${row.id}`)
                ? formDraft[`doc_note:${row.id}`]
                : localNotes[row.id] ?? row.values.annotation) || "";
            return (
              <article
                key={row.id}
                id={`doc-sec-${row.id}`}
                data-row-id={row.id}
                className={"stDocSection" + (isSelected ? " active" : "")}
                onClick={() => {
                  setActiveId(row.id);
                  onSelectRow?.(row.id);
                }}
              >
                <header className="stDocSectionHead">
                  <div>
                    <span className="stBadge">{row.values.level}</span>
                    {row.values.tag && <span className="stBadge">{row.values.tag}</span>}
                    {row.values.status && <span className="stBadge">{row.values.status}</span>}
                  </div>
                  <div className="stDocSectionTools" onClick={(e) => e.stopPropagation()}>
                    <IconButton
                      label={local("Section detail", "章节详情")}
                      onClick={() => {
                        setActiveId(row.id);
                        onSelectRow?.(row.id);
                        onOpenDetail(row, "drawer");
                      }}
                    >
                      <Maximize2 size={14} />
                    </IconButton>
                    <IconButton label={tr("编辑记录")} onClick={() => onEditRow(row)}>
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton label={tr("删除记录")} onClick={() => onDeleteRow(row)}>
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                </header>
                <h3 className="stDocHeading">
                  {row.values.heading || local("Untitled section", "未命名章节")}
                </h3>
                <SafeMarkdownContent text={row.values.content ?? ""} />
                {noteVal.trim() && (
                  <div className="stDocNoteCallout" data-doc-saved-note={row.id}>
                    <strong>{local("Annotation", "批注")}</strong>
                    <p>{noteVal}</p>
                  </div>
                )}
              </article>
            );
          })}
        </div>

        <aside className="stDocAnnotPane" aria-label={local("Local annotations", "本地批注草稿")}>
          <div className="stDocOutlineHead">
            <NotebookPen size={14} />
            <strong>{local("Annotation Draft", "批注草稿")}</strong>
          </div>
          {activeRow ? (
            <>
              <p className="stDocAnnotTarget">
                {local("Section:", "当前章节：")} <strong>{activeRow.values.heading}</strong>
              </p>
              <textarea
                className="field stDocAnnotInput"
                rows={4}
                data-doc-annotation-input="true"
                aria-label={local("Annotation draft", "批注草稿")}
                placeholder={local(
                  "Add a local note (protected by DirtyStateTracker)…",
                  "写下阅读批注（受 DirtyStateTracker 保护）…",
                )}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
              />
              <div className="stDocAnnotActions">
                <button
                  type="button"
                  className="primary"
                  data-doc-annotation-save="true"
                  onClick={() => onSaveAnnotation(activeRow, noteDraft)}
                >
                  {local("Save note", "保存批注")}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => onOpenDetail(activeRow, "drawer")}
                >
                  <PanelRightOpen size={14} />
                  {local("Detail drawer", "详情抽屉")}
                </button>
              </div>
            </>
          ) : (
            <p className="stEmpty">{local("Select a section to annotate.", "选择一个章节添加批注。")}</p>
          )}
        </aside>
      </div>

      {pendingWrite && (
        <Modal
          title={
            pendingWrite.tool === "create_draft"
              ? local("Confirm create draft", "确认新建草稿")
              : local("Confirm append to note", "确认追加到笔记")
          }
          viewport={viewport}
          close={() => void cancelExportWrite()}
        >
          <div className="stMcpConfirmBody" data-doc-export-confirm="true">
            {pendingWrite.tool === "create_draft" && (
              <>
                <p className="stMcpPreviewMeta">
                  <strong>{pendingWrite.preview.path}</strong> · {pendingWrite.preview.bytes} B
                </p>
                <pre>{pendingWrite.preview.previewText}</pre>
              </>
            )}
            {pendingWrite.tool === "append_note" && (
              <>
                <p className="stMcpPreviewMeta">
                  <strong>{pendingWrite.preview.path}</strong> ·{" "}
                  {pendingWrite.preview.currentBytes} B → {pendingWrite.preview.nextBytes} B
                </p>
                <pre>{pendingWrite.preview.previewText}</pre>
              </>
            )}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={exportBusy}
                onClick={() => void cancelExportWrite()}
              >
                {local("Cancel", "取消")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={exportBusy}
                data-doc-export-confirm-btn="true"
                onClick={() => void confirmExportWrite()}
              >
                {local("Confirm & execute", "确认执行")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

// --- 3. Chart Surface (Pure inline SVG, zero external chart libs) ---

export function ChartSurface({
  task,
  rows,
  allRows,
  spec,
  categoryField,
  presentation,
  activeCategoryFilter,
  onCategoryFilterChange,
  onSelectRow,
  onOpenDetail,
  onEditRow,
  onDeleteRow,
}: {
  task: Mini;
  rows: Row[];
  allRows: Row[];
  spec: Spec;
  categoryField?: Field;
  presentation: AdaptivePresentation;
  activeCategoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  onSelectRow?: (rowId: string) => void;
  onOpenDetail: (row: Row, mode: "drawer" | "detail") => void;
  onEditRow: (row: Row) => void;
  onDeleteRow: (row: Row) => void;
}) {
  const [chartType, setChartType] = useState<"bar" | "line" | "table">("bar");
  const [sortBy, setSortBy] = useState<"period" | "desc" | "asc">("period");

  const points = useMemo(() => {
    const parsed = rows.map((row, idx) => ({
      row,
      idx,
      label: row.values.label || row.values[spec.fields[0].id] || `#${idx + 1}`,
      period: row.values.period || `P${idx + 1}`,
      category: row.values.category || "",
      value: Number(row.values.value) || 0,
      target: row.values.target ? Number(row.values.target) : null,
      status: row.values.status || "",
    }));
    if (sortBy === "desc") parsed.sort((a, b) => b.value - a.value);
    else if (sortBy === "asc") parsed.sort((a, b) => a.value - b.value);
    else parsed.sort((a, b) => a.period.localeCompare(b.period, undefined, { numeric: true }));
    return parsed;
  }, [rows, spec.fields, sortBy]);

  const kpis = useMemo(() => {
    if (!points.length) {
      return { total: 0, avg: 0, peak: 0, peakLabel: "-", alerts: 0 };
    }
    let total = 0;
    let peak = points[0];
    let alerts = 0;
    for (const pt of points) {
      total += pt.value;
      if (pt.value > peak.value) peak = pt;
      if (/alert|预警/i.test(pt.status)) alerts++;
    }
    return {
      total,
      avg: total / points.length,
      peak: peak.value,
      peakLabel: peak.label,
      alerts,
    };
  }, [points]);

  const W = 640;
  const H = 260;
  const pad = { top: 24, right: 24, bottom: 44, left: 52 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const maxVal = Math.max(
    1,
    ...points.map((pt) => Math.max(pt.value, pt.target ?? 0)),
  );
  const yScale = (v: number) => pad.top + plotH - (Math.max(0, v) / maxVal) * plotH;
  const xCenter = (i: number) =>
    points.length <= 1
      ? pad.left + plotW / 2
      : pad.left + (plotW / points.length) * (i + 0.5);

  const catList = categoryField?.options ?? [];
  const colorFor = (cat: string, idx: number) => {
    const ci = catList.indexOf(cat);
    return SERIES_COLORS[(ci >= 0 ? ci : idx) % SERIES_COLORS.length];
  };

  const linePointsStr = points.map((pt, i) => `${xCenter(i)},${yScale(pt.value)}`).join(" ");
  const areaPointsStr = points.length
    ? `${xCenter(0)},${pad.top + plotH} ${linePointsStr} ${xCenter(points.length - 1)},${pad.top + plotH}`
    : "";
  const targetPoints = points
    .map((pt, i) => (pt.target !== null ? `${xCenter(i)},${yScale(pt.target)}` : null))
    .filter((s): s is string => Boolean(s));

  return (
    <section
      className={`stDailyChart stChart-${presentation.chart}`}
      data-daily-view="chart"
      data-chart-presentation={presentation.chart}
      data-chart-mode={chartType}
      aria-label={local("Metrics chart and table", "指标对比与趋势图表")}
    >
      <div className="stDailyToolbar">
        <div className="stDailyModeToggle" role="group" aria-label={local("Chart mode", "图表视图切换")}>
          <button
            type="button"
            className={"stTab" + (chartType === "bar" ? " on" : "")}
            aria-pressed={chartType === "bar"}
            data-chart-toggle="bar"
            onClick={() => setChartType("bar")}
          >
            <BarChart3 size={14} />
            {local("Bar", "柱状图")}
          </button>
          <button
            type="button"
            className={"stTab" + (chartType === "line" ? " on" : "")}
            aria-pressed={chartType === "line"}
            data-chart-toggle="line"
            onClick={() => setChartType("line")}
          >
            <TrendingUp size={14} />
            {local("Trend", "折线趋势")}
          </button>
          <button
            type="button"
            className={"stTab" + (chartType === "table" ? " on" : "")}
            aria-pressed={chartType === "table"}
            data-chart-toggle="table"
            onClick={() => setChartType("table")}
          >
            <Table2 size={14} />
            {local("Table", "数据表")}
          </button>
        </div>

        <div className="stChartSortGroup" role="group" aria-label={local("Sort points", "指标排序")}>
          {(
            [
              ["period", local("Period", "按周期")],
              ["desc", local("High → Low", "从高到低")],
              ["asc", local("Low → High", "从低到高")],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={"stTab" + (sortBy === k ? " on" : "")}
              data-chart-sort={k}
              onClick={() => setSortBy(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {categoryField && (
        <div className="stStatusTabs" role="tablist" aria-label={categoryField.label}>
          <button
            type="button"
            role="tab"
            aria-selected={activeCategoryFilter === ""}
            className={"stTab" + (activeCategoryFilter === "" ? " on" : "")}
            onClick={() => onCategoryFilterChange("")}
          >
            {local("All", "全部")} <small>{allRows.length}</small>
          </button>
          {categoryField.options.map((opt) => {
            const count = allRows.filter((r) => r.values.category === opt).length;
            const isOn = activeCategoryFilter === opt;
            return (
              <button
                key={opt}
                type="button"
                role="tab"
                aria-selected={isOn}
                className={"stTab" + (isOn ? " on" : "")}
                onClick={() => onCategoryFilterChange(isOn ? "" : opt)}
              >
                {opt} <small>{count}</small>
              </button>
            );
          })}
        </div>
      )}

      <div className="stChartBody">
        <div className="stChartKpiGrid" data-chart-kpis="true">
          <div className="stChartKpiCard">
            <span>{local("Total Value", "合计数值")}</span>
            <strong>{Number(kpis.total.toFixed(2))}</strong>
          </div>
          <div className="stChartKpiCard">
            <span>{local("Average", "均值")}</span>
            <strong>{Number(kpis.avg.toFixed(2))}</strong>
          </div>
          <div className="stChartKpiCard">
            <span>{local("Peak", "峰值")}</span>
            <strong>{Number(kpis.peak.toFixed(2))}</strong>
            <small>{kpis.peakLabel}</small>
          </div>
          <div className="stChartKpiCard">
            <span>{local("Alerts", "预警数")}</span>
            <strong className={kpis.alerts > 0 ? "error" : ""}>{kpis.alerts}</strong>
            {task.ephemeralSource && (
              <small data-chart-ephemeral-badge="true">{task.ephemeralSource.name}</small>
            )}
          </div>
        </div>

        {!points.length ? (
          <p className="stEmpty">{local("No metric points to display.", "暂无可展示的数据点。")}</p>
        ) : chartType === "table" ? (
          <div className="stChartTableWrap" data-chart-table="true">
            <table className="stChartTable">
              <thead>
                <tr>
                  <th>{spec.fields[0]?.label ?? local("Metric", "指标")}</th>
                  <th>{local("Category", "维度")}</th>
                  <th>{local("Period", "周期")}</th>
                  <th>{local("Value", "数值")}</th>
                  <th>{local("Target", "目标")}</th>
                  <th>{local("Status", "状态")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {points.map((pt) => (
                  <tr
                    key={pt.row.id}
                    data-row-id={pt.row.id}
                    onClick={() => {
                      onSelectRow?.(pt.row.id);
                      onOpenDetail(pt.row, "drawer");
                    }}
                  >
                    <td>
                      <strong>{pt.label}</strong>
                    </td>
                    <td>{pt.category}</td>
                    <td>{pt.period}</td>
                    <td>{displayStudioValue(spec.fields.find((f) => f.id === "value")!, pt.row.values.value)}</td>
                    <td>{pt.target ?? "-"}</td>
                    <td>{pt.status}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="stChartTableTools">
                        <IconButton label={tr("编辑记录")} onClick={() => onEditRow(pt.row)}>
                          <Pencil size={14} />
                        </IconButton>
                        <IconButton label={tr("删除记录")} onClick={() => onDeleteRow(pt.row)}>
                          <Trash2 size={14} />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="stChartSvgWrap">
            <svg
              className="stDailySvg"
              data-chart-svg={chartType}
              viewBox={`0 0 ${W} ${H}`}
              role="img"
              aria-label={local(
                `${spec.title} ${chartType} chart`,
                `${spec.title} ${chartType === "bar" ? "柱状图" : "趋势图"}`,
              )}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
                const val = maxVal * tick;
                const y = yScale(val);
                return (
                  <g key={tick}>
                    <line
                      x1={pad.left}
                      y1={y}
                      x2={W - pad.right}
                      y2={y}
                      className="stSvgGrid"
                    />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="stSvgTick">
                      {Math.round(val)}
                    </text>
                  </g>
                );
              })}

              {chartType === "bar" ? (
                points.map((pt, i) => {
                  const slotW = plotW / Math.max(1, points.length);
                  const barW = Math.max(12, Math.min(48, slotW * 0.62));
                  const x = xCenter(i) - barW / 2;
                  const y = yScale(pt.value);
                  const h = Math.max(2, pad.top + plotH - y);
                  const fill = /alert|预警/i.test(pt.status)
                    ? "#b44030"
                    : colorFor(pt.category, i);
                  return (
                    <g
                      key={pt.row.id}
                      className="stSvgPoint"
                      data-chart-point={pt.row.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${pt.label} (${pt.period}): ${pt.value}`}
                      onClick={() => {
                        onSelectRow?.(pt.row.id);
                        onOpenDetail(pt.row, "drawer");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectRow?.(pt.row.id);
                          onOpenDetail(pt.row, "drawer");
                        }
                      }}
                    >
                      <rect x={x} y={y} width={barW} height={h} rx={4} fill={fill} />
                      {pt.target !== null && (
                        <line
                          x1={x - 3}
                          y1={yScale(pt.target)}
                          x2={x + barW + 3}
                          y2={yScale(pt.target)}
                          className="stSvgTargetMark"
                        />
                      )}
                      <text x={xCenter(i)} y={y - 6} textAnchor="middle" className="stSvgVal">
                        {pt.value}
                      </text>
                      <text
                        x={xCenter(i)}
                        y={H - 16}
                        textAnchor="middle"
                        className="stSvgLabel"
                      >
                        {(pt.label.length > 10 ? `${pt.label.slice(0, 9)}…` : pt.label)}
                      </text>
                    </g>
                  );
                })
              ) : (
                <>
                  {areaPointsStr && <polygon points={areaPointsStr} className="stSvgArea" />}
                  {targetPoints.length >= 2 && (
                    <polyline
                      points={targetPoints.join(" ")}
                      className="stSvgTargetLine"
                    />
                  )}
                  <polyline points={linePointsStr} className="stSvgTrendLine" />
                  {points.map((pt, i) => {
                    const cx = xCenter(i);
                    const cy = yScale(pt.value);
                    const fill = /alert|预警/i.test(pt.status)
                      ? "#b44030"
                      : colorFor(pt.category, i);
                    return (
                      <g
                        key={pt.row.id}
                        className="stSvgPoint"
                        data-chart-point={pt.row.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`${pt.label} (${pt.period}): ${pt.value}`}
                        onClick={() => {
                          onSelectRow?.(pt.row.id);
                          onOpenDetail(pt.row, "drawer");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectRow?.(pt.row.id);
                            onOpenDetail(pt.row, "drawer");
                          }
                        }}
                      >
                        <circle cx={cx} cy={cy} r={6} fill={fill} stroke="#fff" strokeWidth={2} />
                        <text x={cx} y={cy - 10} textAnchor="middle" className="stSvgVal">
                          {pt.value}
                        </text>
                        <text x={cx} y={H - 16} textAnchor="middle" className="stSvgLabel">
                          {pt.period.length > 10 ? `${pt.period.slice(0, 9)}…` : pt.period}
                        </text>
                      </g>
                    );
                  })}
                </>
              )}
            </svg>
          </div>
        )}
      </div>
    </section>
  );
}
