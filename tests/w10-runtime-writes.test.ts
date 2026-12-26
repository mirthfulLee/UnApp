import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  access,
  args as defaultExecArgs,
  buildDisableMcpArgs,
  buildExecArgs,
  client,
  detectCodexPlatform,
  execute,
  parseMcpListOutput,
  resolveCodexClient,
} from "../bridge/codex.ts";
import { allowedRuntimeSettings } from "../bridge/http.ts";
import {
  RuntimeConfigError,
  effectiveLocalFilesRoot,
  readRuntimeConfig,
  updateRuntimeSettings,
  validateLocalFilesRoot,
} from "../bridge/runtimeConfig.ts";
import { activeProviderId, readOpenAIConfig } from "../bridge/providers/index.ts";
import {
  LocalFilesError,
  appendNote,
  createDraft,
  previewAppendNote,
  previewCreateDraft,
  resolveWorkspaceRoot,
} from "../bridge/localFiles.ts";
import {
  GitHubMcpError,
  commentIssue,
  listIssueComments,
  listIssues,
  previewCommentIssue,
  resetMockGitHubComments,
} from "../bridge/githubMcp.ts";
import { sanitizeWorkspacePayload } from "../bridge/workspaceDb.ts";
import { assertPureViewSpec } from "../src/ui/datasets.ts";
import { assertHarnessImmutableKernel } from "../src/harness/surface.ts";
import { context } from "../src/intents.ts";
import { seed } from "../src/demoFixtures.ts";

test("W10 Codex bridge: cross-platform detection, client resolution, MCP table parsing, and exec args construction", async (t) => {
  assert.equal(detectCodexPlatform("darwin", {}, "24.0.0"), "macos");
  assert.equal(
    detectCodexPlatform("linux", { WSL_DISTRO_NAME: "Ubuntu" }, "5.15.0"),
    "wsl",
  );
  assert.equal(
    detectCodexPlatform("linux", {}, "5.15.167.4-microsoft-standard-WSL2"),
    "wsl",
  );
  assert.equal(detectCodexPlatform("linux", {}, "6.8.0-generic"), "linux");

  // Client resolution falls back to Homebrew on macOS without leaking env secrets
  const macClient = resolveCodexClient({
    execPath: "/usr/local/bin/node",
    platform: "darwin",
    env: { PATH: "/usr/bin:/bin", OPENAI_API_KEY: "sk-must-not-leak" },
    home: "/tmp/fake-home",
    exists: (p) => p === "/opt/homebrew/bin/codex",
  });
  assert.equal(macClient.executable, "/opt/homebrew/bin/codex");
  assert.deepEqual(Object.keys(macClient.environment).sort(), ["HOME", "LANG", "PATH"]);
  assert.ok(macClient.environment.PATH.includes("/opt/homebrew/bin"));
  assert.ok(!JSON.stringify(macClient.environment).includes("sk-must-not-leak"));

  // MCP list table parsing
  assert.equal(parseMcpListOutput("No MCP servers configured yet.").status, "empty");
  assert.equal(parseMcpListOutput("Name  Command  Status").status, "invalid");
  const macTable = [
    "Name       Command  Args  Env  Cwd  Status    Auth",
    "node_repl  /App/nr  -     -    -    enabled   Unsupported",
    "codex_app  /App/ca  -     -    -    disabled  Unsupported",
  ].join("\n");
  const parsedTable = parseMcpListOutput(macTable);
  assert.equal(parsedTable.status, "has_enabled");
  assert.deepEqual(parsedTable.enabledServers, ["node_repl"]);
  assert.deepEqual(parsedTable.allServers, ["node_repl", "codex_app"]);

  const disabledArgs = buildDisableMcpArgs(["node_repl", "node_repl", "../bad"]);
  assert.deepEqual(disabledArgs, ["-c", "mcp_servers.node_repl.enabled=false"]);
  assert.equal(buildExecArgs([]), defaultExecArgs);
  const macExecArgs = buildExecArgs(["node_repl"]);
  assert.ok(macExecArgs.includes("read-only"));
  assert.ok(macExecArgs.includes("--ephemeral"));
  assert.ok(macExecArgs.includes("mcp_servers.node_repl.enabled=false"));

  // Mocked CLI fixture: macOS disables bundled node_repl and succeeds; WSL/Linux stays fail-closed
  const temp = mkdtempSync(join(tmpdir(), "unapp-w10-codex-"));
  const origExe = client.executable;
  t.after(() => {
    client.executable = origExe;
    rmSync(temp, { recursive: true, force: true });
  });

  const mockBin = join(temp, "mock-codex.mjs");
  const callLog = join(temp, "calls.jsonl");
  writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(callLog)}, JSON.stringify(argv) + "\\n");
