import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  clearVault,
  decryptVaultPayload,
  encryptVaultPayload,
  getGoogleTokens,
  getMcpGrants,
  getVaultSummary,
  isVaultDisabled,
  readVault,
  removeGoogleToken,
  removeMcpGrant,
  resolveVaultPaths,
  saveGoogleToken,
  saveMcpGrant,
} from "../bridge/sessionVault.ts";
import {
  AccessAuthConfigError,
  AccessAuthManager,
  assertAccessPolicy,
  isAccessAuthRequired,
  isAllowedRequestHost,
  isAllowedRequestOrigin,
  isLoopbackHost,
  resolveEffectiveWorkspaceScope,
} from "../bridge/accessAuth.ts";
import { allowed, allowedAuth, allowedRuntimeSettings, allowedWorkspace } from "../bridge/http.ts";
import { sanitizeWorkspacePayload } from "../bridge/workspaceDb.ts";
import {
  applyPinnedRefreshOutcome,
  capturePinnedBaseline,
  computeRowFingerprints,
  diffRowFingerprints,
  PinnedRefreshCoordinator,
  setPinnedRefreshInterval,
  shouldAutoRefreshPin,
  type MiniTask,
} from "../src/pinnedRefresh.ts";
import { compileArchetype, makeArchetypeSelection } from "../src/ui/archetypes.ts";
import { compile, install, type Row } from "../src/studio.ts";
import { blankWorkspace } from "../src/model.ts";
import { hydrateMiniMcpDataset } from "../src/data/store.ts";
import { product, products, redirect } from "../src/google.ts";
import { callback, google, resetGoogleSessions } from "../bridge/google.ts";
import { endpoint, exchange } from "../bridge/googleTools.ts";
import { fixtures } from "../bridge/googleMock.ts";
import {
  buildLaunchAgentPath,
  parseServiceCliArgs,
  renderLaunchAgentPlist,
  TEMPLATE_PATH,
  validateServiceOptions,
} from "../scripts/macos-service.mjs";

