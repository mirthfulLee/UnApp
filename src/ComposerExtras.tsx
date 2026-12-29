import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  FileText,
  FolderOpen,
  LoaderCircle,
  Pencil,
  Play,
  Settings,
  X,
} from "lucide-react";
import { getLanguage, local } from "./i18n";
import type { DraftAttachment } from "./attachments";
import type { Job } from "./queue";
import type { Requests } from "./useRequests";
import { IconButton } from "./ui";
import {
  computePopoverPosition,
  type PopoverGeometry,
} from "./popoverPosition";
import { formatComposerRequestPreview } from "./composerRequestPreview";
import {
  ComposerRequestPreviewPopover,
  useRequestHoverPreview,
} from "./ComposerRequestPreviewPopover";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function folderBaseName(dirPath: string): string {
  const parts = dirPath.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || dirPath;
}

function fitArea(el: HTMLTextAreaElement) {
  const scroll = el.scrollTop;
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
  el.scrollTop = scroll;
}

function Revision({
  q,
  text,
  title,
}: {
  q: Requests;
  text: string;
  title: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (area.current) fitArea(area.current);
  }, [text]);
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      composing.current ||
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229
    )
      return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (!e.repeat) q.cancelRevision();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) q.saveRevision();
    }
  }
  return (
    <div className="revision">
      <div className="row">
        <span title={title}>{title}</span>
        <IconButton
          label={local("Cancel edit", "取消编辑")}
          onClick={q.cancelRevision}
        >
          <X />
        </IconButton>
        <IconButton
          className="saveRevision"
          label={local("Save changes", "保存修改")}
          disabled={!text.trim()}
          onClick={q.saveRevision}
        >
          <Check />
        </IconButton>
      </div>
      <textarea
        ref={area}
        rows={1}
        value={text}
        maxLength={280}
        autoComplete="off"
        autoFocus
        aria-label={local("Queued message", "排队消息")}
        enterKeyHint="done"
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onChange={(e) => q.updateRevision(e.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

export function ComposerAttachTray({
  selectedDir,
  onClearDir,
  attachments,
  onRemoveAttachment,
}: {
  selectedDir?: string;
  onClearDir?: () => void;
  attachments: readonly DraftAttachment[];
  onRemoveAttachment: (id: string) => void;
}) {
  return (
    <div
      className="attachTray"
      data-composer-attachments={attachments.length > 0 ? "true" : undefined}
      aria-label={local("Attached context", "已添加的附件与文件夹")}
    >
      {selectedDir && onClearDir && (
        <div
          className="attachChip folderChip"
          data-composer-folder-chip=""
          title={selectedDir}
        >
          <FolderOpen size={14} className="folderChipIcon" />
          <span className="folderChipName">{folderBaseName(selectedDir)}</span>
          <button
            type="button"
            className="attRemove"
            data-composer-folder-clear=""
            aria-label={local("Remove linked folder", "取消关联文件夹")}
            onClick={onClearDir}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {attachments.map((att) => {
        const badgeText =
          att.docKind &&
          ["pdf", "docx", "xlsx", "pptx", "csv", "tsv"].includes(att.docKind)
            ? att.docKind.toUpperCase()
            : att.ext && [".pdf", ".docx", ".xlsx", ".pptx", ".csv", ".tsv"].includes(att.ext)
              ? att.ext.slice(1).toUpperCase()
              : undefined;
        const warnTooltip = [
          ...(att.isLikelyScanned
            ? [
                local(
                  "This PDF looks like a scanned image — extracted text may be partial.",
                  "该 PDF 可能是扫描件，文本提取可能不完整。",
                ),
              ]
            : []),
          ...(att.warnings ?? []),
        ].join(" ");

        return (
          <div
            key={att.id}
            className={
              "attachChip" +
              (att.parsing ? " parsing" : "") +
              (badgeText ? ` docFmt-${badgeText.toLowerCase()}` : "")
            }
            data-attachment-item={att.name}
            data-attachment-kind={att.kind}
            data-attachment-parsing={att.parsing ? "true" : undefined}
          >
            {att.kind === "image" && att.objectUrl ? (
              <img
                className="attThumb"
                src={att.objectUrl}
                alt={att.name}
                data-attachment-thumb="true"
              />
            ) : att.parsing ? (
              <span className="attIcon">
                <LoaderCircle size={15} className="spin" />
              </span>
            ) : badgeText ? (
              <span
                className={`attFormatBadge fmt-${badgeText.toLowerCase()}`}
                data-attachment-badge={badgeText}
              >
                {badgeText}
              </span>
            ) : (
              <span className="attIcon">
                <FileText size={16} />
              </span>
            )}
            <div className="attMeta">
              <strong title={att.name}>{att.name}</strong>
              <small data-attachment-summary="">
                {att.parsing ? (
                  local("Parsing document…", "正在解析文档…")
                ) : (
                  <>
                    {att.summaryLabel
                      ? `${att.summaryLabel} · `
                      : att.width && att.height
                        ? `${att.width}×${att.height} · `
                        : ""}
                    {formatBytes(att.size)}
                    {att.truncated && (
                      <span className="attTruncated" data-attachment-truncated="true">
                        {" · "}
                        {local("truncated", "已截断")}
                      </span>
                    )}
                  </>
                )}
              </small>
            </div>
            {!att.parsing && warnTooltip && (
              <span
                className="attWarnIcon"
                title={warnTooltip}
                aria-label={warnTooltip}
                data-attachment-warning="true"
              >
                <AlertTriangle size={13} />
              </span>
            )}
            <button
              type="button"
              className="attRemove"
              aria-label={local("Remove ", "移除 ") + att.name}
              onClick={() => onRemoveAttachment(att.id)}
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function ComposerFolderPopover({
  triggerRef,
  allowedDirs,
  selectedDir,
  onSelectDir,
  onManageFolders,
  onClose,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  allowedDirs: string[];
  selectedDir?: string;
  onSelectDir: (dir: string | null) => void;
  onManageFolders: () => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<PopoverGeometry | null>(() => {
    if (!triggerRef.current || typeof window === "undefined") return null;
    return computePopoverPosition({
      triggerRect: triggerRef.current.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredHeight: 240,
      preferredWidth: 280,
    });
  });

  const updatePos = useCallback(() => {
    const trEl = triggerRef.current;
    if (!trEl) return;
    const measuredH = menuRef.current
      ? Math.max(menuRef.current.scrollHeight + 2, 120)
      : 240;
    setPos(
      computePopoverPosition({
        triggerRect: trEl.getBoundingClientRect(),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        desiredHeight: measuredH,
        preferredWidth: 280,
      }),
    );
  }, [triggerRef]);

  useLayoutEffect(() => {
    updatePos();
  }, [updatePos, allowedDirs.length, selectedDir]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        !target ||
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose, triggerRef, updatePos]);

  if (typeof document === "undefined") return null;

  const style: React.CSSProperties = pos
    ? {
        position: "fixed",
        left: `${pos.left}px`,
        width: `${pos.width}px`,
        maxHeight: `${pos.maxHeight}px`,
        top: pos.top !== undefined ? `${pos.top}px` : "auto",
        bottom: pos.bottom !== undefined ? `${pos.bottom}px` : "auto",
      }
    : { position: "fixed", visibility: "hidden" };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="drop windowAgentMenu composerFolderMenu"
      data-composer-folder-menu=""
      style={style}
    >
      <div className="windowAgentHead">
        {local("Read-only local folder", "关联本地文件夹（只读）")}
      </div>
      {allowedDirs.length > 0 ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="windowAgentItem ctxMenuItem"
            data-composer-folder-option="none"
            data-selected={String(!selectedDir)}
            onClick={() => {
              onSelectDir(null);
              onClose();
            }}
          >
            <span className="windowAgentOptionLabel">
              {local("No folder", "不关联文件夹")}
            </span>
            {!selectedDir && <Check size={14} className="windowAgentCheck" />}
          </button>
          <div className="dropSep" />
          {allowedDirs.map((dir) => {
            const isActive = selectedDir === dir;
            return (
              <button
                key={dir}
                type="button"
                role="menuitem"
                className="windowAgentItem ctxMenuItem"
                data-composer-folder-option={dir}
                data-selected={String(isActive)}
                title={dir}
                onClick={() => {
                  onSelectDir(dir);
                  onClose();
                }}
              >
                <FolderOpen size={14} />
                <span className="composerFolderItemText">
                  <strong>{folderBaseName(dir)}</strong>
                  <small>{dir}</small>
                </span>
                {isActive && <Check size={14} className="windowAgentCheck" />}
              </button>
            );
          })}
        </>
      ) : (
        <div className="windowAgentEmpty">
          {local(
            "No folders allowed yet. Add one in Settings.",
            "尚未授权本地文件夹，可前往设置添加。",
          )}
        </div>
      )}
      <div className="dropSep" />
      <button
        type="button"
        role="menuitem"
        className="windowAgentItem ctxMenuItem windowAgentManage"
        data-composer-folder-manage="true"
        onClick={() => {
          onClose();
          onManageFolders();
        }}
      >
        <Settings size={14} />
        <span>{local("Manage allowed folders…", "管理允许的文件夹…")}</span>
      </button>
    </div>,
    document.body,
  );
}

function QueuedRequestRow({
  q,
  job,
  index,
}: {
  q: Requests;
  job: Job;
  index: number;
}) {
  const preview = formatComposerRequestPreview({
    text: job.text,
    attachments: q.getAttachmentsFor(job.id),
    lang: getLanguage(),
  });
  const hover = useRequestHoverPreview(preview.fullText);

  return (
    <div className="row" data-queued-request-row={job.id}>
      <span
        ref={(el) => {
          hover.triggerRef.current = el;
          hover.textRef.current = el;
        }}
        className={
          "outboxRequestTrigger" + (hover.canPreview ? " previewable" : "")
        }
        data-queued-request-trigger=""
        data-queued-request-previewable={hover.canPreview ? "true" : "false"}
        tabIndex={hover.canPreview ? 0 : undefined}
        aria-describedby={hover.open ? hover.popoverId : undefined}
        {...hover.triggerHandlers}
      >
        {index + 1}. {preview.inlineText}
      </span>
      {hover.canPreview && (
        <ComposerRequestPreviewPopover
          open={hover.open}
          popoverId={hover.popoverId}
          fullText={preview.fullText}
          kind="queued"
          triggerRef={hover.triggerRef}
          popoverRef={hover.popoverRef}
          onEnter={hover.openNow}
          onLeave={hover.scheduleClose}
          onClose={hover.closeNow}
        />
      )}
      <IconButton
        label={local("Edit request", "编辑请求")}
        disabled={!!q.revision}
        onClick={() => q.beginRevision(job)}
      >
        <Pencil />
      </IconButton>
      <IconButton
        label={local("Remove request", "移除请求")}
        onClick={() => q.remove(job.id)}
      >
        <X />
      </IconButton>
    </div>
  );
}

export function ComposerOutbox({
  q,
  pending,
  showResume,
}: {
  q: Requests;
  pending: readonly Job[];
  showResume: boolean;
}) {
  return (
    <div
      className="outbox"
      aria-label={local("Waiting requests", "等待发送")}
    >
      {showResume && (
        <button
          className="resume"
          type="button"
          disabled={!!q.revision}
          onClick={() => q.resume()}
        >
          <Play />
          {local("Resume queue", "继续队列")}
        </button>
      )}
      {pending.map((job, i) =>
        q.revision?.id === job.id ? (
          <Revision
            key={job.id}
            q={q}
            text={q.revision.text}
            title={`${local("Edit queued request", "编辑排队请求")} #${i + 1}`}
          />
        ) : (
          <QueuedRequestRow key={job.id} q={q} job={job} index={i} />
        ),
      )}
    </div>
  );
}
