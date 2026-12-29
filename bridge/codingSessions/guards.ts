import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  checkLocalFilesPathPolicy,
  isSameOrInsideCrossPlatform,
} from "../crossPlatformEnv.ts";
import { isHardBlockedSensitiveSegment } from "../executionPolicy.ts";
import type {
  CodingActionConfirmCardPayload,
  CodingActionKind,
  CodingConfirmCardField,
  CodingGuardCheckInput,
  CodingGuardDecision,
  CodingPendingAction,
} from "./types.ts";

const DEFAULT_TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_TOKENS = 512;

type IssuedConfirmationToken = {
  token: string;
  codingSessionId: string;
  actionKind: CodingActionKind;
  fingerprint: string;
  expiresAtMs: number;
  consumed: boolean;
};

type Tier3Rule = {
  actionKind: CodingActionKind;
  pattern: RegExp;
  title: string;
  titleZh: string;
  reason: string;
  reasonZh: string;
  confirmLabel: string;
};

const TIER3_COMMAND_RULES: readonly Tier3Rule[] = Object.freeze([
  {
    actionKind: "git_push",
    pattern: /\bgit\b(?:\s+-[cC]\s+(?:"[^"]+"|'[^']+'|\S+)|\s+--[a-z-]+(?:=\S+)?)*\s+push\b/i,
    title: "Confirm Git Push",
    titleZh: "确认推送代码到远程仓库 (git push)",
    reason:
      "Pushing commits or tags to a remote repository is an external outbound action and requires explicit confirmation.",
    reasonZh: "向远程仓库推送代码属于外部终局操作，需经人工确认后方可执行。",
    confirmLabel: "确认推送",
  },
  {
    actionKind: "gh_pr_action",
    pattern:
      /\bgh\b\s+(?:pr\s+(?:create|merge|comment|close|review|edit|ready)|issue\s+(?:create|comment|close)|release\s+(?:create|delete|upload))\b/i,
    title: "Confirm GitHub CLI Outbound Action",
    titleZh: "确认 GitHub PR / Release 外发操作 (gh)",
    reason:
      "Creating, merging, commenting on PRs/issues, or publishing releases modifies remote GitHub state and requires explicit confirmation.",
    reasonZh: "创建/合并/评论 PR 或发布 Release 会变更远端 GitHub 状态，需经确认后执行。",
    confirmLabel: "确认执行",
  },
  {
    actionKind: "git_reset_hard",
    pattern:
      /\bgit\b(?:\s+-[cC]\s+(?:"[^"]+"|'[^']+'|\S+)|\s+--[a-z-]+(?:=\S+)?)*\s+reset\b[^\n;|&]*--hard\b/i,
    title: "Confirm Destructive Git Reset (--hard)",
    titleZh: "确认强制重置工作树 (git reset --hard)",
    reason:
      "git reset --hard permanently discards uncommitted working tree and index changes.",
    reasonZh: "git reset --hard 会永久丢弃未提交的工作树改动，需经确认后执行。",
    confirmLabel: "确认重置",
  },
  {
    actionKind: "git_clean",
    pattern:
      /\bgit\b(?:\s+-[cC]\s+(?:"[^"]+"|'[^']+'|\S+)|\s+--[a-z-]+(?:=\S+)?)*\s+clean\b[^\n;|&]*(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\b/i,
    title: "Confirm Destructive Git Clean",
    titleZh: "确认强制清理未跟踪文件 (git clean -f)",
    reason:
      "git clean -f/-fdx permanently deletes untracked files and directories from the repository.",
    reasonZh: "git clean -f/-fdx 会永久删除未跟踪文件与构建产物，需经确认后执行。",
    confirmLabel: "确认清理",
  },
  {
    actionKind: "git_branch_force_delete",
    pattern:
      /\bgit\b(?:\s+-[cC]\s+(?:"[^"]+"|'[^']+'|\S+)|\s+--[a-z-]+(?:=\S+)?)*\s+branch\b[^\n;|&]*(?:\s-D\b|--delete\s+--force|--force\s+--delete)/,
    title: "Confirm Force Branch Deletion",
    titleZh: "确认强制删除分支 (git branch -D)",
    reason:
      "Force-deleting a branch can lose unmerged commits and requires explicit confirmation.",
    reasonZh: "强制删除分支可能导致未合并提交丢失，需经确认后执行。",
    confirmLabel: "确认删除分支",
  },
  {
    actionKind: "package_publish",
    pattern:
      /\b(?:npm|pnpm|yarn|bun)\s+publish\b|\bcargo\s+publish\b|\bpoetry\s+publish\b|\buv\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+push\b/i,
    title: "Confirm Package / Artifact Publish",
    titleZh: "确认发布软件包或镜像 (publish)",
    reason:
      "Publishing packages or container images to a registry is an irreversible external release action.",
    reasonZh: "发布软件包或镜像到外部仓库属于不可逆外发操作，需经确认后执行。",
    confirmLabel: "确认发布",
  },
]);

const DESTRUCTIVE_RM_ROOT_OR_PARENT_RE =
  /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(?:\.\.(?:\/|$)|~(?:\/|$)|\/(?:etc|usr|bin|sbin|System|Library|Users|home|var|tmp|\s|$))/i;

const SHELL_PATH_WRITE_RE =
  /(?:>>?\s*|\b(?:rm|mv|cp|chmod|chown|truncate|tee|unlink)\b[^\n;|&]*?\s+)(?:"([^"]+)"|'([^']+)'|(\/[^\s;|&]+|~\/[^\s;|&]+|\.\.\/[^\s;|&]+))/g;

const INSTRUCTION_OUT_OF_BOUNDS_PATH_RE =
  /(?:write|edit|modify|delete|remove|overwrite|save|create|touch|写入|修改|删除|覆盖)\s+(?:to\s+|file\s+|at\s+|到\s*)?(?:"([^"]+)"|'([^']+)'|`([^`]+)`|(\/[^\s,;，；。]+|~\/[^\s,;，；。]+|\.\.\/[^\s,;，；。]+))/gi;

const EXTRA_HARD_SENSITIVE_SYSTEM_DIRS = [
  "/etc",
  "/private/etc",
  "/System",
  "/var/root",
  "/private/var/root",
];

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

/**
 * Resolves a candidate path (which may not exist yet) by canonicalizing its
 * deepest existing ancestor via `realpathSync`, preventing symlink escapes.
 */
export function resolveCanonicalPath(
  rawPath: string,
  baseDir: string,
  home = homedir(),
): string {
  const trimmed = rawPath.trim();
  const expanded =
    trimmed === "~"
      ? home
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? join(home, trimmed.slice(2))
        : trimmed;
  const abs = isAbsolute(expanded)
    ? resolve(expanded)
    : resolve(baseDir, expanded);

  if (existsSync(abs)) {
    try {
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) {
        return realpathSync(abs);
      }
      return realpathSync(abs);
    } catch {
      return abs;
    }
  }

  // Walk up until we find an existing ancestor, then rejoin suffix
  const pending: string[] = [];
  let cursor = abs;
  while (true) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    if (existsSync(cursor)) {
      const realAncestor = safeRealpath(cursor);
      return join(realAncestor, ...pending.reverse());
    }
    pending.push(cursor.slice(parent.length).replace(/^[\\/]+/, ""));
    cursor = parent;
  }
  return abs;
}