test("W12 sessionVault: AES-256-GCM encryption, 0600 permissions, tamper fail-closed, and disable flag", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "unapp-w12-vault-"));
  const env: NodeJS.ProcessEnv = { UNAPP_VAULT_DIR: dir };
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const secretOAuthToken = "ya29.super-secret-oauth-token-" + randomUUID();
  assert.equal(saveMcpGrant("owner", "local-files", "read", false, env), true);
  assert.equal(saveMcpGrant("owner", "github", "read", false, env), true);
  assert.equal(
    saveGoogleToken(
      "owner",
      "gmail",
      { token: secretOAuthToken, until: Date.now() + 3600_000 },
      env,
    ),
    true,
  );

  const { keyPath, dataPath } = resolveVaultPaths(env);
  assert.equal(existsSync(keyPath), true);
  assert.equal(existsSync(dataPath), true);
  assert.equal(statSync(keyPath).mode & 0o777, 0o600);
  assert.equal(statSync(dataPath).mode & 0o777, 0o600);

  // Ciphertext file MUST NOT contain plaintext token or service names
  const rawCiphertext = readFileSync(dataPath, "utf8");
  assert.equal(rawCiphertext.includes(secretOAuthToken), false);
  assert.equal(rawCiphertext.includes("local-files"), false);
  assert.equal(rawCiphertext.includes("aes-256-gcm"), true);

  // Round-trip reads match
  const grants = getMcpGrants("owner", env);
  assert.equal(grants["local-files"]?.grant, "read");
  assert.equal(grants["github"]?.grant, "read");
  const googleTokens = getGoogleTokens("owner", env);
  assert.equal(googleTokens.gmail?.token, secretOAuthToken);

  const summary = getVaultSummary(env);
  assert.equal(summary.enabled, true);
  assert.equal(summary.persistedMcpGrants, 2);
  assert.equal(summary.persistedGoogleTokens, 1);
  assert.equal(summary.corrupted, false);

  // Direct crypto round-trip check
  const keyBuf = Buffer.from(readFileSync(keyPath, "utf8").trim(), "hex");
  const parsed = decryptVaultPayload(rawCiphertext, keyBuf);
  assert.equal(parsed.v, 1);
  const reEncrypted = encryptVaultPayload(parsed, keyBuf);
  assert.deepEqual(decryptVaultPayload(reEncrypted, keyBuf), parsed);

  // Tamper authTag -> fail-closed to empty state without crashing
  const tamperedObj = JSON.parse(rawCiphertext) as {
    v: number;
    alg: string;
    iv: string;
    tag: string;
    ciphertext: string;
  };
  const tagBytes = Buffer.from(tamperedObj.tag, "base64");
  tagBytes[0] ^= 0xff;
  tamperedObj.tag = tagBytes.toString("base64");
  writeFileSync(dataPath, JSON.stringify(tamperedObj), { mode: 0o600 });

  const tamperedRead = readVault(env);
  assert.equal(tamperedRead.corrupted, true);
  assert.deepEqual(tamperedRead.data.mcp, {});
  assert.deepEqual(tamperedRead.data.google, {});

  // Restore valid vault, then tamper permissions -> fail-closed
  saveMcpGrant("owner", "local-files", "read", false, env);
  chmodSync(dataPath, 0o644);
  const permRead = readVault(env);
  assert.equal(permRead.corrupted, true);
  assert.equal(permRead.warning, "vault_insecure_permissions");
  chmodSync(dataPath, 0o600);

  // Removal & clear
  assert.equal(removeMcpGrant("owner", "local-files", env), true);
  assert.equal(getMcpGrants("owner", env)["local-files"], undefined);
  saveGoogleToken(
    "owner",
    "calendar",
    { token: "tok-cal", until: Date.now() + 60_000 },
    env,
  );
  assert.equal(removeGoogleToken("owner", "calendar", env), true);
  assert.equal(getGoogleTokens("owner", env).calendar, undefined);
  clearVault(env);
  assert.equal(existsSync(dataPath), false);

  // UNAPP_VAULT_DISABLE=1 prevents disk writes
  const disabledEnv: NodeJS.ProcessEnv = {
    UNAPP_VAULT_DIR: dir,
    UNAPP_VAULT_DISABLE: "1",
  };
  assert.equal(isVaultDisabled(disabledEnv), true);
  assert.equal(saveMcpGrant("owner", "local-files", "read", false, disabledEnv), false);
  assert.equal(existsSync(dataPath), false);
});

