import { randomBytes, randomUUID } from "node:crypto";
import { getUnAppOpenUIParser, walkOpenUINodes } from "../src/openui/runtime.ts";
import {
  sanitizeActivityStep,
  upsertActivityStep,
  type ActivityStep,
  type ComputerUseLiveSnapshot,
} from "../src/liveActivity.ts";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type {
  BridgeConcurrencyScheduler,
  SlotLease,
} from "./concurrencyScheduler.ts";
import { isSameOrInsideCrossPlatform } from "./crossPlatformEnv.ts";
import {
  classifyActionPolicy,
  isHardBlockedSensitiveSegment,
  resolveScopedLocalPath,
  type ActionFamily,
  type ActionPolicyVerdict,
  type ExecutionPolicySettings,
} from "./executionPolicy.ts";
import {
  commentIssue,
  GitHubMcpError,
  resolveGitHubApiBase,
} from "./githubMcp.ts";
import { isTestDemoEnabled } from "./providers/agentIds.ts";
import {
  effectiveAllowedLocalDirs,
  readExecutionPolicyConfig,
} from "./runtimeConfig.ts";

export type TaskRunStatus =
  | "running"
  | "waiting_approval"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export type TaskStepStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "done"
  | "skipped"
  | "error";

export type TaskRunStep = {
  id: string;
  label: string;
  status: TaskStepStatus;
  detail?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
};

export type ApprovalField = {
  key: string;
  label: string;
  value: string;
  editable?: boolean;
  multiline?: boolean;
};

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "failed";

export type PendingApprovalProposal = {
  proposalId: string;
  runId: string;
  taskId: string;
  toolName: string;
  actionKind: string;
  family: ActionFamily;
  title: string;
  summary: string;
  riskLevel: "normal" | "high";
  fields: ApprovalField[];
  createdAt: string;
  expiresAt: string;
  status: ApprovalStatus;
  stepId?: string;
  previewFrameUrl?: string;
  targetElementLabel?: string;
  sessionId?: string;
  decisionSummary?: string;
  result?: Record<string, unknown>;
  error?: string;
};

export type TaskRunSnapshot = {
  runId: string;
  taskId: string;
  title: string;
  status: TaskRunStatus;
  steps: TaskRunStep[];
  activitySteps: ActivityStep[];
  computerUseSnapshot?: ComputerUseLiveSnapshot;
  pendingProposals: PendingApprovalProposal[];
  resolvedProposals: PendingApprovalProposal[];
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
};

export class TaskRunnerError extends Error {
  readonly code:
    | "invalid_input"
    | "not_found"
    | "policy_denied"
    | "proposal_already_settled"
    | "proposal_expired"
    | "invalid_state"
    | "execution_failed";
  readonly status: number;

  constructor(
    code: TaskRunnerError["code"],
    status: number,
    message: string,
  ) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type HostActionExecutionContext = {
  allowedLocalDirs: readonly string[];
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
};

export type HostActionDriver = (
  toolName: string,
  args: Record<string, unknown>,
  ctx: HostActionExecutionContext,
) => Promise<Record<string, unknown>>;

const MAX_WRITE_BYTES = 256 * 1024;
const DEFAULT_PROPOSAL_TTL_MS = 30 * 60 * 1000;
const REPO_PATTERN = /^[a-zA-Z0-9_.-]{1,64}\/[a-zA-Z0-9_.-]{1,100}$/;

const customDrivers = new Map<string, HostActionDriver>();

/**
 * Extension hook for registering additional host action drivers (e.g. Phase 24 `computer_use.*`).
 * Keys may be exact tool names (`"computer_use.click"`) or prefix wildcards (`"computer_use."`).
 */
export function registerHostActionDriver(
  nameOrPrefix: string,
  driver: HostActionDriver,
): () => void {
  const key = nameOrPrefix.trim();
  customDrivers.set(key, driver);
  return () => {
    if (customDrivers.get(key) === driver) customDrivers.delete(key);
  };
}

function findCustomDriver(toolName: string): HostActionDriver | undefined {
  const exact = customDrivers.get(toolName);
  if (exact) return exact;
  for (const [key, drv] of customDrivers.entries()) {
    if (key.endsWith(".") && toolName.startsWith(key)) return drv;
  }
  return undefined;
}

function assertSafeTextContent(raw: unknown, maxBytes = MAX_WRITE_BYTES): string {
  if (typeof raw !== "string") {
    throw new TaskRunnerError("invalid_input", 400, "File content must be a string.");
  }
  if (raw.includes("\0")) {
    throw new TaskRunnerError(
      "policy_denied",
      403,
      "Blocked: null bytes are not allowed in text file writes.",
    );
  }
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    throw new TaskRunnerError(
      "invalid_input",
      400,
      `Blocked: content exceeds ${Math.round(maxBytes / 1024)} KiB limit.`,
    );
  }
  return raw;
}

function ensureSafeParentDirs(rootReal: string, targetPath: string): void {
  const parent = dirname(targetPath);
  if (parent === rootReal) return;
  if (!isSameOrInsideCrossPlatform(rootReal, parent)) {
    throw new TaskRunnerError(
      "policy_denied",
      403,
      "Blocked: parent directory escapes authorized folder.",
    );
  }
  const relParent = parent.slice(rootReal.length).replace(/^[\\/]+/, "");
  const segments = relParent.split(/[\\/]+/).filter(Boolean);
  let cur = rootReal;
  for (const seg of segments) {
    if (seg === "." || seg === ".." || isHardBlockedSensitiveSegment(seg)) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        `Blocked: unsafe parent directory segment "${seg}".`,
      );
    }
    const next = join(cur, seg);
    let exists = true;
    try {
      const lst = lstatSync(next);
      if (lst.isSymbolicLink()) {
        throw new TaskRunnerError(
          "policy_denied",
          403,
          "Blocked: cannot write through symbolic link directory.",
        );
      }
      if (!lst.isDirectory()) {
        throw new TaskRunnerError(
          "invalid_input",
          400,
          "Parent path component is not a directory.",
        );
      }
    } catch (err) {
      if (err instanceof TaskRunnerError) throw err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") exists = false;
      else {
        throw new TaskRunnerError("execution_failed", 500, "Failed to inspect parent directory.");
      }
    }
    if (!exists) {
      mkdirSync(next, { mode: 0o700 });
    }
    const realNext = realpathSync(next);
    if (!isSameOrInsideCrossPlatform(rootReal, realNext)) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        "Blocked: resolved parent directory escapes authorized folder.",
      );
    }
    cur = realNext;
  }
}

const mockCreatedIssues: Array<{
  repo: string;
  issueNumber: number;
  title: string;
  body: string;
  url: string;
  createdAt: string;
}> = [];
let nextMockIssueNumber = 501;

export function resetMockCreatedIssues(): void {
  mockCreatedIssues.length = 0;
  nextMockIssueNumber = 501;
}

function validateWebhookUrl(rawUrl: string, allowLoopback: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new TaskRunnerError("invalid_input", 400, "Invalid webhook URL.");
  }
  if (parsed.username || parsed.password) {
    throw new TaskRunnerError(
      "policy_denied",
      403,
      "Blocked: webhook URL must not contain embedded credentials.",
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback && allowLoopback)) {
    throw new TaskRunnerError(
      "policy_denied",
      403,
      "Blocked: webhook_post requires an HTTPS URL.",
    );
  }
  if (!isLoopback) {
    // Block cloud metadata and private RFC1918 SSRF targets
    if (
      host === "169.254.169.254" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.startsWith("169.254.") ||
      host === "0.0.0.0"
    ) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        "Blocked: webhook_post cannot target private or link-local network addresses.",
      );
    }
  }
  return parsed;
}

/**
 * Executes a policy-checked Personal Agent host action driver.
 */
