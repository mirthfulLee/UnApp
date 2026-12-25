import { useEffect, useState } from "react";
import {
  CheckCircle2,
  FilePlus2,
  FileText,
  FolderSearch,
  GitBranch,
  MessageSquarePlus,
  NotebookPen,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldOff,
  X,
} from "lucide-react";
import { local } from "./i18n.ts";
import { dataChannel } from "./data/channel.ts";
import { revokeCapabilityInWorkspace } from "./data/store.ts";
import {
  getPinRefreshInterval,
  setPinnedRefreshInterval,
  type MiniTask,
} from "./pinnedRefresh.ts";
import type { PinRefreshInterval } from "./model.ts";
import {
  launchGitHubIssuesInbox,
  launchGitHubPrBoard,
  launchLocalFilesInbox,
} from "./connectors.ts";
import {
  callMcpTool,
  cancelMcpWrite,
  confirmMcpWrite,
  previewMcpWrite,
  revokeMcpService,
} from "./mcpClient.ts";
import type { Mini, MiniMcpConnector, Row } from "./studio.ts";
import type { ResolvedBinding } from "./ui/datasets.ts";
import type {
  ControlledWritePreview,
  ControlledWriteTool,
  Output,
} from "./services/contracts.ts";
import { Modal, type Update } from "./ui.tsx";

const WRITABLE_EXT_RE = /\.(md|txt)$/i;