test("W12 Host restart persistence: restores MCP read grants, invalidates one-time write tokens, erases on revoke", async (t) => {
  const outer = mkdtempSync(join(tmpdir(), "unapp-w12-host-"));
  const vaultDir = join(outer, "vault");
  const filesRoot = join(outer, "files");
  mkdirSync(join(filesRoot, "notes"), { recursive: true });
  writeFileSync(join(filesRoot, "notes", "daily.md"), "# Daily\nLine 1\n");

  const prevVaultDir = process.env.UNAPP_VAULT_DIR;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  const prevFilesRoot = process.env.UNAPP_LOCAL_FILES_ROOT;
  process.env.UNAPP_VAULT_DIR = vaultDir;
  delete process.env.UNAPP_VAULT_DISABLE;
  process.env.UNAPP_LOCAL_FILES_ROOT = filesRoot;

  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(() => {
    closeHosts();
    if (prevVaultDir === undefined) delete process.env.UNAPP_VAULT_DIR;
    else process.env.UNAPP_VAULT_DIR = prevVaultDir;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
    if (prevFilesRoot === undefined) delete process.env.UNAPP_LOCAL_FILES_ROOT;
    else process.env.UNAPP_LOCAL_FILES_ROOT = prevFilesRoot;
    rmSync(outer, { recursive: true, force: true });
  });

  const ws = randomUUID();
  const ask = (action: object, scopeKey?: string) =>
    handleMcp({ workspace: ws, action }, AbortSignal.timeout(12000), { scopeKey });

  // Connect & grant local-files and github under unified scope "owner"
  assert.equal((await ask({ op: "connect", id: "local-files" }, "owner")).problem, undefined);
  assert.equal((await ask({ op: "grant", id: "local-files", scope: "read" }, "owner")).problem, undefined);
  assert.equal((await ask({ op: "connect", id: "github" }, "owner")).problem, undefined);
  assert.equal((await ask({ op: "grant", id: "github", scope: "read" }, "owner")).problem, undefined);

  // Create a pending one-time write preview token
  const previewRes = await ask(
    {
      op: "write_preview",
      tool: "append_note",
      args: { path: "notes/daily.md", content: "- Should expire on restart" },
    },
    "owner",
  );
  assert.equal(previewRes.problem, undefined);
  const writeToken = (previewRes.value as { token: string }).token;
  assert.ok(writeToken);

  // Vault ciphertext must NOT contain the one-time write token
  const { dataPath } = resolveVaultPaths({ UNAPP_VAULT_DIR: vaultDir });
  assert.equal(readFileSync(dataPath, "utf8").includes(writeToken), false);

  // Simulate server restart: close all live hosts and clear in-memory sessions
  closeHosts();

  // After restart, status & read calls auto-restore local-files + github grants even from a different browser UUID under scope "owner"
  const otherDeviceWs = randomUUID();
  const statusAfterRestart = await handleMcp(
    { workspace: otherDeviceWs, action: { op: "status" } },
    AbortSignal.timeout(12000),
    { scopeKey: "owner" },
  );
  assert.equal(statusAfterRestart.problem, undefined);
  const statuses = statusAfterRestart.value as Array<{ id: string; connected: boolean; grant: string }>;
  assert.equal(statuses.find((x) => x.id === "local-files")?.grant, "read");
  assert.equal(statuses.find((x) => x.id === "github")?.grant, "read");

  const listAfterRestart = await handleMcp(
    { workspace: otherDeviceWs, action: { op: "call", tool: "list_files", args: {} } },
    AbortSignal.timeout(12000),
    { scopeKey: "owner" },
  );
  assert.equal(listAfterRestart.problem, undefined);
  assert.ok((listAfterRestart.value as { items: unknown[] }).items.length >= 1);

  // Pre-restart one-time write token MUST fail as expired after restart
  const confirmAfterRestart = await handleMcp(
    { workspace: ws, action: { op: "confirm", token: writeToken } },
    AbortSignal.timeout(12000),
    { scopeKey: "owner" },
  );
  assert.ok(confirmAfterRestart.problem, "One-time write token must be invalidated after restart");

  // Revoke local-files -> immediately erased from vault; after another restart it stays ungranted
  assert.equal((await ask({ op: "revoke", id: "local-files" }, "owner")).problem, undefined);
  assert.equal(getMcpGrants("owner", { UNAPP_VAULT_DIR: vaultDir })["local-files"], undefined);
  closeHosts();
  const afterRevokeRestart = await ask({ op: "call", tool: "list_files", args: {} }, "owner");
  assert.ok(afterRevokeRestart.problem, "Revoked connector must stay unauthorized after restart");
});

