import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createLibrary,
  createParser,
  createStreamingParser,
  defineComponent,
} from "@openuidev/lang-core";
import { CanvasSchema } from "../src/openui/spec.ts";
import {
  CODING_OPENUI_COMPONENT_NAMES,
  CODING_OPENUI_COMPONENT_SPECS,
  CODING_OPENUI_PROMPT_SPEC,
  CodeDiffFileSchema,
  CodeDiffViewerSchema,
  CodingQuickActionSchema,
  CodingSessionCardSchema,
  DEFAULT_DIFF_MAX_LINES,
  TestRunItemSchema,
  TestRunSummarySchema,
  buildCodingSessionFollowupPayload,
  buildCodingSessionSendEndpoint,
  computeDiffCollapse,
  formatShortCodingSessionId,
  normalizeCodeDiffViewerProps,
  normalizeCodingSessionCardProps,
  normalizeTestRunSummaryProps,
  parseUnifiedDiff,
  sanitizeCodingPathsForShare,
} from "../src/openui/components/codingSessionHelpers.ts";

test("parseUnifiedDiff: parses multi-hunk git diff with accurate line numbers, classification, and stats", () => {
  const sampleDiff = [
    "diff --git a/src/math.ts b/src/math.ts",
    "index 1111111..2222222 100644",
    "--- a/src/math.ts",
    "+++ b/src/math.ts",
    "@@ -10,4 +10,5 @@ export function sum(a: number, b: number) {",
    " export function sum(a: number, b: number) {",
    "-  return a + b;",
    "+  const total = a + b;",
    "+  return Number.isFinite(total) ? total : 0;",
    " }",
    "@@ -30,2 +31,2 @@ export function double(x: number) {",
    "-  return x + x;",
    "+  return x * 2;",
    "\\ No newline at end of file",
  ].join("\n");

  const parsed = parseUnifiedDiff(sampleDiff);
  assert.equal(parsed.hasHunks, true);
  assert.equal(parsed.hunks.length, 2);
  assert.equal(parsed.additions, 3);
  assert.equal(parsed.deletions, 2);
  assert.equal(parsed.metaLines.length, 4);

  const firstHunk = parsed.hunks[0];
  assert.equal(firstHunk.oldStart, 10);
  assert.equal(firstHunk.oldCount, 4);
  assert.equal(firstHunk.newStart, 10);
  assert.equal(firstHunk.newCount, 5);
  assert.equal(firstHunk.sectionHeading, "export function sum(a: number, b: number) {");

  // Verify line kinds and line numbers inside first hunk
  assert.equal(firstHunk.lines[0].kind, "hunk");
  assert.deepEqual(
    {
      kind: firstHunk.lines[1].kind,
      old: firstHunk.lines[1].oldLineNumber,
      new: firstHunk.lines[1].newLineNumber,
      content: firstHunk.lines[1].content,
    },
    {
      kind: "context",
      old: 10,
      new: 10,
      content: "export function sum(a: number, b: number) {",
    },
  );
  assert.deepEqual(
    {
      kind: firstHunk.lines[2].kind,
      old: firstHunk.lines[2].oldLineNumber,
      new: firstHunk.lines[2].newLineNumber,
    },
    { kind: "del", old: 11, new: undefined },
  );
  assert.deepEqual(
    {
      kind: firstHunk.lines[3].kind,
      old: firstHunk.lines[3].oldLineNumber,
      new: firstHunk.lines[3].newLineNumber,
    },
    { kind: "add", old: undefined, new: 11 },
  );
  assert.deepEqual(
    {
      kind: firstHunk.lines[4].kind,
      old: firstHunk.lines[4].oldLineNumber,
      new: firstHunk.lines[4].newLineNumber,
    },
    { kind: "add", old: undefined, new: 12 },
  );
  assert.deepEqual(
    {
      kind: firstHunk.lines[5].kind,
      old: firstHunk.lines[5].oldLineNumber,
      new: firstHunk.lines[5].newLineNumber,
    },
    { kind: "context", old: 12, new: 13 },
  );

  // Verify `\ No newline at end of file` is classified as meta (not del)
  const lastLine = parsed.lines[parsed.lines.length - 1];
  assert.equal(lastLine.kind, "meta");
  assert.equal(lastLine.raw, "\\ No newline at end of file");
});