export async function executeHostAction(
  toolName: string,
  args: Record<string, unknown>,
  ctx: HostActionExecutionContext,
): Promise<Record<string, unknown>> {
  const custom = findCustomDriver(toolName);
  if (custom) {
    return await custom(toolName, args, ctx);
  }

  if (
    toolName === "local_files.save_file" ||
    toolName === "local_files.create_draft"
  ) {
    const rawPath = String(
      args.path ?? args.filePath ?? args.filename ?? "",
    ).trim();
    const content = assertSafeTextContent(args.content ?? "");
    const allowOverwrite = args.overwrite === true || args.approvedOverwrite === true;
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: ctx.allowedLocalDirs,
      requireWritableExtension: true,
    });
    if (!checked.ok) {
      throw new TaskRunnerError("policy_denied", 403, checked.reason);
    }
    if (checked.isDirectory) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        "Blocked: target path is a directory.",
      );
    }
    if (checked.exists && !allowOverwrite) {
      throw new TaskRunnerError(
        "policy_denied",
        409,
        "Blocked: target file already exists and overwrite was not approved.",
      );
    }
    ensureSafeParentDirs(checked.rootReal, checked.targetPath);
    writeFileSync(checked.targetPath, content, {
      encoding: "utf8",
      flag: allowOverwrite ? "w" : "wx",
      mode: 0o600,
    });
    const st = statSync(checked.targetPath);
    return {
      status: checked.exists ? "overwritten" : "saved",
      path: checked.relPath,
      bytes: Buffer.byteLength(content, "utf8"),
      overwritten: checked.exists,
      modifiedAt: st.mtime.toISOString(),
    };
  }

  if (toolName === "local_files.append_file") {
    const rawPath = String(
      args.path ?? args.filePath ?? args.filename ?? "",
    ).trim();
    const content = assertSafeTextContent(args.content ?? "", 32_000);
    const checked = resolveScopedLocalPath({
      rawPath,
      rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
      allowedLocalDirs: ctx.allowedLocalDirs,
      requireWritableExtension: true,
    });
    if (!checked.ok) {
      throw new TaskRunnerError("policy_denied", 403, checked.reason);
    }
    if (!checked.exists || checked.isDirectory) {
      throw new TaskRunnerError(
        "not_found",
        404,
        "Target file does not exist or is not a regular file.",
      );
    }
    const existing = readFileSync(checked.targetPath);
    const needsNewline =
      existing.byteLength > 0 && existing[existing.byteLength - 1] !== 0x0a;
    const chunk =
      (needsNewline ? "\n" : "") + (content.endsWith("\n") ? content : content + "\n");
    const addBytes = Buffer.byteLength(chunk, "utf8");
    if (existing.byteLength + addBytes > MAX_WRITE_BYTES) {
      throw new TaskRunnerError(
        "invalid_input",
        400,
        "Blocked: appended file exceeds maximum safe text size.",
      );
    }
    appendFileSync(checked.targetPath, chunk, "utf8");
    const st = statSync(checked.targetPath);
    return {
      status: "appended",
      path: checked.relPath,
      bytesAppended: addBytes,
      totalBytes: st.size,
      modifiedAt: st.mtime.toISOString(),
    };
  }

  if (toolName === "local_files.organize_rename") {
    const fromRaw = String(args.fromPath ?? "").trim();
    const toRaw = String(args.toPath ?? "").trim();
    const rootDir = typeof args.rootDir === "string" ? args.rootDir : undefined;
    const fromChecked = resolveScopedLocalPath({
      rawPath: fromRaw,
      rootDir,
      allowedLocalDirs: ctx.allowedLocalDirs,
      requireWritableExtension: false,
    });
    if (!fromChecked.ok) {
      throw new TaskRunnerError("policy_denied", 403, fromChecked.reason);
    }
    if (!fromChecked.exists || fromChecked.isDirectory) {
      throw new TaskRunnerError(
        "not_found",
        404,
        "Source file does not exist or is not a regular file.",
      );
    }
    const toChecked = resolveScopedLocalPath({
      rawPath: toRaw,
      rootDir: fromChecked.rootReal,
      allowedLocalDirs: [fromChecked.rootReal],
      requireWritableExtension: true,
    });
    if (!toChecked.ok) {
      throw new TaskRunnerError("policy_denied", 403, toChecked.reason);
    }
    if (toChecked.exists && args.overwrite !== true) {
      throw new TaskRunnerError(
        "policy_denied",
        409,
        "Blocked: destination file already exists.",
      );
    }
    ensureSafeParentDirs(toChecked.rootReal, toChecked.targetPath);
    renameSync(fromChecked.targetPath, toChecked.targetPath);
    return {
      status: "renamed",
      fromPath: fromChecked.relPath,
      toPath: toChecked.relPath,
    };
  }

  if (toolName === "github.comment_issue") {
    const repo = String(args.repo ?? "").trim();
    const issueNumber = Number(args.issueNumber ?? args.issue ?? 0);
    const body = String(args.body ?? args.content ?? "").trim();
    const requestedMode =
      args.mode === "mock" || args.mode === "live"
        ? args.mode
        : ctx.env.GITHUB_TOKEN?.trim()
          ? "live"
          : isTestDemoEnabled(ctx.env)
            ? "mock"
            : "live";
    try {
      const res = await commentIssue(
        {
          repo,
          issueNumber,
          body,
          mode: requestedMode,
        },
        {
          token: ctx.env.GITHUB_TOKEN,
          apiBase: ctx.env.UNAPP_GITHUB_API_BASE,
          allowedRepos: ctx.env.UNAPP_GITHUB_ALLOWED_REPOS,
          signal: ctx.signal,
        },
      );
      return res as unknown as Record<string, unknown>;
    } catch (err) {
      if (err instanceof GitHubMcpError) {
        throw new TaskRunnerError(
          "execution_failed",
          err.status ?? 400,
          err.message,
        );
      }
      throw new TaskRunnerError(
        "execution_failed",
        500,
        "Failed to post GitHub comment.",
      );
    }
  }

  if (toolName === "github.create_issue") {
    const repo = String(args.repo ?? "").trim();
    const title = String(args.title ?? "").trim();
    const body = String(args.body ?? args.content ?? "").trim();
    if (!REPO_PATTERN.test(repo)) {
      throw new TaskRunnerError(
        "invalid_input",
        400,
        "Invalid GitHub repository format. Expected owner/name.",
      );
    }
    if (!title || title.length > 240) {
      throw new TaskRunnerError(
        "invalid_input",
        400,
        "Issue title is required (max 240 characters).",
      );
    }
    const requestedMode =
      args.mode === "mock" || args.mode === "live"
        ? args.mode
        : ctx.env.GITHUB_TOKEN?.trim()
          ? "live"
          : isTestDemoEnabled(ctx.env)
            ? "mock"
            : "live";

    if (requestedMode === "mock") {
      const issueNumber = nextMockIssueNumber++;
      const createdAt = new Date().toISOString();
      const url = `https://github.com/${repo}/issues/${issueNumber}`;
      mockCreatedIssues.push({ repo, issueNumber, title, body, url, createdAt });
      return {
        status: "created",
        mode: "mock",
        repo,
        issueNumber,
        title,
        body,
        url,
        createdAt,
      };
    }

    const token = ctx.env.GITHUB_TOKEN?.trim();
    if (!token) {
      throw new TaskRunnerError(
        "execution_failed",
        401,
        "Live GitHub issue creation requires GITHUB_TOKEN on the host.",
      );
    }
    const allowlist = ctx.env.UNAPP_GITHUB_ALLOWED_REPOS?.trim();
    if (allowlist) {
      const allowed = allowlist
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (allowed.length && !allowed.includes(repo.toLowerCase())) {
        throw new TaskRunnerError(
          "policy_denied",
          403,
          `Blocked: repository "${repo}" is not in UNAPP_GITHUB_ALLOWED_REPOS.`,
        );
      }
    }
    const base = resolveGitHubApiBase(ctx.env.UNAPP_GITHUB_API_BASE);
    const [owner, name] = repo.split("/");
    const timeout = AbortSignal.timeout(9000);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
    const res = await fetch(
      `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "UnApp-TaskRunner/1.0",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ title, body }),
        redirect: "error",
        credentials: "omit",
        signal,
      },
    );
    if (!res.ok) {
      throw new TaskRunnerError(
        "execution_failed",
        res.status,
        `GitHub issue creation failed (HTTP ${res.status}).`,
      );
    }
    const data = (await res.json().catch(() => ({}))) as {
      number?: number;
      html_url?: string;
      title?: string;
      created_at?: string;
    };
    return {
      status: "created",
      mode: "live",
      repo,
      issueNumber: data.number ?? 0,
      title: data.title ?? title,
      url: data.html_url ?? `https://github.com/${repo}/issues/${data.number ?? ""}`,
      createdAt: data.created_at ?? new Date().toISOString(),
    };
  }

  if (toolName === "clipboard_or_export") {
    const content = assertSafeTextContent(args.content ?? args.text ?? "");
    const rawPath = String(args.path ?? args.filename ?? "").trim();
    if (rawPath) {
      return await executeHostAction(
        "local_files.save_file",
        {
          path: rawPath,
          content,
          rootDir: args.rootDir,
          overwrite: args.overwrite === true || args.approvedOverwrite === true,
        },
        ctx,
      );
    }
    return {
      status: "exported",
      format: String(args.format ?? "text/markdown"),
      bytes: Buffer.byteLength(content, "utf8"),
      preview: content.slice(0, 400),
    };
  }

  if (toolName === "webhook_post") {
    const rawUrl = String(args.url ?? "").trim();
    const allowLoopback = isTestDemoEnabled(ctx.env);
    const parsedUrl = validateWebhookUrl(rawUrl, allowLoopback);
    const payload = args.payload ?? args.body ?? {};
    const bodyText =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    if (Buffer.byteLength(bodyText, "utf8") > 64 * 1024) {
      throw new TaskRunnerError(
        "invalid_input",
        400,
        "Webhook payload exceeds 64 KiB limit.",
      );
    }
    const timeout = AbortSignal.timeout(9000);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
    const res = await fetch(parsedUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "UnApp-TaskRunner/1.0",
      },
      body: bodyText,
      redirect: "error",
      credentials: "omit",
      signal,
    });
    return {
      status: res.ok ? "sent" : "failed",
      httpStatus: res.status,
      url: parsedUrl.origin + parsedUrl.pathname,
    };
  }

  throw new TaskRunnerError(
    "invalid_input",
    400,
    `No host action driver registered for tool "${toolName}".`,
  );
}