test("W12 Google OAuth vault persistence: restores across server restart and erases on disconnect", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "unapp-w12-google-"));
  const prevHome = process.env.HOME;
  const prevVaultDir = process.env.UNAPP_VAULT_DIR;
  const prevVaultDisable = process.env.UNAPP_VAULT_DISABLE;
  process.env.HOME = root;
  process.env.UNAPP_VAULT_DIR = join(root, "vault");
  delete process.env.UNAPP_VAULT_DISABLE;
  t.after(() => {
    resetGoogleSessions();
    process.env.HOME = prevHome;
    if (prevVaultDir === undefined) delete process.env.UNAPP_VAULT_DIR;
    else process.env.UNAPP_VAULT_DIR = prevVaultDir;
    if (prevVaultDisable === undefined) delete process.env.UNAPP_VAULT_DISABLE;
    else process.env.UNAPP_VAULT_DISABLE = prevVaultDisable;
    rmSync(root, { recursive: true, force: true });
  });

  const app = {
    client_id: "w12.apps.googleusercontent.com",
    client_secret: "secret-" + randomUUID(),
    redirect_uris: [redirect],
  };
  mkdirSync(join(root, ".config", "unapp"), { recursive: true });
  writeFileSync(
    join(root, ".config", "unapp", "google.json"),
    JSON.stringify({ web: app }),
    { mode: 0o600 },
  );

  let cookie = "";
  let loginUrl: URL;
  const issuedToken = "ya29.w12-google-" + randomUUID();
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const r = new Request(input, init);
    if (r.url === exchange) {
      const body = new URLSearchParams(await r.text());
      assert.equal(
        createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
        loginUrl.searchParams.get("code_challenge"),
      );
      return Response.json({
        access_token: issuedToken,
        token_type: "Bearer",
        scope: "https://www.googleapis.com/auth/" + products.gmail.scope,
        expires_in: 3600,
      });
    }
    if (r.url === endpoint("gmail")) {
      assert.equal(r.headers.get("authorization"), "Bearer " + issuedToken);
      const { method, params, id } = await r.json();
      const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result });
      if (method === "initialize")
        return reply({
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "gmail", version: "1" },
        });
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list")
        return reply({
          tools: [
            {
              name: products.gmail.tool,
              annotations: { readOnlyHint: true },
              inputSchema: {
                type: "object",
                properties: Object.fromEntries(fixtures.gmail.keys.map((k) => [k, {}])),
              },
            },
          ],
        });
      return reply({ content: [], structuredContent: fixtures.gmail.data });
    }
    return new Response(null, { status: 404 });
  });

  const res = {
    setHeader: (_: string, val: string) => {
      cookie = val.split(";")[0];
    },
    writeHead: () => {},
    end: () => {},
  } as unknown as ServerResponse;

  const loginReply = await google(
    { headers: {} } as IncomingMessage,
    res,
    { op: "login", service: "gmail" },
    AbortSignal.timeout(5000),
  );
  loginUrl = new URL(loginReply.login!);
  const state = loginUrl.searchParams.get("state")!;
  await callback(
    {
      url: "/api/google/callback?code=code123&state=" + state,
      headers: { cookie },
    } as IncomingMessage,
    res,
  );

  // Simulate server restart: clear in-memory Google sessions
  resetGoogleSessions();

  // Next request with same cookie auto-hydrates token from encrypted vault!
  const afterRestart = await google(
    { headers: { cookie } } as IncomingMessage,
    res,
    { op: "invites" },
    AbortSignal.timeout(5000),
  );
  assert.equal(afterRestart.list.find((x) => x.service === "gmail")?.state, "connected");
  assert.equal(afterRestart.grid?.rows.length, 2);

  // Disconnect immediately erases from vault
  await google(
    { headers: { cookie } } as IncomingMessage,
    res,
    { op: "disconnect", service: "gmail" },
    AbortSignal.timeout(5000),
  );
  resetGoogleSessions();
  const afterDisconnect = await google(
    { headers: { cookie } } as IncomingMessage,
    res,
    { op: "invites" },
    AbortSignal.timeout(5000),
  );
  assert.ok(afterDisconnect.message);
  assert.equal(afterDisconnect.list.find((x) => x.service === "gmail")?.authorized, false);
  assert.ok(product.options.includes("gmail"));
});