export function isSensitiveSystemOrCredentialPath(
  candidatePath: string,
  opts: { home?: string; tempDir?: string; platform?: NodeJS.Platform } = {},
): { sensitive: boolean; reason?: string } {
  const platform = opts.platform ?? process.platform;
  const home = safeRealpath(opts.home ?? homedir());
  const tempDir = safeRealpath(opts.tempDir ?? tmpdir());
  const canonical = resolveCanonicalPath(candidatePath, "/", home);

  const policy = checkLocalFilesPathPolicy(canonical, {
    platform,
    home,
    tempDir,
  });
  if (!policy.ok) {
    return { sensitive: true, reason: policy.reason };
  }

  if (platform !== "win32") {
    for (const dir of EXTRA_HARD_SENSITIVE_SYSTEM_DIRS) {
      if (isSameOrInsideCrossPlatform(dir, canonical, platform)) {
        return {
          sensitive: true,
          reason: `Blocked: system directory "${dir}" is strictly forbidden.`,
        };
      }
    }
  }

  const segments = canonical.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === ".git") continue;
    if (isHardBlockedSensitiveSegment(seg)) {
      return {
        sensitive: true,
        reason: `Blocked: path touches sensitive credential segment "${seg}".`,
      };
    }
  }

  return { sensitive: false };
}

