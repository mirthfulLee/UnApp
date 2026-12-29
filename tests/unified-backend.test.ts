import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildSandboxedEnv,
  classifyCliFailure,
  createIsolatedCwd,
  runSandboxedProbe,
  sanitizeStderr,
} from "../bridge/sandboxRunner.ts";
import { getAcpDialect } from "../bridge/acpDialect.ts";
import { checkAgyAcpSupport } from "../bridge/antigravity.ts";
import {
  buildAppServerArgs,
  buildDeniedServerResponse,
  executeCodexAppServer,
  streamCodexAppServer,
} from "../bridge/codexAppServer.ts";
import { BridgeError, client as codexClient } from "../bridge/codex.ts";
import {
  AGENT_CATALOG,
  activeAgentId,
  activeProviderId,
  allProviderStatuses,
  createCodexProvider,
  normalizeAgentId,
  probeUnifiedAgentCatalog,
  readAgUiConfig,
  resolveAgentProvider,
} from "../bridge/providers/index.ts";
import {
  migrateRuntimeConfig,
  readRuntimeConfig,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import { statuses, type Command } from "../src/protocol.ts";
import type { StreamEvent } from "../src/ui/stream.ts";

const MOCK_CODEX_APP_SERVER = resolve("tests/fixtures/mockCodexAppServer.mjs");
const BASE_COMMAND: Command = {
  provider: "codex",
  lang: "en",
  text: "Build a sprint tracker",
  today: "2026-12-25",
  activePlan: null,
  activeList: null,
  plans: [],
  lists: [],
};

function makeTmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 1500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isPidAlive(pid);
}

/**
 * Create a tiny executable wrapper script that invokes mockCodexAppServer.mjs
 * with fixed env variables (since sandboxed env intentionally strips custom env keys).
 */
function createMockCodexWrapper(
  dir: string,
  opts: { mode: string; auditPath?: string; macMcp?: boolean },
): string {
  const wrapper = join(dir, `mock-codex-${opts.mode}.mjs`);
  writeFileSync(
    wrapper,
    `#!/usr/bin/env node
import { spawn } from "node:child_process";
const child = spawn(
  process.execPath,
  [${JSON.stringify(MOCK_CODEX_APP_SERVER)}, ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      MOCK_CODEX_MODE: ${JSON.stringify(opts.mode)},
      MOCK_CODEX_AUDIT: ${JSON.stringify(opts.auditPath ?? "")},
      MOCK_CODEX_MAC_MCP: ${JSON.stringify(opts.macMcp ? "1" : "0")},
    },
  },
);
child.on("exit", (code, sig) => {
  if (sig) process.kill(process.pid, sig);
  process.exit(code ?? 1);
});
`,
    { mode: 0o755 },
  );
  chmodSync(wrapper, 0o755);
  return wrapper;
}