function buildDefaultFieldsForTool(
  toolName: string,
  args: Record<string, unknown>,
  verdict: ActionPolicyVerdict,
): ApprovalField[] {
  if (
    toolName === "local_files.save_file" ||
    toolName === "local_files.create_draft" ||
    toolName === "local_files.append_file"
  ) {
    const filePath =
      verdict.resolvedRelativePath ??
      String(args.path ?? args.filePath ?? args.filename ?? "");
    const content = String(args.content ?? "");
    return [
      {
        key: "path",
        label: "File path",
        value: filePath,
        editable: true,
        multiline: false,
      },
      {
        key: "content",
        label: "Content",
        value: content,
        editable: true,
        multiline: true,
      },
    ];
  }
  if (toolName === "local_files.organize_rename") {
    return [
      {
        key: "fromPath",
        label: "From",
        value: String(args.fromPath ?? ""),
        editable: false,
      },
      {
        key: "toPath",
        label: "To",
        value: String(args.toPath ?? ""),
        editable: true,
      },
    ];
  }
  if (toolName === "github.comment_issue") {
    return [
      { key: "repo", label: "Repository", value: String(args.repo ?? ""), editable: false },
      {
        key: "issueNumber",
        label: "Issue #",
        value: String(args.issueNumber ?? args.issue ?? ""),
        editable: false,
      },
      {
        key: "body",
        label: "Comment",
        value: String(args.body ?? args.content ?? ""),
        editable: true,
        multiline: true,
      },
    ];
  }
  if (toolName === "github.create_issue") {
    return [
      { key: "repo", label: "Repository", value: String(args.repo ?? ""), editable: false },
      { key: "title", label: "Title", value: String(args.title ?? ""), editable: true },
      {
        key: "body",
        label: "Description",
        value: String(args.body ?? args.content ?? ""),
        editable: true,
        multiline: true,
      },
    ];
  }
  if (toolName === "webhook_post") {
    return [
      { key: "url", label: "Endpoint URL", value: String(args.url ?? ""), editable: false },
      {
        key: "body",
        label: "Payload",
        value:
          typeof args.body === "string"
            ? args.body
            : JSON.stringify(args.payload ?? args.body ?? {}, null, 2),
        editable: true,
        multiline: true,
      },
    ];
  }
  if (toolName === "app_xiaohongshu_note" || toolName === "browser_bridge.xhs_publish") {
    const tagsStr = Array.isArray(args.tags)
      ? args.tags.map((t) => String(t)).join(", ")
      : typeof args.tags === "string"
        ? args.tags
        : "";
    return [
      { key: "platform", label: "Platform / 平台", value: "Xiaohongshu / 小红书", editable: false },
      { key: "title", label: "Title / 笔记标题", value: String(args.title ?? ""), editable: true },
      {
        key: "body",
        label: "Content / 笔记正文",
        value: String(args.body ?? ""),
        editable: true,
        multiline: true,
      },
      ...(tagsStr
        ? [{ key: "tags", label: "Tags / 话题标签", value: tagsStr, editable: true }]
        : []),
    ];
  }
  if (
    toolName === "feishu.send_message" ||
    toolName === "slack.send_message" ||
    toolName === "telegram.send_message"
  ) {
    const platformLabel =
      toolName === "feishu.send_message"
        ? "Feishu / 飞书"
        : toolName === "slack.send_message"
          ? "Slack"
          : "Telegram";
    const recipientName = String(
      args.recipientDisplayName ??
        args.channelName ??
        args.channelOrThreadName ??
        args.recipientId ??
        args.channelId ??
        args.chatId ??
        "",
    ).trim();
    const targetId = String(
      args.recipientId ?? args.channelId ?? args.chatId ?? "",
    ).trim();
    const fields: ApprovalField[] = [
      { key: "platform", label: "Platform / 平台", value: platformLabel, editable: false },
      {
        key: "recipientDisplayName",
        label: "Recipient or Chat / 收件人或群聊",
        value: recipientName || targetId,
        editable: false,
      },
      ...(targetId && targetId !== recipientName
        ? [{ key: "recipientId", label: "Verified Target ID / 核验目标 ID", value: targetId, editable: false }]
        : []),
    ];
    if (typeof args.title === "string" && args.title.trim()) {
      fields.push({ key: "title", label: "Title / 标题", value: args.title.trim(), editable: true });
    }
    fields.push({
      key: "text",
      label: "Message / 待发送内容",
      value: String(args.text ?? args.draftContent ?? ""),
      editable: true,
      multiline: true,
    });
    return fields;
  }
  if (
    toolName === "apple_imessage.send_message" ||
    toolName === "apple_mail.send_mail" ||
    toolName === "apple_shortcuts.run_shortcut"
  ) {
    if (toolName === "apple_shortcuts.run_shortcut") {
      return [
        { key: "platform", label: "Platform / 平台", value: "Apple Shortcuts / 快捷指令", editable: false },
        { key: "name", label: "Shortcut / 快捷指令名称", value: String(args.name ?? ""), editable: false },
        ...(typeof args.inputText === "string" && args.inputText.trim()
          ? [{ key: "inputText", label: "Input / 输入内容", value: args.inputText, editable: true, multiline: true }]
          : []),
      ];
    }
    const isMail = toolName === "apple_mail.send_mail";
    const recipient = isMail
      ? Array.isArray(args.to)
        ? args.to.join(", ")
        : String(args.to ?? "")
      : String(args.recipientDisplayName ?? args.recipient ?? "");
    return [
      {
        key: "platform",
        label: "Platform / 平台",
        value: isMail ? "Apple Mail / 邮件" : "Apple Messages / iMessage",
        editable: false,
      },
      { key: "recipient", label: "Recipient / 收件人", value: recipient, editable: false },
      ...(isMail
        ? [{ key: "subject", label: "Subject / 邮件主题", value: String(args.subject ?? ""), editable: true }]
        : []),
      {
        key: isMail ? "body" : "text",
        label: "Message / 待发送内容",
        value: String(isMail ? (args.body ?? "") : (args.text ?? "")),
        editable: true,
        multiline: true,
      },
    ];
  }
  if (toolName === "coding_session.confirm_action") {
    if (Array.isArray(args.fields) && args.fields.length > 0) {
      const provided: ApprovalField[] = [];
      for (const raw of args.fields) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        const key = typeof rec.key === "string" ? rec.key.trim() : "";
        if (!key || key === "confirmationToken") continue;
        provided.push({
          key,
          label:
            typeof rec.label === "string" && rec.label.trim()
              ? rec.label.trim()
              : key,
          value: rec.value == null ? "" : String(rec.value),
          editable: false,
          ...(rec.multiline === true ? { multiline: true } : {}),
        });
      }
      if (provided.length > 0) return provided;
    }
    const out: ApprovalField[] = [];
    if (typeof args.codingSessionId === "string" && args.codingSessionId.trim()) {
      out.push({
        key: "codingSessionId",
        label: "Coding Session",
        value: args.codingSessionId.trim(),
        editable: false,
      });
    }
    if (typeof args.actionKind === "string" && args.actionKind.trim()) {
      out.push({
        key: "actionKind",
        label: "Action Type",
        value: args.actionKind.trim(),
        editable: false,
      });
    }
    if (typeof args.command === "string" && args.command.trim()) {
      out.push({
        key: "command",
        label: "Command",
        value: args.command.trim(),
        editable: false,
      });
    }
    if (typeof args.targetPath === "string" && args.targetPath.trim()) {
      out.push({
        key: "targetPath",
        label: "Target Path",
        value: args.targetPath.trim(),
        editable: false,
      });
    }
    if (typeof args.instruction === "string" && args.instruction.trim()) {
      out.push({
        key: "instruction",
        label: "Instruction",
        value: args.instruction.trim().slice(0, 400),
        editable: false,
        multiline: args.instruction.trim().length > 80,
      });
    }
    if (out.length > 0) return out;
  }
  if (toolName.startsWith("computer_use.")) {
    const out: ApprovalField[] = [];
    const appVal = String(args.app ?? args.appName ?? "").trim();
    if (appVal) {
      out.push({ key: "app", label: "Application", value: appVal, editable: false });
    }
    const targetVal = String(args.elementLabel ?? args.target ?? args.label ?? "").trim();
    if (targetVal) {
      out.push({ key: "elementLabel", label: "Target control", value: targetVal, editable: false });
    }
    const valStr =
      typeof args.value === "string"
        ? args.value
        : typeof args.text === "string"
          ? args.text
          : "";
    if (valStr) {
      out.push({
        key: typeof args.value === "string" ? "value" : "text",
        label: "Input text",
        value: valStr,
        editable: true,
        multiline: valStr.length > 60,
      });
    }
    if (typeof args.key === "string" && args.key.trim()) {
      out.push({ key: "key", label: "Key", value: args.key.trim(), editable: false });
    }
    if (out.length > 0) return out;
  }
  return Object.entries(args)
    .slice(0, 8)
    .map(([key, val]) => ({
      key,
      label: key,
      value: typeof val === "string" ? val : JSON.stringify(val),
      editable: typeof val === "string",
      multiline: typeof val === "string" && val.length > 80,
    }));
}

