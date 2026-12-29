import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { isSameOrInsideCrossPlatform } from "../crossPlatformEnv.ts";
import { isSensitiveSystemOrCredentialPath } from "./guards.ts";
import {
  CodingSessionError,
  type CodingWorktreeMode,
  type WorktreeCleanupResult,
} from "./types.ts";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 20_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

export type GitCommandOutput = {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
};

export async function runGit(
  args: readonly string[],
  opts: { cwd?: string; timeoutMs?: number } = {},
): Promise<GitCommandOutput> {
  try {
    const { stdout, stderr } = await execFileAsync("git", [...args], {
      cwd: opts.cwd,
      timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return {
      ok: true,
      stdout: String(stdout ?? ""),
      stderr: String(stderr ?? ""),
      code: 0,
    };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      ok: false,
      stdout: String(e.stdout ?? ""),
      stderr: String(e.stderr ?? e.message ?? ""),
      code: typeof e.code === "number" ? e.code : 1,
    };
  }
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function sanitizeIdForPath(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "session";
}

function extractShortId(codingSessionId: string): string {
  const cleaned = codingSessionId
    .replace(/^cs[_-]?/i, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase();
  return (cleaned.slice(0, 10) || "work").toLowerCase();
}

export type ValidateProjectDirectoryOptions = {
  allowedLocalDirs?: readonly string[];
  requireAuthorizedDir?: boolean;
  home?: string;
  tempDir?: string;
};

export function validateProjectDirectory(
  rawDir: string,
  opts: ValidateProjectDirectoryOptions = {},
): { realPath: string; label: string } {
  const trimmed = (rawDir ?? "").trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new CodingSessionError(
      "invalid_input",
      "Project directory path is empty or contains invalid control characters.",
    );
  }
  const home = opts.home ?? homedir();
  const expanded =
    trimmed === "~"
      ? home
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? join(home, trimmed.slice(2))
        : trimmed;
  const resolved = resolve(expanded);

  let realPath: string;
  try {
    realPath = realpathSync(resolved);
    if (!statSync(realPath).isDirectory()) {
      throw new CodingSessionError(
        "invalid_input",
        `Target path is not a directory: ${rawDir}`,
      );
    }
  } catch (err) {
    if (err instanceof CodingSessionError) throw err;
    throw new CodingSessionError(
      "invalid_input",
      `Target project directory does not exist or is not accessible: ${rawDir}`,
    );
  }

  const realHome = safeRealpath(home);
  const realTempDir = safeRealpath(opts.tempDir ?? tmpdir());
  const sensitive = isSensitiveSystemOrCredentialPath(realPath, {
    home: realHome,
    tempDir: realTempDir,
  });
  if (sensitive.sensitive) {
    throw new CodingSessionError(
      "sensitive_path",
      sensitive.reason ??
        `Blocked: sensitive or system directory "${realPath}" cannot be used as a coding workspace.`,
    );
  }

  const allowedList = (opts.allowedLocalDirs ?? [])
    .map((d) => (typeof d === "string" ? d.trim() : ""))
    .filter(Boolean);

  if (allowedList.length > 0 || opts.requireAuthorizedDir) {
    const normalizedAllowed: string[] = [];
    for (const dir of allowedList) {
      try {
        const rp = realpathSync(resolve(dir));
        if (statSync(rp).isDirectory()) normalizedAllowed.push(rp);
      } catch {
        /* ignore inaccessible entries */
      }
    }
    const isAuthorized = normalizedAllowed.some((root) =>
      isSameOrInsideCrossPlatform(root, realPath),
    );
    if (!isAuthorized) {
      throw new CodingSessionError(
        "unauthorized_path",
        `Blocked: project directory "${realPath}" is outside user-authorized directories.`,
        { targetDir: realPath, allowedLocalDirs: normalizedAllowed },
      );
    }
  }

  return {
    realPath,
    label: (basename(realPath) || "project").slice(0, 64),
  };
}

export type GitRepositoryInfo = {
  isGitRepo: boolean;
  repoRoot: string | null;
  headCommit: string | null;
  branchName: string | null;
};

export async function inspectGitRepository(
  dir: string,
): Promise<GitRepositoryInfo> {
  const topRes = await runGit(["-C", dir, "rev-parse", "--show-toplevel"]);
  if (!topRes.ok || !topRes.stdout.trim()) {
    return {
      isGitRepo: false,
      repoRoot: null,
      headCommit: null,
      branchName: null,
    };
  }
  const repoRoot = safeRealpath(topRes.stdout.trim());
  const headRes = await runGit(["-C", dir, "rev-parse", "--verify", "HEAD"]);
  const headCommit = headRes.ok ? headRes.stdout.trim() || null : null;
  const branchRes = await runGit([
    "-C",
    dir,
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);
  const rawBranch = branchRes.ok ? branchRes.stdout.trim() : "";
  const branchName = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;

  return {
    isGitRepo: true,
    repoRoot,
    headCommit,
    branchName,
  };
}

export type PreparedSessionWorkspace = {
  isGitRepo: boolean;
  repoRoot: string;
  cwd: string;
  worktreeMode: CodingWorktreeMode;
  worktreePath: string | null;
  branchName: string | null;
  baseCommit: string | null;
};

export async function prepareSessionWorkspace(opts: {
  codingSessionId: string;
  targetDir: string;
  worktreeMode: CodingWorktreeMode;
  dataDir: string;
  allowedLocalDirs?: readonly string[];
  requireAuthorizedDir?: boolean;
  branchPrefix?: string;
  home?: string;
  tempDir?: string;
}): Promise<PreparedSessionWorkspace> {
  const validated = validateProjectDirectory(opts.targetDir, {
    allowedLocalDirs: opts.allowedLocalDirs,
    requireAuthorizedDir: opts.requireAuthorizedDir,
    home: opts.home,
    tempDir: opts.tempDir,
  });

  const gitInfo = await inspectGitRepository(validated.realPath);

  if (opts.worktreeMode === "in-place") {
    return {
      isGitRepo: gitInfo.isGitRepo,
      repoRoot: gitInfo.repoRoot ?? validated.realPath,
      cwd: validated.realPath,
      worktreeMode: "in-place",
      worktreePath: null,
      branchName: gitInfo.branchName,
      baseCommit: gitInfo.headCommit,
    };
  }

  // git-worktree mode
  if (!gitInfo.isGitRepo || !gitInfo.repoRoot) {
    throw new CodingSessionError(
      "not_git_repo",
      `Target directory "${validated.realPath}" is not inside a Git repository; cannot use worktreeMode="git-worktree".`,
    );
  }
  if (!gitInfo.headCommit) {
    throw new CodingSessionError(
      "worktree_error",
      `Git repository "${gitInfo.repoRoot}" has no commits yet; create an initial commit before using worktreeMode="git-worktree".`,
    );
  }

  const worktreesRoot = join(resolve(opts.dataDir), "coding-worktrees");
  mkdirSync(worktreesRoot, { recursive: true, mode: 0o700 });
  const realWorktreesRoot = safeRealpath(worktreesRoot);

  const safeSessionDirName = sanitizeIdForPath(opts.codingSessionId);
  const targetWorktreePath = join(realWorktreesRoot, safeSessionDirName);
  if (existsSync(targetWorktreePath)) {
    throw new CodingSessionError(
      "worktree_error",
      `Managed worktree path already exists: ${targetWorktreePath}`,
    );
  }

  const prefix = (opts.branchPrefix?.trim() || "unapp/task-")
    .replace(/[^a-zA-Z0-9/_-]/g, "-")
    .replace(/^\/+|\/+$/g, "");
  const baseBranch = `${prefix}${extractShortId(opts.codingSessionId)}`;
  let branchName = baseBranch;
  for (let suffix = 1; suffix <= 20; suffix += 1) {
    const check = await runGit([
      "-C",
      gitInfo.repoRoot,
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branchName}`,
    ]);
    if (!check.ok) break;
    branchName = `${baseBranch}-${suffix}`;
  }

  const addRes = await runGit([
    "-C",
    gitInfo.repoRoot,
    "worktree",
    "add",
    "-b",
    branchName,
    targetWorktreePath,
    gitInfo.headCommit,
  ]);
  if (!addRes.ok) {
    throw new CodingSessionError(
      "worktree_error",
      `Failed to create git worktree at "${targetWorktreePath}": ${addRes.stderr.trim() || addRes.stdout.trim()}`,
    );
  }

  const realWorktreePath = safeRealpath(targetWorktreePath);
  return {
    isGitRepo: true,
    repoRoot: gitInfo.repoRoot,
    cwd: realWorktreePath,
    worktreeMode: "git-worktree",
    worktreePath: realWorktreePath,
    branchName,
    baseCommit: gitInfo.headCommit,
  };
}

export type WorktreeSafetyReport = {
  exists: boolean;
  dirty: boolean;
  uncommittedCount: number;
  unmergedCommitCount: number;
  safeToRemove: boolean;
  reasons: string[];
};

export async function checkWorktreeSafety(opts: {
  repoRoot: string;
  worktreePath: string;
  branchName: string | null;
  baseCommit: string | null;
}): Promise<WorktreeSafetyReport> {
  if (!existsSync(opts.worktreePath)) {
    return {
      exists: false,
      dirty: false,
      uncommittedCount: 0,
      unmergedCommitCount: 0,
      safeToRemove: true,
      reasons: [],
    };
  }

  const reasons: string[] = [];
  const statusRes = await runGit([
    "-C",
    opts.worktreePath,
    "status",
    "--porcelain",
  ]);
  const statusLines = statusRes.ok
    ? statusRes.stdout
        .split("\n")
        .map((l) => l.trimEnd())
        .filter(Boolean)
    : [];
  const uncommittedCount = statusLines.length;
  const dirty = uncommittedCount > 0;
  if (dirty) {
    reasons.push(
      `Worktree has ${uncommittedCount} uncommitted or untracked change(s).`,
    );
  }

  let unmergedCommitCount = 0;
  const wtHeadRes = await runGit([
    "-C",
    opts.worktreePath,
    "rev-parse",
    "--verify",
    "HEAD",
  ]);
  const wtHead = wtHeadRes.ok ? wtHeadRes.stdout.trim() : "";

  if (wtHead && opts.baseCommit && wtHead !== opts.baseCommit) {
    // Check if worktree HEAD is already merged into main repository's current HEAD
    const ancestorRes = await runGit([
      "-C",
      opts.repoRoot,
      "merge-base",
      "--is-ancestor",
      wtHead,
      "HEAD",
    ]);
    if (!ancestorRes.ok) {
      const countRes = await runGit([
        "-C",
        opts.worktreePath,
        "rev-list",
        "--count",
        `${opts.baseCommit}..HEAD`,
      ]);
      const parsed = Number.parseInt(countRes.stdout.trim(), 10);
      unmergedCommitCount = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
      reasons.push(
        `Branch "${opts.branchName ?? "worktree"}" has ${unmergedCommitCount} unmerged commit(s) not present in main repository HEAD.`,
      );
    }
  }

  return {
    exists: true,
    dirty,
    uncommittedCount,
    unmergedCommitCount,
    safeToRemove: !dirty && unmergedCommitCount === 0,
    reasons,
  };
}

export async function cleanupManagedWorktree(opts: {
  codingSessionId: string;
  repoRoot: string;
  worktreePath: string | null;
  branchName: string | null;
  baseCommit: string | null;
  dataDir?: string;
  force?: boolean;
  deleteBranch?: boolean;
}): Promise<WorktreeCleanupResult> {
  if (!opts.worktreePath) {
    return {
      codingSessionId: opts.codingSessionId,
      cleaned: false,
      blocked: false,
      worktreePath: null,
      branchName: opts.branchName,
      branchDeleted: false,
      uncommittedCount: 0,
      unmergedCommitCount: 0,
      reason: "Session does not have an isolated git worktree to clean up.",
    };
  }

  // Ensure we only ever delete inside the managed coding-worktrees directory when dataDir is given
  const resolvedWorktree = safeRealpath(opts.worktreePath);
  if (opts.dataDir) {
    const managedRoot = safeRealpath(
      join(resolve(opts.dataDir), "coding-worktrees"),
    );
    if (!isSameOrInsideCrossPlatform(managedRoot, resolvedWorktree)) {
      throw new CodingSessionError(
        "worktree_error",
        `Refusing to delete worktree outside managed coding-worktrees directory: ${resolvedWorktree}`,
      );
    }
  }

  const safety = await checkWorktreeSafety({
    repoRoot: opts.repoRoot,
    worktreePath: resolvedWorktree,
    branchName: opts.branchName,
    baseCommit: opts.baseCommit,
  });

  if (!safety.exists) {
    await runGit(["-C", opts.repoRoot, "worktree", "prune"]);
    return {
      codingSessionId: opts.codingSessionId,
      cleaned: true,
      blocked: false,
      worktreePath: null,
      branchName: opts.branchName,
      branchDeleted: false,
      uncommittedCount: 0,
      unmergedCommitCount: 0,
      reason: "Worktree directory was already removed; pruned stale git worktree metadata.",
    };
  }

  if (!safety.safeToRemove && !opts.force) {
    return {
      codingSessionId: opts.codingSessionId,
      cleaned: false,
      blocked: true,
      worktreePath: resolvedWorktree,
      branchName: opts.branchName,
      branchDeleted: false,
      uncommittedCount: safety.uncommittedCount,
      unmergedCommitCount: safety.unmergedCommitCount,
      reason: `Refused to remove worktree: ${safety.reasons.join(" ")}`,
      hint: "Commit/merge or inspect your changes first, or retry cleanup with force: true to discard them permanently.",
    };
  }

  const removeArgs = [
    "-C",
    opts.repoRoot,
    "worktree",
    "remove",
    ...(opts.force ? ["--force"] : []),
    resolvedWorktree,
  ];
  const removeRes = await runGit(removeArgs);
  if (!removeRes.ok) {
    throw new CodingSessionError(
      "worktree_error",
      `Failed to remove git worktree "${resolvedWorktree}": ${removeRes.stderr.trim() || removeRes.stdout.trim()}`,
    );
  }
  await runGit(["-C", opts.repoRoot, "worktree", "prune"]);

  let branchDeleted = false;
  if (opts.deleteBranch && opts.branchName) {
    const delRes = await runGit([
      "-C",
      opts.repoRoot,
      "branch",
      opts.force ? "-D" : "-d",
      opts.branchName,
    ]);
    branchDeleted = delRes.ok;
  }

  return {
    codingSessionId: opts.codingSessionId,
    cleaned: true,
    blocked: false,
    worktreePath: null,
    branchName: opts.branchName,
    branchDeleted,
    uncommittedCount: safety.uncommittedCount,
    unmergedCommitCount: safety.unmergedCommitCount,
    reason: opts.force
      ? "Worktree forcefully removed."
      : "Clean worktree removed safely.",
  };
}