test("parseUnifiedDiff: tolerates headerless LLM diffs and empty/null inputs without throwing", () => {
  const headerless = [
    "--- a/foo.ts",
    "+++ b/foo.ts",
    " const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
  ].join("\n");

  const parsed = parseUnifiedDiff(headerless);
  assert.equal(parsed.hasHunks, false);
  assert.equal(parsed.additions, 1);
  assert.equal(parsed.deletions, 1);
  assert.equal(parsed.lines.length, 3);
  assert.deepEqual(
    parsed.lines.map((l) => l.kind),
    ["context", "del", "add"],
  );

  const empty = parseUnifiedDiff("");
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.additions, 0);
  assert.equal(empty.deletions, 0);

  const nullish = parseUnifiedDiff(null);
  assert.equal(nullish.lines.length, 0);
});

test("computeDiffCollapse: folds long diffs gracefully and expands cleanly on demand", () => {
  const makeLines = (count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      kind: "add" as const,
      raw: `+line ${idx + 1}`,
      content: `line ${idx + 1}`,
      newLineNumber: idx + 1,
    }));

  // Short diff within default threshold does not collapse
  const short = computeDiffCollapse(makeLines(12));
  assert.equal(short.needsCollapse, false);
  assert.equal(short.isCollapsed, false);
  assert.equal(short.visibleLines.length, 12);
  assert.equal(short.hiddenCount, 0);

  // Long diff above default threshold collapses to DEFAULT_DIFF_MAX_LINES
  const longLines = makeLines(DEFAULT_DIFF_MAX_LINES + 25);
  const folded = computeDiffCollapse(longLines);
  assert.equal(folded.needsCollapse, true);
  assert.equal(folded.isCollapsed, true);
  assert.equal(folded.visibleLines.length, DEFAULT_DIFF_MAX_LINES);
  assert.equal(folded.hiddenCount, 25);
  assert.equal(folded.totalLines, DEFAULT_DIFF_MAX_LINES + 25);

  // Expanding reveals all lines
  const expanded = computeDiffCollapse(longLines, { expanded: true });
  assert.equal(expanded.needsCollapse, true);
  assert.equal(expanded.isCollapsed, false);
  assert.equal(expanded.visibleLines.length, DEFAULT_DIFF_MAX_LINES + 25);
  assert.equal(expanded.hiddenCount, 0);

  // Custom maxLines and previewLines
  const custom = computeDiffCollapse(makeLines(50), {
    maxLines: 30,
    previewLines: 15,
  });
  assert.equal(custom.isCollapsed, true);
  assert.equal(custom.visibleLines.length, 15);
  assert.equal(custom.hiddenCount, 35);
});