function defaultActionTitle(toolName: string, verdict: ActionPolicyVerdict): string {
  if (toolName === "local_files.save_file" || toolName === "local_files.create_draft") {
    return verdict.targetExists ? "Overwrite existing file" : "Save local file";
  }
  if (toolName === "local_files.append_file") return "Append to local file";
  if (toolName === "local_files.organize_rename") return "Rename local file";
  if (toolName === "github.comment_issue") return "Post GitHub issue comment";
  if (toolName === "github.create_issue") return "Create GitHub issue";
  if (toolName === "webhook_post") return "Send external webhook";
  if (toolName === "clipboard_or_export") return "Export content";
  if (toolName === "app_xiaohongshu_note" || toolName === "browser_bridge.xhs_publish") {
    return "Confirm Xiaohongshu publish / 确认发布小红书笔记";
  }
  if (toolName === "feishu.send_message") return "Confirm Feishu message / 确认发送飞书消息";
  if (toolName === "slack.send_message") return "Confirm Slack message / 确认发送 Slack 消息";
  if (toolName === "telegram.send_message") return "Confirm Telegram message / 确认发送 Telegram 消息";
  if (toolName === "apple_imessage.send_message") return "Confirm iMessage / 确认发送信息";
  if (toolName === "apple_mail.send_mail") return "Confirm Apple Mail / 确认发送邮件";
  if (toolName === "apple_shortcuts.run_shortcut") return "Confirm Apple Shortcut / 确认运行快捷指令";
  if (toolName === "coding_session.confirm_action") {
    return "Confirm high-risk coding action / 确认高敏感工程操作";
  }
  if (toolName.startsWith("computer_use.")) return "Confirm desktop action";
  return `Confirm ${toolName}`;
}

type InternalProposal = PendingApprovalProposal & {
  args: Record<string, unknown>;
  expiresAtMs: number;
  allowedLocalDirsSnapshot: string[];
  agentKey?: string;
  onSettled?: (outcome: {
    decision: "approve" | "reject";
    result?: Record<string, unknown>;
    error?: string;
  }) => Promise<void> | void;
};

type InternalRun = {
  runId: string;
  taskId: string;
  title: string;
  status: TaskRunStatus;
  steps: TaskRunStep[];
  activitySteps: ActivityStep[];
  computerUseSnapshot?: ComputerUseLiveSnapshot;
  proposalIds: string[];
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
  activeLease: SlotLease | null;
  agentKey?: string;
  onResume?: () => Promise<void> | void;
};

export type TaskRegistryEvent =
  | { type: "task_step"; runId: string; taskId: string; step: TaskRunStep; status: TaskRunStatus }
  | { type: "task_approval_required"; runId: string; taskId: string; proposal: PendingApprovalProposal }
  | { type: "task_status"; runId: string; taskId: string; status: TaskRunStatus; summary?: string }
  | { type: "activity_step"; runId?: string; taskId: string; step: ActivityStep }
  | { type: "computer_use_live"; runId?: string; taskId: string; snapshot: ComputerUseLiveSnapshot };

export class TaskExecutionRegistry {
  private readonly runs = new Map<string, InternalRun>();
  private readonly proposals = new Map<string, InternalProposal>();
  private readonly listeners = new Set<(ev: TaskRegistryEvent) => void>();
  private readonly scheduler?: BridgeConcurrencyScheduler;
  private readonly proposalTtlMs: number;
  private readonly pruneTimer: ReturnType<typeof setInterval>;

  constructor(opts?: {
    scheduler?: BridgeConcurrencyScheduler;
    proposalTtlMs?: number;
  }) {
    this.scheduler = opts?.scheduler;
    this.proposalTtlMs = Math.max(
      1_000,
      opts?.proposalTtlMs ?? DEFAULT_PROPOSAL_TTL_MS,
    );
    this.pruneTimer = setInterval(() => {
      this.pruneExpiredProposals();
    }, 60_000);
    this.pruneTimer.unref?.();
  }

  dispose(): void {
    clearInterval(this.pruneTimer);
    for (const run of this.runs.values()) {
      this.releaseRunLease(run);
    }
    this.runs.clear();
    this.proposals.clear();
    this.listeners.clear();
  }

  subscribe(listener: (ev: TaskRegistryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(ev: TaskRegistryEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        /* ignore subscriber error */
      }
    }
  }

  private releaseRunLease(run: InternalRun): void {
    if (run.activeLease) {
      const lease = run.activeLease;
      run.activeLease = null;
      lease.release();
    }
  }

  private toPublicProposal(p: InternalProposal): PendingApprovalProposal {
    return {
      proposalId: p.proposalId,
      runId: p.runId,
      taskId: p.taskId,
      toolName: p.toolName,
      actionKind: p.actionKind,
      family: p.family,
      title: p.title,
      summary: p.summary,
      riskLevel: p.riskLevel,
      fields: p.fields.map((f) => ({ ...f })),
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      status: p.status,
      ...(p.stepId ? { stepId: p.stepId } : {}),
      ...(p.previewFrameUrl ? { previewFrameUrl: p.previewFrameUrl } : {}),
      ...(p.targetElementLabel ? { targetElementLabel: p.targetElementLabel } : {}),
      ...(p.sessionId ? { sessionId: p.sessionId } : {}),
      ...(p.decisionSummary ? { decisionSummary: p.decisionSummary } : {}),
      ...(p.result ? { result: { ...p.result } } : {}),
      ...(p.error ? { error: p.error } : {}),
    };
  }

