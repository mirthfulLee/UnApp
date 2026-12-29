import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMacosActionStdinPayload,
  buildMacosJxaStdinScript,
  buildMacosOpenSettingsUrl,
  buildMacosScreencaptureArgs,
  buildWindowsActionStdinPayload,
  buildWindowsPowerShellSpawnArgs,
  buildWindowsUiaPowerShellScript,
  classifyComputerUseAction,
  ComputerUseController,
  createComputerUseMcpServer,
  DEFAULT_COMPUTER_USE_CONFIG,
  detectAuthOrCaptchaGate,
  EphemeralScreenshotStore,
  isHardBlacklistedApp,
  MACOS_PASSIVE_PERMISSIONS_JXA,
  MockComputerUseDriver,
  parseMacosVerificationResponse,
  parseWindowsVerificationResponse,
  type ComputerUseConfig,
} from "../bridge/computerUse/index.ts";
import { BridgeConcurrencyScheduler } from "../bridge/concurrencyScheduler.ts";
import {
  classifyActionPolicy,
  registerExecutionPolicyClassifier,
} from "../bridge/executionPolicy.ts";
import { buildOpenUIPrompt } from "../bridge/openuiPrompt.ts";
import {
  readComputerUseConfig,
  RuntimeConfigError,
  updateRuntimeSettings,
} from "../bridge/runtimeConfig.ts";
import {
  registerHostActionDriver,
  TaskExecutionRegistry,
  TaskRunnerError,
} from "../bridge/taskRunner.ts";
import {
  generateShareSnapshotHtml,
  scrubSensitiveText,
} from "../src/shareSnapshot.ts";
import type { CanvasTask, Task } from "../src/model.ts";

function makeTempEnv(prefix: string): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    env: {
      ...process.env,
      UNAPP_RUNTIME_CONFIG_PATH: join(dir, "runtime.json"),
      UNAPP_COMPUTER_USE_MOCK: "1",
      UNAPP_VAULT_DISABLE: "1",
    },
  };
}