test("Unified Agent Catalog has zero duplicate agents, clear categories, and explicit capabilities", () => {
  const ids = AGENT_CATALOG.map((e) => e.id);
  const uniqueIds = new Set(ids);
  assert.equal(ids.length, uniqueIds.size, "Catalog IDs must be strictly unique");
  assert.equal(ids.length, 19);

  // Zero duplicate Codex / Antigravity / Claude entries
  assert.equal(
    AGENT_CATALOG.filter((e) => /codex/i.test(e.id)).length,
    1,
    "Codex must appear exactly once",
  );
  assert.equal(
    AGENT_CATALOG.filter((e) => /antigravity/i.test(e.id)).length,
    1,
    "Antigravity must appear exactly once",
  );
  assert.equal(
    AGENT_CATALOG.filter((e) => /claude/i.test(e.id)).length,
    1,
    "Claude Code must appear exactly once",
  );

  // Verify categories
  const subs = AGENT_CATALOG.filter((e) => e.category === "subscription");
  const protos = AGENT_CATALOG.filter((e) => e.category === "protocol");
  const demos = AGENT_CATALOG.filter((e) => e.category === "demo");
  assert.equal(subs.length, 15);
  assert.deepEqual(
    protos.map((p) => p.id),
    ["openai-compatible", "ag-ui", "acp-custom"],
  );
  assert.deepEqual(
    demos.map((d) => d.id),
    ["demo-stream"],
  );

  // Verify MiMo Code is included alongside all curated subscription agents
  assert.ok(subs.some((s) => s.id === "mimo-code"));

  // Explicit capabilities & transports on every entry
  for (const entry of AGENT_CATALOG) {
    assert.ok(entry.transports.length >= 1);
    assert.equal(typeof entry.capabilities.streaming, "boolean");
    assert.equal(typeof entry.capabilities.jsonSchema, "boolean");
    assert.equal(typeof entry.capabilities.attachments, "boolean");
    assert.ok(
      ["protocol", "sandbox", "endpoint", "offline"].includes(
        entry.capabilities.readOnlyIsolation,
      ),
    );
  }

  // Legacy aliases normalize cleanly
  assert.equal(normalizeAgentId("antigravity-acp"), "antigravity");
  assert.equal(normalizeAgentId("claude-acp"), "claude");
  assert.equal(normalizeAgentId("codex-acp"), "codex");
  assert.equal(normalizeAgentId("amp-acp"), "amp");
  assert.equal(normalizeAgentId("custom"), "acp-custom");
  assert.equal(normalizeAgentId("custom-acp"), "acp-custom");
});