const disabled = argv.includes("mcp_servers.node_repl.enabled=false");
if (argv.includes("mcp")) {
  console.log("Name       Command  Status    Auth");
  console.log("node_repl  /app/nr  " + (disabled ? "disabled" : "enabled") + "  Unsupported");
  process.exit(0);
}
if (argv[0] === "exec") {
  if (!disabled) process.exit(2);
  let stdin = "";
  for await (const c of process.stdin) stdin += c;
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ intent: { action: "option", option: 1 } }) } }));
  console.log(JSON.stringify({ type: "turn.completed" }));
  process.exit(0);
}
process.exit(1);
`,
  );
  chmodSync(mockBin, 0o700);
  client.executable = mockBin;

  const wslRes = await access(temp, AbortSignal.timeout(5000), "wsl");
  assert.equal(wslRes.available, false);
  assert.match(wslRes.detail, /WSL/);

  const linuxRes = await access(temp, AbortSignal.timeout(5000), "linux");
  assert.equal(linuxRes.available, false);
  assert.match(linuxRes.detail, /Linux/);

  const macRes = await access(temp, AbortSignal.timeout(5000), "macos");
  assert.equal(macRes.available, true);
  assert.match(macRes.detail, /macOS/);
  assert.deepEqual(macRes.disabledMcpServers, ["node_repl"]);

  if (process.platform === "darwin") {
    const data = context(seed(), "codex", "pick first", false);
    const execRes = await execute(data, AbortSignal.timeout(5000));
    assert.deepEqual(execRes, { intent: { action: "option", option: 1 } });
    const logged = readFileSync(callLog, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[]);
    const execCall = logged.find((a) => a[0] === "exec");
    assert.ok(execCall?.includes("mcp_servers.node_repl.enabled=false"));
  }
});

test("W10 Runtime settings: loopback HTTP guard, 0600 credential isolation, API key non-echo, and sensitive directory rejection", (t) => {
  // HTTP guard
  const baseHeaders = {
    host: "127.0.0.1:4217",
    origin: "http://127.0.0.1:4217",
    "sec-fetch-site": "same-origin",
    "x-personal-agent": "1",
    "content-type": "application/json",
    "content-length": "20",
  };
  assert.equal(
    allowedRuntimeSettings({
      url: "/api/runtime/settings",
      method: "GET",
      headers: {
        host: "127.0.0.1:4217",
        "sec-fetch-site": "same-origin",
        "x-personal-agent": "1",
      },
    }),
    true,
  );
  assert.equal(
    allowedRuntimeSettings({
      url: "/api/runtime/settings",
      method: "GET",
      headers: { host: "127.0.0.1:4217", "sec-fetch-site": "cross-site", "x-personal-agent": "1" },
    }),
    false,
  );
  assert.equal(
    allowedRuntimeSettings({
      url: "/api/runtime/settings",
      method: "POST",
      headers: baseHeaders,
    }),
    true,
  );
  assert.equal(
    allowedRuntimeSettings({
      url: "/api/runtime/settings",
      method: "POST",
      headers: { ...baseHeaders, origin: "https://evil.example" },
    }),
    false,
  );

  // Isolated runtime config file & permissions
  const dir = mkdtempSync(join(tmpdir(), "unapp-w10-rt-"));
  const cfgPath = join(dir, "runtime.json");
  const allowedRoot = join(dir, "my-notes");
  const fakeHome = join(dir, "home");
  mkdirSync(allowedRoot, { recursive: true });
  mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
  mkdirSync(join(fakeHome, ".aws"), { recursive: true });
  mkdirSync(join(fakeHome, ".gnupg"), { recursive: true });
  mkdirSync(join(fakeHome, ".config"), { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = { UNAPP_RUNTIME_CONFIG: cfgPath };
  const secretKey = "sk-w10-secret-" + randomUUID().replace(/-/g, "");

  updateRuntimeSettings(
    {
      activeProvider: "openai-compatible",
      openaiCompatible: {
        apiBase: "http://127.0.0.1:18080/v1",
        model: "gpt-4.1-mini",
        apiKey: secretKey,
      },
      localFilesRoot: allowedRoot,
    },
    env,
  );

  assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
  const stored = readRuntimeConfig(env);
  assert.equal(stored.activeProvider, "openai-compatible");
  assert.equal(stored.openaiCompatible?.apiKey, secretKey);
  assert.equal(activeProviderId(env), "openai-compatible");
  assert.equal(readOpenAIConfig(env)?.apiKey, secretKey);
  assert.equal(effectiveLocalFilesRoot(env).source, "config");

  // Updating model without apiKey preserves existing apiKey
  updateRuntimeSettings({ openaiCompatible: { model: "gpt-4o-mini" } }, env);
  assert.equal(readRuntimeConfig(env).openaiCompatible?.apiKey, secretKey);
  assert.equal(readRuntimeConfig(env).openaiCompatible?.model, "gpt-4o-mini");

  // Clear apiKey removes it completely
  updateRuntimeSettings({ openaiCompatible: { clearApiKey: true } }, env);
  assert.equal(readRuntimeConfig(env).openaiCompatible?.apiKey, undefined);

  // Env vars override runtime.json (demo-stream requires UNAPP_ENABLE_TEST_DEMO=1)
  const envOverride: NodeJS.ProcessEnv = {
    UNAPP_RUNTIME_CONFIG: cfgPath,
    UNAPP_PROVIDER: "demo-stream",
    UNAPP_ENABLE_TEST_DEMO: "1",
    UNAPP_LOCAL_FILES_ROOT: allowedRoot,
  };
  assert.equal(activeProviderId(envOverride), "demo-stream");
  assert.equal(effectiveLocalFilesRoot(envOverride).source, "env");

  // Sensitive roots MUST be rejected
  for (const bad of [
    "/",
    fakeHome,
    join(fakeHome, ".ssh"),
    join(fakeHome, ".aws"),
    join(fakeHome, ".gnupg"),
    join(fakeHome, ".config"),
    "/etc",
  ]) {
    assert.throws(
      () => validateLocalFilesRoot(bad, { home: fakeHome, tempDir: join(dir, "other-tmp") }),
      (err: unknown) => err instanceof RuntimeConfigError && err.code === "invalid_root",
      `Expected sensitive dir ${bad} to be rejected`,
    );
  }
  assert.throws(
    () => validateLocalFilesRoot(homedir()),
    (err: unknown) => err instanceof RuntimeConfigError && err.code === "invalid_root",
  );

  // SQLite workspace sanitizer strips apiKey / githubToken / writeToken
  const sanitized = sanitizeWorkspacePayload({
    tasks: [],
    events: [],
    apiKey: secretKey,
    githubToken: "ghp_secret",
    writeToken: "tok",
    nested: { api_key: secretKey, keep: "ok" },
  });
  assert.ok(!JSON.stringify(sanitized).includes(secretKey));
  assert.ok(!JSON.stringify(sanitized).includes("ghp_secret"));
  assert.equal((sanitized.nested as Record<string, unknown>).keep, "ok");
});

test("W10 local-files two-phase controlled writes: append_note, create_draft, conflict detection, symlink/traversal/overwrite/token guards", async (t) => {
  const outer = mkdtempSync(join(tmpdir(), "unapp-w10-lf-"));
  const root = join(outer, "workspace");
  const outsideFile = join(outer, "outside.md");
  mkdirSync(join(root, "notes"), { recursive: true });
  writeFileSync(outsideFile, "OUTSIDE\n");
  writeFileSync(join(root, "notes", "daily.md"), "# Daily Notes\nLine 1\n");
  writeFileSync(join(root, "script.ts"), "export const x = 1;\n");
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  symlinkSync(outsideFile, join(root, "escape.md"));
  symlinkSync(join(root, "notes", "daily.md"), join(root, "alias.md"));

  const prevRoot = process.env.UNAPP_LOCAL_FILES_ROOT;
  const prevTtl = process.env.UNAPP_WRITE_TOKEN_TTL_MS;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  process.env.UNAPP_LOCAL_FILES_ROOT = root;
  process.env.UNAPP_VAULT_DISABLE = "1";

  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(() => {
    closeHosts();
    if (prevRoot === undefined) delete process.env.UNAPP_LOCAL_FILES_ROOT;
    else process.env.UNAPP_LOCAL_FILES_ROOT = prevRoot;
    if (prevTtl === undefined) delete process.env.UNAPP_WRITE_TOKEN_TTL_MS;
    else process.env.UNAPP_WRITE_TOKEN_TTL_MS = prevTtl;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
    rmSync(outer, { recursive: true, force: true });
  });

  // Direct localFiles unit guards
  const ctx = resolveWorkspaceRoot(resolve("bridge/sample-workspace"), root);
  for (const [badPath, code] of [
    ["../outside.md", "traversal"],
    ["/etc/passwd", "traversal"],
    ["escape.md", "symlink_escape"],
    ["alias.md", "symlink_escape"],
    [".env", "sensitive"],
    ["script.ts", "unsupported_ext"],
  ] as const) {
    assert.throws(
      () => previewAppendNote(ctx, { path: badPath, content: "hello" }),
      (e: unknown) => e instanceof LocalFilesError && e.code === code,
      `append_note should reject ${badPath} with ${code}`,
    );
  }
  assert.throws(
    () => previewCreateDraft(ctx, { path: "notes/daily.md", content: "overwrite attempt" }),
    (e: unknown) => e instanceof LocalFilesError && e.code === "already_exists",
  );
  assert.throws(
    () => createDraft(ctx, { path: "notes/daily.md", content: "overwrite attempt" }),
    (e: unknown) => e instanceof LocalFilesError && e.code === "already_exists",
  );

  // Concurrent modification conflict check (mtime + sha256)
  const p0 = previewAppendNote(ctx, { path: "notes/daily.md", content: "- Item A" });
  writeFileSync(join(root, "notes", "daily.md"), "# Daily Notes\nLine 1\nExternal edit\n");
  assert.throws(
    () =>
      appendNote(ctx, {
        path: "notes/daily.md",
        content: "- Item A",
        expectedSha256: p0.expectedSha256,
        expectedMtimeMs: p0.expectedMtimeMs,
      }),
    (e: unknown) => e instanceof LocalFilesError && e.code === "conflict",
  );

  // End-to-end MCP Host two-phase flow
  const ws = randomUUID();
  const ask = (action: object) => handleMcp({ workspace: ws, action }, AbortSignal.timeout(12000));

  assert.equal((await ask({ op: "connect", id: "local-files" })).problem, undefined);
  // Unauthorized write_preview must be denied before grant
  assert.ok(
    (await ask({ op: "write_preview", tool: "append_note", args: { path: "notes/daily.md", content: "hi" } }))
      .problem,
  );
  assert.equal((await ask({ op: "grant", id: "local-files", scope: "read" })).problem, undefined);

  // Direct single-call write MUST be rejected at Host schema boundary
  assert.ok(
    (await ask({ op: "call", tool: "append_note", args: { path: "notes/daily.md", content: "bypass", expectedSha256: p0.expectedSha256 } }))
      .problem,
  );
  assert.ok(
    (await ask({ op: "call", tool: "create_draft", args: { path: "notes/bypass.md", content: "bypass" } }))
      .problem,
  );

  // 1. append_note preview -> confirm -> verify disk + replay token rejected
  const prevAppend = await ask({
    op: "write_preview",
    tool: "append_note",
    args: { path: "notes/daily.md", content: "- Confirmed W10 note" },
  });
  assert.equal(prevAppend.problem, undefined);
  const appendToken = (prevAppend.value as { token: string }).token;
  const confAppend = await ask({ op: "confirm", token: appendToken });
  assert.equal(confAppend.problem, undefined);
  assert.match(readFileSync(join(root, "notes", "daily.md"), "utf8"), /- Confirmed W10 note/);
  // Replaying same token MUST fail
  assert.ok((await ask({ op: "confirm", token: appendToken })).problem);

  // 2. create_draft preview -> confirm -> verify disk + duplicate refused
  const prevDraft = await ask({
    op: "write_preview",
    tool: "create_draft",
    args: { path: "notes/w10-draft.md", content: "# W10 Draft\nHello\n" },
  });
  assert.equal(prevDraft.problem, undefined);
  const draftToken = (prevDraft.value as { token: string }).token;
  const confDraft = await ask({ op: "confirm", token: draftToken });
  assert.equal(confDraft.problem, undefined);
  assert.ok(existsSync(join(root, "notes", "w10-draft.md")));
  // Attempting to create the same draft again is rejected at preview
  const dupDraft = await ask({
    op: "write_preview",
    tool: "create_draft",
    args: { path: "notes/w10-draft.md", content: "overwrite" },
  });
  assert.ok(dupDraft.problem && /already exists/i.test(dupDraft.problem));

  // 3. Concurrent modification between preview and confirm fails cleanly
  const prevConflict = await ask({
    op: "write_preview",
    tool: "append_note",
    args: { path: "notes/daily.md", content: "- Stale write" },
  });
  assert.equal(prevConflict.problem, undefined);
  writeFileSync(join(root, "notes", "daily.md"), "CHANGED EXTERNALLY\n");
  const confConflict = await ask({
    op: "confirm",
    token: (prevConflict.value as { token: string }).token,
  });
  assert.ok(confConflict.problem && /conflict/i.test(confConflict.problem));

  // 4. Expired token is rejected
  process.env.UNAPP_WRITE_TOKEN_TTL_MS = "60";
  const prevExp = await ask({
    op: "write_preview",
    tool: "create_draft",
    args: { path: "notes/expired.md", content: "should expire" },
  });
  assert.equal(prevExp.problem, undefined);
  await new Promise((r) => setTimeout(r, 90));
  const confExp = await ask({
    op: "confirm",
    token: (prevExp.value as { token: string }).token,
  });
  assert.ok(confExp.problem);
  assert.equal(existsSync(join(root, "notes", "expired.md")), false);
  delete process.env.UNAPP_WRITE_TOKEN_TTL_MS;

  // 5. Revoke clears pending write token immediately
  const prevRev = await ask({
    op: "write_preview",
    tool: "create_draft",
    args: { path: "notes/after-revoke.md", content: "blocked" },
  });
  assert.equal(prevRev.problem, undefined);
  assert.equal((await ask({ op: "revoke", id: "local-files" })).problem, undefined);
  assert.ok(
    (await ask({ op: "confirm", token: (prevRev.value as { token: string }).token })).problem,
  );
  assert.equal(existsSync(join(root, "notes", "after-revoke.md")), false);
});

test("W10 github two-phase controlled comment_issue: mock readback, live token/allowlist guards, and revocation", async (t) => {
  resetMockGitHubComments();
  const secretToken = "ghp_w10_comment_secret_" + randomUUID().replace(/-/g, "");
  const receivedPosts: Array<{ url: string; auth?: string; body: string }> = [];

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/repos/acme/unapp/issues/77/comments") {
        receivedPosts.push({ url: req.url, auth: req.headers.authorization, body: raw });
        const parsed = JSON.parse(raw) as { body: string };
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: 5501,
            body: parsed.body,
            user: { login: "octocat" },
            created_at: "2026-12-24T10:00:00Z",
            html_url: "https://github.com/acme/unapp/issues/77#issuecomment-5501",
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Not Found" }));
    });
  });

  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const apiBase = `http://127.0.0.1:${addr.port}`;

  const prevBase = process.env.UNAPP_GITHUB_API_BASE;
  const prevToken = process.env.GITHUB_TOKEN;
  const prevAllow = process.env.UNAPP_GITHUB_ALLOWED_REPOS;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  process.env.UNAPP_GITHUB_API_BASE = apiBase;
  process.env.GITHUB_TOKEN = secretToken;
  process.env.UNAPP_GITHUB_ALLOWED_REPOS = "acme/unapp";
  process.env.UNAPP_VAULT_DISABLE = "1";

  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(async () => {
    closeHosts();
    resetMockGitHubComments();
    if (prevBase === undefined) delete process.env.UNAPP_GITHUB_API_BASE;
    else process.env.UNAPP_GITHUB_API_BASE = prevBase;
    if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevToken;
    if (prevAllow === undefined) delete process.env.UNAPP_GITHUB_ALLOWED_REPOS;
    else process.env.UNAPP_GITHUB_ALLOWED_REPOS = prevAllow;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
    await new Promise<void>((done) => server.close(() => done()));
  });

  // Live preview blocks missing token and disallowed repo
  assert.throws(
    () =>
      previewCommentIssue(
        { repo: "acme/unapp", issueNumber: 77, body: "hi", mode: "live" },
        { token: "" },
      ),
    (e: unknown) => e instanceof GitHubMcpError && /GITHUB_TOKEN/i.test(e.message),
  );
  assert.throws(
    () =>
      previewCommentIssue(
        { repo: "other/repo", issueNumber: 77, body: "hi", mode: "live" },
        { token: secretToken, allowedRepos: "acme/unapp" },
      ),
    (e: unknown) => e instanceof GitHubMcpError && /UNAPP_GITHUB_ALLOWED_REPOS/i.test(e.message),
  );

  // Direct mock comment readback
  const directMock = await commentIssue({
    repo: "unapp-dev/unapp",
    issueNumber: 142,
    body: "Direct mock reply",
    mode: "mock",
  });
  assert.equal(directMock.status, "commented");
  const directReadback = await listIssueComments({
    repo: "unapp-dev/unapp",
    issueNumber: 142,
    mode: "mock",
  });
  assert.equal(directReadback.items.length, 1);
  assert.equal(directReadback.items[0].body, "Direct mock reply");
  const mockIssues = await listIssues({ repo: "unapp-dev/unapp", mode: "mock" });
  assert.equal(mockIssues.items.find((i) => i.number === 142)?.comments, 7);

  // End-to-end stdio MCP Host: Mock & Live two-phase comment_issue
  const ws = randomUUID();
  const ask = (action: object) => handleMcp({ workspace: ws, action }, AbortSignal.timeout(12000));
  assert.equal((await ask({ op: "connect", id: "github" })).problem, undefined);
  assert.equal((await ask({ op: "grant", id: "github", scope: "read" })).problem, undefined);

  // Direct single-call comment_issue MUST be rejected
  assert.ok(
    (await ask({ op: "call", tool: "comment_issue", args: { repo: "unapp-dev/unapp", issueNumber: 142, body: "bypass", mode: "mock" } }))
      .problem,
  );

  // Mock two-phase loop + immediate readback inside the same MCP server process
  const mockPrev = await ask({
    op: "write_preview",
    tool: "comment_issue",
    args: { repo: "unapp-dev/unapp", issueNumber: 142, body: "Verified two-phase mock comment", mode: "mock" },
  });
  assert.equal(mockPrev.problem, undefined);
  const mockToken = (mockPrev.value as { token: string }).token;
  const mockConf = await ask({ op: "confirm", token: mockToken });
  assert.equal(mockConf.problem, undefined);
  const readback = await ask({
    op: "call",
    tool: "list_issue_comments",
    args: { repo: "unapp-dev/unapp", issueNumber: 142, mode: "mock" },
  });
  assert.equal(readback.problem, undefined);
  assert.ok(
    (readback.value as { items: Array<{ body: string }> }).items.some(
      (c) => c.body === "Verified two-phase mock comment",
    ),
  );
  // Replay token fails
  assert.ok((await ask({ op: "confirm", token: mockToken })).problem);

  // Live two-phase loop against local loopback HTTP mock (zero real GitHub calls)
  const livePrev = await ask({
    op: "write_preview",
    tool: "comment_issue",
    args: { repo: "acme/unapp", issueNumber: 77, body: "Loopback live comment", mode: "live" },
  });
  assert.equal(livePrev.problem, undefined);
  assert.equal(receivedPosts.length, 0); // preview NEVER posts!
  const liveConf = await ask({
    op: "confirm",
    token: (livePrev.value as { token: string }).token,
  });
  assert.equal(liveConf.problem, undefined);
  assert.equal(receivedPosts.length, 1);
  assert.equal(receivedPosts[0].auth, `Bearer ${secretToken}`);
  assert.ok(!JSON.stringify(liveConf).includes(secretToken));

  // Revoke clears pending token
  const revPrev = await ask({
    op: "write_preview",
    tool: "comment_issue",
    args: { repo: "unapp-dev/unapp", issueNumber: 138, body: "Cancelled by revoke", mode: "mock" },
  });
  assert.equal(revPrev.problem, undefined);
  assert.equal((await ask({ op: "revoke", id: "github" })).problem, undefined);
  assert.ok(
    (await ask({ op: "confirm", token: (revPrev.value as { token: string }).token })).problem,
  );
});

test("W10 Immutable Kernel redlines: ViewSpec and Harness reject write ops, write tokens, and API keys", () => {
  for (const badPayload of [
    { action: "design", append_note: { path: "a.md", content: "x" } },
    { action: "patch", create_draft: { path: "b.md", content: "y" } },
    { action: "archetype", comment_issue: { repo: "a/b", issueNumber: 1, body: "z" } },
    { action: "design", write_preview: true },
    { action: "design", writeToken: "fake-token" },
    { action: "design", apiKey: "sk-leak" },
  ]) {
    assert.throws(() => assertPureViewSpec(badPayload, "W10Redline"));
  }
  assert.throws(() =>
    assertHarnessImmutableKernel({ patch: { bypassConsent: true } }, "W10Harness"),
  );
  assert.throws(() =>
    assertHarnessImmutableKernel({ patch: { append_note: "x" } }, "W10Harness"),
  );
});