test("Phase 24: Offline macOS & Windows driver payload builders, passive permissions & verification parsers", () => {
  // 1. macOS passive permission preflight MUST NEVER invoke AXIsProcessTrustedWithOptions prompt dialog
  assert.ok(MACOS_PASSIVE_PERMISSIONS_JXA.includes("AXIsProcessTrusted()"));
  assert.ok(
    MACOS_PASSIVE_PERMISSIONS_JXA.includes("CGPreflightScreenCaptureAccess()"),
  );
  assert.ok(
    !MACOS_PASSIVE_PERMISSIONS_JXA.includes("AXIsProcessTrustedWithOptions"),
    "Passive permission preflight must never trigger OS prompt modal",
  );
  assert.ok(
    buildMacosOpenSettingsUrl("accessibility").includes("Privacy_Accessibility"),
  );
  assert.ok(
    buildMacosOpenSettingsUrl("screenRecording").includes("Privacy_ScreenCapture"),
  );

  // 2. macOS window-scoped screencapture args (-x silent, -o no shadow, -l windowId or -R bounds)
  assert.deepEqual(
    buildMacosScreencaptureArgs({ windowId: "4821", outPath: "/tmp/a.png" }),
    ["-x", "-o", "-l", "4821", "/tmp/a.png"],
  );
  assert.deepEqual(
    buildMacosScreencaptureArgs({
      bounds: { x: 10, y: 20, width: 800, height: 600 },
      outPath: "/tmp/b.png",
    }),
    ["-x", "-o", "-R", "10,20,800,600", "/tmp/b.png"],
  );

  // 3. macOS JXA reads payload from stdin (zero shell argv leakage) & verifies read-back
  const macScript = buildMacosJxaStdinScript();
  assert.ok(macScript.includes("fileHandleWithStandardInput"));
  const macPayload = JSON.parse(
    buildMacosActionStdinPayload({
      action: "set_value",
      app: "Notes",
      elementIndex: 1,
      value: "Hello 'quoted' $HOME $(whoami)",
    }),
  );
  assert.equal(macPayload.op, "perform_action");
  assert.equal(macPayload.value, "Hello 'quoted' $HOME $(whoami)");

  const macVerified = parseMacosVerificationResponse(
    JSON.stringify({
      ok: true,
      action: "set_value",
      verification: "verified",
      detail: "Read back matched",
      targetLabel: "Draft Editor",
      readBackValue: "Hello",
    }),
    "set_value",
  );
  assert.equal(macVerified.ok, true);
  assert.equal(macVerified.verification, "verified");
  assert.equal(macVerified.readBackValue, "Hello");

  const macMismatch = parseMacosVerificationResponse(
    JSON.stringify({
      ok: false,
      action: "set_value",
      verification: "unverified_mismatch",
      detail: "Mismatch",
    }),
    "set_value",
  );
  assert.equal(macMismatch.verification, "unverified_mismatch");

  // 4. Windows PowerShell + .NET UIA driver uses stdin JSON and -NoProfile -NonInteractive
  const psSpawn = buildWindowsPowerShellSpawnArgs();
  assert.equal(psSpawn.command, "powershell.exe");
  assert.ok(psSpawn.args.includes("-NoProfile"));
  assert.ok(psSpawn.args.includes("-NonInteractive"));
  const winScript = buildWindowsUiaPowerShellScript();
  assert.ok(winScript.includes("System.Windows.Automation"));
  assert.ok(winScript.includes("InvokePattern"));
  assert.ok(winScript.includes("ValuePattern"));
  assert.ok(winScript.includes("[Console]::In.ReadToEnd()"));

  const winPayload = JSON.parse(
    buildWindowsActionStdinPayload({
      action: "click_element",
      app: "Notepad",
      elementIndex: 2,
    }),
  );
  assert.equal(winPayload.op, "perform_action");
  assert.equal(winPayload.action, "click_element");

  const winParsed = parseWindowsVerificationResponse(
    JSON.stringify({
      ok: true,
      action: "click_element",
      verification: "verified",
      detail: "Invoked UIA InvokePattern",
      targetLabel: "Save Draft",
    }),
    "click_element",
  );
  assert.equal(winParsed.ok, true);
  assert.equal(winParsed.verification, "verified");
  assert.equal(winParsed.targetLabel, "Save Draft");
});