function extractIssueNumber(row?: Row): string {
  const title = row?.values.subject ?? row?.values.title ?? "";
  const match = title.match(/#(\d+)/);
  return match ? match[1] : "";
}

export function StudioMcpBar({
  task,
  connector,
  binding,
  inspectedRow,
  update,
}: {
  task: MiniTask;
  connector: MiniMcpConnector;
  binding: ResolvedBinding<Row[]>;
  inspectedRow?: Row;
  update: Update;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [repoInput, setRepoInput] = useState(connector.repo ?? "unapp-dev/unapp");
  const [ghMode, setGhMode] = useState<"mock" | "live">(
    connector.mode === "live" ? "live" : "mock",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [matches, setMatches] = useState<Output<"search_text">["matches"] | null>(null);
  const [excerpt, setExcerpt] = useState<Output<"read_excerpt"> | null>(null);
  const [comments, setComments] = useState<Output<"list_issue_comments"> | null>(null);

  const [writeMode, setWriteMode] = useState<ControlledWriteTool | null>(null);
  const [writePath, setWritePath] = useState("");
  const [writeBody, setWriteBody] = useState("");
  const [writeIssueNum, setWriteIssueNum] = useState("");
  const [pendingWrite, setPendingWrite] = useState<ControlledWritePreview | null>(null);

  const clearWriteDraft = () => {
    setWriteMode(null);
    setWritePath("");
    setWriteBody("");
    setWriteIssueNum("");
    setPendingWrite(null);
  };

  const clearSub = () => {
    setExcerpt(null);
    setMatches(null);
    setComments(null);
    setReceipt("");
    clearWriteDraft();
  };

  useEffect(
    () =>
      dataChannel.subscribeCapabilityRevocation((evt) => {
        if (evt.capability === connector.service) {
          clearSub();
          setError("");
        }
      }),
    [connector.service],
  );
  useEffect(() => {
    if (binding.revoked) clearSub();
  }, [binding.revoked]);

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("MCP connector operation failed.", "MCP 连接器操作失败。"),
      );
    } finally {
      setBusy(false);
    }
  }

  const refresh = (overrideMode?: "mock" | "live") =>
    runAction(async () => {
      const mode = overrideMode ?? ghMode;
      if (connector.service === "local-files") {
        await launchLocalFilesInbox(update, {
          dir: connector.dir === "." ? undefined : connector.dir,
          existingTaskId: task.id,
        });
      } else {
        const launch =
          connector.tool === "list_prs" ? launchGitHubPrBoard : launchGitHubIssuesInbox;
        await launch(update, { repo: repoInput, mode, existingTaskId: task.id });
      }
    });

  const revoke = () =>
    runAction(async () => {
      if (pendingWrite) await cancelMcpWrite(pendingWrite.token);
      await revokeMcpService(connector.service).catch(() => {});
      clearSub();
      update((s) =>
        revokeCapabilityInWorkspace(
          s,
          connector.service,
          local("Authorization revoked", "授权已撤销"),
        ),
      );
    });

  const openExcerpt = (filePath: string) =>
    filePath.trim()
      ? runAction(async () =>
          setExcerpt(
            await callMcpTool("read_excerpt", {
              path: filePath.trim(),
              startLine: 1,
              maxLines: 60,
            }),
          ),
        )
      : Promise.resolve();

  const runSearch = () =>
    searchQuery.trim()
      ? runAction(async () =>
          setMatches(
            (
              await callMcpTool("search_text", {
                query: searchQuery.trim(),
                maxMatches: 12,
              })
            ).matches,
          ),
        )
      : Promise.resolve();

  const isLocal = connector.service === "local-files";
  const inspectedPath = isLocal ? inspectedRow?.values.subject : undefined;
  const firstWritableFile = isLocal
    ? (binding.data?.find((r) => WRITABLE_EXT_RE.test(r.values.subject ?? ""))
        ?.values.subject ?? "")
    : "";
  const defaultIssueNum = !isLocal
    ? extractIssueNumber(inspectedRow) || extractIssueNumber(binding.data?.[0])
    : "";

  const openWriteComposer = (mode: ControlledWriteTool) => {
    setError("");
    setReceipt("");
    setPendingWrite(null);
    setWriteMode(mode);
    setWriteBody("");
    if (mode === "append_note") {
      setWritePath(
        inspectedPath && WRITABLE_EXT_RE.test(inspectedPath)
          ? inspectedPath
          : firstWritableFile,
      );
    } else if (mode === "create_draft") {
      setWritePath("notes/new-draft.md");
    } else {
      setWriteIssueNum(defaultIssueNum || "142");
    }
  };

  const requestWritePreview = () =>
    writeMode
      ? runAction(async () => {
          setReceipt("");
          let args: Record<string, unknown>;
          if (writeMode === "append_note" || writeMode === "create_draft") {
            args = { path: writePath.trim(), content: writeBody };
          } else {
            const num = Number(writeIssueNum.trim());
            if (!Number.isInteger(num) || num < 1) {
              throw new Error(
                local("Enter a valid positive Issue/PR number.", "请输入有效的正整数 Issue/PR 编号。"),
              );
            }
            args = {
              repo: repoInput.trim() || connector.repo || "unapp-dev/unapp",
              issueNumber: num,
              body: writeBody,
              mode: ghMode,
            };
          }
          const preview = await previewMcpWrite(writeMode, args);
          setPendingWrite(preview);
        })
      : Promise.resolve();

  const cancelPendingWrite = () =>
    runAction(async () => {
      if (pendingWrite) await cancelMcpWrite(pendingWrite.token);
      setPendingWrite(null);
    });

  const executePendingWrite = () =>
    pendingWrite
      ? runAction(async () => {
          const current = pendingWrite;
          if (current.tool === "append_note") {
            const res = await confirmMcpWrite("append_note", current.token);
            clearWriteDraft();
            setReceipt(
              local(
                `Appended ${res.bytesAppended} B to ${res.path} (${res.totalBytes} B total).`,
                `已安全追加 ${res.bytesAppended} 字节到 ${res.path}（总计 ${res.totalBytes} 字节）。`,
              ),
            );
            await launchLocalFilesInbox(update, {
              dir: connector.dir === "." ? undefined : connector.dir,
              existingTaskId: task.id,
            });
            setExcerpt(
              await callMcpTool("read_excerpt", {
                path: res.path,
                startLine: 1,
                maxLines: 80,
              }),
            );
          } else if (current.tool === "create_draft") {
            const res = await confirmMcpWrite("create_draft", current.token);
            clearWriteDraft();
            setReceipt(
              local(
                `Created draft ${res.path} (${res.bytes} B).`,
                `已新建草稿 ${res.path}（${res.bytes} 字节）。`,
              ),
            );
            await launchLocalFilesInbox(update, {
              dir: connector.dir === "." ? undefined : connector.dir,
              existingTaskId: task.id,
            });
            setExcerpt(
              await callMcpTool("read_excerpt", {
                path: res.path,
                startLine: 1,
                maxLines: 80,
              }),
            );
          } else {
            const res = await confirmMcpWrite("comment_issue", current.token);
            clearWriteDraft();
            setReceipt(
              local(
                `Comment #${res.commentId} posted to ${res.repo}#${res.issueNumber} (${res.mode}).`,
                `已提交评论 #${res.commentId} 到 ${res.repo}#${res.issueNumber}（${res.mode === "mock" ? "离线模拟" : "真实接口"}）。`,
              ),
            );
            const launch =
              connector.tool === "list_prs" ? launchGitHubPrBoard : launchGitHubIssuesInbox;
            await launch(update, {
              repo: res.repo,
              mode: res.mode,
              existingTaskId: task.id,
            });
            const list = await callMcpTool("list_issue_comments", {
              repo: res.repo,
              issueNumber: res.issueNumber,
              mode: res.mode,
              limit: 10,
            });
            setComments(list);
          }
        })
      : Promise.resolve();

  const badgeDetail = isLocal
    ? connector.mode === "custom"
      ? `${local("Custom root", "自定义目录")}: ${connector.rootLabel ?? "workspace"}`
      : `${local("Sample workspace", "内置样例目录")} (${connector.rootLabel ?? "sample-workspace"})`
    : `${connector.repo ?? repoInput} · ${
        connector.mode === "live"
          ? connector.authenticated
            ? local("Live · Authenticated", "实连 · 已鉴权")
            : local("Live · Public", "实连 · 公开")
          : local("Offline Mock", "离线模拟")
      }`;

  return (
    <div
      className="stMcpBar"
      data-mcp-connector={connector.service}
      data-dataset-id={binding.binding.datasetId}
      data-dataset-status={binding.status}
    >
      <div className="stMcpHead">
        <span className="stMcpBadge">
          {isLocal ? <FolderSearch size={14} /> : <GitBranch size={14} />}
          <strong>MCP · {connector.service}</strong>
          <small>{badgeDetail}</small>
        </span>

        <div className="stMcpActions">
          {!isLocal && !binding.revoked && (
            <>
              <div
                className="stMcpToggle"
                role="group"
                aria-label={local("GitHub mode", "GitHub 模式")}
              >
                {(
                  [
                    ["mock", local("Offline Mock", "离线模拟")],
                    ["live", local("Live REST", "真实接口")],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    disabled={busy}
                    aria-pressed={ghMode === m}
                    onClick={() => {
                      setGhMode(m);
                      void refresh(m);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="text"
                className="stMcpInput"
                aria-label={local("GitHub repository", "GitHub 仓库")}
                value={repoInput}
                disabled={busy}
                onChange={(e) => setRepoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void refresh();
                  }
                }}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy}
                data-mcp-open-comment="true"
                onClick={() => openWriteComposer("comment_issue")}
              >
                <MessageSquarePlus size={14} />
                {local("Reply comment", "回复评论")}
              </button>
            </>
          )}
          {isLocal && !binding.revoked && (
            <>
              {inspectedPath && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  data-mcp-read-excerpt=""
                  onClick={() => void openExcerpt(inspectedPath)}
                >
                  <FileText size={14} />
                  {local("Read excerpt", "读取摘录")}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                data-mcp-open-append="true"
                onClick={() => openWriteComposer("append_note")}
              >
                <NotebookPen size={14} />
                {local("Append to note", "追加到笔记")}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                data-mcp-open-draft="true"
                onClick={() => openWriteComposer("create_draft")}
              >
                <FilePlus2 size={14} />
                {local("New draft", "新建草稿")}
              </button>
            </>
          )}
          {task.pin && !binding.revoked && (
            <label className="stPinRefreshLabel">
              <span>{local("Auto-refresh", "定时刷新")}</span>
              <select
                className="stMcpInput"
                aria-label={local("Pinned auto-refresh interval", "已固定视图自动刷新档位")}
                data-pin-refresh-interval=""
                value={getPinRefreshInterval(task)}
                disabled={busy}
                onChange={(e) => {
                  const nextInterval = e.target.value as PinRefreshInterval;
                  update((s) => {
                    const found = s.tasks.find(
                      (x): x is MiniTask => x.kind === "mini" && x.id === task.id,
                    );
                    if (found) setPinnedRefreshInterval(found, nextInterval);
                  });
                }}
              >
                <option value="off">{local("Off", "关闭")}</option>
                <option value="1m">1m</option>
                <option value="5m">5m</option>
                <option value="15m">15m</option>
              </select>
            </label>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            data-mcp-refresh={connector.service}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} />
            {binding.revoked
              ? local("Re-authorize & load", "重新授权并加载")
              : local("Refresh", "刷新")}
          </button>
          {!binding.revoked && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-mcp-revoke={connector.service}
              onClick={() => void revoke()}
            >
              <ShieldOff size={14} />
              {local("Revoke access", "撤销授权")}
            </button>
          )}
        </div>
      </div>

      {binding.revoked && (
        <div className="stMcpRevoked" role="status" data-mcp-revoked={connector.service}>
          <ShieldAlert size={16} />
          <span>
            {local(
              "Authorization revoked — controlled MCP dataset cleared immediately. Re-authorize to load fresh read-only data.",
              "授权已撤销 — 受控 MCP 数据集已立即清空。重新授权后可再次加载。",
            )}
          </span>
        </div>
      )}

      {!binding.revoked && writeMode && (
        <div className="stMcpComposer" data-mcp-write-composer={writeMode}>
          <div className="stMcpSubHead">
            <strong>
              {writeMode === "append_note"
                ? local("Append to note (.md / .txt · two-phase confirm)", "追加到笔记（.md / .txt · 两阶段确认）")
                : writeMode === "create_draft"
                  ? local("Create new draft (.md / .txt · no overwrite)", "新建草稿（.md / .txt · 禁止覆盖已有文件）")
                  : local("Reply to GitHub Issue/PR (two-phase confirm)", "回复 GitHub Issue/PR 评论（两阶段确认）")}
            </strong>
            <button
              type="button"
              aria-label={local("Close write form", "关闭编辑框")}
              onClick={clearWriteDraft}
            >
              <X size={13} />
            </button>
          </div>

          {writeMode === "comment_issue" ? (
            <div className="stMcpComposerRow">
              <label>
                <span>{local("Issue / PR #", "Issue / PR 编号")}</span>
                <input
                  type="number"
                  min={1}
                  className="field"
                  aria-label={local("Issue or PR number", "Issue 或 PR 编号")}
                  value={writeIssueNum}
                  disabled={busy}
                  data-mcp-write-issue=""
                  onChange={(e) => setWriteIssueNum(e.target.value)}
                />
              </label>
              <small>
                {repoInput} ·{" "}
                {ghMode === "live"
                  ? local("Live REST (requires GITHUB_TOKEN)", "真实接口（需配置 GITHUB_TOKEN）")
                  : local("Offline Mock (isolated memory)", "离线模拟（内存隔离态）")}
              </small>
            </div>
          ) : (
            <label className="stMcpField">
              <span>{local("Relative path inside whitelist root", "白名单根目录内的相对路径")}</span>
              <input
                type="text"
                className="field"
                aria-label={local("Target relative file path", "目标相对文件路径")}
                placeholder={
                  writeMode === "append_note"
                    ? "notes/plan.md"
                    : "notes/meeting-draft.md"
                }
                value={writePath}
                disabled={busy}
                data-mcp-write-path=""
                onChange={(e) => setWritePath(e.target.value)}
              />
            </label>
          )}

          <label className="stMcpField">
            <span>
              {writeMode === "comment_issue"
                ? local("Comment body", "评论内容")
                : local("Text content", "写入文本内容")}
            </span>
            <textarea
              className="field"
              rows={3}
              aria-label={local("Controlled write content", "受控写入内容")}
              placeholder={
                writeMode === "append_note"
                  ? local("Text to append to the note…", "输入要追加到笔记末尾的内容…")
                  : writeMode === "create_draft"
                    ? local("# Draft title\n\nKey points…", "# 草稿标题\n\n核心要点…")
                    : local("Write a concise comment…", "输入简洁评论内容…")
              }
              value={writeBody}
              disabled={busy}
              data-mcp-write-body=""
              onChange={(e) => setWriteBody(e.target.value)}
            />
          </label>

          <div className="stMcpActions">
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                !writeBody.trim() ||
                (writeMode === "comment_issue"
                  ? !writeIssueNum.trim()
                  : !writePath.trim())
              }
              data-mcp-write-preview-btn="true"
              onClick={() => void requestWritePreview()}
            >
              {local("Preview before confirming", "生成预览并确认")}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={clearWriteDraft}
            >
              {local("Cancel", "取消")}
            </button>
          </div>
        </div>
      )}

      {receipt && !binding.revoked && (
        <div className="stMcpReceipt" role="status" data-mcp-write-receipt="">
          <CheckCircle2 size={15} />
          <span>{receipt}</span>
        </div>
      )}

      {isLocal && !binding.revoked && (
        <div className="stMcpSearch">
          <Search size={14} />
          <input
            type="search"
            aria-label={local("Search text in workspace", "搜索工作区文本")}
            placeholder={local(
              "Search text in workspace (e.g. symlink, Dataset, MIT)…",
              "搜索工作区文本（如 symlink、Dataset、MIT）…",
            )}
            value={searchQuery}
            disabled={busy}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runSearch();
              }
            }}
          />
          <button
            type="button"
            className="secondary"
            disabled={busy || !searchQuery.trim()}
            onClick={() => void runSearch()}
          >
            {local("Search", "检索")}
          </button>
        </div>
      )}

      {matches && (
        <div className="stMcpMatches" data-mcp-matches="">
          <div className="stMcpSubHead">
            <span>
              {local(
                `${matches.length} text match(es)`,
                `共找到 ${matches.length} 处匹配`,
              )}
            </span>
            <button type="button" onClick={() => setMatches(null)}>
              <X size={13} />
            </button>
          </div>
          {!matches.length ? (
            <p className="stEmpty">{local("No matches found.", "未找到匹配文本。")}</p>
          ) : (
            <ul>
              {matches.map((m, idx) => (
                <li key={`${m.path}:${m.line}:${idx}`}>
                  <button type="button" onClick={() => void openExcerpt(m.path)}>
                    <code>
                      {m.path}:{m.line}
                    </code>
                    <span>{m.snippet}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {excerpt && (
        <div className="stMcpExcerpt" data-mcp-excerpt={excerpt.path}>
          <div className="stMcpSubHead">
            <code>
              {excerpt.path} · L{excerpt.startLine}–L{excerpt.endLine} /{" "}
              {excerpt.totalLines}
              {excerpt.truncated ? local(" (truncated)", "（已截断）") : ""}
            </code>
            <button
              type="button"
              aria-label={local("Close excerpt", "关闭摘录")}
              onClick={() => setExcerpt(null)}
            >
              <X size={13} />
            </button>
          </div>
          <pre>{excerpt.content}</pre>
        </div>
      )}

      {comments && (
        <div className="stMcpExcerpt" data-mcp-comments="">
          <div className="stMcpSubHead">
            <code>
              {comments.repo}#{comments.issueNumber} · {comments.items.length}{" "}
              {local("comment(s)", "条评论")}
            </code>
            <button
              type="button"
              aria-label={local("Close comments", "关闭评论列表")}
              onClick={() => setComments(null)}
            >
              <X size={13} />
            </button>
          </div>
          <ul className="stMcpCommentList">
            {comments.items.map((c) => (
              <li key={c.id}>
                <strong>@{c.author}</strong> <small>#{c.id}</small>
                <p>{c.body}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <p className="stMcpError" role="alert" data-mcp-error="">
          {error}
        </p>
      )}

      {pendingWrite && !binding.revoked && (
        <Modal
          title={
            pendingWrite.tool === "append_note"
              ? local("Confirm append to note", "确认追加到笔记")
              : pendingWrite.tool === "create_draft"
                ? local("Confirm create draft", "确认新建草稿")
                : local("Confirm GitHub comment", "确认提交 GitHub 评论")
          }
          close={() => void cancelPendingWrite()}
        >
          <div className="stMcpConfirmBody" data-mcp-write-confirm-modal="">
            {pendingWrite.tool === "append_note" && (
              <>
                <p className="stMcpPreviewMeta">
                  <strong>{pendingWrite.preview.path}</strong> ·{" "}
                  {pendingWrite.preview.currentBytes} B →{" "}
                  {pendingWrite.preview.nextBytes} B (+{pendingWrite.preview.appendBytes} B)
                </p>
                <pre>{pendingWrite.preview.previewText}</pre>
              </>
            )}
            {pendingWrite.tool === "create_draft" && (
              <>
                <p className="stMcpPreviewMeta">
                  <strong>{pendingWrite.preview.path}</strong> ·{" "}
                  {pendingWrite.preview.bytes} B ·{" "}
                  {local("New file only (no overwrite)", "仅新建文件（不覆盖已有文件）")}
                </p>
                <pre>{pendingWrite.preview.previewText}</pre>
              </>
            )}
            {pendingWrite.tool === "comment_issue" && (
              <>
                <p className="stMcpPreviewMeta">
                  <strong>
                    {pendingWrite.preview.repo}#{pendingWrite.preview.issueNumber}
                  </strong>{" "}
                  ·{" "}
                  {pendingWrite.preview.mode === "live"
                    ? local("Live REST", "真实接口")
                    : local("Offline Mock", "离线模拟")}{" "}
                  · {pendingWrite.preview.bytes} B
                </p>
                <pre>{pendingWrite.preview.bodyPreview}</pre>
              </>
            )}
            <p className="stMcpPreviewHint">
              {local(
                "One-time confirmation token expires in 120s. The host re-checks authorization and state conflicts before writing.",
                "一次性确认令牌 120 秒后失效；执行前宿主会再次复核授权与文件/状态冲突。",
              )}
            </p>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void cancelPendingWrite()}
              >
                {local("Cancel", "取消")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                data-mcp-write-confirm="true"
                onClick={() => void executePendingWrite()}
              >
                {local("Confirm & execute", "确认执行")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
