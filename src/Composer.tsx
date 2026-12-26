import { Progress } from "./CoordinationProgress";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  ArrowUp,
  FileText,
  FolderOpen,
  Info,
  LoaderCircle,
  Paperclip,
  Settings,
  Square,
  ListPlus,
  Pencil,
  Check,
  Zap,
  Play,
  X,
} from "lucide-react";
import { local, tr } from "./i18n";
import { type Workspace } from "./model";
import { displayName } from "./workspace";
import { labels, type Mode } from "./protocol";
import {
  formatAttachmentSummary,
  revokeAttachmentUrl,
  revokeAttachmentUrls,
  type DraftAttachment,
} from "./attachments";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
import { IconButton } from "./ui";
import type { Requests } from "./useRequests";
import {
  WindowAgentPicker,
  type WindowAgentPickerProps,
} from "./WindowAgentPicker";
import "./composer.css";

function fit(el: HTMLTextAreaElement) {
  const scroll = el.scrollTop;
  el.style.height = "auto";
  el.style.height = el.scrollHeight + "px";
  el.scrollTop = scroll;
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

function Revision({
  q,
  text,
  title,
}: {
  q: Requests;
  text: string;
  title: string;
}) {
  const { field } = useMessage(
    text,
    q.updateRevision,
    q.saveRevision,
    q.cancelRevision,
  );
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
        {...field}
        autoFocus
        aria-label={local("Queued message", "排队消息")}
        enterKeyHint="done"
      />
    </div>
  );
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
  targetTaskId,
  focusTargetLabel,
  readOnlyNotice,
}: {
  s: Workspace;
  q: Requests;
  mode: Mode;
  agentPicker?: WindowAgentPickerProps;
  folderPicker?: WindowFolderPickerProps;
  targetTaskId?: string;
  focusTargetLabel?: string;
  readOnlyNotice?: {
    label: string;
    onBackToLatest: () => void;
    onForkToEdit: () => void;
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
  const attachmentsRef = useRef<DraftAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const fileInputRef = useRef<HTMLInputElement>(null);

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
    const added: DraftAttachment[] = [];
    let firstErr = "";
    for (const file of list) {
      const res = await readDraftAttachment(file, count);
      if (res.ok) {
        added.push(res.attachment);
        count++;
      } else if (!firstErr) {
        firstErr = res.error;
      }
    }
    if (added.length) {
      setAttachments((prev) => [...prev, ...added]);
    }
    setAttachError(firstErr);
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
  const source = (id: string, shellTaskId?: string) => {
    const item =
      s.tasks.find((t) => t.id === id) ??
      (shellTaskId ? s.tasks.find((t) => t.id === shellTaskId) : undefined);
    return item ? displayName(item) : local("New PApp", "新 PApp");
  };
  const running = q.running;
  const isViewingRunningBuild = Boolean(
    task?.building && running && running.shellTaskId === task.id,
  );
  const msg =
    q.error ||
    (running && !isViewingRunningBuild
      ? labels[running.mode] +
        " · " +
        source(running.source, running.shellTaskId) +
        " · " +
        (q.streamProgress || tr("正在处理…") + " " + running.text)
      : q.held && !q.paused
        ? local("Waiting for your edit", "正在等待编辑完成")
        : task
          ? task.kind === "decision" &&
            task.note === (task.summary?.answer ?? task.plan.answer)
            ? ""
            : task.note
          : s.question);
  const placeholder = !task
    ? local("Ask your personal agent…", "告诉 PA 你的需求…")
    : task.kind === "decision"
      ? local("Describe a new goal…", "描述一个新目标…")
      : task.kind === "plan"
        ? tr("例如：再推迟半小时")
        : task.kind === "mini"
          ? mode === "demo"
            ? tr("添加字段：成员")
            : tr("描述要调整的布局、字段或统计")
          : task.kind === "discover"
            ? local("Adjust this view…", "调整当前视图…")
            : task.kind === "flow"
              ? tr("新目标，例如：查看预算表格")
              : tr("例如：添加待办，整理会议纪要");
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
  const first = q.jobs[0];
  const flight = !q.review && first?.coordination;
  const pending = q.jobs.slice(running || q.review || flight ? 1 : 0);
  const sendLabel = running
    ? q.policy === "queue"
      ? queue
      : interrupt
    : pending.length
      ? queue
      : tr("发送指令");
  const canSend =
    !readOnlyNotice && Boolean(value.trim() || attachments.length > 0);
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

  return (
    <div className="composerWrap">
      {focusTargetLabel && (
        <div className="composerFocusBar" data-composer-focus-target="">
          <span>{focusTargetLabel}</span>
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
            <button
              type="button"
              className="primary"
              onClick={readOnlyNotice.onForkToEdit}
            >
              {local("Fork to edit", "分叉后修改")}
            </button>
          </div>
        </div>
      )}
      {msg && (
        <div
          role="status"
          className={"response" + (running && !q.error ? " processing" : "")}
          data-composer-status={running && !q.error ? "running" : q.error ? "error" : "note"}
        >
          {q.error ? (
            <AlertCircle size={15} />
          ) : running ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Info size={15} />
          )}
          <span title={msg}>{msg}</span>
        </div>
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
        <div
          className="attachTray"
          data-composer-attachments={attachments.length > 0 ? "true" : undefined}
          aria-label={local("Attached context", "已添加的附件与文件夹")}
        >
          {selectedDir && folderPicker && (
            <div
              className="attachChip folderChip"
              data-composer-folder-chip=""
              title={selectedDir}
            >
              <FolderOpen size={14} className="folderChipIcon" />
              <span className="folderChipName">
                {folderBaseName(selectedDir)}
              </span>
              <button
                type="button"
                className="attRemove"
                data-composer-folder-clear=""
                aria-label={local("Remove linked folder", "取消关联文件夹")}
                onClick={() => folderPicker.onSelectDir(null)}
              >
                <X size={13} />
              </button>
            </div>
          )}
          {attachments.map((att) => (
            <div
              key={att.id}
              className="attachChip"
              data-attachment-item={att.name}
              data-attachment-kind={att.kind}
            >
              {att.kind === "image" && att.objectUrl ? (
                <img
                  className="attThumb"
                  src={att.objectUrl}
                  alt={att.name}
                  data-attachment-thumb="true"
                />
              ) : (
                <span className="attIcon">
                  <FileText size={16} />
                </span>
              )}
              <div className="attMeta">
                <strong title={att.name}>{att.name}</strong>
                <small>
                  {att.width && att.height ? `${att.width}×${att.height} · ` : ""}
                  {formatBytes(att.size)}
                  {att.truncated && (
                    <span className="attTruncated" data-attachment-truncated="true">
                      {" · "}
                      {local("truncated", "已截断")}
                    </span>
                  )}
                </small>
              </div>
              <button
                type="button"
                className="attRemove"
                aria-label={local("Remove ", "移除 ") + att.name}
                onClick={() => removeAttachment(att.id)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {flight && (
        <Progress
          state={flight}
          paused={q.paused}
          blocked={!!q.revision}
          retry={q.resume}
          cancel={() => (running ? q.stop() : q.remove(first.id))}
        />
      )}
      {(pending.length > 0 ||
        (flight && q.paused && !flight.failed.length)) && (
        <div
          className="outbox"
          aria-label={local("Waiting requests", "等待发送")}
        >
          {q.paused && (!flight || !flight.failed.length) && (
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
                title={`${i + 1}. ${labels[job.mode]} · ${source(job.source, job.shellTaskId)}`}
              />
            ) : (
              <div key={job.id} className="row">
                <span title={job.text}>
                  {i + 1}. {labels[job.mode]} · {source(job.source, job.shellTaskId)} ·{" "}
                  {job.text}
                </span>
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
            ),
          )}
        </div>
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
          accept="image/png,image/jpeg,image/webp,image/gif,.md,.markdown,.txt,.csv,.tsv,.json,.ts,.tsx,.js,.jsx,.mjs,.py,.rs,.go,.java,.css,.yml,.yaml,.toml,.sql,.log"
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
              <Dropdown.Root>
                <Dropdown.Trigger asChild>
                  <button
                    type="button"
                    className={
                      "composerIconBtn" + (selectedDir ? " active" : "")
                    }
                    disabled={folderPicker.disabled}
                    data-composer-folder-trigger=""
                    data-composer-folder-picker=""
                    data-selected-local-dir={selectedDir ?? ""}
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
                  >
                    <FolderOpen size={16} />
                  </button>
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content
                    align="start"
                    side="top"
                    sideOffset={8}
                    avoidCollisions={true}
                    collisionPadding={12}
                    sticky="always"
                    className="drop windowAgentMenu composerFolderMenu"
                    data-composer-folder-menu=""
                  >
                    <div className="windowAgentHead">
                      {local("Read-only local folder", "关联本地文件夹（只读）")}
                    </div>
                    {folderPicker.allowedDirs.length > 0 ? (
                      <>
                        <Dropdown.Item
                          className="windowAgentItem"
                          data-composer-folder-option="none"
                          data-selected={String(!selectedDir)}
                          onSelect={() => folderPicker.onSelectDir(null)}
                        >
                          <span className="windowAgentOptionLabel">
                            {local("No folder", "不关联文件夹")}
                          </span>
                          {!selectedDir && (
                            <Check size={14} className="windowAgentCheck" />
                          )}
                        </Dropdown.Item>
                        <Dropdown.Separator className="dropSep" />
                        {folderPicker.allowedDirs.map((dir) => {
                          const isActive = selectedDir === dir;
                          return (
                            <Dropdown.Item
                              key={dir}
                              className="windowAgentItem"
                              data-composer-folder-option={dir}
                              data-selected={String(isActive)}
                              title={dir}
                              onSelect={() => folderPicker.onSelectDir(dir)}
                            >
                              <FolderOpen size={14} />
                              <span className="composerFolderItemText">
                                <strong>{folderBaseName(dir)}</strong>
                                <small>{dir}</small>
                              </span>
                              {isActive && (
                                <Check size={14} className="windowAgentCheck" />
                              )}
                            </Dropdown.Item>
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
                    <Dropdown.Separator className="dropSep" />
                    <Dropdown.Item
                      className="windowAgentItem windowAgentManage"
                      data-composer-folder-manage="true"
                      onSelect={folderPicker.onManageFolders}
                    >
                      <Settings size={14} />
                      <span>
                        {local("Manage allowed folders…", "管理允许的文件夹…")}
                      </span>
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            )}
          </div>
          <div className="sendTools">
            {running && (
              <>
                <IconButton label={tr("停止生成")} onClick={q.stop}>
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
              {!running && !pending.length ? (
                <ArrowUp size={17} />
              ) : !running || q.policy === "queue" ? (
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