  private toSnapshot(run: InternalRun): TaskRunSnapshot {
    const pendingProposals: PendingApprovalProposal[] = [];
    const resolvedProposals: PendingApprovalProposal[] = [];
    for (const pid of run.proposalIds) {
      const p = this.proposals.get(pid);
      if (!p) continue;
      if (p.status === "pending") {
        pendingProposals.push(this.toPublicProposal(p));
      } else {
        resolvedProposals.push(this.toPublicProposal(p));
      }
    }
    return {
      runId: run.runId,
      taskId: run.taskId,
      title: run.title,
      status: run.status,
      steps: run.steps.map((s) => ({ ...s })),
      activitySteps: run.activitySteps.map((s) => ({
        ...s,
        ...(s.chips ? { chips: [...s.chips] } : {}),
      })),
      ...(run.computerUseSnapshot
        ? { computerUseSnapshot: structuredClone(run.computerUseSnapshot) }
        : {}),
      pendingProposals,
      resolvedProposals,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
      ...(run.summary ? { summary: run.summary } : {}),
      ...(run.error ? { error: run.error } : {}),
    };
  }

  pruneExpiredProposals(nowMs = Date.now()): number {
    let expiredCount = 0;
    for (const p of this.proposals.values()) {
      if (p.status === "pending" && p.expiresAtMs <= nowMs) {
        p.status = "expired";
        p.decisionSummary = "Expired without confirmation.";
        expiredCount += 1;
        const run = this.runs.get(p.runId);
        if (run && run.status === "waiting_approval") {
          const stillPending = run.proposalIds.some(
            (id) => this.proposals.get(id)?.status === "pending",
          );
          if (!stillPending) {
            run.status = "cancelled";
            run.updatedAt = new Date(nowMs).toISOString();
            run.finishedAt = run.updatedAt;
            run.summary = "Approval request expired.";
            this.emit({
              type: "task_status",
              runId: run.runId,
              taskId: run.taskId,
              status: run.status,
              summary: run.summary,
            });
          }
        }
      }
    }
    return expiredCount;
  }

  createRun(opts: {
    runId?: string;
    taskId: string;
    title: string;
    steps?: Array<{ id: string; label: string; status?: TaskStepStatus; detail?: string }>;
    lease?: SlotLease | null;
    agentKey?: string;
    onResume?: () => Promise<void> | void;
  }): TaskRunSnapshot {
    const now = new Date().toISOString();
    const runId = opts.runId?.trim() || `run_${randomUUID()}`;
    const existing = this.runs.get(runId);
    if (existing) {
      if (opts.lease) {
        this.releaseRunLease(existing);
        existing.activeLease = opts.lease;
      }
      return this.toSnapshot(existing);
    }
    const run: InternalRun = {
      runId,
      taskId: opts.taskId.trim(),
      title: opts.title.trim() || "Task",
      status: "running",
      steps: (opts.steps ?? []).map((s) => ({
        id: s.id,
        label: s.label,
        status: s.status ?? "pending",
        ...(s.detail ? { detail: s.detail } : {}),
        ...(s.status === "running" ? { startedAt: now } : {}),
      })),
      activitySteps: [],
      proposalIds: [],
      createdAt: now,
      updatedAt: now,
      activeLease: opts.lease ?? null,
      agentKey: opts.agentKey,
      onResume: opts.onResume,
    };
    this.runs.set(runId, run);
    this.emit({
      type: "task_status",
      runId: run.runId,
      taskId: run.taskId,
      status: run.status,
    });
    return this.toSnapshot(run);
  }

  private findLatestRunForTask(taskId: string, runId?: string): InternalRun | undefined {
    if (runId) {
      const exact = this.runs.get(runId);
      if (exact) return exact;
    }
    let best: InternalRun | undefined;
    for (const r of this.runs.values()) {
      if (r.taskId !== taskId) continue;
      if (!best || r.updatedAt.localeCompare(best.updatedAt) >= 0) best = r;
    }
    return best;
  }

  recordActivityStep(
    taskId: string,
    step: ActivityStep,
    opts?: { runId?: string; title?: string },
  ): ActivityStep {
    const clean = sanitizeActivityStep(step);
    const tid = taskId.trim() || "default";
    let run = this.findLatestRunForTask(tid, opts?.runId);
    if (!run) {
      const created = this.createRun({
        runId: opts?.runId,
        taskId: tid,
        title: opts?.title || clean.title,
      });
      run = this.runs.get(created.runId)!;
    }
    run.activitySteps = upsertActivityStep(run.activitySteps, clean);
    run.updatedAt = new Date().toISOString();
    this.emit({
      type: "activity_step",
      runId: run.runId,
      taskId: tid,
      step: clean,
    });
    return clean;
  }

  recordComputerUseSnapshot(
    taskId: string,
    snapshot: ComputerUseLiveSnapshot,
    opts?: { runId?: string },
  ): void {
    const tid = (taskId || snapshot.taskId || "default").trim() || "default";
    let run = this.findLatestRunForTask(tid, opts?.runId);
    if (!run) {
      const created = this.createRun({
        runId: opts?.runId,
        taskId: tid,
        title: `${snapshot.appName} Computer Use`,
      });
      run = this.runs.get(created.runId)!;
    }
    run.computerUseSnapshot = structuredClone(snapshot);
    run.updatedAt = new Date().toISOString();
    this.emit({
      type: "computer_use_live",
      runId: run.runId,
      taskId: tid,
      snapshot: structuredClone(snapshot),
    });
  }

  attachLease(runId: string, lease: SlotLease | null): void {
    const run = this.runs.get(runId);
    if (!run) {
      lease?.release();
      return;
    }
    if (run.activeLease && run.activeLease !== lease) {
      this.releaseRunLease(run);
    }
    run.activeLease = lease;
  }