test("Zod schemas and normalizers: tolerate missing defaults, empty arrays, malformed fields, and OpenUI element nodes", () => {
  // 1. Direct Zod safeParse tolerance on empty and malformed inputs
  assert.equal(CodingSessionCardSchema.safeParse({}).success, true);
  assert.equal(
    CodingSessionCardSchema.safeParse({
      codingSessionId: 12345,
      title: null,
      status: 99,
      quickActions: "not-an-array",
      worktree: { bad: true },
    }).success,
    true,
  );
  assert.equal(CodingQuickActionSchema.safeParse({}).success, true);
  assert.equal(CodeDiffViewerSchema.safeParse({}).success, true);
  assert.equal(
    CodeDiffViewerSchema.safeParse({ files: null, totalAdditions: "bad" }).success,
    true,
  );
  assert.equal(CodeDiffFileSchema.safeParse({}).success, true);
  assert.equal(TestRunSummarySchema.safeParse({}).success, true);
  assert.equal(
    TestRunSummarySchema.safeParse({ runs: "bad", title: 99 }).success,
    true,
  );
  assert.equal(TestRunItemSchema.safeParse({}).success, true);

  // 2. Normalizers never throw on null/undefined/empty
  const emptyCard = normalizeCodingSessionCardProps(null);
  assert.equal(emptyCard.codingSessionId, "");
  assert.equal(emptyCard.status, "running");
  assert.deepEqual(emptyCard.quickActions, []);

  const emptyDiff = normalizeCodeDiffViewerProps(undefined);
  assert.equal(emptyDiff.totalFiles, 0);
  assert.equal(emptyDiff.totalAdditions, 0);
  assert.equal(emptyDiff.totalDeletions, 0);

  const emptyTests = normalizeTestRunSummaryProps({});
  assert.equal(emptyTests.totalRuns, 0);
  assert.equal(emptyTests.allPassed, false);

  // 3. Rich normalization including OpenUI element wrapping, status aliases, and short IDs
  const card = normalizeCodingSessionCardProps({
    codingSessionId: "cs_9f4b2a1e7c0d8811",
    title: "Fix diff parser edge case",
    agent: "Codex",
    model: "gpt-5.3-codex",
    repo: "unapp",
    branch: "feat/dev-canvas-blocks",
    worktree: true,
    status: "needs_approval",
    turn: 2,
    summary: "Added collapsible diff review and unit tests.",
    pendingApprovalAction: "git push origin feat/dev-canvas-blocks",
    quickActions: [
      {
        type: "element",
        props: {
          label: "Run tests",
          instruction: "Run npm test",
          actionKind: "test",
        },
      },
      "Review edge cases",
    ],
  });
  assert.equal(card.shortSessionId, "cs_9f4b2a1e");
  assert.equal(card.agentTone, "codex");
  assert.equal(card.isWorktree, true);
  assert.equal(card.worktreeLabel, "git-worktree");
  assert.equal(card.status, "waiting_approval");
  assert.equal(card.turnLabel, "Turn 2");
  assert.equal(card.quickActions.length, 2);
  assert.equal(card.quickActions[0].instruction, "Run npm test");
  assert.equal(card.quickActions[1].label, "Review edge cases");

  assert.equal(
    formatShortCodingSessionId("550e8400-e29b-41d4-a716-446655440000"),
    "550e8400",
  );

  // 4. CodeDiffViewer derives additions/deletions from diff when omitted
  const diffViewer = normalizeCodeDiffViewerProps({
    files: [
      {
        type: "element",
        props: {
          path: "src/openui/components/CodingSessionBlocks.tsx",
          status: "added",
          diff: "@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;",
        },
      },
      {
        path: "src/legacy.ts",
        status: "D",
        deletions: 10,
      },
    ],
  });
  assert.equal(diffViewer.totalFiles, 2);
  assert.equal(diffViewer.files[0].status, "A");
  assert.equal(diffViewer.files[0].additions, 2);
  assert.equal(diffViewer.files[1].status, "D");
  assert.equal(diffViewer.totalAdditions, 2);
  assert.equal(diffViewer.totalDeletions, 10);

  // 5. TestRunSummary compact allPassed vs failure summary
  const allPass = normalizeTestRunSummaryProps({
    runs: [
      {
        type: "element",
        props: {
          command: "npm run build",
          status: "passed",
          durationMs: 2450,
        },
      },
      {
        command: "npm test",
        status: "ok",
        passed: 42,
        total: 42,
        duration: "3.1s",
      },
    ],
  });
  assert.equal(allPass.allPassed, true);
  assert.equal(allPass.passedRuns, 2);
  assert.equal(allPass.runs[0].duration, "2.5s");
  assert.equal(allPass.totalCasesPassed, 42);
  assert.equal(allPass.totalCases, 42);

  const withFailure = normalizeTestRunSummaryProps({
    runs: [
      { command: "tsc --noEmit", status: "passed" },
      {
        command: "node --test tests/coding-canvas-blocks.test.ts",
        status: "failed",
        passed: 5,
        total: 6,
        errorSummary: "AssertionError: expected true to equal false",
      },
    ],
  });
  assert.equal(withFailure.allPassed, false);
  assert.equal(withFailure.failedRuns, 1);
  assert.equal(
    withFailure.runs[1].errorSummary,
    "AssertionError: expected true to equal false",
  );
});

