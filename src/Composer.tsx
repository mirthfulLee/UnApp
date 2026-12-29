import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
const Progress = lazy(() =>
  import("./CoordinationProgress").then((m) => ({ default: m.Progress })),
);
import {
  AlertCircle,
  ArrowUp,
  FolderOpen,
  Info,
  LoaderCircle,
  Paperclip,
  Square,
  ListPlus,
  Zap,
  Play,
  X,
} from "lucide-react";
import { getLanguage, local, tr } from "./i18n";
import { type Workspace } from "./model";
import { type Mode, type PAQuestion } from "./protocol";
import {
  formatAttachmentSummary,
  revokeAttachmentUrl,
  revokeAttachmentUrls,
  type DraftAttachment,
} from "./attachments";
import { formatComposerRequestPreview } from "./composerRequestPreview";
import {
  ComposerRequestPreviewPopover,
  useRequestHoverPreview,
} from "./ComposerRequestPreviewPopover";
import { IconButton } from "./ui";
import type { Requests } from "./useRequests";
import {
  WindowAgentPicker,
  type WindowAgentPickerProps,
} from "./WindowAgentPicker";
import "./composer.css";

const ComposerAttachTray = lazy(() =>
  import("./ComposerExtras").then((m) => ({ default: m.ComposerAttachTray })),
);
const ComposerFolderPopover = lazy(() =>
  import("./ComposerExtras").then((m) => ({ default: m.ComposerFolderPopover })),
);
const ComposerOutbox = lazy(() =>
  import("./ComposerExtras").then((m) => ({ default: m.ComposerOutbox })),
);
const ContextUsageRing = lazy(() =>
  import("./ContextUsageRing").then((m) => ({ default: m.ContextUsageRing })),
);
const PaQuestionBar = lazy(() =>
  import("./PaQuestionPopover").then((m) => ({ default: m.PaQuestionBar })),
);
const PaCompanionNote = lazy(() =>
  import("./PaQuestionPopover").then((m) => ({ default: m.PaCompanionNote })),
);

function fit(el: HTMLTextAreaElement) {
  const scroll = el.scrollTop;
  el.style.height = "auto";
  const nextHeight = el.scrollHeight;
  const maxHeight = parseFloat(getComputedStyle(el).maxHeight);
  const exceedsMax = Number.isFinite(maxHeight) && maxHeight > 0 && nextHeight > maxHeight + 1;
  el.style.height = (exceedsMax ? maxHeight : nextHeight) + "px";
  el.style.overflowY = exceedsMax ? "auto" : "hidden";
  el.scrollTop = exceedsMax ? scroll : 0;
  if (el === document.activeElement) {
    el.parentElement?.scrollIntoView({ block: "nearest" });
    el.closest(".composerWrap")?.scrollIntoView({ block: "nearest" });
  }
}

function useMessage(
  value: string,
  set: (text: string) => void,
  accept: () => void,
  cancel?: () => void,
) {
  const area = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    fit(area.current!);
  }, [value]);
  useLayoutEffect(() => {
    const el = area.current!;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      fit(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      composing.current ||
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229
    )
      return;
    if (e.key === "Escape" && cancel) {
      e.preventDefault();
      if (!e.repeat) cancel();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) accept();
    }
  }
  return {
    field: {
      rows: 1,
      ref: area,
      value,
      maxLength: 280,
      autoComplete: "off",
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        set(e.target.value),
      onKeyDown,
    },
  };
}

export type WindowFolderPickerProps = {
  allowedDirs: string[];
  selectedDir?: string;
  disabled?: boolean;
  onSelectDir: (dir: string | null) => void;
  onManageFolders: () => void;
};

function folderBaseName(dirPath: string): string {
  const parts = dirPath.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || dirPath;
}