test("W12 accessAuth: loopback zero-friction, fail-closed non-loopback, cookie signing, rate limit, unified scope", () => {
  // 1. Loopback default mode
  const loopbackEnv: NodeJS.ProcessEnv = {};
  assert.equal(isAccessAuthRequired(loopbackEnv), false);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("0.0.0.0"), false);
  assert.equal(isLoopbackHost("100.64.12.5"), false);
  assert.doesNotThrow(() => assertAccessPolicy(loopbackEnv, "127.0.0.1"));

  // 2. Fail-closed when binding non-loopback without UNAPP_ACCESS_TOKEN
  assert.throws(
    () => assertAccessPolicy({ UNAPP_BIND_HOST: "0.0.0.0" }),
    AccessAuthConfigError,
  );
  assert.throws(
    () => assertAccessPolicy({ UNAPP_BIND_HOST: "100.64.5.9" }),
    AccessAuthConfigError,
  );
  assert.throws(
    () => assertAccessPolicy({}, true),
    AccessAuthConfigError,
  );

  // 3. Protected mode with UNAPP_ACCESS_TOKEN
  const token = "w12-personal-passphrase-98765";
  const protectedEnv: NodeJS.ProcessEnv = {
    UNAPP_BIND_HOST: "0.0.0.0",
    UNAPP_ACCESS_TOKEN: token,
    UNAPP_ALLOWED_ORIGINS: "https://mac.tailnet.ts.net",
  };
  assert.doesNotThrow(() => assertAccessPolicy(protectedEnv, "0.0.0.0"));
  assert.equal(isAccessAuthRequired(protectedEnv), true);

  // Host & Origin checks allow LAN / Tailscale / allowed origins, reject evil origins
  assert.equal(isAllowedRequestHost("192.168.1.20:4217", protectedEnv), true);
  assert.equal(isAllowedRequestHost("100.88.1.5:4217", protectedEnv), true);
  assert.equal(isAllowedRequestHost("mac.tailnet.ts.net:4217", protectedEnv), true);
  assert.equal(isAllowedRequestHost("evil.example:4217", protectedEnv), false);
  assert.equal(
    isAllowedRequestOrigin("http://100.88.1.5:4217", "100.88.1.5:4217", protectedEnv),
    true,
  );
  assert.equal(
    isAllowedRequestOrigin("https://evil.example", "100.88.1.5:4217", protectedEnv),
    false,
  );
  assert.equal(
    allowedAuth(
      {
        url: "/api/auth/status",
        method: "GET",
        headers: { host: "100.88.1.5:4217" },
      },
      protectedEnv,
    ),
    true,
  );
  assert.equal(
    allowedWorkspace(
      {
        url: "/api/workspace/status",
        method: "GET",
        headers: { host: "100.88.1.5:4217" },
      },
      protectedEnv,
    ),
    true,
  );
  assert.equal(
    allowedRuntimeSettings(
      {
        url: "/api/runtime/settings",
        method: "GET",
        headers: {
          host: "100.88.1.5:4217",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
        },
      },
      protectedEnv,
    ),
    true,
  );
  assert.equal(
    allowed(
      {
        url: "/api/status",
        method: "POST",
        headers: {
          host: "100.88.1.5:4217",
          origin: "https://evil.example",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
          "content-type": "application/json",
          "content-length": "2",
        },
      },
      protectedEnv,
    ),
    false,
  );

  // 4. Login, timing-safe check, rate limit, HttpOnly cookie, tamper rejection, logout revocation
  const mgr = new AccessAuthManager({ maxAttempts: 3, windowMs: 60_000 });
  const fakeReq = { headers: {}, socket: { remoteAddress: "100.88.1.9" } };
  assert.equal(mgr.isAuthenticated(fakeReq, protectedEnv), false);

  const bad1 = mgr.login(fakeReq, "wrong-1", protectedEnv, 1000);
  const bad2 = mgr.login(fakeReq, "wrong-2", protectedEnv, 1100);
  const bad3 = mgr.login(fakeReq, "wrong-3", protectedEnv, 1200);
  assert.equal(bad1.ok, false);
  assert.equal(bad1.status, 401);
  assert.equal(bad2.status, 401);
  assert.equal(bad3.status, 401);

  const limited = mgr.login(fakeReq, token, protectedEnv, 1300);
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 429);

  // After rate limit window expires, valid token succeeds and issues HttpOnly cookie
  const good = mgr.login(fakeReq, token, protectedEnv, 65_000);
  assert.equal(good.ok, true);
  if (!good.ok) throw new Error("expected login success");
  assert.match(good.cookie, /^unapp_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=/);

  const cookieHeader = good.cookie.split(";")[0];
  assert.equal(
    mgr.isAuthenticated({ headers: { cookie: cookieHeader } }, protectedEnv, 66_000),
    true,
  );

  // Tampering signature fails
  const tamperedCookie = cookieHeader.slice(0, -2) + (cookieHeader.endsWith("aa") ? "bb" : "aa");
  assert.equal(
    mgr.isAuthenticated({ headers: { cookie: tamperedCookie } }, protectedEnv, 66_000),
    false,
  );

  // Logout revokes session so replaying the old cookie fails immediately
  const cleared = mgr.logout({ headers: { cookie: cookieHeader } }, 66_500);
  assert.match(cleared, /Max-Age=0/);
  assert.equal(
    mgr.isAuthenticated({ headers: { cookie: cookieHeader } }, protectedEnv, 66_600),
    false,
  );

  // 5. Unified workspace scope & SQLite sanitization guard
  assert.equal(resolveEffectiveWorkspaceScope(protectedEnv, false), null);
  assert.equal(resolveEffectiveWorkspaceScope(protectedEnv, true), "owner");
  assert.equal(
    resolveEffectiveWorkspaceScope({ UNAPP_WORKSPACE_SCOPE: "family-mac" }, false),
    "family-mac",
  );
  const sanitized = sanitizeWorkspacePayload({
    tasks: [],
    events: [],
    UNAPP_ACCESS_TOKEN: token,
    unapp_session: cookieHeader,
    vaultKey: "deadbeef",
  });
  assert.equal("UNAPP_ACCESS_TOKEN" in sanitized, false);
  assert.equal("unapp_session" in sanitized, false);
  assert.equal("vaultKey" in sanitized, false);
});

