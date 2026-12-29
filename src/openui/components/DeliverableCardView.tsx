import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderInput,
  FolderOpen,
  LoaderCircle,
  Presentation,
  Table2,
} from "lucide-react";
import {
  sanitizeDeliverableFilename,
  type DeliverableArtifactMeta,
  type ExportableDeliverableFormat,
} from "../../deliverables.ts";
import {
  downloadDeliverableArtifact,
  exportDeliverable,
  revealDeliverableInFolder,
  saveDeliverableToFolder,
} from "../../deliverablesClient.ts";
import { isCrossOriginDesktopActive } from "../../desktopLinkClient.ts";
import { local } from "../../i18n.ts";
import { useOpenUICanvas } from "../context.tsx";

function formatSize(bytes?: number): string | undefined {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return undefined;
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function DeliverableIcon({ format }: { format: ExportableDeliverableFormat }) {
  switch (format) {
    case "xlsx":
      return <FileSpreadsheet size={18} />;
    case "pptx":
      return <Presentation size={18} />;
    case "csv":
      return <Table2 size={18} />;
    case "md":
      return <FileCode2 size={18} />;
    case "pdf":
    default:
      return <FileText size={18} />;
  }
}

export interface DeliverableCardViewProps {
  title: string;
  format: ExportableDeliverableFormat;
  filename?: string;
  metaLabel?: string;
  summary?: string;
  downloadPath?: string;
  artifactId?: string;
  sizeBytes?: number;
  status?: "ready" | "generating" | "error";
}

export function DeliverableCardView({
  title,
  format,
  filename: propFilename,
  metaLabel: propMetaLabel,
  summary,
  downloadPath: propDownloadPath,
  artifactId: propArtifactId,
  sizeBytes: propSizeBytes,
  status: propStatus,
}: DeliverableCardViewProps) {
  const canvas = useOpenUICanvas();
  const [cachedArtifact, setCachedArtifact] =
    useState<DeliverableArtifactMeta | null>(null);
  const [busyAction, setBusyAction] = useState<
    "download" | "save" | "reveal" | null
  >(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");

  const effectiveDownloadPath =
    cachedArtifact?.downloadPath ||
    (typeof propDownloadPath === "string" &&
    propDownloadPath.startsWith("/api/deliverables/")
      ? propDownloadPath
      : undefined);
  const effectiveArtifactId =
    cachedArtifact?.id ||
    propArtifactId ||
    (effectiveDownloadPath
      ? effectiveDownloadPath.split("/")[3]
      : undefined);
  const effectiveFilename =
    cachedArtifact?.filename ||
    propFilename ||
    sanitizeDeliverableFilename(title, format);
  const effectiveMeta = cachedArtifact?.metaLabel || propMetaLabel;
  const effectiveSize = formatSize(cachedArtifact?.sizeBytes ?? propSizeBytes);
  const isRemoteCompanion = isCrossOriginDesktopActive();
  const canSaveToFolder = Boolean(canvas.localDir && !isRemoteCompanion);

  const ensureArtifact = async (): Promise<{
    id?: string;
    downloadPath: string;
    filename: string;
  }> => {
    if (effectiveDownloadPath) {
      return {
        id: effectiveArtifactId,
        downloadPath: effectiveDownloadPath,
        filename: effectiveFilename,
      };
    }
    const minted = await exportDeliverable({
      ...(canvas.taskId ? { taskId: canvas.taskId } : {}),
      title: title || canvas.rootTitle || "UnApp Deliverable",
      format,
      ...(canvas.openuiProgram ? { openuiLang: canvas.openuiProgram } : {}),
      ...(canvas.markdown ? { markdown: canvas.markdown } : {}),
    });
    setCachedArtifact(minted);
    return {
      id: minted.id,
      downloadPath: minted.downloadPath,
      filename: minted.filename,
    };
  };

  const handleDownload = async () => {
    if (busyAction) return;
    setBusyAction("download");
    setErrorMsg("");
    setNotice("");
    try {
      const target = await ensureArtifact();
      try {
        await downloadDeliverableArtifact(target.downloadPath, target.filename);
      } catch {
        // If a pre-minted artifact expired on server, seamlessly re-mint and download!
        const fresh = await exportDeliverable({
          ...(canvas.taskId ? { taskId: canvas.taskId } : {}),
          title: title || canvas.rootTitle || "UnApp Deliverable",
          format,
          ...(canvas.openuiProgram ? { openuiLang: canvas.openuiProgram } : {}),
          ...(canvas.markdown ? { markdown: canvas.markdown } : {}),
        });
        setCachedArtifact(fresh);
        await downloadDeliverableArtifact(fresh.downloadPath, fresh.filename);
      }
      setNotice(local("Downloaded", "已下载"));
      setTimeout(() => setNotice((c) => (c ? "" : c)), 2200);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local("Download failed.", "下载失败，请重试。"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveToFolder = async () => {
    if (busyAction || !canvas.localDir) return;
    setBusyAction("save");
    setErrorMsg("");
    setNotice("");
    try {
      const target = await ensureArtifact();
      if (!target.id) {
        throw new Error(
          local("Artifact ID unavailable.", "无法获取文件标识。"),
        );
      }
      const res = await saveDeliverableToFolder(target.id, {
        ...(canvas.taskId ? { taskId: canvas.taskId } : {}),
        path: target.filename,
        rootDir: canvas.localDir,
      });
      if (res.status === "executed") {
        const rel =
          typeof res.result?.path === "string"
            ? res.result.path
            : res.artifact.savedPath || target.filename;
        setCachedArtifact(res.artifact);
        setSavedPath(rel);
        setNotice(local(`Saved to ${rel}`, `已保存至 ${rel}`));
        canvas.notifyTaskRunsUpdated();
      } else if (res.status === "requires_approval") {
        canvas.onMutationProposal?.(res.proposal);
        setNotice(
          local(
            "Confirmation required below before overwriting.",
            "请在下方确认后再覆盖保存。",
          ),
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local("Could not save to linked folder.", "保存到关联文件夹失败。"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleReveal = async () => {
    if (busyAction || !effectiveArtifactId) return;
    setBusyAction("reveal");
    setErrorMsg("");
    try {
      await revealDeliverableInFolder(effectiveArtifactId);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : local("Could not open folder.", "无法打开所在文件夹。"),
      );
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <article
      className={`ouiDeliverableCard fmt-${format}`}
      data-openui-deliverable={format}
      data-deliverable-status={propStatus ?? "ready"}
    >
      <div className={`ouiDeliverableIcon fmt-${format}`} aria-hidden="true">
        <DeliverableIcon format={format} />
      </div>

      <div className="ouiDeliverableMain">
        <div className="ouiDeliverableTitleRow">
          <strong className="ouiDeliverableTitle">{title}</strong>
          <span className={`ouiDeliverableBadge fmt-${format}`}>
            {format.toUpperCase()}
          </span>
        </div>
        {(effectiveMeta || effectiveSize || effectiveFilename) && (
          <div className="ouiDeliverableMeta">
            {effectiveMeta && <span>{effectiveMeta}</span>}
            {effectiveSize && <span>{effectiveSize}</span>}
            {!effectiveMeta && !effectiveSize && <span>{effectiveFilename}</span>}
          </div>
        )}
        {summary && <p className="ouiDeliverableSummary">{summary}</p>}
        {notice && (
          <div className="ouiDeliverableNotice" role="status">
            <Check size={12} />
            <span>{notice}</span>
          </div>
        )}
        {errorMsg && (
          <div className="ouiDeliverableError" role="alert">
            <AlertTriangle size={12} />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      <div className="ouiDeliverableActions">
        <button
          type="button"
          className="ouiBtn primary ouiBtnSm"
          data-deliverable-download={format}
          disabled={busyAction !== null || propStatus === "generating"}
          onClick={() => void handleDownload()}
        >
          {busyAction === "download" || propStatus === "generating" ? (
            <LoaderCircle size={13} className="spin" />
          ) : (
            <Download size={13} />
          )}
          <span>{local("Download", "下载")}</span>
        </button>

        {canSaveToFolder && !savedPath && (
          <button
            type="button"
            className="ouiBtn secondary ouiBtnSm"
            data-deliverable-save-folder=""
            disabled={busyAction !== null}
            onClick={() => void handleSaveToFolder()}
          >
            {busyAction === "save" ? (
              <LoaderCircle size={13} className="spin" />
            ) : (
              <FolderInput size={13} />
            )}
            <span>{local("Save to folder", "保存到关联文件夹")}</span>
          </button>
        )}

        {savedPath && !isRemoteCompanion && effectiveArtifactId && (
          <button
            type="button"
            className="ouiBtn ghost ouiBtnSm"
            data-deliverable-reveal=""
            disabled={busyAction !== null}
            onClick={() => void handleReveal()}
          >
            <FolderOpen size={13} />
            <span>{local("Show in folder", "在访达中显示")}</span>
          </button>
        )}
      </div>
    </article>
  );
}