test("OpenUI Lang parser compatibility: parses complete and partial CodingSessionCard, CodeDiffViewer, and TestRunSummary programs", () => {
  const noop = () => null;
  const testLib = createLibrary({
    id: "coding-blocks-test",
    root: "Canvas",
    components: [
      defineComponent({
        name: "Canvas",
        props: CanvasSchema,
        description: "Canvas root",
        component: noop,
      }),
      ...CODING_OPENUI_COMPONENT_SPECS.map((spec) =>
        defineComponent({
          name: spec.name,
          props: spec.props,
          description: spec.description,
          component: noop,
        }),
      ),
    ],
  });

  const jsonSchema = testLib.toJSONSchema();
  for (const name of CODING_OPENUI_COMPONENT_NAMES) {
    assert.ok(jsonSchema.$defs?.[name], `Missing JSON schema definition for ${name}`);
  }

  const program = [
    'root = Canvas("Coding Review", [session, diff, tests], "Track B verification", "clean-teal")',
    'session = CodingSessionCard("cs_abc12345", "Implement coding blocks", "Codex", "gpt-5.3-codex", "unapp", "dev-canvas-blocks", true, "completed", 2, "Implemented 3 OpenUI coding blocks.", [CodingQuickAction("Run tests", "Run npm test", "test", false)])',
    'diff = CodeDiffViewer([CodeDiffFile("src/openui/components/CodingSessionBlocks.tsx", "A", 120, 0, "@@ -0,0 +1,2 @@\\n+export const ok = true;\\n+export const v = 1;")], "Changed Files")',
    'tests = TestRunSummary([TestRunItem("npm run build", "passed", 1, 1, 0, "2.7s"), TestRunItem("npm test", "passed", 48, 48, 0, "4.2s")], "Verification")',
  ].join("\n");

  const parser = createParser(jsonSchema, "root");
  const parsed = parser.parse(program);
  const fatalErrors = parsed.meta.errors.filter((e) => e.severity !== "warning");
  assert.equal(fatalErrors.length, 0);
  assert.equal(parsed.root?.typeName, "Canvas");

  // Streaming parser with omitted optional arguments must also resolve cleanly without errors
  const sparseProgram = [
    'root = Canvas("Sparse", [s, d, t])',
    "s = CodingSessionCard()",
    "d = CodeDiffViewer()",
    "t = TestRunSummary()",
  ].join("\n");
  const streamParser = createStreamingParser(jsonSchema, "root");
  const sparseRes = streamParser.push(sparseProgram, true);
  assert.equal(
    sparseRes.meta.errors.filter((e) => e.severity !== "warning").length,
    0,
  );
  assert.equal(sparseRes.root?.typeName, "Canvas");
});

test("buildCodingSessionFollowupPayload: assembles same-session endpoint, prompt, and structured context", () => {
  const payload = buildCodingSessionFollowupPayload({
    codingSessionId: "cs_dev/42",
    instruction: "Run unit tests and check edge cases",
    presetKind: "test",
    repo: "unapp",
    branch: "dev-canvas-blocks",
    agent: "Claude Code",
    model: "claude-sonnet-4",
    requiresApproval: false,
  });

  assert.equal(payload.kind, "coding_session_followup");
  assert.equal(payload.codingSessionId, "cs_dev/42");
  assert.equal(payload.endpoint, "/api/coding-sessions/cs_dev%2F42/send");
  assert.ok(payload.prompt.includes("codingSessionId=cs_dev/42"));
  assert.ok(payload.prompt.includes("repo=unapp"));
  assert.ok(payload.prompt.includes("branch=dev-canvas-blocks"));
  assert.ok(payload.prompt.endsWith("Run unit tests and check edge cases"));
  assert.equal(payload.context.targetEndpoint, "/api/coding-sessions/cs_dev%2F42/send");
  assert.equal(payload.context.presetKind, "test");
  assert.equal(payload.context.agent, "Claude Code");

  assert.equal(buildCodingSessionSendEndpoint("   "), "");
});