test("W12 pinnedRefresh: fingerprints, unread +N badge, clear on open, visibility gate, re-entrancy & fault isolation", async () => {
  const ws = blankWorkspace();
  const compiled = compileArchetype(
    makeArchetypeSelection({ id: "inbox", title: "Files", params: { preset: "general" } }),
    "en",
  );
  install(ws, compiled.spec, "MCP · local-files", undefined, "Files", "demo");
  const task1 = ws.tasks[0] as MiniTask;
  task1.surface = compile(task1.id, compiled.spec);
  task1.pin = { kind: "app" };
  task1.mcpConnector = {
    service: "local-files",
    tool: "list_files",
    datasetId: "mcp:local-files:list_files",
    mode: "sample",
  };
  const initialRows: Row[] = [
    { id: "r1", values: { subject: "README.md", summary: "100 B" } },
    { id: "r2", values: { subject: "notes/todo.md", summary: "200 B" } },
  ];
  hydrateMiniMcpDataset(task1, {
    datasetId: "mcp:local-files:list_files",
    source: "mcp:local-files:list_files",
    capability: "local-files",
    rows: initialRows,
    readKey: "lf-1",
    schemaKind: "workspaceFiles",
  });

  // Default interval is off -> shouldAutoRefreshPin is false
  assert.equal(shouldAutoRefreshPin(task1, Date.now(), "visible"), false);

  // Set interval to 1m -> establishes baseline hashes without storing plaintext
  setPinnedRefreshInterval(task1, "1m");
  const serializedMeta = JSON.stringify(task1.pin.refresh);
  assert.equal(serializedMeta.includes("README.md"), false);
  assert.equal(serializedMeta.includes("notes/todo.md"), false);

  // Hidden tab MUST skip auto refresh
  assert.equal(shouldAutoRefreshPin(task1, Date.now() + 120_000, "hidden"), false);
  // Visible tab after interval elapsed MUST trigger auto refresh
  assert.equal(shouldAutoRefreshPin(task1, Date.now() + 120_000, "visible"), true);

  // Diff detection: +1 added, +1 modified => changedCount = 2
  const updatedRows: Row[] = [
    { id: "r1", values: { subject: "README.md", summary: "150 B (edited)" } },
    { id: "r2", values: { subject: "notes/todo.md", summary: "200 B" } },
    { id: "r3", values: { subject: "notes/new.md", summary: "50 B" } },
  ];
  const fp1 = computeRowFingerprints(initialRows);
  const fp2 = computeRowFingerprints(updatedRows);
  const diff = diffRowFingerprints(fp1.rowHashes, fp2.rowHashes);
  assert.equal(diff.changed, true);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.modifiedCount, 1);
  assert.equal(diff.changedCount, 2);

  // Second pinned task to test partial fault tolerance & re-entrancy
  install(ws, compiled.spec, "MCP · github", undefined, "Issues", "demo");
  const task2 = ws.tasks[0] as MiniTask;
  task2.surface = compile(task2.id, compiled.spec);
  task2.pin = { kind: "app" };
  task2.mcpConnector = {
    service: "github",
    tool: "list_issues",
    datasetId: "mcp:github:list_issues",
    mode: "mock",
    repo: "unapp-dev/unapp",
  };
  hydrateMiniMcpDataset(task2, {
    datasetId: "mcp:github:list_issues",
    source: "mcp:github:list_issues",
    capability: "github",
    rows: [],
    readKey: "gh-1",
    schemaKind: "githubItems",
  });

  const coord = new PinnedRefreshCoordinator();
  let calls = 0;
  const fetcher = async (t: MiniTask) => {
    calls++;
    await new Promise((r) => setTimeout(r, 25));
    if (t.id === task2.id) throw new Error("github_offline");
    return { rows: updatedRows };
  };

  // Start two overlapping batch calls -> second must be blocked by re-entrancy lock
  const [batchA, batchB] = await Promise.all([
    coord.refreshBatch([task1, task2], fetcher, () => "2026-12-24T10:00:00.000Z"),
    coord.refreshBatch([task1, task2], fetcher, () => "2026-12-24T10:00:00.000Z"),
  ]);
  assert.equal(calls, 2);
  assert.equal(batchB.length, 0);
  assert.equal(batchA.length, 2);
  const o1 = batchA.find((o) => o.taskId === task1.id)!;
  const o2 = batchA.find((o) => o.taskId === task2.id)!;
  assert.equal(o1.ok, true);
  assert.equal(o2.ok, false);

  // Apply to inactive task1 -> unread badge +2
  const unread = applyPinnedRefreshOutcome(task1, o1, false);
  assert.equal(unread?.changed, true);
  assert.equal(unread?.count, 2);

  // Opening task1 captures new baseline -> subsequent identical refresh yields 0 unread
  capturePinnedBaseline(task1);
  const afterRead = applyPinnedRefreshOutcome(task1, o1, false);
  assert.equal(afterRead?.changed, false);
  assert.equal(afterRead?.count, 0);
});

