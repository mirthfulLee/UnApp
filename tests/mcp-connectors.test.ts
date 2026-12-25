import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  LocalFilesError,
  listFiles,
  readExcerpt,
  resolveWorkspaceRoot,
  searchText,
  workspaceSummary,
} from "../bridge/localFiles.ts";
import { listIssues, listPrs, searchRepos } from "../bridge/githubMcp.ts";
import { compileArchetype, makeArchetypeSelection } from "../src/ui/archetypes.ts";
import { compile, install, type Mini } from "../src/studio.ts";
import { blankWorkspace, uid } from "../src/model.ts";
import {
  hydrateMiniMcpDataset,
  readMiniBinding,
  revokeCapabilityInWorkspace,
} from "../src/data/store.ts";
import { dataChannel, type CapabilityRevokedEvent } from "../src/data/channel.ts";
import {
  mapGitHubIssuesToInboxRows,
  mapGitHubPrsToBoardRows,
  mapLocalFilesToInboxRows,
} from "../src/connectors.ts";

test("local-files connector: whitelist read, traversal, absolute path, symlink escape, sensitive files, binary & size guards", async (t) => {
  const outer = mkdtempSync(join(tmpdir(), "unapp-lf-outer-"));
  const root = join(outer, "workspace");
  const secretOutside = join(outer, "outside-secret.txt");
  const outsideDir = join(outer, "outside-dir");
  mkdirSync(join(root, "notes"), { recursive: true });
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(secretOutside, "TOP_SECRET_OUTSIDE_DATA=1\n");
  writeFileSync(join(outsideDir, "leak.txt"), "ESCAPED_DIR_SECRET\n");
  writeFileSync(join(root, "README.md"), "# Allowed Root\nLine two has searchable token ALPHA_OK.\nLine three.\n");
  writeFileSync(join(root, "notes", "plan.md"), "Milestone W6 notes\nSafe content ALPHA_OK.\n");
  writeFileSync(join(root, ".env"), "SECRET_KEY=should-never-be-read\n");
  writeFileSync(join(root, ".env.local"), "API_KEY=hidden\n");
  writeFileSync(join(root, "private.key"), "-----BEGIN PRIVATE KEY-----\n");
  writeFileSync(join(root, "cert.pem"), "-----BEGIN CERTIFICATE-----\n");
  writeFileSync(join(root, "id_rsa"), "SSH_PRIVATE_KEY\n");
  writeFileSync(join(root, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
  writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  writeFileSync(join(root, "binary.dat"), Buffer.from([0x41, 0x42, 0x00, 0x43, 0x44]));
  writeFileSync(join(root, "huge.txt"), "A".repeat(300 * 1024));

  // Symlink escapes and symlink-to-sensitive inside root
  symlinkSync(secretOutside, join(root, "escape-file.txt"));
  symlinkSync(outsideDir, join(root, "escape-dir"));
  symlinkSync(join(root, ".env"), join(root, "alias-env.txt"));
  // Valid in-root symlink to safe file should work cleanly
  symlinkSync(join(root, "notes", "plan.md"), join(root, "safe-link.md"));

  t.after(() => {
    rmSync(outer, { recursive: true, force: true });
  });

  // 1. Direct unit checks on localFiles.ts
  const ctx = resolveWorkspaceRoot(resolve("bridge/sample-workspace"), root);
  assert.equal(ctx.mode, "custom");

  const listed = listFiles(ctx, {});
  const names = listed.items.map((x) => x.name);
  assert.ok(names.includes("README.md"));
  assert.ok(names.includes("notes"));
  assert.ok(names.includes("safe-link.md"));
  // Sensitive files and escaped symlinks must never appear in listings
  for (const forbidden of [
    ".env",
    ".env.local",
    "private.key",
    "cert.pem",
    "id_rsa",
    ".git",
    "escape-file.txt",
    "escape-dir",
    "alias-env.txt",
  ]) {
    assert.ok(!names.includes(forbidden), `Listing leaked forbidden entry: ${forbidden}`);
  }

  const excerpt = readExcerpt(ctx, { path: "README.md", startLine: 1, maxLines: 2 });
  assert.equal(excerpt.startLine, 1);
  assert.equal(excerpt.endLine, 2);
  assert.equal(excerpt.totalLines, 4);
  assert.equal(excerpt.truncated, true);
  assert.match(excerpt.content, /ALPHA_OK/);

  const search = searchText(ctx, { query: "ALPHA_OK" });
  assert.ok(search.matches.some((m) => m.path === "README.md"));
  assert.ok(search.matches.some((m) => m.path === "notes/plan.md"));
  // Sensitive and escaped content must never match search
  assert.equal(searchText(ctx, { query: "should-never-be-read" }).matches.length, 0);
  assert.equal(searchText(ctx, { query: "TOP_SECRET_OUTSIDE_DATA" }).matches.length, 0);
  assert.equal(searchText(ctx, { query: "ESCAPED_DIR_SECRET" }).matches.length, 0);

  const summary = workspaceSummary(ctx);
  assert.ok(summary.totalFiles >= 2);
  assert.ok(summary.recentFiles.every((f) => !f.path.includes(".env") && !f.path.includes(".git")));

  // Traversal, absolute path, symlink escape, sensitive, binary, and huge file blocks
  const expectBlocked = (path: string, code: LocalFilesError["code"]) => {
    assert.throws(
      () => readExcerpt(ctx, { path }),
      (err: unknown) => err instanceof LocalFilesError && err.code === code,
      `Expected ${path} to fail with ${code}`,
    );
  };
  expectBlocked("../outside-secret.txt", "traversal");
  expectBlocked("notes/../../outside-secret.txt", "traversal");
  expectBlocked("/etc/passwd", "traversal");
  expectBlocked(secretOutside, "traversal");
  expectBlocked("escape-file.txt", "symlink_escape");
  expectBlocked("escape-dir/leak.txt", "symlink_escape");
  expectBlocked("alias-env.txt", "sensitive");
  expectBlocked(".env", "sensitive");
  expectBlocked(".env.local", "sensitive");
  expectBlocked("private.key", "sensitive");
  expectBlocked("cert.pem", "sensitive");
  expectBlocked("id_rsa", "sensitive");
  expectBlocked(".git/config", "sensitive");
  expectBlocked("logo.png", "binary");
  expectBlocked("binary.dat", "binary");
  expectBlocked("huge.txt", "too_large");

  // 2. End-to-end stdio MCP Host verification (UNAPP_LOCAL_FILES_ROOT + readOnlyHint + revoke)
  const prevRoot = process.env.UNAPP_LOCAL_FILES_ROOT;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  process.env.UNAPP_LOCAL_FILES_ROOT = root;
  process.env.UNAPP_VAULT_DISABLE = "1";
  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(() => {
    closeHosts();
    if (prevRoot === undefined) delete process.env.UNAPP_LOCAL_FILES_ROOT;
    else process.env.UNAPP_LOCAL_FILES_ROOT = prevRoot;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
  });

  const ws = randomUUID();
  const ask = (action: object) => handleMcp({ workspace: ws, action }, AbortSignal.timeout(12000));

  assert.equal((await ask({ op: "connect", id: "local-files" })).problem, undefined);
  // Read-only enforcement: write grant must be denied
  assert.ok((await ask({ op: "grant", id: "local-files", scope: "write" })).problem);
  // Denied before read grant
  assert.ok((await ask({ op: "call", tool: "list_files", args: {} })).problem);

  assert.equal((await ask({ op: "grant", id: "local-files", scope: "read" })).problem, undefined);
  const mcpList = await ask({ op: "call", tool: "list_files", args: {} });
  assert.equal(mcpList.problem, undefined);
  assert.equal((mcpList.value as { mode: string }).mode, "custom");

  // Traversal / symlink / sensitive rejected over stdio MCP too
  const badTrav = await ask({ op: "call", tool: "read_excerpt", args: { path: "../outside-secret.txt" } });
  assert.ok(badTrav.problem && /traversal/i.test(badTrav.problem));
  const badSym = await ask({ op: "call", tool: "read_excerpt", args: { path: "escape-file.txt" } });
  assert.ok(badSym.problem && /symlink/i.test(badSym.problem));
  const badEnv = await ask({ op: "call", tool: "read_excerpt", args: { path: ".env" } });
  assert.ok(badEnv.problem && /sensitive/i.test(badEnv.problem));

  // Revoke immediately denies further reads
  assert.equal((await ask({ op: "revoke", id: "local-files" })).problem, undefined);
  assert.ok((await ask({ op: "call", tool: "list_files", args: {} })).problem);
});

test("github MCP connector: offline mock, local mock HTTP REST parsing with GITHUB_TOKEN isolation, and 401/403/404/429 handling", async (t) => {
  const secretToken = "ghp_test_super_secret_token_" + randomUUID().replace(/-/g, "");
  const receivedAuth: Array<string | undefined> = [];
  let forcedStatus = 200;
  let forceRateLimit = false;

  const server = createServer((req, res) => {
    receivedAuth.push(req.headers.authorization);
    if (forcedStatus !== 200) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (forcedStatus === 403 && forceRateLimit) {
        headers["x-ratelimit-remaining"] = "0";
      }
      res.writeHead(forcedStatus, headers);
      res.end(JSON.stringify({ message: "error" }));
      return;
    }

    const url = req.url || "";
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url.startsWith("/repos/acme/unapp/issues")) {
      res.end(
        JSON.stringify([
          {
            number: 77,
            title: "Verify controlled Dataset revocation",
            state: "open",
            user: { login: "alice" },
            labels: [{ name: "security" }, { name: "priority:high" }],
            comments: 5,
            updated_at: "2026-12-20T10:00:00Z",
            body: "Ensure revocation clears payload immediately.",
            html_url: "https://github.com/acme/unapp/issues/77",
          },
          {
            number: 78,
            title: "This is a PR returned on /issues and should be filtered out",
            state: "open",
            user: { login: "bob" },
            pull_request: { url: "https://api.github.com/repos/acme/unapp/pulls/78" },
            html_url: "https://github.com/acme/unapp/pull/78",
          },
        ]),
      );
      return;
    }
    if (url.startsWith("/repos/acme/unapp/pulls")) {
      res.end(
        JSON.stringify([
          {
            number: 91,
            title: "feat(mcp): add github connector",
            state: "open",
            draft: false,
            user: { login: "carol" },
            labels: [{ name: "mcp" }],
            head: { ref: "feat/github-mcp" },
            base: { ref: "main" },
            updated_at: "2026-12-20T11:30:00Z",
            body: "Adds read-only list_issues, list_prs, search_repos.",
            html_url: "https://github.com/acme/unapp/pull/91",
          },
        ]),
      );
      return;
    }
    if (url.startsWith("/search/repositories")) {
      res.end(
        JSON.stringify({
          items: [
            {
              full_name: "acme/unapp",
              description: "Intent-first malleable UI runtime",
              language: "TypeScript",
              stargazers_count: 5120,
              forks_count: 340,
              open_issues_count: 9,
              updated_at: "2026-12-20T09:00:00Z",
              html_url: "https://github.com/acme/unapp",
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Not Found" }));
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiBase = `http://127.0.0.1:${address.port}`;

  const prevBase = process.env.UNAPP_GITHUB_API_BASE;
  const prevToken = process.env.GITHUB_TOKEN;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  process.env.UNAPP_GITHUB_API_BASE = apiBase;
  process.env.GITHUB_TOKEN = secretToken;
  process.env.UNAPP_VAULT_DISABLE = "1";

  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(async () => {
    closeHosts();
    if (prevBase === undefined) delete process.env.UNAPP_GITHUB_API_BASE;
    else process.env.UNAPP_GITHUB_API_BASE = prevBase;
    if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevToken;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
    await new Promise<void>((done) => server.close(() => done()));
  });

  // 1. Direct live REST checks + error codes
  const liveIssues = await listIssues(
    { repo: "acme/unapp", state: "open", limit: 10, mode: "live" },
    { apiBase, token: secretToken },
  );
  assert.equal(liveIssues.authenticated, true);
  assert.equal(liveIssues.items.length, 1); // PR #78 filtered out!
  assert.equal(liveIssues.items[0].number, 77);
  assert.equal(receivedAuth[0], `Bearer ${secretToken}`);
  assert.ok(!JSON.stringify(liveIssues).includes(secretToken));

  const livePrs = await listPrs(
    { repo: "acme/unapp", state: "open", limit: 10, mode: "live" },
    { apiBase, token: secretToken },
  );
  assert.equal(livePrs.items.length, 1);
  assert.equal(livePrs.items[0].head, "feat/github-mcp");

  const liveRepos = await searchRepos(
    { query: "unapp", limit: 5, mode: "live" },
    { apiBase, token: secretToken },
  );
  assert.equal(liveRepos.items[0].fullName, "acme/unapp");

  // Error code handling (401, 403 rate limit, 403 forbidden, 404, 429) without leaking token
  for (const [code, rl, pattern] of [
    [401, false, /401/],
    [403, true, /rate limit.*403/i],
    [403, false, /forbidden.*403/i],
    [404, false, /404/],
    [429, false, /429/],
  ] as const) {
    forcedStatus = code;
    forceRateLimit = rl;
    await assert.rejects(
      () => listIssues({ repo: "acme/unapp", mode: "live" }, { apiBase, token: secretToken }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : "";
        assert.ok(!msg.includes(secretToken), "Error leaked GITHUB_TOKEN!");
        return pattern.test(msg);
      },
    );
  }
  forcedStatus = 200;
  forceRateLimit = false;

  // 2. End-to-end stdio MCP Host verification (mock + live + revoke)
  const ws = randomUUID();
  const ask = (action: object) => handleMcp({ workspace: ws, action }, AbortSignal.timeout(12000));

  assert.equal((await ask({ op: "connect", id: "github" })).problem, undefined);
  assert.ok((await ask({ op: "grant", id: "github", scope: "write" })).problem);
  assert.equal((await ask({ op: "grant", id: "github", scope: "read" })).problem, undefined);

  const mockRes = await ask({
    op: "call",
    tool: "list_issues",
    args: { repo: "unapp-dev/unapp", mode: "mock", state: "all" },
  });
  assert.equal(mockRes.problem, undefined);
  assert.ok((mockRes.value as { items: unknown[] }).items.length >= 3);

  const liveMcp = await ask({
    op: "call",
    tool: "list_prs",
    args: { repo: "acme/unapp", mode: "live", state: "open" },
  });
  assert.equal(liveMcp.problem, undefined);
  assert.equal((liveMcp.value as { authenticated: boolean }).authenticated, true);
  assert.ok(!JSON.stringify(liveMcp).includes(secretToken));

  // Revoke denies subsequent calls
  assert.equal((await ask({ op: "revoke", id: "github" })).problem, undefined);
  assert.ok(
    (await ask({ op: "call", tool: "list_issues", args: { repo: "acme/unapp", mode: "mock" } }))
      .problem,
  );
});

test("W2 Dataset hydration & immediate revocation clearing for local-files and github Mini archetypes", () => {
  dataChannel.reset();
  const s = blankWorkspace();

  // 1. Hydrate local-files into Inbox archetype
  const lfCompiled = compileArchetype(
    makeArchetypeSelection({ id: "inbox", title: "Workspace Files", params: { preset: "general" } }),
    "en",
  );
  const lfId = uid();
  install(s, lfCompiled.spec, "MCP · local-files", undefined, "Workspace Files", "demo", lfId);
  const lfTask = s.tasks.find((t): t is Mini => t.kind === "mini" && t.id === lfId)!;
  lfTask.archetype = { id: "inbox", version: 1 };
  lfTask.surface = compile(lfTask.id, lfCompiled.spec);
  lfTask.mcpConnector = {
    service: "local-files",
    tool: "list_files",
    datasetId: "mcp:local-files:list_files",
    mode: "sample",
    rootLabel: "sample-workspace",
  };
  const lfRows = mapLocalFilesToInboxRows(
    {
      rootLabel: "sample-workspace",
      mode: "sample",
      dir: ".",
      items: [
        {
          path: "README.md",
          name: "README.md",
          kind: "file",
          size: 512,
          ext: ".md",
          modifiedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
    },
    undefined,
    lfCompiled.spec,
  );
  hydrateMiniMcpDataset(lfTask, {
    datasetId: "mcp:local-files:list_files",
    source: "mcp:local-files:list_files",
    capability: "local-files",
    rows: lfRows,
    readKey: '["local-files","list_files","."]',
    schemaKind: "workspaceFiles",
  });

  // 2. Hydrate github into Board archetype
  const ghCompiled = compileArchetype(
    makeArchetypeSelection({ id: "board", title: "GitHub PR Board", params: { preset: "issues" } }),
    "en",
  );
  const ghId = uid();
  install(s, ghCompiled.spec, "MCP · github", undefined, "GitHub PR Board", "demo", ghId);
  const ghTask = s.tasks.find((t): t is Mini => t.kind === "mini" && t.id === ghId)!;
  ghTask.archetype = { id: "board", version: 1 };
  ghTask.surface = compile(ghTask.id, ghCompiled.spec);
  ghTask.mcpConnector = {
    service: "github",
    tool: "list_prs",
    datasetId: "mcp:github:list_prs",
    mode: "mock",
    repo: "unapp-dev/unapp",
  };
  const ghRows = mapGitHubPrsToBoardRows(
    {
      repo: "unapp-dev/unapp",
      mode: "mock",
      authenticated: false,
      items: [
        {
          number: 209,
          title: "Add MCP connectors",
          state: "open",
          draft: false,
          author: "lin-chen",
          labels: ["mcp"],
          head: "feat/mcp",
          base: "main",
          updatedAt: "2026-12-20",
          summary: "Controlled read-only connectors.",
          url: "https://github.com/unapp-dev/unapp/pull/209",
        },
      ],
    },
    ghCompiled.spec,
  );
  hydrateMiniMcpDataset(ghTask, {
    datasetId: "mcp:github:list_prs",
    source: "mcp:github:list_prs",
    capability: "github",
    rows: ghRows,
    readKey: '["github","list_prs","unapp-dev/unapp","mock"]',
    schemaKind: "githubItems",
  });

  // Also test GitHub Issues mapping cleanly
  const issueCompiled = compileArchetype(
    makeArchetypeSelection({ id: "inbox", title: "GitHub Issues", params: { preset: "github" } }),
    "en",
  );
  const issueRows = mapGitHubIssuesToInboxRows(
    {
      repo: "unapp-dev/unapp",
      mode: "mock",
      authenticated: false,
      items: [
        {
          number: 142,
          title: "Symlink guard",
          state: "open",
          author: "lin-chen",
          labels: ["security"],
          comments: 3,
          updatedAt: "2026-12-20",
          summary: "Block symlink escapes.",
          url: "https://github.com/unapp-dev/unapp/issues/142",
        },
      ],
    },
    issueCompiled.spec,
  );
  assert.equal(issueRows.length, 1);
  assert.match(issueRows[0].values.subject, /#142/);

  assert.equal(readMiniBinding(lfTask, "records").status, "ready");
  assert.equal(lfTask.rows.length, 1);
  assert.equal(readMiniBinding(ghTask, "records").status, "ready");
  assert.equal(ghTask.rows.length, 1);

  const revokedEvents: CapabilityRevokedEvent[] = [];
  const unsub = dataChannel.subscribeCapabilityRevocation((evt) => revokedEvents.push(evt));
  try {
    // Revoking local-files clears ONLY local-files and keeps github intact
    const affected = revokeCapabilityInWorkspace(s, "local-files");
    assert.equal(affected.length, 1);
    assert.equal(affected[0].datasetId, "mcp:local-files:list_files");
    const lfAfter = readMiniBinding(lfTask, "records");
    assert.equal(lfAfter.status, "revoked");
    assert.equal(lfAfter.data, undefined);
    assert.equal(lfTask.rows.length, 0);
    assert.equal(readMiniBinding(ghTask, "records").status, "ready");
    assert.equal(ghTask.rows.length, 1);

    // Revoking github clears github immediately
    revokeCapabilityInWorkspace(s, "github");
    const ghAfter = readMiniBinding(ghTask, "records");
    assert.equal(ghAfter.status, "revoked");
    assert.equal(ghAfter.data, undefined);
    assert.equal(ghTask.rows.length, 0);
    assert.equal(revokedEvents.length, 2);
  } finally {
    unsub();
  }
});

test("Open-source bilingual documentation links and hygiene check", () => {
  const coreDocs = [
    "README.md",
    "README.zh-CN.md",
    "CONTRIBUTING.md",
    "docs/MCP_CONNECTORS.md",
    "docs/MCP_CONNECTORS.zh-CN.md",
    "docs/ARCHITECTURE.md",
    "docs/ARCHITECTURE.zh-CN.md",
    "docs/ARCHETYPES.md",
    "docs/ARCHETYPES.zh-CN.md",
    "docs/DATASETS.md",
    "docs/DATASETS.zh-CN.md",
    "docs/STREAMING.md",
    "docs/STREAMING.zh-CN.md",
    "docs/NAVIGATION.md",
    "docs/NAVIGATION.zh-CN.md",
    "docs/RESPONSIVE.md",
    "docs/RESPONSIVE.zh-CN.md",
    "docs/HARNESS_EVOLUTION.md",
    "docs/HARNESS_EVOLUTION.zh-CN.md",
    "docs/MCP.md",
    "docs/MCP.zh-CN.md",
    "docs/WORKSPACE.md",
    "docs/WORKSPACE.zh-CN.md",
    "docs/GOOGLE.md",
    "docs/GOOGLE.zh-CN.md",
    "docs/GOOGLE-MOCK.md",
    "docs/GOOGLE-MOCK.zh-CN.md",
    "docs/MULTI-PA.md",
    "docs/MULTI-PA.zh-CN.md",
    "docs/CONVERSATION.md",
    "docs/CONVERSATION.zh-CN.md",
    "docs/SEMANTIC-CACHE.md",
    "docs/SEMANTIC-CACHE.zh-CN.md",
    "docs/UI-CHOICES.md",
    "docs/UI-CHOICES.zh-CN.md",
  ];

  const linkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const doc of coreDocs) {
    const absDoc = resolve(doc);
    assert.ok(existsSync(absDoc), `Missing required doc: ${doc}`);
    const docDir = resolve(doc, "..");
    const content = readFileSync(absDoc, "utf8");
    assert.ok(
      !/(?:\/Users\/|\/home\/(?!you\/|user\/|example\/)[a-zA-Z0-9._-]+\/|[A-Za-z]:\\Users\\)/.test(content),
      `Personal absolute path leaked in ${doc}`,
    );
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(content)) !== null) {
      const target = match[1].trim();
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split("#")[0].split("?")[0];
      if (!clean) continue;
      assert.ok(
        existsSync(resolve(docDir, clean)),
        `Broken internal link in ${doc}: ${target}`,
      );
    }
  }

  const readmeEn = readFileSync(resolve("README.md"), "utf8");
  const readmeZh = readFileSync(resolve("README.zh-CN.md"), "utf8");
  const archEn = readFileSync(resolve("docs/ARCHITECTURE.md"), "utf8");
  const archZh = readFileSync(resolve("docs/ARCHITECTURE.zh-CN.md"), "utf8");
  assert.match(archEn, /```mermaid/);
  assert.match(archZh, /```mermaid/);
  assert.match(readmeEn, /<kbd>/);
  assert.match(readmeZh, /<kbd>/);
  assert.match(readmeEn, /docs\/ARCHITECTURE\.md/);
  assert.match(readmeZh, /docs\/ARCHITECTURE\.zh-CN\.md/);
  assert.match(readmeEn, /README\.zh-CN\.md/);
  assert.match(readmeZh, /README\.md/);
  assert.match(readmeEn, /docs\/MCP_CONNECTORS\.md/);
  assert.match(readmeZh, /docs\/MCP_CONNECTORS\.zh-CN\.md/);
  assert.match(readmeEn, /CONTRIBUTING\.md/);
  assert.ok(!/copilotkit/i.test(readmeEn), "README.md must not mention CopilotKit");
  assert.ok(!/copilotkit/i.test(readmeZh), "README.zh-CN.md must not mention CopilotKit");
});