test("Phase 24: Security redlines (default-OFF, blacklist, allowlist, Tier 1 vs Tier 2, runtimeConfig)", () => {
  const { dir, env } = makeTempEnv("unapp-p24-policy-");
  try {
    // 1. Defaults to enabled: false & allowlist
    const defaultCfg = readComputerUseConfig(env);
    assert.equal(defaultCfg.enabled, false);
    assert.equal(defaultCfg.scopeMode, "allowlist");
    assert.equal(defaultCfg.approvalMode, "terminal_only");
    assert.ok(defaultCfg.allowedApps.includes("Safari"));
    assert.ok(defaultCfg.allowedApps.includes("Notes"));

    // 2. When disabled, EVEN read-only inspect/capture/list_windows are hard-denied
    for (const tool of [
      "computer_use.list_windows",
      "computer_use.inspect_window",
      "computer_use.capture_window",
      "computer_use.set_value",
      "computer_use.click_element",
    ]) {
      const v = classifyComputerUseAction(
        { toolName: tool, args: { app: "Notes" } },
        defaultCfg,
      );
      assert.equal(v?.tier, "deny", `${tool} must be denied when OFF`);
    }

    // 3. Hard security blacklist blocks password managers / Keychain / sudo even in all_standard mode
    const allStdCfg: ComputerUseConfig = {
      enabled: true,
      scopeMode: "all_standard",
      allowedApps: [],
      approvalMode: "terminal_only",
    };
    const blacklistedCases: Array<{ app: string; windowTitle?: string }> = [
      { app: "Keychain Access" },
      { app: "钥匙串访问" },
      { app: "1Password" },
      { app: "Bitwarden" },
      { app: "SecurityAgent" },
      { app: "CredentialUIBroker" },
      { app: "System Settings", windowTitle: "System Settings > Passwords" },
      { app: "Terminal", windowTitle: "zsh — [sudo] password for user" },
    ];
    for (const bc of blacklistedCases) {
      assert.equal(
        isHardBlacklistedApp(bc.app, bc.windowTitle),
        true,
        `${bc.app} (${bc.windowTitle ?? ""}) must be blacklisted`,
      );
      const v = classifyComputerUseAction(
        {
          toolName: "computer_use.inspect_window",
          args: { app: bc.app, windowTitle: bc.windowTitle },
        },
        allStdCfg,
      );
      assert.equal(v?.tier, "deny");
    }

    // RuntimeConfig rejects adding blacklisted apps to allowlist
    assert.throws(
      () =>
        updateRuntimeSettings(
          { computerUse: { allowedApps: ["Safari", "1Password"] } },
          env,
        ),
      (err: unknown) => err instanceof RuntimeConfigError,
    );

    // 4. Allowlist enforcement
    const enabledAllowlist: ComputerUseConfig = {
      enabled: true,
      scopeMode: "allowlist",
      allowedApps: ["Notes", "Safari"],
      approvalMode: "terminal_only",
    };
    assert.equal(
      classifyComputerUseAction(
        { toolName: "computer_use.inspect_window", args: { app: "WeChat" } },
        enabledAllowlist,
      )?.tier,
      "deny",
    );
    assert.equal(
      classifyComputerUseAction(
        { toolName: "computer_use.inspect_window", args: { app: "Notes" } },
        enabledAllowlist,
      )?.tier,
      0,
    );

    // 5. Tier 1 safe draft vs Tier 2 terminal irreversible actions
    const tier1Draft = classifyComputerUseAction(
      {
        toolName: "computer_use.set_value",
        args: { app: "Notes", elementLabel: "Draft Editor", value: "Hello" },
      },
      enabledAllowlist,
    );
    assert.equal(tier1Draft?.tier, 1);
    assert.equal(tier1Draft?.requiresApproval, false);

    const tier1SaveDraft = classifyComputerUseAction(
      {
        toolName: "computer_use.click_element",
        args: { app: "Notes", elementLabel: "Save Draft" },
      },
      enabledAllowlist,
    );
    assert.equal(tier1SaveDraft?.tier, 1);

    for (const label of [
      "Send Message",
      "发送",
      "Submit Order",
      "Pay Now",
      "支付",
      "Delete Note",
      "删除",
      "Publish",
    ]) {
      const v = classifyComputerUseAction(
        {
          toolName: "computer_use.click_element",
          args: { app: "Notes", elementLabel: label },
        },
        enabledAllowlist,
      );
      assert.equal(v?.tier, 2, `"${label}" must be Tier 2 confirm`);
      assert.equal(v?.requiresApproval, true);
    }

    // Pressing Enter or Cmd+Enter is always Tier 2
    assert.equal(
      classifyComputerUseAction(
        {
          toolName: "computer_use.press_key",
          args: { app: "Notes", key: "Enter" },
        },
        enabledAllowlist,
      )?.tier,
      2,
    );
    assert.equal(
      classifyComputerUseAction(
        {
          toolName: "computer_use.hotkey",
          args: { app: "Notes", keys: ["Cmd", "Enter"] },
        },
        enabledAllowlist,
      )?.tier,
      2,
    );

    // 6. Strict every_action mode upgrades even safe draft writes to Tier 2
    const strictCfg: ComputerUseConfig = {
      ...enabledAllowlist,
      approvalMode: "every_action",
    };
    assert.equal(
      classifyComputerUseAction(
        {
          toolName: "computer_use.set_value",
          args: { app: "Notes", elementLabel: "Draft Editor", value: "Hi" },
        },
        strictCfg,
      )?.tier,
      2,
    );

    // 7. Prompt builder omits computerUse guidance when OFF, injects concisely when ON
    const sampleCmd = {
      text: "Draft a note",
      lang: "en" as const,
      today: "2026-12-29",
      provider: "codex" as const,
      activePlan: null,
      activeList: null,
      plans: [],
      lists: [],
    };
    const offPrompt = buildOpenUIPrompt(sampleCmd, env);
    assert.ok(!offPrompt.dynamicSuffix.includes('"computerUse"'));

    updateRuntimeSettings(
      { computerUse: { enabled: true, allowedApps: ["Notes", "WeChat"] } },
      env,
    );
    const onPrompt = buildOpenUIPrompt(sampleCmd, env);
    assert.ok(onPrompt.dynamicSuffix.includes('"computerUse"'));
    assert.ok(onPrompt.dynamicSuffix.includes("ComputerUseViewport"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 24: Anti-CAPTCHA auto-takeover, non-starving slot release, resume refresh & global emergency stop", async () => {
  const driver = new MockComputerUseDriver();
  const scheduler = new BridgeConcurrencyScheduler({ maxConcurrentPerAgent: 1 });
  const registry = new TaskExecutionRegistry({ scheduler });
  const cfg: ComputerUseConfig = {
    enabled: true,
    scopeMode: "allowlist",
    allowedApps: ["Safari", "Notes", "WeChat"],
    approvalMode: "terminal_only",
  };
  const controller = new ComputerUseController({
    driver,
    getConfig: () => cfg,
    taskRegistry: registry,
  });

  const unregPolicy = registerExecutionPolicyClassifier((req) =>
    classifyComputerUseAction(req, cfg),
  );
  const unregDriver = registerHostActionDriver(
    "computer_use.",
    controller.createHostActionDriver(),
  );

  try {
    // 1. Ephemeral screenshot LRU ring buffer eviction
    const store = new EphemeralScreenshotStore({ maxFrames: 2 });
    const f1 = store.put({ buffer: Buffer.from("a"), mimeType: "image/png", width: 10, height: 10 });
    const f2 = store.put({ buffer: Buffer.from("b"), mimeType: "image/png", width: 10, height: 10 });
    const f3 = store.put({ buffer: Buffer.from("c"), mimeType: "image/png", width: 10, height: 10 });
    assert.equal(store.get(f1.frameId), undefined, "Oldest frame evicted");
    assert.ok(store.get(f2.frameId));
    assert.ok(store.get(f3.frameId));

    // 2. listWindows filters out Keychain Access automatically
    const wins = await controller.listWindows();
    assert.ok(wins.some((w) => w.appName === "WeChat"));
    assert.ok(!wins.some((w) => w.appName === "Keychain Access"));

    // 3. CAPTCHA gate automatically transitions session to takeover and pauses run (never solves/bypasses!)
    assert.equal(
      detectAuthOrCaptchaGate("Cloudflare — Verify you are human", []),
      "captcha",
    );
    const leaseCaptcha = await scheduler.acquireSlot({
      agentKey: "codex",
      sessionKeys: ["task:t-captcha"],
    });
    const captchaRun = registry.createRun({
      runId: "run-captcha",
      taskId: "t-captcha",
      title: "Browse Safari",
      lease: leaseCaptcha,
      agentKey: "codex",
    });
    const inspectedCaptcha = await controller.inspectWindow({
      app: "Safari",
      windowId: "win_safari_captcha",
      taskId: "t-captcha",
      runId: captchaRun.runId,
    });
    assert.equal(inspectedCaptcha.inspection.gateDetected, "captcha");
    assert.equal(inspectedCaptcha.session.status, "takeover");
    assert.equal(registry.getRun(captchaRun.runId)?.status, "paused");

    // Because takeover paused the run and released the scheduler slot, another task acquires immediately!
    const leaseOther = await scheduler.acquireSlot({
      agentKey: "codex",
      sessionKeys: ["task:t-other"],
    });
    leaseOther.release();

    // Attempting to click on the CAPTCHA window is blocked / stays in takeover
    await assert.rejects(
      () =>
        controller.performAction({
          action: "click_element",
          app: "Safari",
          windowId: "win_safari_captcha",
          elementIndex: 1,
          sessionId: inspectedCaptcha.session.sessionId,
        }),
      (err: unknown) => err instanceof TaskRunnerError && err.status === 409,
    );

    // 4. Multi-step WeChat workflow: Tier 1 draft fill -> Takeover -> Resume (re-inspect + fresh frame) -> Tier 2 Send approval!
    const leaseWc = await scheduler.acquireSlot({
      agentKey: "codex",
      sessionKeys: ["task:t-wechat"],
    });
    const wcRun = registry.createRun({
      runId: "run-wechat",
      taskId: "t-wechat",
      title: "Send WeChat follow-up",
      lease: leaseWc,
      agentKey: "codex",
    });

    const draftRes = await registry.submitMutation({
      taskId: "t-wechat",
      runId: wcRun.runId,
      toolName: "computer_use.set_value",
      args: {
        app: "WeChat",
        windowId: "win_wechat_1",
        elementIndex: 1,
        elementLabel: "Message input",
        value: "Hi Alex, see you at 3pm!",
        sessionId: "cu_sess_wechat_1",
      },
    });
    assert.equal(draftRes.status, "executed");
    assert.equal(draftRes.tier, 1);
    assert.equal(draftRes.result.verification, "verified");
    assert.equal(draftRes.result.readBackValue, "Hi Alex, see you at 3pm!");
    const frameBefore = (draftRes.result.frame as { frameId?: string })?.frameId;
    assert.ok(frameBefore);

    // User clicks Take Over -> pauses session & releases slot!
    const taken = await controller.controlSession("cu_sess_wechat_1", "takeover");
    assert.equal(taken.session.status, "takeover");

    // Simulate user editing the message manually during takeover
    const mockWin = driver.getMockWindowState("win_wechat_1")!;
    mockWin.elements[1].value = "Hi Alex, see you at 3:30pm! (edited by human)";

    // User clicks Resume -> automatically re-inspects window & captures updated frame!
    const resumed = await controller.controlSession("cu_sess_wechat_1", "resume");
    assert.equal(resumed.session.status, "active");
    assert.ok(resumed.inspection);
    assert.equal(
      resumed.inspection?.elements[1].value,
      "Hi Alex, see you at 3:30pm! (edited by human)",
    );
    assert.ok(resumed.frame?.frameId && resumed.frame.frameId !== frameBefore);

    // PA reaches terminal "Send Message" button -> Tier 2 mandatory ActionConfirmCard!
    const sendMut = await registry.submitMutation({
      taskId: "t-wechat",
      runId: wcRun.runId,
      toolName: "computer_use.click_element",
      args: {
        app: "WeChat",
        windowId: "win_wechat_1",
        elementIndex: 3,
        elementLabel: "Send Message",
        sessionId: "cu_sess_wechat_1",
        previewFrameUrl: resumed.frame.url,
      },
    });
    assert.equal(sendMut.status, "requires_approval");
    assert.equal(sendMut.proposal.previewFrameUrl, resumed.frame.url);
    assert.equal(sendMut.proposal.targetElementLabel, "Send Message");
    assert.equal(mockWin.sentMessages.length, 0, "Must not send before approval");

    // User approves -> executes Send Message!
    const approved = await registry.decideApproval(sendMut.proposal.proposalId, {
      decision: "approve",
    });
    assert.equal(approved.result?.verification, "verified");
    assert.deepEqual(mockWin.sentMessages, [
      "Hi Alex, see you at 3:30pm! (edited by human)",
    ]);

    // 5. Global emergency stop halts all active sessions immediately
    const notesInsp = await controller.inspectWindow({
      app: "Notes",
      taskId: "t-notes",
      sessionId: "cu_sess_notes_stop",
    });
    assert.equal(notesInsp.session.status, "active");
    const stopRes = await controller.emergencyStopAll();
    assert.ok(stopRes.stoppedCount >= 1);
    assert.equal(
      controller.getSession("cu_sess_notes_stop")?.status,
      "stopped",
    );
  } finally {
    unregPolicy();
    unregDriver();
    controller.dispose();
    registry.dispose();
  }
});

test("Phase 24: Built-in Computer Use MCP server & shareSnapshot privacy sanitization", async () => {
  const driver = new MockComputerUseDriver();
  let enabled = false;
  const { server, controller } = createComputerUseMcpServer({
    driver,
    getConfig: () => ({
      ...DEFAULT_COMPUTER_USE_CONFIG,
      enabled,
      allowedApps: ["Notes", "WeChat"],
    }),
  });
  try {
    // Verify all 4 MCP tools registered
    const registeredTools = (
      server as unknown as { _registeredTools?: Record<string, { handler: Function }> }
    )._registeredTools;
    assert.ok(registeredTools);
    for (const name of [
      "computer_list_windows",
      "computer_inspect_window",
      "computer_capture_window",
      "computer_act",
    ]) {
      assert.ok(registeredTools[name], `Missing MCP tool ${name}`);
    }

    // Disabled by default -> returns isError
    const deniedRes = await registeredTools.computer_list_windows.handler(
      {},
      { signal: new AbortController().signal },
    );
    assert.equal(deniedRes.isError, true);

    // Enable -> inspect succeeds, Tier 1 draft write succeeds, Tier 2 Send returns requires_approval
    enabled = true;
    const inspRes = await registeredTools.computer_inspect_window.handler(
      { app: "WeChat" },
      { signal: new AbortController().signal },
    );
    assert.equal(inspRes.isError, undefined);
    assert.equal(inspRes.structuredContent.window.appName, "WeChat");

    const sendRes = await registeredTools.computer_act.handler(
      {
        action: "click_element",
        app: "WeChat",
        elementIndex: 3,
        elementLabel: "Send Message",
      },
      { signal: new AbortController().signal },
    );
    assert.equal(sendRes.structuredContent.status, "requires_approval");
    assert.equal(sendRes.structuredContent.tier, 2);
  } finally {
    controller.dispose();
  }

  // Share Snapshot privacy stripping: strips /api/computer-use/screenshots/* and cu_sess_* completely!
  const scrubbed = scrubSensitiveText(
    "Preview /api/computer-use/screenshots/cu_frame_secret123456 for cu_sess_abc123456",
  );
  assert.ok(!scrubbed.includes("cu_frame_secret123456"));
  assert.ok(!scrubbed.includes("cu_sess_abc123456"));
  assert.ok(!scrubbed.includes("/api/computer-use/screenshots/"));

  const fakeTask = {
    id: "task-cu-share",
    kind: "canvas",
    mode: "openui",
    title: "WeChat Follow-up",
    openuiProgram: [
      'root = Canvas("WeChat Follow-up", [vp])',
      'vp = ComputerUseViewport("cu_sess_private999", "WeChat", "WeChat — Alex", "completed", "click_element: Send Message", "verified", "/api/computer-use/screenshots/cu_frame_private888", "Sent safely")',
    ].join("\n"),
    openuiState: {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
  } as unknown as CanvasTask & Task;

  const html = generateShareSnapshotHtml(fakeTask, { language: "en" });
  assert.ok(!html.includes("cu_sess_private999"), "Session ID must be stripped");
  assert.ok(!html.includes("cu_frame_private888"), "Screenshot frame ID must be stripped");
  assert.ok(
    !html.includes("/api/computer-use/screenshots/"),
    "Screenshot URL must never leak into exported HTML",
  );
  assert.ok(
    html.includes("Window capture omitted for privacy"),
    "Privacy receipt text should appear in exported HTML",
  );
});
