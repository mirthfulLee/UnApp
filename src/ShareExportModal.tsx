import { useMemo, useState } from "react";
import {
  AlertCircle,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Globe,
  LoaderCircle,
  Presentation,
  Table2,
} from "lucide-react";
import {
  detectCanvasExportFormats,
  type CanvasExportFormat,
  type ExportableDeliverableFormat,
} from "./deliverables";
import {
  downloadDeliverableArtifact,
  exportDeliverable,
} from "./deliverablesClient";
import { local } from "./i18n";
import type { Task } from "./model";
import { tree } from "./studio";
import { Modal } from "./ui";
import { displayName } from "./workspace";
import "./shareExportModal.css";

type FormatMeta = {
  id: CanvasExportFormat;
  badge: string;
  label: string;
  desc: string;
  icon: "html" | "md" | "pdf" | "xlsx" | "csv" | "pptx";
};

function FormatIcon({ kind }: { kind: FormatMeta["icon"] }) {
  switch (kind) {
    case "html":
      return <Globe size={18} />;
    case "xlsx":
      return <FileSpreadsheet size={18} />;
    case "csv":
      return <Table2 size={18} />;
    case "pptx":
      return <Presentation size={18} />;
    case "md":
      return <FileCode2 size={18} />;
    case "pdf":
    default:
      return <FileText size={18} />;
  }
}

function buildFallbackMarkdown(task: Task): string | undefined {
  if (task.kind === "canvas") return task.markdown;
  if (task.kind === "decision") {
    return task.summary?.answer || task.plan.answer || task.goal;
  }
  if (task.kind === "mini") {
    const fields = tree(task).spec.fields;
    const headerCols = fields.map((f) => f.label);
    if (!headerCols.length) return undefined;
    const sep = headerCols.map(() => "---");
    const rows = task.rows.slice(0, 60).map((r) =>
      fields.map((f) => String(r.values[f.id] ?? "").replace(/\|/g, "\\|")),
    );
    return [
      `# ${displayName(task)}`,
      "",
      `| ${headerCols.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...rows.map((cells) => `| ${cells.join(" | ")} |`),
    ].join("\n");
  }
  if (task.kind === "list") {
    return [
      `# ${displayName(task)}`,
      "",
      ...task.items.map((it) => `- [${it.done ? "x" : " "}] ${it.label}`),
    ].join("\n");
  }
  return undefined;
}

export type ShareExportModalProps = {
  task: Task;
  snapshotName?: string;
  onExportHtml: (task: Task, snapshotName?: string) => Promise<void>;
  onExportNotice: (message: string) => void;
  close: () => void;
};

export function ShareExportModal({
  task,
  snapshotName,
  onExportHtml,
  onExportNotice,
  close,
}: ShareExportModalProps) {
  const [busyFormat, setBusyFormat] = useState<CanvasExportFormat | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const availableFormats = useMemo<CanvasExportFormat[]>(() => {
    if (task.kind === "canvas") {
      return detectCanvasExportFormats(task);
    }
    const fallbackMd = buildFallbackMarkdown(task);
    return detectCanvasExportFormats({
      title: displayName(task),
      markdown: fallbackMd,
    });
  }, [task]);

  const formatCards: FormatMeta[] = useMemo(() => {
    const catalog: Record<CanvasExportFormat, FormatMeta> = {
      html: {
        id: "html",
        badge: "HTML",
        label: local("Interactive Web Page (.html)", "交互网页（.html）"),
        desc: local(
          "Self-contained offline snapshot with search and filters",
          "单文件离线快照，打开即可筛选与搜索",
        ),
        icon: "html",
      },
      md: {
        id: "md",
        badge: "MD",
        label: local("Markdown Document (.md)", "Markdown 文档（.md）"),
        desc: local(
          "Clean structured notes for Notion, Obsidian, or GitHub",
          "结构化纯文本，方便导入笔记或文档工具",
        ),
        icon: "md",
      },
      pdf: {
        id: "pdf",
        badge: "PDF",
        label: local("PDF Report (.pdf)", "PDF 报告（.pdf）"),
        desc: local(
          "Clean printable document ready to share or archive",
          "排版整洁的便携文档，适合传阅与归档",
        ),
        icon: "pdf",
      },
      xlsx: {
        id: "xlsx",
        badge: "XLSX",
        label: local("Excel Workbook (.xlsx)", "Excel 表格（.xlsx）"),
        desc: local(
          "Structured sheets extracted from tables, comparisons & metrics",
          "将画布表格、对比与指标导出为多工作表 Excel",
        ),
        icon: "xlsx",
      },
      csv: {
        id: "csv",
        badge: "CSV",
        label: local("CSV Data (.csv)", "CSV 数据（.csv）"),
        desc: local(
          "UTF-8 tabular data for spreadsheets and analysis tools",
          "通用 UTF-8 表格数据，方便二次分析",
        ),
        icon: "csv",
      },
      pptx: {
        id: "pptx",
        badge: "PPTX",
        label: local("Presentation Slides (.pptx)", "演示文稿（.pptx）"),
        desc: local(
          "16:9 structured deck built from this canvas's sections & data",
          "按画布结构自动编排为 16:9 可编辑幻灯片",
        ),
        icon: "pptx",
      },
    };
    return availableFormats.map((id) => catalog[id]);
  }, [availableFormats]);

  const handleChoose = async (fmt: CanvasExportFormat) => {
    if (busyFormat) return;
    setBusyFormat(fmt);
    setErrorMsg("");
    try {
      if (fmt === "html") {
        await onExportHtml(task, snapshotName);
        close();
        return;
      }
      const openuiLang =
        task.kind === "canvas" && task.mode === "openui"
          ? task.openuiProgram
          : undefined;
      const markdown =
        task.kind === "canvas" ? task.markdown : buildFallbackMarkdown(task);
      const artifact = await exportDeliverable({
        taskId: task.id,
        title: displayName(task),
        format: fmt as ExportableDeliverableFormat,
        ...(openuiLang ? { openuiLang } : {}),
        ...(markdown ? { markdown } : {}),
      });
      const dl = await downloadDeliverableArtifact(
        artifact.downloadPath,
        artifact.filename,
      );
      onExportNotice(
        local(`Exported ${dl.filename}`, `已导出文件：${dl.filename}`),
      );
      close();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local("Export failed.", "导出失败，请重试。"),
      );
    } finally {
      setBusyFormat(null);
    }
  };

  return (
    <Modal
      title={local("Share & export", "分享与导出")}
      kind="shareExportModal"
      close={close}
    >
      <div className="shareExportBody" data-share-export-modal="">
        <p className="shareExportSub">
          {local(
            `Choose a portable format for "${displayName(task)}".`,
            `为「${displayName(task)}」选择适合当前内容的导出格式。`,
          )}
        </p>

        <div className="shareExportGrid" role="menu">
          {formatCards.map((item) => {
            const isBusy = busyFormat === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`shareExportOption fmt-${item.id}`}
                data-export-format={item.id}
                disabled={busyFormat !== null}
                onClick={() => void handleChoose(item.id)}
              >
                <span className={`shareExportIcon fmt-${item.id}`}>
                  {isBusy ? (
                    <LoaderCircle size={18} className="spin" />
                  ) : (
                    <FormatIcon kind={item.icon} />
                  )}
                </span>
                <span className="shareExportText">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                <span className={`shareExportBadge fmt-${item.id}`}>
                  {item.badge}
                </span>
              </button>
            );
          })}
        </div>

        {errorMsg && (
          <div className="shareExportError" role="alert">
            <AlertCircle size={14} />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