  updateStep(
    runId: string,
    step: {
      id: string;
      label: string;
      status: TaskStepStatus;
      detail?: string;
    },
  ): TaskRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, `Task run "${runId}" not found.`);
    }
    const now = new Date().toISOString();
    const nowMs = Date.now();
    const idx = run.steps.findIndex((s) => s.id === step.id);
    let updated: TaskRunStep;
    if (idx >= 0) {
      const prev = run.steps[idx];
      const startedAt =
        prev.startedAt ?? (step.status === "running" ? now : undefined);
      const isTerminal =
        step.status === "done" ||
        step.status === "skipped" ||
        step.status === "error";
      const finishedAt = isTerminal ? now : prev.finishedAt;
      const durationMs =
        isTerminal && startedAt
          ? Math.max(0, nowMs - Date.parse(startedAt))
          : prev.durationMs;
      updated = {
        ...prev,
        label: step.label || prev.label,
        status: step.status,
        ...(step.detail !== undefined ? { detail: step.detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(finishedAt ? { finishedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      run.steps[idx] = updated;
    } else {
      updated = {
        id: step.id,
        label: step.label,
        status: step.status,
        ...(step.detail ? { detail: step.detail } : {}),
        ...(step.status === "running" || step.status === "waiting_approval"
          ? { startedAt: now }
          : {}),
        ...(step.status === "done" || step.status === "error"
          ? { startedAt: now, finishedAt: now, durationMs: 0 }
          : {}),
      };
      run.steps.push(updated);
    }
    run.updatedAt = now;
    this.emit({
      type: "task_step",
      runId: run.runId,
      taskId: run.taskId,
      step: { ...updated },
      status: run.status,
    });
    return this.toSnapshot(run);
  }

  /**
   * Suspends a run into `waiting_approval` for a human confirmation proposal.
   * CRITICAL: Releases any held `BridgeConcurrencyScheduler` slot immediately so waiting
   * for a human NEVER starves other concurrent tasks!
   */
  suspendForApproval(
    runId: string,
    input: {
      toolName: string;
      actionKind: string;
      family: ActionFamily;
      title: string;
      summary: string;
      riskLevel: "normal" | "high";
      fields: ApprovalField[];
      args: Record<string, unknown>;
      allowedLocalDirs?: readonly string[];
      stepId?: string;
      stepLabel?: string;
      previewFrameUrl?: string;
      targetElementLabel?: string;
      sessionId?: string;
      agentKey?: string;
      onSettled?: InternalProposal["onSettled"];
    },
  ): { proposal: PendingApprovalProposal; run: TaskRunSnapshot } {
    const run = this.runs.get(runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, `Task run "${runId}" not found.`);
    }

    // NON-STARVATION INVARIANT: release active inference slot immediately!
    this.releaseRunLease(run);

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + this.proposalTtlMs;
    const proposalId = `prop_${randomBytes(18).toString("base64url")}`;

    if (input.stepId) {
      this.updateStep(runId, {
        id: input.stepId,
        label: input.stepLabel || input.title,
        status: "waiting_approval",
        detail: input.summary,
      });
    }

    const internal: InternalProposal = {
      proposalId,
      runId: run.runId,
      taskId: run.taskId,
      toolName: input.toolName,
      actionKind: input.actionKind,
      family: input.family,
      title: input.title,
      summary: input.summary,
      riskLevel: input.riskLevel,
      fields: input.fields.map((f) => ({ ...f })),
      args: { ...input.args },
      createdAt: now,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      status: "pending",
      ...(input.stepId ? { stepId: input.stepId } : {}),
      ...(input.previewFrameUrl ? { previewFrameUrl: input.previewFrameUrl } : {}),
      ...(input.targetElementLabel
        ? { targetElementLabel: input.targetElementLabel }
        : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      allowedLocalDirsSnapshot: [...(input.allowedLocalDirs ?? [])],
      agentKey: input.agentKey ?? run.agentKey,
      onSettled: input.onSettled,
    };

    this.proposals.set(proposalId, internal);
    run.proposalIds.push(proposalId);
    run.status = "waiting_approval";
    run.updatedAt = now;

    const pubProposal = this.toPublicProposal(internal);
    this.emit({
      type: "task_approval_required",
      runId: run.runId,
      taskId: run.taskId,
      proposal: pubProposal,
    });
    this.emit({
      type: "task_status",
      runId: run.runId,
      taskId: run.taskId,
      status: run.status,
      summary: input.summary,
    });

    return {
      proposal: pubProposal,
      run: this.toSnapshot(run),
    };
  }

  completeRun(runId: string, summary?: string): TaskRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, `Task run "${runId}" not found.`);
    }
    this.releaseRunLease(run);
    const now = new Date().toISOString();
    run.status = "completed";
    run.updatedAt = now;
    run.finishedAt = now;
    if (summary) run.summary = summary;
    for (const s of run.steps) {
      if (s.status === "running") {
        s.status = "done";
        s.finishedAt = now;
      }
    }
    this.emit({
      type: "task_status",
      runId: run.runId,
      taskId: run.taskId,
      status: run.status,
      ...(run.summary ? { summary: run.summary } : {}),
    });
    return this.toSnapshot(run);
  }

  failRun(runId: string, error: string): TaskRunSnapshot {
    const run = this.runs.get(runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, `Task run "${runId}" not found.`);
    }
    this.releaseRunLease(run);
    const now = new Date().toISOString();
    run.status = "failed";
    run.error = error;
    run.updatedAt = now;
    run.finishedAt = now;
    this.emit({
      type: "task_status",
      runId: run.runId,
      taskId: run.taskId,
      status: run.status,
      summary: error,
    });
    return this.toSnapshot(run);
  }

  async controlRun(
    runId: string,
    action: "pause" | "resume" | "cancel",
  ): Promise<TaskRunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, `Task run "${runId}" not found.`);
    }
    const now = new Date().toISOString();

    if (action === "pause") {
      if (run.status === "completed" || run.status === "cancelled" || run.status === "failed") {
        throw new TaskRunnerError(
          "invalid_state",
          409,
          `Cannot pause run in "${run.status}" state.`,
        );
      }
      this.releaseRunLease(run);
      run.status = "paused";
      run.updatedAt = now;
      this.emit({
        type: "task_status",
        runId: run.runId,
        taskId: run.taskId,
        status: run.status,
      });
      return this.toSnapshot(run);
    }

    if (action === "cancel") {
      this.releaseRunLease(run);
      run.status = "cancelled";
      run.updatedAt = now;
      run.finishedAt = now;
      for (const pid of run.proposalIds) {
        const p = this.proposals.get(pid);
        if (p && p.status === "pending") {
          p.status = "rejected";
          p.decisionSummary = "Cancelled with task run.";
        }
      }
      for (const s of run.steps) {
        if (s.status === "pending" || s.status === "running" || s.status === "waiting_approval") {
          s.status = "skipped";
          s.finishedAt = now;
        }
      }
      this.emit({
        type: "task_status",
        runId: run.runId,
        taskId: run.taskId,
        status: run.status,
      });
      return this.toSnapshot(run);
    }

    // resume
    if (run.status !== "paused") {
      throw new TaskRunnerError(
        "invalid_state",
        409,
        `Cannot resume run in "${run.status}" state.`,
      );
    }
    const hasPendingApproval = run.proposalIds.some(
      (id) => this.proposals.get(id)?.status === "pending",
    );
    if (hasPendingApproval) {
      run.status = "waiting_approval";
      run.updatedAt = now;
      this.emit({
        type: "task_status",
        runId: run.runId,
        taskId: run.taskId,
        status: run.status,
      });
      return this.toSnapshot(run);
    }

    run.status = "running";
    run.updatedAt = now;
    this.emit({
      type: "task_status",
      runId: run.runId,
      taskId: run.taskId,
      status: run.status,
    });

    if (run.onResume) {
      let resumedLease: SlotLease | null = null;
      try {
        if (this.scheduler && run.agentKey) {
          resumedLease = await this.scheduler.acquireSlot({
            agentKey: run.agentKey,
            sessionKeys: [`task:${run.taskId}`],
          });
          run.activeLease = resumedLease;
        }
        await run.onResume();
      } finally {
        if (run.activeLease === resumedLease) {
          this.releaseRunLease(run);
        } else {
          resumedLease?.release();
        }
      }
    }
    return this.toSnapshot(run);
  }

  /**
   * Evaluates and executes an OpenUI `Mutation(toolName, args)` or direct PA action request:
   * - Hard-blocked -> throws 403 `policy_denied`
   * - Tier 0 / Tier 1 (allowed) -> executes immediately and records step receipt
   * - Tier 2 -> creates/suspends a run in `waiting_approval` and returns a one-time `proposal`
   */
  async submitMutation(opts: {
    taskId: string;
    runId?: string;
    toolName: string;
    args?: Record<string, unknown>;
    title?: string;
    summary?: string;
    allowedLocalDirs?: readonly string[];
    settings?: Partial<ExecutionPolicySettings>;
    originContext?: { authenticated: boolean; isRemoteCompanion?: boolean };
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  }): Promise<
    | {
        status: "executed";
        tier: 0 | 1;
        result: Record<string, unknown>;
        run: TaskRunSnapshot;
      }
    | {
        status: "requires_approval";
        tier: 2;
        proposal: PendingApprovalProposal;
        run: TaskRunSnapshot;
      }
  > {
    const env = opts.env ?? process.env;
    const allowedLocalDirs =
      opts.allowedLocalDirs ?? effectiveAllowedLocalDirs(env);
    const settings: ExecutionPolicySettings = {
      ...readExecutionPolicyConfig(env),
      ...(opts.settings ?? {}),
    };
    const args = { ...(opts.args ?? {}) };
    const verdict = classifyActionPolicy({
      toolName: opts.toolName,
      args,
      allowedLocalDirs,
      settings,
      originContext: opts.originContext ?? { authenticated: true },
    });

    if (verdict.decision === "deny") {
      throw new TaskRunnerError("policy_denied", 403, verdict.reason);
    }

    const taskId = opts.taskId.trim() || "default";
    const existingRun = opts.runId ? this.runs.get(opts.runId) : undefined;
    const runSnap = existingRun
      ? this.toSnapshot(existingRun)
      : this.createRun({
          runId: opts.runId,
          taskId,
          title: opts.title?.trim() || defaultActionTitle(opts.toolName, verdict),
        });
    const stepId = `act_${randomBytes(4).toString("hex")}`;

    if (!verdict.requiresApproval) {
      this.updateStep(runSnap.runId, {
        id: stepId,
        label: opts.title?.trim() || defaultActionTitle(opts.toolName, verdict),
        status: "running",
      });
      try {
        const result = await executeHostAction(opts.toolName, args, {
          allowedLocalDirs,
          env,
          signal: opts.signal,
        });
        this.updateStep(runSnap.runId, {
          id: stepId,
          label: opts.title?.trim() || defaultActionTitle(opts.toolName, verdict),
          status: "done",
          detail:
            typeof result.path === "string"
              ? `Saved ${result.path}`
              : String(result.status ?? "done"),
        });
        const finalRun = this.completeRun(runSnap.runId);
        return {
          status: "executed",
          tier: verdict.tier === 0 ? 0 : 1,
          result,
          run: finalRun,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Action execution failed.";
        this.updateStep(runSnap.runId, {
          id: stepId,
          label: opts.title?.trim() || defaultActionTitle(opts.toolName, verdict),
          status: "error",
          detail: msg,
        });
        this.failRun(runSnap.runId, msg);
        throw err;
      }
    }

    const fields = buildDefaultFieldsForTool(opts.toolName, args, verdict);
    const title = opts.title?.trim() || defaultActionTitle(opts.toolName, verdict);
    const summary = opts.summary?.trim() || verdict.reason;
    const previewFrameUrl =
      typeof args.previewFrameUrl === "string" &&
      args.previewFrameUrl.startsWith("/api/computer-use/screenshots/")
        ? args.previewFrameUrl
        : undefined;
    const targetElementLabel =
      typeof args.elementLabel === "string" && args.elementLabel.trim()
        ? args.elementLabel.trim()
        : typeof args.target === "string" && args.target.trim()
          ? args.target.trim()
          : undefined;
    const sessionId =
      typeof args.sessionId === "string" && args.sessionId.trim()
        ? args.sessionId.trim()
        : undefined;
    const suspended = this.suspendForApproval(runSnap.runId, {
      toolName: opts.toolName,
      actionKind: verdict.actionKind,
      family: verdict.family,
      title,
      summary,
      riskLevel: verdict.riskLevel === "high" ? "high" : "normal",
      fields,
      args,
      allowedLocalDirs,
      stepId,
      stepLabel: title,
      previewFrameUrl,
      targetElementLabel,
      sessionId,
    });

    return {
      status: "requires_approval",
      tier: 2,
      proposal: suspended.proposal,
      run: suspended.run,
    };
  }

  /**
   * Resolves a one-time approval proposal (`approve` or `reject`), applying any user-edited
   * fields before executing the host action and enforcing strict replay protection.
   */
  async decideApproval(
    proposalId: string,
    input: {
      decision: "approve" | "reject";
      editedFields?: Record<string, string>;
      env?: NodeJS.ProcessEnv;
      allowedLocalDirs?: readonly string[];
      signal?: AbortSignal;
    },
  ): Promise<{
    proposal: PendingApprovalProposal;
    run: TaskRunSnapshot;
    result?: Record<string, unknown>;
  }> {
    this.pruneExpiredProposals();
    const internal = this.proposals.get(proposalId);
    if (!internal) {
      throw new TaskRunnerError(
        "not_found",
        404,
        `Approval proposal "${proposalId}" not found.`,
      );
    }
    if (internal.status === "expired") {
      throw new TaskRunnerError(
        "proposal_expired",
        410,
        "Approval proposal has expired.",
      );
    }
    if (internal.status !== "pending") {
      throw new TaskRunnerError(
        "proposal_already_settled",
        409,
        `Approval proposal has already been ${internal.status}.`,
      );
    }

    const run = this.runs.get(internal.runId);
    if (!run) {
      throw new TaskRunnerError("not_found", 404, "Parent task run not found.");
    }

    const now = new Date().toISOString();

    if (input.decision === "reject") {
      internal.status = "rejected";
      internal.decisionSummary = "Cancelled by user.";
      if (internal.stepId) {
        this.updateStep(run.runId, {
          id: internal.stepId,
          label: internal.title,
          status: "skipped",
          detail: "Cancelled by user",
        });
      }
      const stillPending = run.proposalIds.some(
        (id) => this.proposals.get(id)?.status === "pending",
      );
      if (!stillPending) {
        run.status = "cancelled";
        run.finishedAt = now;
        run.summary = "Action cancelled by user.";
      }
      run.updatedAt = now;
      this.emit({
        type: "task_status",
        runId: run.runId,
        taskId: run.taskId,
        status: run.status,
        summary: run.summary,
      });
      await internal.onSettled?.({ decision: "reject" });
      return {
        proposal: this.toPublicProposal(internal),
        run: this.toSnapshot(run),
      };
    }

    // Apply user-edited fields ONLY for editable fields (defense-in-depth)
    const mergedArgs: Record<string, unknown> = { ...internal.args };
    if (input.editedFields && typeof input.editedFields === "object") {
      const editableKeys = new Set(
        internal.fields.filter((f) => f.editable).map((f) => f.key),
      );
      for (const [k, v] of Object.entries(input.editedFields)) {
        if (typeof v !== "string") continue;
        if (editableKeys.size > 0 && !editableKeys.has(k)) continue;
        mergedArgs[k] = v;
        const fieldRef = internal.fields.find((f) => f.key === k);
        if (fieldRef) fieldRef.value = v;
      }
    }

    const env = input.env ?? process.env;
    const allowedLocalDirs =
      input.allowedLocalDirs ??
      (internal.allowedLocalDirsSnapshot.length > 0
        ? internal.allowedLocalDirsSnapshot
        : effectiveAllowedLocalDirs(env));

    // Re-verify security redlines after applying user edits (e.g. user edited filename to "../.env"!)
    const recheck = classifyActionPolicy({
      toolName: internal.toolName,
      args: mergedArgs,
      allowedLocalDirs,
      settings: readExecutionPolicyConfig(env),
      originContext: { authenticated: true },
    });
    if (recheck.decision === "deny") {
      throw new TaskRunnerError("policy_denied", 403, recheck.reason);
    }
    if (recheck.targetExists) {
      mergedArgs.approvedOverwrite = true;
    }

    // Mark as executing & lock out replay before async I/O
    internal.status = "approved";
    if (internal.stepId) {
      this.updateStep(run.runId, {
        id: internal.stepId,
        label: internal.title,
        status: "running",
        detail: "Executing approved action…",
      });
    }
    run.status = "running";
    run.updatedAt = now;

    let continuationLease: SlotLease | null = null;
    try {
      const result = await executeHostAction(internal.toolName, mergedArgs, {
        allowedLocalDirs,
        env,
        signal: input.signal,
      });
      internal.result = result;
      internal.decisionSummary =
        typeof result.path === "string"
          ? `Saved ${result.path}`
          : typeof result.url === "string"
            ? `Completed (${result.url})`
            : "Executed successfully.";

      if (internal.stepId) {
        this.updateStep(run.runId, {
          id: internal.stepId,
          label: internal.title,
          status: "done",
          detail: internal.decisionSummary,
        });
      }

      if (internal.onSettled) {
        if (this.scheduler && internal.agentKey) {
          continuationLease = await this.scheduler.acquireSlot({
            agentKey: internal.agentKey,
            sessionKeys: [`task:${run.taskId}`],
            signal: input.signal,
          });
          run.activeLease = continuationLease;
        }
        await internal.onSettled({ decision: "approve", result });
      }

      const stillPending = run.proposalIds.some(
        (id) => this.proposals.get(id)?.status === "pending",
      );
      if (stillPending) {
        run.status = "waiting_approval";
        run.updatedAt = new Date().toISOString();
      } else {
        this.completeRun(run.runId, internal.decisionSummary);
      }

      return {
        proposal: this.toPublicProposal(internal),
        run: this.toSnapshot(run),
        result,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Action execution failed.";
      internal.status = "failed";
      internal.error = msg;
      internal.decisionSummary = msg;
      if (internal.stepId) {
        this.updateStep(run.runId, {
          id: internal.stepId,
          label: internal.title,
          status: "error",
          detail: msg,
        });
      }
      this.failRun(run.runId, msg);
      await internal.onSettled?.({ decision: "approve", error: msg });
      if (err instanceof TaskRunnerError) throw err;
      throw new TaskRunnerError("execution_failed", 500, msg);
    } finally {
      if (run.activeLease === continuationLease) {
        this.releaseRunLease(run);
      } else {
        continuationLease?.release();
      }
    }
  }

  getRun(runId: string): TaskRunSnapshot | undefined {
    this.pruneExpiredProposals();
    const run = this.runs.get(runId);
    return run ? this.toSnapshot(run) : undefined;
  }

  getProposal(proposalId: string): PendingApprovalProposal | undefined {
    this.pruneExpiredProposals();
    const p = this.proposals.get(proposalId);
    return p ? this.toPublicProposal(p) : undefined;
  }

  listRuns(filter?: { taskId?: string }): TaskRunSnapshot[] {
    this.pruneExpiredProposals();
    const out: TaskRunSnapshot[] = [];
    for (const run of this.runs.values()) {
      if (filter?.taskId && run.taskId !== filter.taskId) continue;
      out.push(this.toSnapshot(run));
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listPendingApprovalsByTask(): Record<string, PendingApprovalProposal[]> {
    this.pruneExpiredProposals();
    const out: Record<string, PendingApprovalProposal[]> = {};
    for (const p of this.proposals.values()) {
      if (p.status !== "pending") continue;
      (out[p.taskId] ??= []).push(this.toPublicProposal(p));
    }
    return out;
  }

  /**
   * Parses a committed OpenUI Lang program for Layer 4 `TaskProgress` and `ActionConfirmCard`
   * blocks. Registers real server-side runs & cryptographic one-time `proposalId`s for any
   * unbound cards so clicking Confirm & Run executes the gated host action safely.
   */
  bindOpenUIProgramProposals(opts: {
    taskId: string;
    runId: string;
    title: string;
    openuiProgram: string;
    env?: NodeJS.ProcessEnv;
    allowedLocalDirs?: readonly string[];
  }): {
    openuiProgram: string;
    run?: TaskRunSnapshot;
    proposals: PendingApprovalProposal[];
  } {
    const program = opts.openuiProgram;
    if (
      !program ||
      (!program.includes("ActionConfirmCard") && !program.includes("TaskProgress"))
    ) {
      return { openuiProgram: program, proposals: [] };
    }

    const parsed = getUnAppOpenUIParser().parse(program);
    if (!parsed.root) {
      return { openuiProgram: program, proposals: [] };
    }

    const unwrap = (node: unknown): Record<string, unknown> | null => {
      if (!node || typeof node !== "object") return null;
      const rec = node as Record<string, unknown>;
      if (rec.type === "element" && rec.props && typeof rec.props === "object") {
        return rec.props as Record<string, unknown>;
      }
      return rec;
    };

    const collectedSteps: Array<{
      id: string;
      label: string;
      status: TaskStepStatus;
      detail?: string;
    }> = [];
    const confirmNodes: Array<Record<string, unknown>> = [];
    let progressTitle = opts.title;
    let progressRunId = opts.runId;

    walkOpenUINodes(parsed.root, (el) => {
      const p = el.props ?? {};
      if (el.typeName === "TaskProgress") {
        if (typeof p.title === "string" && p.title.trim()) {
          progressTitle = p.title.trim();
        }
        if (typeof p.runId === "string" && p.runId.trim()) {
          progressRunId = p.runId.trim();
        }
        if (Array.isArray(p.steps)) {
          for (const rawStep of p.steps) {
            const st = unwrap(rawStep);
            if (!st || typeof st.label !== "string") continue;
            const statusRaw = String(st.status ?? "pending");
            const validStatus: TaskStepStatus =
              statusRaw === "running" ||
              statusRaw === "waiting_approval" ||
              statusRaw === "done" ||
              statusRaw === "skipped" ||
              statusRaw === "error"
                ? statusRaw
                : "pending";
            collectedSteps.push({
              id:
                typeof st.id === "string" && st.id.trim()
                  ? st.id.trim()
                  : `step-${collectedSteps.length + 1}`,
              label: st.label.trim(),
              status: validStatus,
              ...(typeof st.detail === "string" && st.detail.trim()
                ? { detail: st.detail.trim() }
                : {}),
            });
          }
        }
      } else if (el.typeName === "ActionConfirmCard") {
        confirmNodes.push(p);
      }
    });

    if (collectedSteps.length === 0 && confirmNodes.length === 0) {
      return { openuiProgram: program, proposals: [] };
    }

    const env = opts.env ?? process.env;
    const allowedLocalDirs =
      opts.allowedLocalDirs ?? effectiveAllowedLocalDirs(env);
    let runSnap = this.createRun({
      runId: progressRunId,
      taskId: opts.taskId,
      title: progressTitle,
      steps: collectedSteps,
    });

    let rewritten = program;
    const createdProposals: PendingApprovalProposal[] = [];

    for (const card of confirmNodes) {
      const rawProposalId =
        typeof card.proposalId === "string" ? card.proposalId.trim() : "";
      if (!rawProposalId || this.proposals.has(rawProposalId)) continue;

      const fields: ApprovalField[] = [];
      const args: Record<string, unknown> = {};
      if (Array.isArray(card.fields)) {
        for (const rawField of card.fields) {
          const f = unwrap(rawField);
          if (!f || typeof f.key !== "string" || !f.key.trim()) continue;
          const key = f.key.trim();
          const val = f.value === undefined || f.value === null ? "" : String(f.value);
          fields.push({
            key,
            label: typeof f.label === "string" && f.label.trim() ? f.label.trim() : key,
            value: val,
            editable: Boolean(f.editable),
            multiline: Boolean(f.multiline),
          });
          args[key] = val;
        }
      }

      const rawActionKind =
        typeof card.actionKind === "string" && card.actionKind.trim()
          ? card.actionKind.trim()
          : "path" in args && "content" in args
            ? "local_files.save_file"
            : "repo" in args && "issueNumber" in args
              ? "github.comment_issue"
              : "repo" in args && "title" in args
                ? "github.create_issue"
                : "clipboard_or_export";

      const verdict = classifyActionPolicy({
        toolName: rawActionKind,
        args,
        allowedLocalDirs,
        settings: readExecutionPolicyConfig(env),
        originContext: { authenticated: true },
      });

      const waitingStep = collectedSteps.find((s) => s.status === "waiting_approval");
      const suspended = this.suspendForApproval(runSnap.runId, {
        toolName: rawActionKind,
        actionKind: verdict.actionKind,
        family: verdict.family,
        title:
          typeof card.title === "string" && card.title.trim()
            ? card.title.trim()
            : defaultActionTitle(rawActionKind, verdict),
        summary:
          typeof card.summary === "string" && card.summary.trim()
            ? card.summary.trim()
            : verdict.reason,
        riskLevel:
          card.riskLevel === "high" || verdict.riskLevel === "high"
            ? "high"
            : "normal",
        fields:
          fields.length > 0
            ? fields
            : buildDefaultFieldsForTool(rawActionKind, args, verdict),
        args,
        allowedLocalDirs,
        stepId: waitingStep?.id,
        stepLabel: waitingStep?.label,
        previewFrameUrl:
          typeof card.previewFrameUrl === "string" &&
          card.previewFrameUrl.startsWith("/api/computer-use/screenshots/")
            ? card.previewFrameUrl
            : undefined,
        targetElementLabel:
          typeof card.targetElementLabel === "string" &&
          card.targetElementLabel.trim()
            ? card.targetElementLabel.trim()
            : undefined,
      });

      runSnap = suspended.run;
      createdProposals.push(suspended.proposal);

      // Replace the placeholder literal with the real server-issued cryptographic proposalId
      const quotedOld = JSON.stringify(rawProposalId);
      const quotedNew = JSON.stringify(suspended.proposal.proposalId);
      if (rewritten.includes(quotedOld)) {
        rewritten = rewritten.replace(quotedOld, quotedNew);
      }
    }

    if (
      createdProposals.length === 0 &&
      collectedSteps.length > 0 &&
      collectedSteps.every((s) => s.status === "done" || s.status === "skipped")
    ) {
      runSnap = this.completeRun(runSnap.runId);
    }

    return {
      openuiProgram: rewritten,
      run: runSnap,
      proposals: createdProposals,
    };
  }
}