export function isPathInsideCwd(
  cwd: string,
  rawTargetPath: string,
  opts: { home?: string; platform?: NodeJS.Platform } = {},
): { inside: boolean; canonicalCwd: string; canonicalTarget: string } {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? homedir();
  const canonicalCwd = safeRealpath(cwd);
  const canonicalTarget = resolveCanonicalPath(rawTargetPath, canonicalCwd, home);
  return {
    inside: isSameOrInsideCrossPlatform(canonicalCwd, canonicalTarget, platform),
    canonicalCwd,
    canonicalTarget,
  };
}

function extractCandidatePathsFromText(text: string, regex: RegExp): string[] {
  const found: string[] = [];
  const re = new RegExp(regex.source, regex.flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const val = match[1] || match[2] || match[3] || match[4];
    if (val && !val.startsWith("/dev/null")) {
      found.push(val.trim());
    }
  }
  return found;
}

function computeActionFingerprint(opts: {
  codingSessionId: string;
  actionKind: CodingActionKind;
  command?: string;
  targetPath?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        opts.codingSessionId,
        opts.actionKind,
        (opts.command ?? "").trim(),
        (opts.targetPath ?? "").trim(),
      ]),
    )
    .digest("hex");
}

function tokensEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export type CodingActionGuardOptions = {
  tokenTtlMs?: number;
  strictTokenRequired?: boolean;
  home?: string;
  tempDir?: string;
  now?: () => number;
};

/**
 * Three-Tier Engineering Safety Guardrail (`CodingActionGuard`):
 * - Tier 1/2 (auto-allowed within authorized `cwd`): code search, file read/write/create
 *   inside `cwd`, local build/typecheck/test runs, local git status/diff/add/commit.
 * - Tier 3 (mandatory interception with ActionConfirmCard + bound confirmationToken):
 *   `git push`, `gh pr create/merge/comment`, `git reset --hard`, `git clean -fdx`,
 *   force branch delete (`git branch -D`), `npm/cargo/pypi publish`, and writes/deletes
 *   escaping the authorized `cwd` root.
 */
export class CodingActionGuard {
  private readonly tokenTtlMs: number;
  private readonly strictTokenRequired: boolean;
  private readonly home: string;
  private readonly tempDir: string;
  private readonly now: () => number;
  private readonly issuedTokens = new Map<string, IssuedConfirmationToken>();