test("sanitizeCodingPathsForShare: redacts macOS, Linux, Windows, WSL, and file:// personal paths while preserving URLs", () => {
  // macOS & private macOS paths
  assert.equal(
    sanitizeCodingPathsForShare("Error at /Users/lihuan/orca/workspaces/unapp/src/App.tsx:42:10"),
    "Error at ~/orca/workspaces/unapp/src/App.tsx:42:10",
  );
  assert.equal(
    sanitizeCodingPathsForShare("Home: /Users/alice and /private/Users/bob/project/a.ts"),
    "Home: ~ and ~/project/a.ts",
  );

  // Linux home path
  assert.equal(
    sanitizeCodingPathsForShare("Built in /home/devuser/code/unapp/dist/index.js"),
    "Built in ~/code/unapp/dist/index.js",
  );

  // Windows backslash and forward-slash paths
  assert.equal(
    sanitizeCodingPathsForShare("Stack: C:\\Users\\Alice\\Projects\\unapp\\src\\main.tsx:18"),
    "Stack: ~/Projects/unapp/src/main.tsx:18",
  );
  assert.equal(
    sanitizeCodingPathsForShare("Path: D:/Users/Bob/repo/file.ts and C:\\Users\\Bob"),
    "Path: ~/repo/file.ts and ~",
  );

  // file:// URI and WSL path
  assert.equal(
    sanitizeCodingPathsForShare("Open file:///Users/alice/dev/app.ts and file:///C:/Users/Alice/dev/app.ts"),
    "Open ~/dev/app.ts and ~/dev/app.ts",
  );
  assert.equal(
    sanitizeCodingPathsForShare("WSL: /mnt/c/Users/Alice/unapp/README.md"),
    "WSL: ~/unapp/README.md",
  );

  // Optional repoRoot collapses to clean project-relative path
  assert.equal(
    sanitizeCodingPathsForShare(
      "Modified /Users/lihuan/orca/workspaces/unapp/dev-canvas-blocks/src/openui/components/CodingSessionBlocks.tsx",
      { repoRoot: "/Users/lihuan/orca/workspaces/unapp/dev-canvas-blocks" },
    ),
    "Modified src/openui/components/CodingSessionBlocks.tsx",
  );
  assert.equal(
    sanitizeCodingPathsForShare(
      "Modified C:\\Users\\Alice\\work\\unapp\\src\\index.ts",
      { repoRoot: "C:\\Users\\Alice\\work\\unapp" },
    ),
    "Modified src/index.ts",
  );

  // Public URLs and relative paths stay untouched
  const safeText =
    "See https://github.com/Users/alice/repo and relative src/openui/library.tsx";
  assert.equal(sanitizeCodingPathsForShare(safeText), safeText);
});

test("Zero main-bundle bloat & module exports contract", () => {
  // Prompt spec covers all 3 blocks + safety rule
  assert.match(CODING_OPENUI_PROMPT_SPEC, /CodingSessionCard/);
  assert.match(CODING_OPENUI_PROMPT_SPEC, /CodeDiffViewer/);
  assert.match(CODING_OPENUI_PROMPT_SPEC, /TestRunSummary/);
  assert.match(CODING_OPENUI_PROMPT_SPEC, /git push/i);

  // Entrypoints must NEVER statically import CodingSessionBlocks or codingSessionHelpers
  for (const entry of ["src/App.tsx", "src/main.tsx"]) {
    const src = readFileSync(resolve(entry), "utf8");
    assert.ok(
      !src.includes("CodingSessionBlocks"),
      `${entry} must not import CodingSessionBlocks`,
    );
    assert.ok(
      !src.includes("codingSessionHelpers"),
      `${entry} must not import codingSessionHelpers`,
    );
  }

  // CodingSessionBlocks.tsx exports CODING_OPENUI_COMPONENTS and CODING_OPENUI_PROMPT_SPEC
  const blocksSrc = readFileSync(
    resolve("src/openui/components/CodingSessionBlocks.tsx"),
    "utf8",
  );
  assert.match(blocksSrc, /export const CODING_OPENUI_COMPONENTS\b/);
  assert.match(blocksSrc, /CODING_OPENUI_PROMPT_SPEC/);
  assert.match(blocksSrc, /import "\.\/codingSessionBlocks\.css";/);
});