test("W12 macos-service.mjs: dry-run plist rendering, zero hardcoded user paths, tailscale reminder, injection guard", (t) => {
  // Template file must not leak any personal absolute path
  const rawTemplate = readFileSync(TEMPLATE_PATH, "utf8");
  assert.equal(/\/Users\/|\/home\//.test(rawTemplate), false);

  const tmp = mkdtempSync(join(tmpdir(), "unapp-w12-plist-"));
  const outPlist = join(tmp, "com.unapp.test.plist");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const rendered = renderLaunchAgentPlist({
    label: "com.unapp.test",
    host: "127.0.0.1",
    port: 4217,
    repoDir: "/opt/unapp",
    nodeBin: "/opt/homebrew/bin/node",
    home: tmp,
    vaultDir: join(tmp, "vault"),
    workspaceDb: join(tmp, "workspace.sqlite"),
    envPath: `${tmp}:/tmp/ephemeral-bin:/nonexistent-unapp-dir`,
  });
  assert.ok(rendered.xml.includes("<string>com.unapp.test</string>"));
  assert.ok(rendered.xml.includes("<string>/opt/unapp</string>"));
  assert.ok(rendered.xml.includes(`<key>HOME</key>\n    <string>${tmp}</string>`));
  assert.ok(rendered.options.pathEnv.includes(join(tmp, ".local", "bin")));
  assert.ok(!rendered.options.pathEnv.includes("/tmp/ephemeral-bin"));
  assert.ok(!rendered.options.pathEnv.includes("/nonexistent-unapp-dir"));
  assert.ok(rendered.xml.includes("<key>UNAPP_VAULT_DIR</key>"));
  assert.ok(rendered.xml.includes("<key>UNAPP_WORKSPACE_DB</key>"));
  assert.ok(rendered.xml.includes("<integer>63</integer>"));
  assert.equal(rendered.options.needsAccessTokenWarning, false);

  // buildLaunchAgentPath dynamically merges valid CLI dirs while dropping ephemeral/missing dirs
  const mergedPath = buildLaunchAgentPath(
    "/opt/node/bin",
    "/opt/userhome",
    "/opt/custom-cli/bin:/tmp/ephemeral-bin:/opt/missing/bin:/opt/app/node_modules/.bin",
    (p) => p === "/opt/custom-cli/bin",
  );
  assert.ok(mergedPath.startsWith("/opt/node/bin:/opt/userhome/.local/bin:/opt/custom-cli/bin:"));
  assert.ok(!mergedPath.includes("/tmp/ephemeral-bin"));
  assert.ok(!mergedPath.includes("/opt/missing/bin"));
  assert.ok(!mergedPath.includes("node_modules/.bin"));

  // Default LaunchAgent pins workspace DB into $HOME/.config/unapp/workspace.sqlite
  const defaultRendered = renderLaunchAgentPlist({
    repoDir: "/opt/unapp",
    nodeBin: "/opt/homebrew/bin/node",
    home: tmp,
    envPath: "",
  });
  assert.equal(
    defaultRendered.options.extraEnv.UNAPP_WORKSPACE_DB,
    join(tmp, ".config", "unapp", "workspace.sqlite"),
  );
  assert.ok(defaultRendered.options.pathEnv.startsWith("/opt/homebrew/bin:"));
  assert.ok(defaultRendered.options.pathEnv.includes(join(tmp, ".local", "bin")));

  // Tailscale mode triggers security reminder and sets default owner scope
  const tsRendered = renderLaunchAgentPlist({
    tailscale: true,
    repoDir: "/opt/unapp",
    nodeBin: "/opt/homebrew/bin/node",
    home: tmp,
  });
  assert.equal(tsRendered.options.needsAccessTokenWarning, true);
  assert.equal(tsRendered.options.extraEnv.UNAPP_WORKSPACE_SCOPE, "owner");

  // CLI --dry-run --out writes 0600 valid plist file without touching ~/Library/LaunchAgents
  execFileSync(
    process.execPath,
    [
      "scripts/macos-service.mjs",
      "print",
      "--dry-run",
      "--out",
      outPlist,
      "--label",
      "com.unapp.test",
      "--log-dir",
      join(tmp, "logs"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(existsSync(outPlist), true);
  assert.equal(statSync(outPlist).mode & 0o777, 0o600);
  const plistText = readFileSync(outPlist, "utf8");
  assert.ok(plistText.startsWith('<?xml version="1.0"'));
  if (process.platform === "darwin") {
    execFileSync("plutil", ["-lint", outPlist], { stdio: "pipe" });
  }

  // Reject dangerous path / XML / shell injection inputs
  for (const badOpts of [
    { repoDir: "relative/path" },
    { repoDir: "/tmp/bad<tag>" },
    { repoDir: "/tmp/bad\ninject" },
    { nodeBin: "/usr/bin/node$(whoami)" },
    { label: "../escape" },
    { port: 80 },
    { host: "127.0.0.1;rm -rf /" },
  ]) {
    assert.throws(() => validateServiceOptions(badOpts));
  }
  assert.throws(() => parseServiceCliArgs(["print", "--unknown-flag"]));
});
