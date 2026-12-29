import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { isProbablyBinary, isBinaryExtension } from "../localFiles.ts";
import { isPathInsideCwd } from "./guards.ts";
import { inspectGitRepository, runGit } from "./worktreeManager.ts";
import {
  CodingSessionError,
  type CodingCommandResult,
  type CodingDiffSnapshot,
  type CodingFileChange,
  type CodingFileChangeStatus,
  type CodingTestSummary,
} from "./types.ts";

export const DEFAULT_MAX_DIFF_PREVIEW_CHARS = 12_000;
export const DEFAULT_MAX_FILE_DIFF_CHARS = 4_000;
const MAX_SYNTHETIC_UNTRACKED_BYTES = 128 * 1024;

function normalizeFileStatus(rawStatus: string): CodingFileChangeStatus {
  const code = rawStatus.trim().charAt(0).toUpperCase();
  if (code === "A" || code === "C") return "A";
  if (code === "D") return "D";
  if (code === "R") return "R";
  return "M";
}

function countLinesAndSynthesizeDiff(
  cwd: string,
  relPath: string,
): { additions: number; binary: boolean; unifiedDiff: string } {
  const fullPath = join(cwd, relPath);
  if (!existsSync(fullPath)) {
    return { additions: 0, binary: false, unifiedDiff: "" };
  }
  const st = statSync(fullPath);
  if (!st.isFile()) {
    return { additions: 0, binary: false, unifiedDiff: "" };
  }
  if (isBinaryExtension(fullPath) || st.size > MAX_SYNTHETIC_UNTRACKED_BYTES) {
    return {
      additions: 0,
      binary: isBinaryExtension(fullPath),
      unifiedDiff: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary or oversized file (${st.size} bytes)\n`,
    };
  }
  const buf = readFileSync(fullPath);
  if (isProbablyBinary(buf)) {
    return {
      additions: 0,
      binary: true,
      unifiedDiff: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary file\n`,
    };
  }
  const text = buf.toString("utf8");
  if (!text) {
    return {
      additions: 0,
      binary: false,
      unifiedDiff: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n`,
    };
  }
  const endsWithNewline = text.endsWith("\n");
  const rawLines = text.split("\n");
  const lines = endsWithNewline ? rawLines.slice(0, -1) : rawLines;
  const body = lines.map((l) => `+${l}`).join("\n");
  const unifiedDiff = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body,
    endsWithNewline ? "" : "\\ No newline at end of file",
  ]
    .filter((l, idx, arr) => idx < arr.length - 1 || l !== "")
    .join("\n") + "\n";

  return { additions: lines.length, binary: false, unifiedDiff };
}

async function resolveDiffBaseline(
  cwd: string,
  baseCommit?: string | null,
): Promise<string | null> {
  if (baseCommit?.trim()) {
    const verifyBase = await runGit([
      "-C",
      cwd,
      "cat-file",
      "-e",
      `${baseCommit.trim()}^{commit}`,
    ]);
    if (verifyBase.ok) return baseCommit.trim();
  }
  const verifyHead = await runGit(["-C", cwd, "rev-parse", "--verify", "HEAD"]);
  if (verifyHead.ok && verifyHead.stdout.trim()) {
    return "HEAD";
  }
  return null;
}

function parseNameStatusOutput(
  stdout: string,
): Map<string, { status: CodingFileChangeStatus; previousPath?: string }> {
  const map = new Map<
    string,
    { status: CodingFileChangeStatus; previousPath?: string }
  >();
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const parts = line.split("\t");
    const statusRaw = parts[0] ?? "M";
    const status = normalizeFileStatus(statusRaw);
    if (status === "R" && parts.length >= 3) {
      map.set(parts[2], { status: "R", previousPath: parts[1] });
    } else if (parts.length >= 2) {
      map.set(parts[1], { status });
    }
  }
  return map;
}

function parseNumstatOutput(
  stdout: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<
    string,
    { additions: number; deletions: number; binary: boolean }
  >();
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addRaw = parts[0];
    const delRaw = parts[1];
    // For renames, numstat may output `old => new` or two path columns with -z; handle standard path
    const rawPath = parts.length >= 4 ? parts[3] : parts[2];
    const normalizedPath = rawPath.includes(" => ")
      ? rawPath
          .replace(/\{[^{}]*=>\s*([^{}]*)\}/g, "$1")
          .replace(/^.*=>\s*/, "")
      : rawPath;
    const binary = addRaw === "-" || delRaw === "-";
    map.set(normalizedPath, {
      additions: binary ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(delRaw, 10) || 0,
      binary,
    });
  }
  return map;
}

export async function extractDiffSnapshot(
  cwd: string,
  opts: {
    baseCommit?: string | null;
    maxDiffChars?: number;
    maxFileDiffChars?: number;
  } = {},
): Promise<CodingDiffSnapshot> {
  const maxDiffChars = Math.max(
    500,
    opts.maxDiffChars ?? DEFAULT_MAX_DIFF_PREVIEW_CHARS,
  );
  const maxFileDiffChars = Math.max(
    300,
    opts.maxFileDiffChars ?? DEFAULT_MAX_FILE_DIFF_CHARS,
  );

  const gitInfo = await inspectGitRepository(cwd);
  if (!gitInfo.isGitRepo) {
    return {
      isGitRepo: false,
      headCommit: null,
      branchName: null,
      filesChanged: [],
      diffStat: "",
      diffPreview: "",
      diffTruncated: false,
      totalAdditions: 0,
      totalDeletions: 0,
      hasUncommittedChanges: false,
    };
  }

  const baseline = await resolveDiffBaseline(cwd, opts.baseCommit);
  const statusRes = await runGit(["-C", cwd, "status", "--porcelain"]);
  const hasUncommittedChanges = Boolean(
    statusRes.ok && statusRes.stdout.trim().length > 0,
  );

  const diffBaseArgs = baseline ? [baseline] : ["--cached"];

  const [nameStatusRes, numstatRes, statRes, untrackedRes] = await Promise.all([
    runGit(["-C", cwd, "diff", "--name-status", "-M", ...diffBaseArgs]),
    runGit(["-C", cwd, "diff", "--numstat", "-M", ...diffBaseArgs]),
    runGit(["-C", cwd, "diff", "--stat", "--no-color", "-M", ...diffBaseArgs]),
    runGit(["-C", cwd, "ls-files", "--others", "--exclude-standard"]),
  ]);

  const statusMap = parseNameStatusOutput(
    nameStatusRes.ok ? nameStatusRes.stdout : "",
  );
  const numstatMap = parseNumstatOutput(numstatRes.ok ? numstatRes.stdout : "");

  const filesChanged: CodingFileChange[] = [];
  const seenPaths = new Set<string>();

  for (const [filePath, info] of statusMap.entries()) {
    seenPaths.add(filePath);
    const stats = numstatMap.get(filePath);
    filesChanged.push({
      path: filePath,
      ...(info.previousPath ? { previousPath: info.previousPath } : {}),
      status: info.status,
      additions: stats?.additions ?? 0,
      deletions: stats?.deletions ?? 0,
      ...(stats?.binary ? { binary: true } : {}),
    });
  }

  const untrackedDiffs = new Map<string, string>();
  const untrackedLines = untrackedRes.ok
    ? untrackedRes.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  for (const relPath of untrackedLines) {
    if (seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);
    const synth = countLinesAndSynthesizeDiff(cwd, relPath);
    untrackedDiffs.set(relPath, synth.unifiedDiff);
    filesChanged.push({
      path: relPath,
      status: "A",
      additions: synth.additions,
      deletions: 0,
      ...(synth.binary ? { binary: true } : {}),
    });
  }

  filesChanged.sort((a, b) => a.path.localeCompare(b.path));

  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const f of filesChanged) {
    totalAdditions += f.additions;
    totalDeletions += f.deletions;
  }

  // Compose diffStat including untracked files
  const statLines: string[] = [];
  if (statRes.ok && statRes.stdout.trim()) {
    statLines.push(statRes.stdout.trim());
  }
  const untrackedStatEntries = untrackedLines.filter((p) =>
    untrackedDiffs.has(p),
  );
  if (untrackedStatEntries.length > 0) {
    for (const p of untrackedStatEntries) {
      const f = filesChanged.find((x) => x.path === p);
      statLines.push(` ${p} (untracked) | ${f?.additions ?? 0} +`);
    }
  }
  if (statLines.length === 0 && filesChanged.length > 0) {
    statLines.push(
      `${filesChanged.length} file(s) changed, ${totalAdditions} insertions(+), ${totalDeletions} deletions(-)`,
    );
  }
  const diffStat = statLines.join("\n").trim();

  // Build bounded unified diff preview per file with clear truncation markers
  const previewChunks: string[] = [];
  let previewLen = 0;
  let diffTruncated = false;
  let omittedFiles = 0;

  for (let i = 0; i < filesChanged.length; i += 1) {
    const file = filesChanged[i];
    if (previewLen >= maxDiffChars) {
      diffTruncated = true;
      omittedFiles = filesChanged.length - i;
      break;
    }

    let fileDiff = untrackedDiffs.get(file.path);
    if (fileDiff === undefined) {
      const singleRes = await runGit([
        "-C",
        cwd,
        "diff",
        "--no-color",
        "-M",
        ...diffBaseArgs,
        "--",
        ...(file.previousPath ? [file.previousPath, file.path] : [file.path]),
      ]);
      fileDiff = singleRes.ok ? singleRes.stdout : "";
    }
    if (!fileDiff) continue;

    if (fileDiff.length > maxFileDiffChars) {
      const omittedChars = fileDiff.length - maxFileDiffChars;
      fileDiff =
        fileDiff.slice(0, maxFileDiffChars) +
        `\n... [truncated ${omittedChars} chars in ${file.path}; use coding_session_inspect(filePath="${file.path}") for full diff]\n`;
      diffTruncated = true;
    }

    const remaining = maxDiffChars - previewLen;
    if (fileDiff.length > remaining) {
      const sliceLen = Math.max(0, remaining);
      if (sliceLen > 120) {
        previewChunks.push(
          fileDiff.slice(0, sliceLen) +
            `\n... [truncated in ${file.path}; call coding_session_inspect(filePath="${file.path}") for full diff]\n`,
        );
      }
      diffTruncated = true;
      omittedFiles = filesChanged.length - i - (sliceLen > 120 ? 1 : 0);
      previewLen = maxDiffChars;
      break;
    }

    previewChunks.push(fileDiff);
    previewLen += fileDiff.length;
  }

  if (omittedFiles > 0) {
    previewChunks.push(
      `... [diffPreview truncated: ${omittedFiles} additional file(s) omitted; call coding_session_inspect with filePath to inspect]`,
    );
  }

  return {
    isGitRepo: true,
    headCommit: gitInfo.headCommit,
    branchName: gitInfo.branchName,
    filesChanged,
    diffStat,
    diffPreview: previewChunks.join("").trimEnd(),
    diffTruncated,
    totalAdditions,
    totalDeletions,
    hasUncommittedChanges,
  };
}

export async function extractSingleFileDiff(
  cwd: string,
  filePath: string,
  opts: { baseCommit?: string | null; maxChars?: number } = {},
): Promise<{ path: string; diff: string; truncated: boolean }> {
  const cleaned = filePath.trim().replace(/\\/g, "/");
  if (!cleaned || isAbsolute(cleaned) || cleaned.split("/").includes("..")) {
    throw new CodingSessionError(
      "invalid_input",
      `Invalid relative filePath for diff inspection: "${filePath}"`,
    );
  }
  const check = isPathInsideCwd(cwd, cleaned);
  if (!check.inside) {
    throw new CodingSessionError(
      "unauthorized_path",
      `Blocked: filePath "${filePath}" escapes session cwd.`,
    );
  }

  const maxChars = Math.max(1000, opts.maxChars ?? 64_000);
  const baseline = await resolveDiffBaseline(cwd, opts.baseCommit);
  const diffBaseArgs = baseline ? [baseline] : ["--cached"];

  const res = await runGit([
    "-C",
    cwd,
    "diff",
    "--no-color",
    "-M",
    ...diffBaseArgs,
    "--",
    cleaned,
  ]);
  let diff = res.ok ? res.stdout : "";

  if (!diff.trim()) {
    // Check if untracked file
    const untracked = await runGit([
      "-C",
      cwd,
      "ls-files",
      "--others",
      "--exclude-standard",
      "--",
      cleaned,
    ]);
    if (untracked.ok && untracked.stdout.trim()) {
      diff = countLinesAndSynthesizeDiff(cwd, cleaned).unifiedDiff;
    } else if (existsSync(resolve(cwd, cleaned)) && !baseline) {
      diff = countLinesAndSynthesizeDiff(cwd, cleaned).unifiedDiff;
    }
  }

  let truncated = false;
  if (diff.length > maxChars) {
    diff =
      diff.slice(0, maxChars) +
      `\n... [file diff truncated at ${maxChars} chars]`;
    truncated = true;
  }

  return { path: cleaned, diff: diff.trimEnd(), truncated };
}

/**
 * Extracts aggregate test pass/fail/skip counts from command execution records
 * when the backend runner didn't populate a structured `testSummary`.
 */
export function deriveTestSummaryFromCommands(
  commandsRun: readonly CodingCommandResult[],
): CodingTestSummary | undefined {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let matchedAny = false;
  const rawParts: string[] = [];

  for (const cmd of commandsRun) {
    if (
      typeof cmd.passed === "number" ||
      typeof cmd.failed === "number" ||
      typeof cmd.skipped === "number"
    ) {
      passed += Math.max(0, cmd.passed ?? 0);
      failed += Math.max(0, cmd.failed ?? 0);
      skipped += Math.max(0, cmd.skipped ?? 0);
      matchedAny = true;
      continue;
    }

    const combined = `${cmd.stdoutSummary ?? ""}\n${cmd.stderrSummary ?? ""}`;
    if (!combined.trim()) continue;

    // node --test TAP summary: `# pass 12` / `# fail 0` / `# skipped 1`
    const tapPass = combined.match(/^#?\s*pass\s+(\d+)/im);
    const tapFail = combined.match(/^#?\s*fail\s+(\d+)/im);
    const tapSkip = combined.match(/^#?\s*skipped\s+(\d+)/im);
    if (tapPass || tapFail) {
      passed += Number.parseInt(tapPass?.[1] ?? "0", 10);
      failed += Number.parseInt(tapFail?.[1] ?? "0", 10);
      skipped += Number.parseInt(tapSkip?.[1] ?? "0", 10);
      matchedAny = true;
      rawParts.push(cmd.command);
      continue;
    }

    // pytest / jest / vitest / cargo test patterns
    const pMatch = combined.match(/(\d+)\s+passed\b/i);
    const fMatch = combined.match(/(\d+)\s+failed\b/i);
    const sMatch = combined.match(/(\d+)\s+(?:skipped|ignored)\b/i);
    if (pMatch || fMatch) {
      passed += Number.parseInt(pMatch?.[1] ?? "0", 10);
      failed += Number.parseInt(fMatch?.[1] ?? "0", 10);
      skipped += Number.parseInt(sMatch?.[1] ?? "0", 10);
      matchedAny = true;
      rawParts.push(cmd.command);
    }
  }

  if (!matchedAny) return undefined;
  return {
    passed,
    failed,
    skipped,
    total: passed + failed + skipped,
    ...(rawParts.length > 0 ? { rawSummary: rawParts.join("; ") } : {}),
  };
}