test("Shared sandboxRunner enforces minimal env allowlist, secret stderr redaction, temp cwd cleanup, and probe limits", async () => {
  const env = buildSandboxedEnv("/usr/local/bin/demo", {
    platform: "darwin",
    home: "/tmp/sandbox-home",
    env: {
      PATH: "/usr/bin",
      OPENAI_API_KEY: "sk-must-not-leak-1234567890",
      GITHUB_TOKEN: "ghp_mustnotleak1234567890",
      UNAPP_ACCESS_TOKEN: "secret-access",
    },
  });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH"]);
  assert.ok(!JSON.stringify(env).includes("sk-must-not-leak"));

  const redacted = sanitizeStderr(
    "Auth error: Bearer supersecrettoken12345 sk-abcdef1234567890 ghp_1234567890abcd\x00\x07",
    200,
  );
  assert.ok(!redacted.includes("supersecrettoken12345"));
  assert.ok(!redacted.includes("sk-abcdef1234567890"));
  assert.ok(!redacted.includes("ghp_1234567890abcd"));
  assert.ok(redacted.includes("[REDACTED]"));

  assert.equal(classifyCliFailure("HTTP 429 rate limit exceeded"), "limit");
  assert.equal(classifyCliFailure("401 Unauthorized login required"), "login");
  assert.equal(classifyCliFailure("unknown crash"), "failed");

  const isolated = await createIsolatedCwd("unapp-sandbox-test-");
  assert.equal(existsSync(isolated.cwd), true);
  await isolated.cleanup();
  assert.equal(existsSync(isolated.cwd), false);

  const probe = await runSandboxedProbe({
    executable: process.execPath,
    args: ["-e", "console.log('ok-probe')"],
    env: buildSandboxedEnv(process.execPath),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(probe.ok, true);
  if (probe.ok) {
    assert.equal(probe.code, 0);
    assert.equal(probe.stdout.trim(), "ok-probe");
  }
});

test("AcpDialect antigravity launch spec adds sandbox flags and classifies verification/quota notices", () => {
  const dialect = getAcpDialect("antigravity");
  const args = dialect.prepareLaunchArgs?.(["acp"], {}) ?? [];
  assert.deepEqual(args, ["acp", "--stdio", "--sandbox", "--disable-telemetry"]);
  // Idempotent if already provided
  assert.deepEqual(dialect.prepareLaunchArgs?.(args, {}), args);

  assert.equal(dialect.classifyError?.("Verification required to continue"), "login");
  assert.equal(dialect.classifyError?.("Media budget quota exhausted"), "limit");
  assert.equal(dialect.classifyError?.("unexpected failure"), "failed");
});

test("Backwards-compatible runtime.json migration maps legacy configs losslessly without breaking 0600 permissions", () => {
  // Pure in-memory migration checks
  const legacyAgUi = migrateRuntimeConfig({
    activeProvider: "antigravity",
    antigravity: {
      mode: "ag-ui",
      endpointUrl: "http://127.0.0.1:8009/agentic_chat",
      authToken: "tok-legacy-agui",
    },
  });
  assert.equal(legacyAgUi.activeAgentId, "ag-ui");
  assert.equal(legacyAgUi.agUi?.endpointUrl, "http://127.0.0.1:8009/agentic_chat");
  assert.equal(legacyAgUi.agUi?.authToken, "tok-legacy-agui");

  const legacyAgCli = migrateRuntimeConfig({
    activeProvider: "antigravity",
    antigravity: { mode: "cli", model: "gemini-4-neon" },
  });
  assert.equal(legacyAgCli.activeAgentId, "antigravity");

  const legacyAcpClaude = migrateRuntimeConfig({
    activeProvider: "acp",
    acp: { agentId: "claude-acp", model: "sonnet" },
  });
  assert.equal(legacyAcpClaude.activeAgentId, "claude");

  const legacyAcpCustom = migrateRuntimeConfig({
    activeProvider: "acp",
    acp: {
      agentId: "custom",
      customCommand: "/usr/local/bin/my-acp",
      customArgs: ["--acp"],
    },
  });
  assert.equal(legacyAcpCustom.activeAgentId, "acp-custom");
  assert.equal(legacyAcpCustom.customAcp?.command, "/usr/local/bin/my-acp");
  assert.deepEqual(legacyAcpCustom.customAcp?.args, ["--acp"]);

  // On-disk legacy runtime.json read & update preserving 0600
  const tmp = makeTmpDir("unapp-migrate-");
  const cfgPath = join(tmp, "runtime.json");
  try {
    writeFileSync(
      cfgPath,
      JSON.stringify({
        activeProvider: "antigravity",
        antigravity: {
          mode: "ag-ui",
          endpointUrl: "http://127.0.0.1:18009/agentic_chat",
          authToken: "secret-migrated-tok",
        },
      }),
      { mode: 0o600 },
    );
    const env: NodeJS.ProcessEnv = { UNAPP_RUNTIME_CONFIG: cfgPath };
    assert.equal(activeAgentId(env), "ag-ui");
    assert.equal(readAgUiConfig(env).endpointUrl, "http://127.0.0.1:18009/agentic_chat");
    assert.equal(readAgUiConfig(env).authToken, "secret-migrated-tok");

    // Switching via new unified activeAgentId keeps activeProvider synced
    updateRuntimeSettings({ activeAgentId: "claude" }, env);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    assert.equal(activeAgentId(env), "claude");
    assert.equal(activeProviderId(env), "acp");
    assert.equal(readRuntimeConfig(env).acp?.agentId, "claude-acp");
    assert.equal(resolveAgentProvider("ag-ui", env).id, "ag-ui");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Offline mock codex app-server: handshake, true incremental delta streaming, usage, approval denial, abort cleanup, and MCP isolation", async () => {
  const tmp = makeTmpDir("unapp-codex-appserver-test-");
  const auditStream = join(tmp, "audit-stream.json");
  const auditApproval = join(tmp, "audit-approval.json");
  const auditAbort = join(tmp, "audit-abort.json");

  try {
    // 0. Args & fail-closed denial helpers
    const appArgs = buildAppServerArgs(["node_repl", "cua_repl"]);
    assert.equal(appArgs[0], "app-server");
    assert.equal(appArgs[1], "--stdio");
    assert.ok(appArgs.includes("mcp_servers.node_repl.enabled=false"));
    assert.ok(appArgs.includes("mcp_servers.cua_repl.enabled=false"));

    assert.deepEqual(
      buildDeniedServerResponse(7, "item/commandExecution/requestApproval"),
      { jsonrpc: "2.0", id: 7, result: { decision: "decline" } },
    );
    assert.deepEqual(
      buildDeniedServerResponse(8, "item/fileChange/requestApproval"),
      { jsonrpc: "2.0", id: 8, result: { decision: "decline" } },
    );
    assert.deepEqual(
      buildDeniedServerResponse(9, "item/permissions/requestApproval"),
      { jsonrpc: "2.0", id: 9, result: { permissions: {}, scope: "turn" } },
    );
    assert.deepEqual(
      buildDeniedServerResponse(10, "item/tool/call"),
      { jsonrpc: "2.0", id: 10, result: { contentItems: [], success: false } },
    );

    // 1. True incremental streaming into StreamOpCollector + usage + sandbox isolation
    const streamBin = createMockCodexWrapper(tmp, {
      mode: "stream",
      auditPath: auditStream,
    });
    const events: StreamEvent[] = [];
    const opTimes: number[] = [];
    let reportedUsage = "";

    await streamCodexAppServer(
      BASE_COMMAND,
      {
        runId: "codex-as-1",
        surfaceId: "00000000-0000-4000-8000-000000000021",
        baseRevision: 0,
        lang: "en",
      },
      (ev) => {
        events.push(ev);
        if (ev.type === "op") opTimes.push(Date.now());
      },
      AbortSignal.timeout(10000),
      (u) => {
        reportedUsage = u;
      },
      {
        executable: streamBin,
        environment: buildSandboxedEnv(streamBin),
        skipMcpAccessCheck: true,
        disabledMcpServers: ["node_repl"],
      },
    );

    assert.equal(events[0]?.type, "start");
    assert.equal(events.filter((e) => e.type === "op").length, 4);
    assert.equal(events.at(-1)?.type, "commit");
    assert.ok(
      opTimes[opTimes.length - 1] - opTimes[0] >= 30,
      "Expected true incremental op arrival from codex app-server deltas",
    );
    assert.deepEqual(JSON.parse(reportedUsage), {
      input_tokens: 120,
      output_tokens: 55,
      cached_input_tokens: 40,
    });

    const audit = JSON.parse(readFileSync(auditStream, "utf8"));
    assert.equal(audit.initialized, true);
    assert.equal(audit.initializedNotification, true);
    assert.equal(audit.threadStartParams.sandbox, "read-only");
    assert.equal(audit.threadStartParams.approvalPolicy, "never");
    assert.equal(audit.threadStartParams.ephemeral, true);
    assert.equal(audit.turnStartParams.approvalPolicy, "never");
    assert.deepEqual(audit.turnStartParams.sandboxPolicy, {
      type: "readOnly",
      networkAccess: false,
    });
    assert.ok(audit.argv.includes("mcp_servers.node_repl.enabled=false"));
    assert.ok(audit.cwd.includes("unapp-codex-stream-"));
    assert.equal(existsSync(audit.cwd), false, "Isolated temp cwd must be removed");
    assert.equal(await waitForPidExit(audit.pid), true, "app-server process must exit cleanly");

    // 2. Fail-closed denial of server-initiated approval / permission / tool requests
    const approvalBin = createMockCodexWrapper(tmp, {
      mode: "approval-probe",
      auditPath: auditApproval,
    });
    const deniedMethods: string[] = [];
    const approvalEvents: StreamEvent[] = [];
    await streamCodexAppServer(
      BASE_COMMAND,
      {
        runId: "codex-as-2",
        surfaceId: "00000000-0000-4000-8000-000000000022",
        baseRevision: 0,
        lang: "en",
      },
      (ev) => approvalEvents.push(ev),
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: approvalBin,
        environment: buildSandboxedEnv(approvalBin),
        skipMcpAccessCheck: true,
        onApprovalDenied: (ev) => deniedMethods.push(ev.method),
      },
    );
    assert.deepEqual(deniedMethods, [
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
      "item/tool/call",
    ]);
    const apAudit = JSON.parse(readFileSync(auditApproval, "utf8"));
    assert.deepEqual(apAudit.approvalResponses.commandExecution.result, {
      decision: "decline",
    });
    assert.deepEqual(apAudit.approvalResponses.fileChange.result, {
      decision: "decline",
    });
    assert.deepEqual(apAudit.approvalResponses.permissions.result, {
      permissions: {},
      scope: "turn",
    });
    assert.deepEqual(apAudit.approvalResponses.toolCall.result, {
      contentItems: [],
      success: false,
    });
    assert.equal(approvalEvents.at(-1)?.type, "commit");

    // 3. Unauthorized completed tool item fails closed with invalid
    const toolItemBin = createMockCodexWrapper(tmp, { mode: "tool-item" });
    await assert.rejects(
      () =>
        streamCodexAppServer(
          BASE_COMMAND,
          {
            runId: "codex-as-3",
            surfaceId: "00000000-0000-4000-8000-000000000023",
            baseRevision: 0,
            lang: "en",
          },
          () => {},
          AbortSignal.timeout(8000),
          undefined,
          {
            executable: toolItemBin,
            environment: buildSandboxedEnv(toolItemBin),
            skipMcpAccessCheck: true,
          },
        ),
      (err: unknown) => err instanceof BridgeError && err.code === "invalid",
    );

    // 4. Structured sync executeCodexAppServer passes outputSchema and returns validated intent
    const intentBin = createMockCodexWrapper(tmp, { mode: "intent" });
    const syncRes = await executeCodexAppServer(
      BASE_COMMAND,
      AbortSignal.timeout(8000),
      undefined,
      {
        executable: intentBin,
        environment: buildSandboxedEnv(intentBin),
        skipMcpAccessCheck: true,
      },
    );
    assert.deepEqual(syncRes, { intent: { action: "option", option: 2 } });

    // 5. Rate-limit error and crash classification
    const limitBin = createMockCodexWrapper(tmp, { mode: "error-limit" });
    await assert.rejects(
      () =>
        executeCodexAppServer(BASE_COMMAND, AbortSignal.timeout(8000), undefined, {
          executable: limitBin,
          environment: buildSandboxedEnv(limitBin),
          skipMcpAccessCheck: true,
        }),
      (err: unknown) => err instanceof BridgeError && err.code === "limit",
    );

    const crashBin = createMockCodexWrapper(tmp, { mode: "crash" });
    await assert.rejects(
      () =>
        executeCodexAppServer(BASE_COMMAND, AbortSignal.timeout(8000), undefined, {
          executable: crashBin,
          environment: buildSandboxedEnv(crashBin),
          skipMcpAccessCheck: true,
        }),
      (err: unknown) => err instanceof BridgeError && err.code === "failed",
    );

    // 6. AbortSignal sends turn/interrupt and SIGKILLs process group with zero zombies
    const abortBin = createMockCodexWrapper(tmp, {
      mode: "hang",
      auditPath: auditAbort,
    });
    const ac = new AbortController();
    const abortEvents: StreamEvent[] = [];
    await streamCodexAppServer(
      BASE_COMMAND,
      {
        runId: "codex-as-abort",
        surfaceId: "00000000-0000-4000-8000-000000000024",
        baseRevision: 0,
        lang: "en",
      },
      (ev) => {
        abortEvents.push(ev);
        if (ev.type === "op") ac.abort();
      },
      ac.signal,
      undefined,
      {
        executable: abortBin,
        environment: buildSandboxedEnv(abortBin),
        skipMcpAccessCheck: true,
      },
    );
    assert.equal(abortEvents.some((e) => e.type === "op"), true);
    assert.equal(abortEvents.some((e) => e.type === "commit"), false);
    await new Promise((r) => setTimeout(r, 120));
    const abAudit = JSON.parse(readFileSync(auditAbort, "utf8"));
    assert.equal(abAudit.interruptReceived, true);
    assert.equal(
      await waitForPidExit(abAudit.pid),
      true,
      "Aborted codex app-server must not remain alive",
    );
    assert.equal(existsSync(abAudit.cwd), false, "Aborted temp cwd must be removed");

    // 7. Codex provider with macOS MCP discovery disables node_repl end-to-end
    const origExe = codexClient.executable;
    const origEnv = codexClient.environment;
    const macMcpBin = createMockCodexWrapper(tmp, {
      mode: "intent",
      macMcp: true,
    });
    try {
      codexClient.executable = macMcpBin;
      codexClient.environment = buildSandboxedEnv(macMcpBin);
      const provider = createCodexProvider({
        executable: macMcpBin,
        environment: buildSandboxedEnv(macMcpBin),
        platform: "macos",
      });
      assert.equal(provider.capabilities.streamingOps, true);
      const macIntent = await executeCodexAppServer(
        BASE_COMMAND,
        AbortSignal.timeout(8000),
        undefined,
        {
          executable: macMcpBin,
          environment: buildSandboxedEnv(macMcpBin),
          platform: "macos",
        },
      );
      assert.deepEqual(macIntent, { intent: { action: "option", option: 2 } });

      // Linux stays fail-closed when MCP servers are enabled
      await assert.rejects(
        () =>
          executeCodexAppServer(BASE_COMMAND, AbortSignal.timeout(8000), undefined, {
            executable: macMcpBin,
            environment: buildSandboxedEnv(macMcpBin),
            platform: "linux",
          }),
        (err: unknown) => err instanceof BridgeError && err.code === "unavailable",
      );
    } finally {
      codexClient.executable = origExe;
      codexClient.environment = origEnv;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Unified status probe validates /api/status agents[] schema and probes host CLIs with zero inference", async () => {
  // Default product mode exposes 18 real backends (zero demo-stream)
  const statusPayload = await allProviderStatuses(AbortSignal.timeout(10000));
  assert.equal(statusPayload.agents.length, 18);

  const uniqueAgentIds = new Set(statusPayload.agents.map((a) => a.id));
  assert.equal(uniqueAgentIds.size, 18);
  assert.equal(uniqueAgentIds.has("demo-stream"), false);

  // Validate strictly against src/protocol.ts statuses schema
  const parsed = statuses.safeParse(statusPayload);
  assert.equal(
    parsed.success,
    true,
    `statuses schema mismatch: ${JSON.stringify(parsed)}`,
  );

  // If host has agy installed, verify zero-quota agy acp probe reports ACP primary
  const localAgy = join(homedir(), ".local", "bin", "agy");
  if (existsSync(localAgy)) {
    const agyProbe = await checkAgyAcpSupport(AbortSignal.timeout(5000));
    assert.equal(agyProbe.found, true);
    const agAgent = statusPayload.agents.find((a) => a.id === "antigravity");
    assert.equal(agAgent?.available, true);
    if (agyProbe.acpSupported) {
      assert.equal(agAgent?.detectedTransport, "acp");
    }
  }

  // Verify probeUnifiedAgentCatalog works deterministically on a clean isolated env
  const emptyTmp = makeTmpDir("unapp-empty-env-");
  try {
    const cleanProdAgents = await probeUnifiedAgentCatalog(
      AbortSignal.timeout(5000),
      { env: { PATH: emptyTmp, HOME: emptyTmp } },
    );
    assert.equal(cleanProdAgents.length, 18);
    assert.equal(
      cleanProdAgents.some((a) => a.id === "demo-stream"),
      false,
    );

    // Internal test-demo flag restores demo-stream for automated tests
    const cleanTestAgents = await probeUnifiedAgentCatalog(
      AbortSignal.timeout(5000),
      { env: { PATH: emptyTmp, HOME: emptyTmp, UNAPP_ENABLE_TEST_DEMO: "1" } },
    );
    assert.equal(cleanTestAgents.length, 19);
    const demo = cleanTestAgents.find((a) => a.id === "demo-stream");
    assert.equal(demo?.available, true);
    assert.equal(demo?.detectedTransport, "offline-demo");
  } finally {
    rmSync(emptyTmp, { recursive: true, force: true });
  }
});