export function Composer({
  s,
  q,
  mode,
  agentPicker,
  folderPicker,
  showContextUsage = true,
  onResetContext,
  targetTaskId,
  focusTargetLabel,
  readOnlyNotice,
  paPaused,
  paAvatar,
}: {
  s: Workspace;
  q: Requests;
  mode: Mode;
  agentPicker?: WindowAgentPickerProps;
  folderPicker?: WindowFolderPickerProps;
  showContextUsage?: boolean;
  onResetContext?: () => void;
  targetTaskId?: string;
  focusTargetLabel?: string;
  readOnlyNotice?: {
    label: string;
    onBackToLatest: () => void;
    onForkToEdit?: () => void;
  };
  paPaused?: {
    name: string;
    onResume: () => void;
  };
  paAvatar?: {
    src: string;
    name: string;
  };
}) {
  const effectiveTaskId = targetTaskId !== undefined ? targetTaskId : s.active;
  const task = effectiveTaskId
    ? s.tasks.find((t) => t.id === effectiveTaskId)
    : undefined;
  const value = task ? task.input : s.goal;
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [attachError, setAttachError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const attachmentsRef = useRef<DraftAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(
    () => () => {
      revokeAttachmentUrls(attachmentsRef.current);
    },
    [],
  );

  async function addFiles(incoming: Iterable<File | Blob>) {
    const list = Array.from(incoming);
    if (!list.length) return;
    const { readDraftAttachment } = await import("./attachmentReader");
    let count = attachmentsRef.current.length;
    const added: Array<{ attachment: DraftAttachment; file: File | Blob }> = [];
    let firstErr = "";
    for (const file of list) {
      const res = await readDraftAttachment(file, count);
      if (res.ok) {
        added.push({ attachment: res.attachment, file });
        count++;
      } else if (!firstErr) {
        firstErr = res.error;
      }
    }
    if (added.length) {
      setAttachments((prev) => [...prev, ...added.map((x) => x.attachment)]);
    }
    setAttachError(firstErr);

    // Server-side structured ingestion for Office/PDF rich documents & CSV/TSV
    const ingestTargets = added.filter(
      ({ attachment }) =>
        attachment.kind === "document" ||
        attachment.ext === ".csv" ||
        attachment.ext === ".tsv",
    );
    if (ingestTargets.length > 0) {
      const { ingestDocumentFile } = await import("./deliverablesClient");
      for (const { attachment, file } of ingestTargets) {
        const isBinaryDoc = attachment.kind === "document";
        try {
          const ingested = await ingestDocumentFile(
            file,
            attachment.name,
            !isBinaryDoc && attachment.textContent !== undefined
              ? { textOverride: attachment.textContent, mimeType: attachment.mime }
              : { mimeType: attachment.mime },
          );
          const tablesSummary = ingested.tables?.slice(0, 12).map((tbl) => ({
            name: tbl.name,
            headers: tbl.headers.slice(0, 40),
            totalRows: tbl.totalRows,
            ...(tbl.numericStats?.length
              ? { numericStats: tbl.numericStats.slice(0, 24) }
              : {}),
          }));
          setAttachments((prev) =>
            prev.map((item) =>
              item.id !== attachment.id
                ? item
                : {
                    ...item,
                    kind: "document",
                    parsing: false,
                    docKind: ingested.kind,
                    pageOrSheetCount: ingested.pageOrSheetCount,
                    summaryLabel: ingested.summaryLabel,
                    promptDigest: ingested.promptDigest.slice(0, 8000),
                    ...(tablesSummary?.length ? { tablesSummary } : {}),
                    ...(ingested.isLikelyScanned ? { isLikelyScanned: true } : {}),
                    ...(ingested.warnings?.length
                      ? { warnings: ingested.warnings }
                      : {}),
                    truncated: item.truncated || ingested.truncated,
                  },
            ),
          );
        } catch (err) {
          if (isBinaryDoc) {
            setAttachments((prev) => prev.filter((item) => item.id !== attachment.id));
            setAttachError(
              err instanceof Error
                ? err.message
                : local(
                    `Failed to parse "${attachment.name}".`,
                    `解析文档「${attachment.name}」失败。`,
                  ),
            );
          } else {
            // For plain CSV/TSV, gracefully retain local textContent if server ingest is offline
            setAttachments((prev) =>
              prev.map((item) =>
                item.id === attachment.id ? { ...item, parsing: false } : item,
              ),
            );
          }
        }
      }
    }
  }

  function removeAttachment(id: string) {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target) revokeAttachmentUrl(target);
      return prev.filter((a) => a.id !== id);
    });
    setAttachError("");
  }

  function clearAttachments() {
    revokeAttachmentUrls(attachmentsRef.current);
    setAttachments([]);
    setAttachError("");
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items ?? []);
    const pastedImages: File[] = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) pastedImages.push(f);
      }
    }
    if (!pastedImages.length) {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      pastedImages.push(...files);
    }
    if (pastedImages.length) {
      e.preventDefault();
      void addFiles(pastedImages);
    }
  }

  function onDragOver(e: DragEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dragging) setDragging(true);
  }

  function onDragLeave(e: DragEvent<HTMLFormElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragging(false);
    }
  }

  function onDrop(e: DragEvent<HTMLFormElement>) {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) void addFiles(files);
  }

  const { field } = useMessage(value, set, submit);
  // R64: Strictly scope progress banner, queued outbox, errors & busy controls
  // to the currently focused PApp (never leak background PApp A into Welcome or idle PApp B).
  const scopedRunning = effectiveTaskId
    ? q.getRunningFor(effectiveTaskId)
    : undefined;
  const scopedPending = effectiveTaskId ? q.getQueuedFor(effectiveTaskId) : [];
  const scopedError = q.getErrorFor(effectiveTaskId);
  const scopedRetry = q.getRetryLastFailedFor(effectiveTaskId);
  const scopedHeld = Boolean(
    effectiveTaskId &&
      q.revision &&
      scopedPending.some((j) => j.id === q.revision?.id),
  );
  const isViewingRunningBuild = Boolean(
    task?.building && scopedRunning && scopedRunning.shellTaskId === task.id,
  );
  // R68: Strip redundant "{AgentLabel} · {SurfaceTitle} · {StageLabel}" prefix so
  // the user's actual request gets full horizontal width, and show full multi-line text on hover.
  const runningPreview =
    scopedRunning && !scopedError && !isViewingRunningBuild
      ? formatComposerRequestPreview({
          text: scopedRunning.text,
          attachments: q.getAttachmentsFor(scopedRunning.id),
          lang: getLanguage(),
        })
      : null;
  const runningHover = useRequestHoverPreview(runningPreview?.fullText ?? "");
  const isRunningStatus = Boolean(runningPreview);
  const msg =
    scopedError ||
    (runningPreview
      ? runningPreview.inlineText || local("Processing request…", "处理请求中…")
      : scopedHeld && !q.paused
        ? local("Waiting for your edit", "正在等待编辑完成")
        : task
          ? task.kind === "decision" &&
            task.note === (task.summary?.answer ?? task.plan.answer)
            ? ""
            : task.note
          : s.question);
  // R67: Natural user-centric follow-up placeholder (zero BI jargon)
  const placeholder = !task
    ? local("Ask your personal agent…", "告诉 PA 你的需求…")
    : local(
        "Ask a follow-up or share your preferences…",
        "继续追问，或补充你的偏好…",
      );
  function set(value: string) {
    q.edit((n) => {
      if (effectiveTaskId) {
        const target = n.tasks.find((t) => t.id === effectiveTaskId);
        if (target) {
          target.input = value;
          target.note = "";
        }
      } else {
        n.goal = value;
        n.question = "";
      }
    });
  }
  const interrupt = local("Interrupt and send", "打断并发送"),
    queue = local("Add to queue", "加入队列");
  const scopedHead = scopedRunning ?? scopedPending[0];
  const flight = !q.review && scopedHead?.coordination;
  const pending = scopedPending;
  const sendLabel = scopedRunning
    ? q.policy === "queue"
      ? queue
      : interrupt
    : pending.length
      ? queue
      : tr("发送指令");
  const hasParsingAttachments = attachments.some((a) => a.parsing);
  const canSend =
    !readOnlyNotice &&
    !paPaused &&
    !hasParsingAttachments &&
    Boolean(value.trim() || attachments.length > 0);
  function dispatchSubmit(once?: "queue" | "interrupt") {
    if (!canSend) return;
    const currentAtts = attachmentsRef.current;
    const memoryAtts = currentAtts.length
      ? currentAtts.map(({ objectUrl: _dropUrl, ...rest }) => ({ ...rest }))
      : undefined;
    const fallbackText = currentAtts.length
      ? `${local("Open attachment: ", "查看附件：")}${formatAttachmentSummary(currentAtts)}`.slice(
          0,
          260,
        )
      : "";
    const effectiveText = value.trim() ? value : fallbackText;
    if (currentAtts.length) {
      clearAttachments();
    }
    q.submit(
      effectiveText,
      effectiveTaskId,
      once,
      false,
      undefined,
      memoryAtts,
    );
  }
  function submit() {
    dispatchSubmit();
  }
  const other = q.policy === "queue" ? "interrupt" : "queue";
  const selectedDir = folderPicker?.selectedDir;
  const hasTrayItems = attachments.length > 0 || Boolean(selectedDir);
  const showPaQuestionPill = Boolean(
    task &&
      !task.building &&
      !scopedRunning &&
      !readOnlyNotice &&
      !paPaused &&
      task.paQuestions?.some(
        (item) => item.status !== "answered" && item.status !== "dismissed",
      ),
  );
  const effectivePaNote = (
    task?.paNote ||
    (task && "research" in task ? task.research?.paNote : undefined) ||
    ""
  ).trim();
  const showPaCompanionNote = Boolean(
    !showPaQuestionPill &&
      task &&
      !task.building &&
      !scopedRunning &&
      !readOnlyNotice &&
      !paPaused &&
      effectivePaNote,
  );

  function dismissPaNote() {
    if (!effectiveTaskId) return;
    q.edit((n) => {
      const target = n.tasks.find((t) => t.id === effectiveTaskId);
      if (target) {
        delete target.paNote;
        if ("research" in target && target.research?.paNote) {
          target.research = { ...target.research };
          delete target.research.paNote;
        }
      }
    });
  }

  function dismissPaQuestions() {
    if (!effectiveTaskId) return;
    q.edit((n) => {
      const target = n.tasks.find((t) => t.id === effectiveTaskId);
      if (target?.paQuestions?.length) {
        target.paQuestions = target.paQuestions.map((item) =>
          item.status !== "answered" && item.status !== "dismissed"
            ? { ...item, status: "dismissed" }
            : item,
        );
      }
    });
  }

  function confirmPaQuestions(
    message: string,
    updatedQuestions: PAQuestion[],
  ) {
    if (!effectiveTaskId) return;
    q.edit((n) => {
      const target = n.tasks.find((t) => t.id === effectiveTaskId);
      if (target) target.paQuestions = updatedQuestions;
    });
    q.submit(message, effectiveTaskId);
  }

  return (
    <div className="composerWrap">
      {showPaQuestionPill && task?.paQuestions && (
        <Suspense fallback={null}>
          <PaQuestionBar
            taskId={effectiveTaskId}
            allQuestions={task.paQuestions}
            onConfirm={confirmPaQuestions}
            onDismiss={dismissPaQuestions}
          />
        </Suspense>
      )}
      {showPaCompanionNote && (
        <Suspense fallback={null}>
          <PaCompanionNote
            note={effectivePaNote}
            paAvatar={paAvatar}
            onDismiss={dismissPaNote}
          />
        </Suspense>
      )}
      {focusTargetLabel && (
        <div className="composerFocusBar" data-composer-focus-target="">
          <span>{focusTargetLabel}</span>
        </div>
      )}
      {paPaused && (
        <div
          className="composerReadOnlyNotice composerPausedNotice"
          role="status"
          data-pa-paused-banner=""
        >
          <span>
            {local(
              `${paPaused.name} is paused. Existing items stay interactive; resume to send new prompts.`,
              `「${paPaused.name}」已暂停。现有内容仍可交互；恢复后即可继续发送新指令。`,
            )}
          </span>
          <div className="composerReadOnlyActions">
            <button
              type="button"
              className="primary"
              data-pa-resume-inline=""
              onClick={paPaused.onResume}
            >
              <Play size={13} />
              {local("Resume PA", "恢复此 PA")}
            </button>
          </div>
        </div>
      )}
      {readOnlyNotice && (
        <div
          className="composerReadOnlyNotice"
          role="status"
          data-composer-readonly-notice=""
        >
          <span>{readOnlyNotice.label}</span>
          <div className="composerReadOnlyActions">
            <button
              type="button"
              className="secondary"
              onClick={readOnlyNotice.onBackToLatest}
            >
              {local("Back to latest", "返回最新")}
            </button>
            {readOnlyNotice.onForkToEdit && (
              <button
                type="button"
                className="primary"
                onClick={readOnlyNotice.onForkToEdit}
              >
                {local("Fork to edit", "分叉后修改")}
              </button>
            )}
          </div>
        </div>
      )}
      {msg && (
        <div
          ref={
            isRunningStatus
              ? (el) => {
                  runningHover.triggerRef.current = el;
                }
              : undefined
          }
          role="status"
          tabIndex={isRunningStatus && runningHover.canPreview ? 0 : undefined}
          aria-describedby={
            isRunningStatus && runningHover.open
              ? runningHover.popoverId
              : undefined
          }
          className={
            "response" +
            (isRunningStatus
              ? " processing" + (runningHover.canPreview ? " previewable" : "")
              : "")
          }
          data-composer-status={
            isRunningStatus ? "running" : scopedError ? "error" : "note"
          }
          data-running-request-previewable={
            isRunningStatus
              ? runningHover.canPreview
                ? "true"
                : "false"
              : undefined
          }
          {...(isRunningStatus ? runningHover.triggerHandlers : {})}
        >
          {scopedError ? (
            <AlertCircle size={15} />
          ) : isRunningStatus ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Info size={15} />
          )}
          <span
            ref={
              isRunningStatus
                ? (el) => {
                    runningHover.textRef.current = el;
                  }
                : undefined
            }
            title={isRunningStatus ? undefined : msg}
          >
            {msg}
          </span>
          {scopedError && scopedRetry && (
            <button
              type="button"
              className="responseRetryBtn"
              data-composer-retry=""
              onClick={scopedRetry}
            >
              {local("Retry", "重试")}
            </button>
          )}
        </div>
      )}
      {isRunningStatus && runningPreview && runningHover.canPreview && (
        <ComposerRequestPreviewPopover
          open={runningHover.open}
          popoverId={runningHover.popoverId}
          fullText={runningPreview.fullText}
          kind="running"
          triggerRef={runningHover.triggerRef}
          popoverRef={runningHover.popoverRef}
          onEnter={runningHover.openNow}
          onLeave={runningHover.scheduleClose}
          onClose={runningHover.closeNow}
        />
      )}
      {attachError && (
        <div
          role="alert"
          className="attachError"
          data-composer-attach-error="true"
        >
          <span>{attachError}</span>
          <button
            type="button"
            aria-label={local("Dismiss attachment warning", "关闭附件提示")}
            onClick={() => setAttachError("")}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {hasTrayItems && (
        <Suspense fallback={null}>
          <ComposerAttachTray
            selectedDir={selectedDir}
            onClearDir={
              folderPicker ? () => folderPicker.onSelectDir(null) : undefined
            }
            attachments={attachments}
            onRemoveAttachment={removeAttachment}
          />
        </Suspense>
      )}
      {flight && scopedHead && (
        <Suspense fallback={null}>
          <Progress
            state={flight}
            paused={q.paused}
            blocked={!!q.revision}
            retry={q.resume}
            cancel={() =>
              scopedRunning ? q.stop(effectiveTaskId) : q.remove(scopedHead.id)
            }
          />
        </Suspense>
      )}
      {(pending.length > 0 ||
        (flight && q.paused && !flight.failed.length)) && (
        <Suspense fallback={null}>
          <ComposerOutbox
            q={q}
            pending={pending}
            showResume={Boolean(q.paused && (!flight || !flight.failed.length))}
          />
        </Suspense>
      )}
      <form
        className={"composer" + (dragging ? " dragging" : "")}
        data-composer-dropzone="true"
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          data-composer-file-input="true"
          accept=".pdf,.docx,.xlsx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/png,image/jpeg,image/webp,image/gif,.md,.markdown,.txt,.csv,.tsv,.json,.ts,.tsx,.js,.jsx,.mjs,.py,.rs,.go,.java,.css,.yml,.yaml,.toml,.sql,.log"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void addFiles(files);
          }}
        />
        <textarea
          {...field}
          data-pa="true"
          aria-label={task ? tr("任务指令") : tr("新目标")}
          placeholder={placeholder}
          enterKeyHint="send"
          onPaste={onPaste}
        />
        <div className="composerBar" data-composer-bar="">
          <div className="composerLeftTools">
            {agentPicker && <WindowAgentPicker {...agentPicker} />}
            <button
              type="button"
              className="composerIconBtn"
              data-composer-attach=""
              data-composer-attach-btn="true"
              aria-label={local(
                "Attach image or file",
                "添加图片或文件附件",
              )}
              title={local(
                "Attach file or paste image",
                "添加文件或粘贴图片",
              )}
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip size={16} />
            </button>
            {folderPicker && (
              <>
                <button
                  ref={folderBtnRef}
                  type="button"
                  className={
                    "composerIconBtn" +
                    (selectedDir || folderMenuOpen ? " active" : "")
                  }
                  disabled={folderPicker.disabled}
                  data-composer-folder-trigger=""
                  data-composer-folder-picker=""
                  data-selected-local-dir={selectedDir ?? ""}
                  aria-haspopup="menu"
                  aria-expanded={folderMenuOpen}
                  aria-label={
                    selectedDir
                      ? local("Linked folder", "已关联文件夹") +
                        ": " +
                        folderBaseName(selectedDir)
                      : local("Link local folder", "关联本地文件夹")
                  }
                  title={
                    selectedDir
                      ? `${local("Linked folder", "已关联文件夹")}: ${selectedDir}`
                      : local(
                          "Link an allowed local folder (read-only)",
                          "关联本地文件夹（只读）",
                        )
                  }
                  onClick={() => setFolderMenuOpen((v) => !v)}
                >
                  <FolderOpen size={16} />
                </button>
                {folderMenuOpen && (
                  <Suspense fallback={null}>
                    <ComposerFolderPopover
                      triggerRef={folderBtnRef}
                      allowedDirs={folderPicker.allowedDirs}
                      selectedDir={selectedDir}
                      onSelectDir={folderPicker.onSelectDir}
                      onManageFolders={folderPicker.onManageFolders}
                      onClose={() => setFolderMenuOpen(false)}
                    />
                  </Suspense>
                )}
              </>
            )}
          </div>
          <div className="sendTools">
            {showContextUsage !== false && (
              <Suspense fallback={null}>
                <ContextUsageRing
                  backendSession={task?.backendSession}
                  contextUsage={
                    task?.contextUsage ?? task?.backendSession?.contextUsage
                  }
                  agentId={
                    task?.backendSession?.agentId ??
                    task?.agentId ??
                    agentPicker?.selectedAgent?.id
                  }
                  modelId={task?.modelId ?? agentPicker?.selectedModelId}
                  onResetContext={onResetContext}
                />
              </Suspense>
            )}
            {scopedRunning && (
              <>
                <IconButton
                  label={tr("停止生成")}
                  onClick={() => q.stop(effectiveTaskId)}
                >
                  <Square size={14} fill="currentColor" />
                </IconButton>
                <IconButton
                  label={other === "interrupt" ? interrupt : queue}
                  disabled={!canSend}
                  onClick={() => dispatchSubmit(other)}
                >
                  {other === "interrupt" ? <Zap /> : <ListPlus />}
                </IconButton>
              </>
            )}
            <button
              className="send"
              type="submit"
              disabled={!canSend}
              aria-label={sendLabel}
              title={sendLabel}
            >
              {!scopedRunning && !pending.length ? (
                <ArrowUp size={17} />
              ) : !scopedRunning || q.policy === "queue" ? (
                <ListPlus size={17} />
              ) : (
                <Zap size={17} />
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