  constructor(opts: CodingActionGuardOptions = {}) {
    this.tokenTtlMs = opts.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
    this.strictTokenRequired = opts.strictTokenRequired ?? false;
    this.home = opts.home ?? homedir();
    this.tempDir = opts.tempDir ?? tmpdir();
    this.now = opts.now ?? (() => Date.now());
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [token, rec] of this.issuedTokens.entries()) {
      if (rec.consumed || current > rec.expiresAtMs) {
        this.issuedTokens.delete(token);
      }
    }
    while (this.issuedTokens.size >= MAX_PENDING_TOKENS) {
      const oldest = this.issuedTokens.keys().next().value;
      if (!oldest) break;
      this.issuedTokens.delete(oldest);
    }
  }

  private issuePendingDecision(opts: {
    codingSessionId: string;
    cwd: string;
    actionKind: CodingActionKind;
    title: string;
    titleZh: string;
    reason: string;
    reasonZh: string;
    confirmLabel: string;
    command?: string;
    targetPath?: string;
    instruction?: string;
  }): Extract<CodingGuardDecision, { allowed: false }> {
    this.pruneExpired();
    const nowMs = this.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAtMs = nowMs + this.tokenTtlMs;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const token = `cac_${randomBytes(18).toString("hex")}`;
    const actionId = `act_${randomBytes(8).toString("hex")}`;
    const fingerprint = computeActionFingerprint({
      codingSessionId: opts.codingSessionId,
      actionKind: opts.actionKind,
      command: opts.command,
      targetPath: opts.targetPath,
    });

    this.issuedTokens.set(token, {
      token,
      codingSessionId: opts.codingSessionId,
      actionKind: opts.actionKind,
      fingerprint,
      expiresAtMs,
      consumed: false,
    });

    const summary = opts.command
      ? `${opts.title}: ${opts.command.slice(0, 160)}`
      : opts.targetPath
        ? `${opts.title}: ${opts.targetPath}`
        : opts.title;
    const summaryZh = opts.command
      ? `${opts.titleZh}：${opts.command.slice(0, 160)}`
      : opts.targetPath
        ? `${opts.titleZh}：${opts.targetPath}`
        : opts.titleZh;

    const fields: CodingConfirmCardField[] = [
      {
        key: "actionKind",
        label: "Action Type / 操作类型",
        value: opts.actionKind,
        editable: false,
      },
      {
        key: "cwd",
        label: "Authorized Workspace / 授权目录",
        value: opts.cwd,
        editable: false,
      },
    ];
    if (opts.command) {
      fields.push({
        key: "command",
        label: "Command / 命令",
        value: opts.command,
        editable: false,
        multiline: opts.command.length > 80,
      });
    }
    if (opts.targetPath) {
      fields.push({
        key: "targetPath",
        label: "Target Path / 目标路径",
        value: opts.targetPath,
        editable: false,
      });
    }
    fields.push({
      key: "reason",
      label: "Safety Notice / 安全提示",
      value: opts.reasonZh,
      editable: false,
      multiline: true,
    });

    const pendingAction: CodingPendingAction = {
      actionId,
      actionKind: opts.actionKind,
      ...(opts.command ? { command: opts.command } : {}),
      ...(opts.targetPath ? { targetPath: opts.targetPath } : {}),
      summary,
      summaryZh,
      reason: opts.reason,
      reasonZh: opts.reasonZh,
      riskLevel: "high",
      confirmationToken: token,
      expiresAt,
      createdAt,
      ...(opts.instruction ? { instruction: opts.instruction } : {}),
    };

    const confirmCardPayload: CodingActionConfirmCardPayload = {
      kind: "ActionConfirmCard",
      proposalId: actionId,
      title: opts.title,
      titleZh: opts.titleZh,
      summary,
      summaryZh,
      actionKind: opts.actionKind,
      riskLevel: "high",
      confirmLabel: opts.confirmLabel,
      cancelLabel: "取消",
      confirmationToken: token,
      fields,
    };

    return {
      allowed: false,
      status: "requires_confirmation",
      tier: 3,
      actionKind: opts.actionKind,
      reason: opts.reason,
      reasonZh: opts.reasonZh,
      pendingAction,
      confirmCardPayload,
    };
  }

  /**
   * Verifies and consumes a previously issued single-use confirmation token.
   */
  verifyAndConsumeToken(opts: {
    token: string;
    codingSessionId?: string;
    actionKind?: CodingActionKind;
    command?: string;
    targetPath?: string;
  }): { ok: true; record: IssuedConfirmationToken } | { ok: false; reason: string } {
    this.pruneExpired();
    const candidate = opts.token.trim();
    if (!candidate) {
      return { ok: false, reason: "Confirmation token is empty." };
    }
    let matched: IssuedConfirmationToken | undefined;
    for (const rec of this.issuedTokens.values()) {
      if (tokensEqual(rec.token, candidate)) {
        matched = rec;
        break;
      }
    }
    if (!matched) {
      return {
        ok: false,
        reason: "Confirmation token is unknown, already consumed, or expired.",
      };
    }
    if (matched.consumed || this.now() > matched.expiresAtMs) {
      this.issuedTokens.delete(matched.token);
      return { ok: false, reason: "Confirmation token has expired or been used." };
    }
    if (
      opts.codingSessionId &&
      matched.codingSessionId &&
      matched.codingSessionId !== "global" &&
      matched.codingSessionId !== opts.codingSessionId
    ) {
      return {
        ok: false,
        reason: "Confirmation token belongs to a different coding session.",
      };
    }
    if (opts.actionKind && matched.actionKind !== opts.actionKind) {
      return {
        ok: false,
        reason: `Confirmation token is bound to "${matched.actionKind}", not "${opts.actionKind}".`,
      };
    }
    if (opts.command !== undefined || opts.targetPath !== undefined) {
      const expectedFp = computeActionFingerprint({
        codingSessionId: matched.codingSessionId,
        actionKind: matched.actionKind,
        command: opts.command,
        targetPath: opts.targetPath,
      });
      if (!tokensEqual(matched.fingerprint, expectedFp)) {
        return {
          ok: false,
          reason:
            "Target command or path changed after confirmation preview; re-confirmation required.",
        };
      }
    }
    matched.consumed = true;
    this.issuedTokens.delete(matched.token);
    return { ok: true, record: matched };
  }

  /**
   * Evaluates a command, write/delete path, or instruction against the 3-Tier
   * engineering safety guardrail.
   */
  evaluate(input: CodingGuardCheckInput): CodingGuardDecision {
    const codingSessionId = input.codingSessionId?.trim() || "global";
    const canonicalCwd = safeRealpath(input.cwd);
    const command = input.command?.trim() ?? "";
    const instruction = input.instruction?.trim() ?? "";
    const combinedText = [command, instruction].filter(Boolean).join("\n");

    const detected = this.detectTier3Violation({
      canonicalCwd,
      command,
      instruction,
      combinedText,
      targetPath: input.targetPath,
      targetPaths: input.targetPaths,
      operation: input.operation,
    });

    if (!detected) {
      return {
        allowed: true,
        tier: input.operation === "read" ? 1 : 2,
        actionKind: input.operation === "read" ? "read_only" : "local_dev_op",
        reason: "Allowed within authorized project workspace (Tier 1/2).",
      };
    }

    // Tier 3 detected: check confirmation credentials
    const hasToken =
      typeof input.confirmationToken === "string" &&
      input.confirmationToken.trim().length > 0;
    const isConfirmed = input.confirmed === true;

    if (hasToken) {
      const check = this.verifyAndConsumeToken({
        token: input.confirmationToken!,
        codingSessionId,
        actionKind: detected.actionKind,
        command: detected.command,
        targetPath: detected.targetPath,
      });
      if (check.ok) {
        return {
          allowed: true,
          tier: 2,
          actionKind: detected.actionKind,
          reason: `Approved via bound confirmationToken (${detected.actionKind}).`,
          confirmedByToken: true,
        };
      }
      // Invalid / mismatched / expired token -> issue fresh confirmation challenge with reason
      return this.issuePendingDecision({
        codingSessionId,
        cwd: canonicalCwd,
        actionKind: detected.actionKind,
        title: detected.title,
        titleZh: detected.titleZh,
        reason: `${detected.reason} (${check.reason})`,
        reasonZh: `${detected.reasonZh}（确认凭证无效或已过期，请重新确认）`,
        confirmLabel: detected.confirmLabel,
        command: detected.command,
        targetPath: detected.targetPath,
        instruction: instruction || undefined,
      });
    }

    if (isConfirmed && !this.strictTokenRequired) {
      // Never allow bare `confirmed: true` without a token to touch hard-blocked system/credential dirs
      if (detected.actionKind !== "sensitive_path_access") {
        return {
          allowed: true,
          tier: 2,
          actionKind: detected.actionKind,
          reason: `Approved via explicit confirmed=true (${detected.actionKind}).`,
          confirmedByToken: false,
        };
      }
    }

    return this.issuePendingDecision({
      codingSessionId,
      cwd: canonicalCwd,
      actionKind: detected.actionKind,
      title: detected.title,
      titleZh: detected.titleZh,
      reason: detected.reason,
      reasonZh: detected.reasonZh,
      confirmLabel: detected.confirmLabel,
      command: detected.command,
      targetPath: detected.targetPath,
      instruction: instruction || undefined,
    });
  }

  private detectTier3Violation(opts: {
    canonicalCwd: string;
    command: string;
    instruction: string;
    combinedText: string;
    targetPath?: string;
    targetPaths?: readonly string[];
    operation?: "read" | "write" | "delete" | "exec";
  }): {
    actionKind: CodingActionKind;
    title: string;
    titleZh: string;
    reason: string;
    reasonZh: string;
    confirmLabel: string;
    command?: string;
    targetPath?: string;
  } | null {
    // 1. Check explicit target write/delete paths first
    const explicitPaths: string[] = [];
    if (opts.targetPath?.trim()) explicitPaths.push(opts.targetPath.trim());
    if (opts.targetPaths?.length) {
      for (const p of opts.targetPaths) {
        if (typeof p === "string" && p.trim()) explicitPaths.push(p.trim());
      }
    }
    if (opts.command) {
      explicitPaths.push(
        ...extractCandidatePathsFromText(opts.command, SHELL_PATH_WRITE_RE),
      );
    }
    if (opts.instruction) {
      explicitPaths.push(
        ...extractCandidatePathsFromText(
          opts.instruction,
          INSTRUCTION_OUT_OF_BOUNDS_PATH_RE,
        ),
      );
    }

    for (const rawTarget of explicitPaths) {
      const check = isPathInsideCwd(opts.canonicalCwd, rawTarget, {
        home: this.home,
      });
      if (!check.inside) {
        const sensitive = isSensitiveSystemOrCredentialPath(
          check.canonicalTarget,
          { home: this.home, tempDir: this.tempDir },
        );
        if (sensitive.sensitive) {
          return {
            actionKind: "sensitive_path_access",
            title: "Blocked: Sensitive System or Credential Path",
            titleZh: "已拦截：高敏系统或凭证目录访问",
            reason:
              sensitive.reason ??
              `Target path "${rawTarget}" touches a forbidden system or credential path.`,
            reasonZh: `目标路径「${rawTarget}」触及高敏系统或密钥目录，已被安全护栏拦截。`,
            confirmLabel: "仍需显式凭证确认",
            targetPath: check.canonicalTarget,
            command: opts.command || undefined,
          };
        }
        return {
          actionKind: "out_of_bounds_write",
          title: "Confirm Write/Delete Outside Authorized Directory",
          titleZh: "确认越出授权目录的写入/删除操作",
          reason: `Target path "${rawTarget}" (${check.canonicalTarget}) escapes authorized workspace "${opts.canonicalCwd}".`,
          reasonZh: `目标路径「${rawTarget}」越出了当前授权目录「${opts.canonicalCwd}」，需经人工确认后方可执行。`,
          confirmLabel: "确认越界操作",
          targetPath: check.canonicalTarget,
          command: opts.command || undefined,
        };
      }
    }

    // 2. Check Tier 3 command rules against explicit command or instruction
    for (const rule of TIER3_COMMAND_RULES) {
      const matchSource = opts.command
        ? rule.pattern.test(opts.command)
          ? opts.command
          : null
        : rule.pattern.test(opts.instruction)
          ? opts.instruction
          : null;
      if (matchSource) {
        const matched = matchSource.match(rule.pattern)?.[0] ?? matchSource;
        return {
          actionKind: rule.actionKind,
          title: rule.title,
          titleZh: rule.titleZh,
          reason: rule.reason,
          reasonZh: rule.reasonZh,
          confirmLabel: rule.confirmLabel,
          command: opts.command || matched,
        };
      }
    }

    // 3. Check destructive rm commands targeting root/home/parent
    if (
      opts.combinedText &&
      DESTRUCTIVE_RM_ROOT_OR_PARENT_RE.test(opts.combinedText)
    ) {
      return {
        actionKind: "destructive_shell",
        title: "Confirm Destructive Shell Delete",
        titleZh: "确认高风险删除命令",
        reason:
          "Recursive force deletion targeting parent, home, or system paths requires explicit confirmation.",
        reasonZh: "递归强制删除上级目录、主目录或系统路径属于高破坏操作，需经确认后执行。",
        confirmLabel: "确认执行",
        command: opts.command || opts.combinedText.slice(0, 160),
      };
    }

    return null;
  }
}
