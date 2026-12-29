import { randomBytes } from "node:crypto";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
} from "../executionPolicy.ts";
import {
  TaskRunnerError,
  type HostActionDriver,
  type TaskExecutionRegistry,
} from "../taskRunner.ts";
import {
  DEFAULT_COMPUTER_USE_CONFIG,
  isAppAllowedByConfig,
  isHardBlacklistedApp,
  isTerminalHighRiskAction,
} from "./guards.ts";
import {
  AppSkillRegistry,
  type AppSkillMatchQuery,
  type AppSkillMatchResult,
} from "./appSkills.ts";
import {
  fuseAxAndOcrElements,
  shouldTriggerAutoOcr,
} from "./hybridFusion.ts";
import {
  assertOcrWindowAllowed,
  LocalWindowOcrEngine,
  readPngDimensions,
} from "./ocrEngine.ts";
import {
  sanitizeActivityText,
  type ActivityStep,
  type ComputerUseLiveSnapshot,
  type ComputerUseRecentAction,
  type ComputerUseTargetElement,
} from "../../src/liveActivity.ts";
import { MacosComputerUseDriver } from "./macosDriver.ts";
import { MockComputerUseDriver } from "./mockDriver.ts";
import { EphemeralScreenshotStore } from "./screenshotStore.ts";
import type {
  AccessibilityElement,
  CapturedFrameBinary,
  ComputerUseActionRequest,
  ComputerUseActionResult,
  ComputerUseActionType,
  ComputerUseConfig,
  ComputerUseDriver,
  ComputerUsePermissions,
  ComputerUseSessionControlAction,
  ComputerUseSessionSnapshot,
  GateDetection,
  OcrFusionMeta,
  OcrMode,
  WindowCapture,
  WindowInfo,
  WindowInspection,
  WindowOcrEngine,
  WindowSelector,
} from "./types.ts";
import { WindowsComputerUseDriver } from "./windowsDriver.ts";

const READ_COMPUTER_USE_TOOLS = new Set([
  "computer_use.list_windows",
  "computer_use.inspect_window",
  "computer_use.inspect",
  "computer_use.capture_window",
  "computer_use.screenshot",
  "computer_use.check_permissions",
  "computer_use.match_skill",
]);

const ACTION_BY_TOOL_NAME: Record<string, ComputerUseActionType> = {
  "computer_use.click_element": "click_element",
  "computer_use.click": "click_element",
  "computer_use.set_value": "set_value",
  "computer_use.type": "set_value",
  "computer_use.type_text": "type_text",
  "computer_use.scroll": "scroll",
  "computer_use.press_key": "press_key",
  "computer_use.hotkey": "hotkey",
  "computer_use.click_xy": "click_xy",
  "computer_use.submit": "click_element",
  "computer_use.activate_window": "activate_window",
};

export function selectComputerUseDriver(
  env: NodeJS.ProcessEnv = process.env,
): ComputerUseDriver {
  if (env.UNAPP_COMPUTER_USE_MOCK === "1") {
    return new MockComputerUseDriver();
  }
  if (process.platform === "darwin") {
    return new MacosComputerUseDriver();
  }
  if (process.platform === "win32") {
    return new WindowsComputerUseDriver();
  }
  return new MacosComputerUseDriver();
}

/**
 * 3-Tier Execution Policy classifier for all `computer_use.*` actions:
 * - Hard `deny`: disabled in Settings, credential/Keychain/1Password blacklist, or outside allowlist.
 * - Tier 0 (`auto`): read-only `list_windows`, `inspect_window`, `capture_window` on allowed apps.
 * - Tier 1 (`scoped`): safe non-terminal navigation/scroll/draft fill in allowed apps when `approvalMode === "terminal_only"`.
 * - Tier 2 (`confirm`): terminal/irreversible verbs (Send, Submit, Pay, Delete, Publish, Enter/Cmd+Enter, open_app)
 *   OR ALL mutating actions when `approvalMode === "every_action"`.
 */
export function classifyComputerUseAction(
  req: ActionClassificationRequest,
  config: ComputerUseConfig,
): ActionPolicyVerdict | null {
  const toolName = (req.toolName ?? "").trim();
  if (!toolName.startsWith("computer_use.")) return null;

  const args = req.args ?? {};
  const appName =
    typeof args.app === "string"
      ? args.app
      : typeof args.appName === "string"
        ? args.appName
        : undefined;
  const windowTitle =
    typeof args.windowTitle === "string" ? args.windowTitle : undefined;
  const bundle =
    typeof args.bundleIdOrProcess === "string"
      ? args.bundleIdOrProcess
      : undefined;

  // Hard deny #1: Computer Use disabled by default
  if (!config.enabled) {
    return {
      tier: "deny",
      decision: "deny",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "high",
      reason:
        "Blocked: Computer Use is disabled in Settings (Settings -> Computer Use).",
      requiresApproval: false,
    };
  }

  // Hard deny #2: Immutable security & credential app blacklist
  if (isHardBlacklistedApp(appName, windowTitle, bundle)) {
    return {
      tier: "deny",
      decision: "deny",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "high",
      reason: `Blocked: "${appName || windowTitle || "target"}" is in the immutable security blacklist (password managers, Keychain, OS auth prompts).`,
      requiresApproval: false,
    };
  }

  // Hard deny #3: App allowlist check (skip only for unfiltered list_windows / check_permissions / match_skill)
  if (
    appName ||
    (toolName !== "computer_use.list_windows" &&
      toolName !== "computer_use.match_skill")
  ) {
    const appCheck = isAppAllowedByConfig(appName, config, windowTitle, bundle);
    if (!appCheck.allowed) {
      return {
        tier: "deny",
        decision: "deny",
        family: "computer_use",
        actionKind: toolName,
        riskLevel: "high",
        reason: appCheck.reason || "Blocked: target app is not permitted.",
        requiresApproval: false,
      };
    }
  }

  // Tier 0: Read-only window listing, AX inspection, window screenshot
  if (READ_COMPUTER_USE_TOOLS.has(toolName)) {
    return {
      tier: 0,
      decision: "auto",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "low",
      reason: "Read-only Accessibility inspection or window capture on allowed app (Tier 0).",
      requiresApproval: false,
    };
  }

  // activate_window is used when user explicitly clicks Take Over
  if (toolName === "computer_use.activate_window") {
    return {
      tier: 1,
      decision: "scoped",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "normal",
      reason: "Focusing allowed application window for human takeover (Tier 1).",
      requiresApproval: false,
    };
  }

  // Strict approval mode: confirm every click or text input
  if (config.approvalMode === "every_action") {
    return {
      tier: 2,
      decision: "confirm",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "high",
      reason:
        "Confirm before every click or input is enabled in Computer Use settings (Tier 2).",
      requiresApproval: true,
    };
  }

  const mappedAction =
    (typeof args.action === "string"
      ? (args.action as ComputerUseActionType)
      : ACTION_BY_TOOL_NAME[toolName]) ?? "click_element";

  // Terminal / irreversible actions ALWAYS require Tier 2 confirmation
  const isHighRisk = isTerminalHighRiskAction({
    toolName,
    action: mappedAction,
    elementLabel:
      typeof args.elementLabel === "string" ? args.elementLabel : undefined,
    elementRole:
      typeof args.elementRole === "string" ? args.elementRole : undefined,
    target: typeof args.target === "string" ? args.target : undefined,
    label: typeof args.label === "string" ? args.label : undefined,
    key: typeof args.key === "string" ? args.key : undefined,
    keys: Array.isArray(args.keys) ? args.keys.map(String) : undefined,
    text: typeof args.text === "string" ? args.text : undefined,
    value: typeof args.value === "string" ? args.value : undefined,
  });

  if (isHighRisk) {
    return {
      tier: 2,
      decision: "confirm",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "high",
      reason:
        "Terminal or irreversible GUI action (Send, Submit, Pay, Delete, Publish, or Enter/Hotkey) requires human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  // Safe non-terminal actions in allowed apps (scroll, draft set_value, non-destructive click_element)
  if (
    mappedAction === "scroll" ||
    mappedAction === "set_value" ||
    mappedAction === "click_element"
  ) {
    return {
      tier: 1,
      decision: "scoped",
      family: "computer_use",
      actionKind: toolName,
      riskLevel: "normal",
      reason:
        "Non-terminal background Accessibility action on an allowed app (Tier 1).",
      requiresApproval: false,
    };
  }

  return {
    tier: 2,
    decision: "confirm",
    family: "computer_use",
    actionKind: toolName,
    riskLevel: "high",
    reason: "Desktop input fallback requires explicit human confirmation (Tier 2).",
    requiresApproval: true,
  };
}

function actionLabelForRequest(action: ComputerUseActionType): string {
  switch (action) {
    case "click_element":
    case "click_xy":
      return "Click";
    case "set_value":
    case "type_text":
      return "Type";
    case "scroll":
      return "Scroll";
    case "press_key":
    case "hotkey":
      return "Key";
    case "activate_window":
      return "Focus";
  }
}

type InternalComputerUseSession = ComputerUseSessionSnapshot & {
  latestInspection?: WindowInspection;
  recentActions: ComputerUseRecentAction[];
};

export class ComputerUseController {
  private readonly driver: ComputerUseDriver;
  private readonly ocrEngine: WindowOcrEngine;
  private readonly skillRegistry: AppSkillRegistry;
  private readonly screenshotStore: EphemeralScreenshotStore;
  private readonly sessions = new Map<string, InternalComputerUseSession>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly listeners = new Set<(snapshot: ComputerUseLiveSnapshot) => void>();
  private readonly getConfig: () => ComputerUseConfig;
  private readonly taskRegistry?: TaskExecutionRegistry;

  constructor(opts?: {
    driver?: ComputerUseDriver;
    ocrEngine?: WindowOcrEngine;
    skillRegistry?: AppSkillRegistry;
    getConfig?: () => ComputerUseConfig;
    taskRegistry?: TaskExecutionRegistry;
    screenshotStore?: EphemeralScreenshotStore;
  }) {
    this.driver = opts?.driver ?? selectComputerUseDriver(process.env);
    this.ocrEngine = opts?.ocrEngine ?? new LocalWindowOcrEngine();
    this.skillRegistry = opts?.skillRegistry ?? new AppSkillRegistry();
    this.getConfig =
      opts?.getConfig ?? (() => ({ ...DEFAULT_COMPUTER_USE_CONFIG }));
    this.taskRegistry = opts?.taskRegistry;
    this.screenshotStore =
      opts?.screenshotStore ?? new EphemeralScreenshotStore();
  }

  getDriver(): ComputerUseDriver {
    return this.driver;
  }

  getOcrEngine(): WindowOcrEngine {
    return this.ocrEngine;
  }

  getSkillRegistry(): AppSkillRegistry {
    return this.skillRegistry;
  }

  matchSkill(query: AppSkillMatchQuery): AppSkillMatchResult | null {
    return this.skillRegistry.match(query);
  }

  getScreenshotStore(): EphemeralScreenshotStore {
    return this.screenshotStore;
  }

  dispose(): void {
    for (const c of this.activeControllers) c.abort();
    this.activeControllers.clear();
    this.sessions.clear();
    this.listeners.clear();
    this.screenshotStore.clear();
  }

  subscribe(listener: (snapshot: ComputerUseLiveSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  toLiveSnapshot(s: InternalComputerUseSession): ComputerUseLiveSnapshot {
    return {
      sessionId: s.sessionId,
      ...(s.taskId ? { taskId: s.taskId } : {}),
      appName: s.appName,
      ...(s.windowTitle ? { windowTitle: s.windowTitle } : {}),
      ...(s.windowBounds ? { windowBounds: { ...s.windowBounds } } : {}),
      status: s.status,
      ...(s.frameUrl ? { frameUrl: s.frameUrl } : {}),
      ...(s.frameWidth ? { frameWidth: s.frameWidth } : {}),
      ...(s.frameHeight ? { frameHeight: s.frameHeight } : {}),
      ...(s.targetElement
        ? {
            targetElement: {
              ...s.targetElement,
              ...(s.targetElement.bounds
                ? { bounds: { ...s.targetElement.bounds } }
                : {}),
            },
          }
        : {}),
      ...(s.verification ? { verification: s.verification } : {}),
      recentActions: s.recentActions.slice(-16).map((a) => ({ ...a })),
      ...(s.pendingProposalId ? { pendingProposalId: s.pendingProposalId } : {}),
    };
  }

  private emitLiveSnapshot(
    s: InternalComputerUseSession,
    activityStep?: ActivityStep,
  ): void {
    const snap = this.toLiveSnapshot(s);
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        /* ignore subscriber error */
      }
    }
    if (this.taskRegistry) {
      this.taskRegistry.recordComputerUseSnapshot(s.taskId, snap, {
        runId: s.runId,
      });
      if (activityStep) {
        this.taskRegistry.recordActivityStep(s.taskId, activityStep, {
          runId: s.runId,
          title: `${s.appName} Computer Use`,
        });
      }
    }
  }

  private appendRecentAction(
    s: InternalComputerUseSession,
    entry: Omit<ComputerUseRecentAction, "id" | "at"> & { id?: string; at?: number },
  ): void {
    const item: ComputerUseRecentAction = {
      id: entry.id || `cu_act_${randomBytes(4).toString("hex")}`,
      label: sanitizeActivityText(entry.label, 140) || "Desktop action",
      ...(entry.detail ? { detail: sanitizeActivityText(entry.detail, 220) } : {}),
      ...(entry.verification ? { verification: entry.verification } : {}),
      status: entry.status,
      at: entry.at ?? Date.now(),
    };
    s.recentActions.push(item);
    if (s.recentActions.length > 20) {
      s.recentActions.splice(0, s.recentActions.length - 20);
    }
  }

  private toPublicSession(
    s: InternalComputerUseSession,
  ): ComputerUseSessionSnapshot {
    return {
      sessionId: s.sessionId,
      ...(s.runId ? { runId: s.runId } : {}),
      taskId: s.taskId,
      appName: s.appName,
      ...(s.windowId ? { windowId: s.windowId } : {}),
      ...(s.windowTitle ? { windowTitle: s.windowTitle } : {}),
      ...(s.windowBounds ? { windowBounds: { ...s.windowBounds } } : {}),
      status: s.status,
      ...(s.lastAction ? { lastAction: s.lastAction } : {}),
      ...(s.verification ? { verification: s.verification } : {}),
      ...(s.frameId ? { frameId: s.frameId } : {}),
      ...(s.frameUrl ? { frameUrl: s.frameUrl } : {}),
      ...(s.frameWidth ? { frameWidth: s.frameWidth } : {}),
      ...(s.frameHeight ? { frameHeight: s.frameHeight } : {}),
      ...(s.targetElement
        ? {
            targetElement: {
              ...s.targetElement,
              ...(s.targetElement.bounds
                ? { bounds: { ...s.targetElement.bounds } }
                : {}),
            },
          }
        : {}),
      recentActions: s.recentActions.slice(-16).map((a) => ({ ...a })),
      ...(s.pendingProposalId ? { pendingProposalId: s.pendingProposalId } : {}),
      ...(s.gateDetected !== undefined ? { gateDetected: s.gateDetected } : {}),
      ...(s.note ? { note: s.note } : {}),
      updatedAt: s.updatedAt,
      createdAt: s.createdAt,
      ...(s.elementCount !== undefined ? { elementCount: s.elementCount } : {}),
    };
  }

  ensureSession(opts: {
    sessionId?: string;
    taskId?: string;
    runId?: string;
    appName: string;
    windowId?: string;
    windowTitle?: string;
    status?: ComputerUseSessionSnapshot["status"];
    note?: string;
    pendingProposalId?: string | null;
    targetElement?: ComputerUseTargetElement;
    emitUpdate?: boolean;
  }): ComputerUseSessionSnapshot {
    const id =
      opts.sessionId?.trim() || `cu_sess_${randomBytes(8).toString("base64url")}`;
    const now = new Date().toISOString();
    const existing = this.sessions.get(id);
    if (existing) {
      if (opts.appName) existing.appName = opts.appName;
      if (opts.windowId) existing.windowId = opts.windowId;
      if (opts.windowTitle) existing.windowTitle = opts.windowTitle;
      if (opts.runId) existing.runId = opts.runId;
      if (opts.status) existing.status = opts.status;
      if (opts.note !== undefined) existing.note = opts.note;
      if (opts.pendingProposalId === null) delete existing.pendingProposalId;
      else if (opts.pendingProposalId) existing.pendingProposalId = opts.pendingProposalId;
      if (opts.targetElement) existing.targetElement = opts.targetElement;
      existing.updatedAt = now;
      if (opts.emitUpdate) this.emitLiveSnapshot(existing);
      return this.toPublicSession(existing);
    }
    const created: InternalComputerUseSession = {
      sessionId: id,
      taskId: opts.taskId?.trim() || "default",
      ...(opts.runId ? { runId: opts.runId } : {}),
      appName: opts.appName || "Desktop",
      ...(opts.windowId ? { windowId: opts.windowId } : {}),
      ...(opts.windowTitle ? { windowTitle: opts.windowTitle } : {}),
      status: opts.status ?? "active",
      ...(opts.note ? { note: opts.note } : {}),
      ...(opts.pendingProposalId ? { pendingProposalId: opts.pendingProposalId } : {}),
      ...(opts.targetElement ? { targetElement: opts.targetElement } : {}),
      recentActions: [],
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(id, created);
    if (opts.emitUpdate) this.emitLiveSnapshot(created);
    return this.toPublicSession(created);
  }

  getSession(sessionId: string): ComputerUseSessionSnapshot | undefined {
    const s = this.sessions.get(sessionId);
    return s ? this.toPublicSession(s) : undefined;
  }

  listSessions(filter?: {
    taskId?: string;
    activeOnly?: boolean;
  }): ComputerUseSessionSnapshot[] {
    const out: ComputerUseSessionSnapshot[] = [];
    for (const s of this.sessions.values()) {
      if (filter?.taskId && s.taskId !== filter.taskId) continue;
      if (
        filter?.activeOnly &&
        (s.status === "completed" || s.status === "stopped")
      ) {
        continue;
      }
      out.push(this.toPublicSession(s));
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async checkPermissions(): Promise<ComputerUsePermissions> {
    return await this.driver.checkPermissions();
  }

  async openPermissionSettings(
    target: "accessibility" | "screenRecording",
  ): Promise<{ opened: boolean; note?: string }> {
    return await this.driver.openPermissionSettings(target);
  }

  private assertEnabledAndAllowed(
    appName?: string,
    windowTitle?: string,
    bundleIdOrProcess?: string,
  ): ComputerUseConfig {
    const cfg = this.getConfig();
    const check = isAppAllowedByConfig(
      appName,
      cfg,
      windowTitle,
      bundleIdOrProcess,
    );
    if (!check.allowed) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        check.reason || "Computer Use action denied by policy.",
      );
    }
    return cfg;
  }

  async listWindows(opts?: {
    app?: string;
    signal?: AbortSignal;
  }): Promise<WindowInfo[]> {
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      throw new TaskRunnerError(
        "policy_denied",
        403,
        "Blocked: Computer Use is disabled in Settings (Settings -> Computer Use).",
      );
    }
    const all = await this.driver.listWindows(opts);
    // Filter out hard-blacklisted credential/auth windows so PA never sees them
    return all.filter(
      (w) => !isHardBlacklistedApp(w.appName, w.title, w.bundleIdOrProcess),
    );
  }

  private async transitionToTakeoverForGate(
    session: InternalComputerUseSession,
    gate: Exclude<GateDetection, null>,
  ): Promise<void> {
    session.status = "takeover";
    session.gateDetected = gate;
    session.note =
      gate === "captcha"
        ? "Human verification / CAPTCHA detected — paused for you to complete manually."
        : "Password / 2FA prompt detected — paused for you to sign in manually.";
    session.updatedAt = new Date().toISOString();

    if (session.runId && this.taskRegistry) {
      try {
        await this.taskRegistry.controlRun(session.runId, "pause");
      } catch {
        /* run may already be paused or absent */
      }
    }
  }

  async inspectWindow(
    selector: WindowSelector & {
      sessionId?: string;
      taskId?: string;
      runId?: string;
      capturePreview?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{
    inspection: WindowInspection;
    session: ComputerUseSessionSnapshot;
    frame?: WindowCapture;
  }> {
    this.assertEnabledAndAllowed(selector.app);
    const ctrl = new AbortController();
    this.activeControllers.add(ctrl);
    const signal = selector.signal
      ? AbortSignal.any([selector.signal, ctrl.signal])
      : ctrl.signal;
    try {
      const rawInspection = await this.driver.inspectWindow({
        ...selector,
        signal,
      });
      // Re-verify resolved window app/title against blacklist & allowlist BEFORE screenshot/OCR!
      this.assertEnabledAndAllowed(
        rawInspection.window.appName,
        rawInspection.window.title,
        rawInspection.window.bundleIdOrProcess,
      );
      assertOcrWindowAllowed({
        appName: rawInspection.window.appName,
        windowTitle: rawInspection.window.title,
        bundleIdOrProcess: rawInspection.window.bundleIdOrProcess,
      });

      const ocrMode: OcrMode = selector.ocrMode ?? "auto";
      const matchedSkill = this.skillRegistry.matchSummary({
        appName: rawInspection.window.appName,
        bundleId: rawInspection.window.bundleIdOrProcess,
        processName: rawInspection.window.bundleIdOrProcess,
        windowTitle: rawInspection.window.title,
      });

      const autoDecision = shouldTriggerAutoOcr(
        rawInspection.elements,
        rawInspection.window,
        {
          ocrMode,
          gateDetected: rawInspection.gateDetected,
        },
      );

      let capturedBin: CapturedFrameBinary | undefined;
      let frame: WindowCapture | undefined;
      if (selector.capturePreview !== false || autoDecision.trigger) {
        try {
          capturedBin = await this.driver.captureWindowBinary({
            app: rawInspection.window.appName,
            windowId: rawInspection.window.windowId,
            signal,
          });
          if (selector.capturePreview !== false) {
            frame = this.screenshotStore.put(capturedBin);
          }
        } catch {
          /* preview / OCR capture is optional if screen recording not yet granted */
        }
      }

      let inspection: WindowInspection = {
        ...rawInspection,
        ...(matchedSkill ? { matchedSkill } : {}),
      };

      let ocrMeta: OcrFusionMeta = {
        mode: ocrMode,
        triggered: false,
        reason: autoDecision.reason,
        engine: this.ocrEngine.name,
        rawOcrCount: 0,
        fusedOcrCount: 0,
        dedupedCount: 0,
      };

      if (autoDecision.trigger) {
        if (!capturedBin) {
          ocrMeta = {
            ...ocrMeta,
            reason: "capture_unavailable",
          };
        } else if (
          capturedBin.mimeType === "image/svg+xml" &&
          this.ocrEngine.name !== "mock"
        ) {
          ocrMeta = {
            ...ocrMeta,
            reason: "non_raster_frame",
          };
        } else {
          try {
            const ocrRes = await this.ocrEngine.recognizeBuffer(
              capturedBin.buffer,
              capturedBin.mimeType,
              {
                signal,
                windowContext: {
                  appName: rawInspection.window.appName,
                  windowTitle: rawInspection.window.title,
                  bundleIdOrProcess: rawInspection.window.bundleIdOrProcess,
                },
              },
            );
            const pngDims =
              capturedBin.mimeType === "image/png"
                ? readPngDimensions(capturedBin.buffer)
                : null;
            const imgW =
              ocrRes.imageWidth || pngDims?.width || capturedBin.width;
            const imgH =
              ocrRes.imageHeight || pngDims?.height || capturedBin.height;
            const fused = fuseAxAndOcrElements({
              window: rawInspection.window,
              axElements: rawInspection.elements,
              ocrBlocks: ocrRes.blocks,
              imageWidth: imgW,
              imageHeight: imgH,
              maxElements: selector.maxElements
                ? Math.max(selector.maxElements, 120)
                : 120,
            });
            inspection = {
              ...inspection,
              elements: fused.elements,
              treeText: fused.treeText,
              gateDetected: rawInspection.gateDetected ?? fused.gateDetected,
            };
            ocrMeta = {
              mode: ocrMode,
              triggered: true,
              reason: autoDecision.reason,
              engine: ocrRes.engine,
              durationMs: ocrRes.durationMs,
              rawOcrCount: fused.rawOcrCount,
              fusedOcrCount: fused.fusedOcrCount,
              dedupedCount: fused.dedupedCount,
            };
          } catch (err) {
            ocrMeta = {
              ...ocrMeta,
              triggered: false,
              reason:
                err instanceof Error ? `ocr_error: ${err.message}` : "ocr_error",
            };
          }
        }
      }

      inspection.ocr = ocrMeta;

      const sessSnap = this.ensureSession({
        sessionId: selector.sessionId,
        taskId: selector.taskId,
        runId: selector.runId,
        appName: inspection.window.appName,
        windowId: inspection.window.windowId,
        windowTitle: inspection.window.title,
        status: inspection.gateDetected ? "takeover" : "active",
      });
      const sess = this.sessions.get(sessSnap.sessionId)!;
      sess.latestInspection = inspection;
      sess.windowBounds = { ...inspection.window.bounds };
      sess.elementCount = inspection.elements.length;
      sess.gateDetected = inspection.gateDetected;
      const focusedEl =
        inspection.elements.find((e) => e.focused && e.bounds) ??
        inspection.elements.find((e) => e.source === "ocr" && e.bounds) ??
        inspection.elements.find((e) => e.bounds);
      if (focusedEl) {
        sess.targetElement = {
          index: focusedEl.index,
          role: focusedEl.role,
          label: focusedEl.label,
          actionLabel: focusedEl.source === "ocr" ? "OCR Inspect" : "Inspect",
          ...(focusedEl.bounds ? { bounds: { ...focusedEl.bounds } } : {}),
        };
      }
      if (frame) {
        sess.frameId = frame.frameId;
        sess.frameUrl = frame.url;
        sess.frameWidth = frame.width;
        sess.frameHeight = frame.height;
      }
      sess.updatedAt = new Date().toISOString();

      this.appendRecentAction(sess, {
        label: `Inspect ${inspection.window.appName}`,
        detail: ocrMeta.triggered
          ? `${inspection.elements.length} controls (${ocrMeta.fusedOcrCount} OCR)`
          : `${inspection.elements.length} controls detected`,
        verification: inspection.gateDetected ? undefined : "verified",
        status: inspection.gateDetected ? "waiting_approval" : "done",
      });

      if (inspection.gateDetected) {
        await this.transitionToTakeoverForGate(sess, inspection.gateDetected);
      }

      const nowMs = Date.now();
      this.emitLiveSnapshot(sess, {
        id: `cu:inspect:${inspection.window.windowId}`,
        kind: "computer_use",
        title: `Inspected ${inspection.window.appName}`,
        status: inspection.gateDetected ? "takeover" : "done",
        detail: inspection.gateDetected
          ? sess.note
          : `${inspection.window.title} · ${inspection.elements.length} controls${ocrMeta.triggered ? ` (${ocrMeta.fusedOcrCount} OCR)` : ""}`,
        chips: [
          inspection.window.appName,
          `${inspection.elements.length} controls`,
          ...(ocrMeta.triggered ? ["Hybrid OCR"] : []),
          ...(inspection.gateDetected ? ["Takeover"] : ["Verified ✓"]),
        ],
        startedAt: nowMs,
        finishedAt: nowMs,
        durationMs: ocrMeta.durationMs ?? 0,
      });

      return {
        inspection,
        session: this.toPublicSession(sess),
        ...(frame ? { frame } : {}),
      };
    } finally {
      this.activeControllers.delete(ctrl);
    }
  }

  async captureWindow(
    selector: WindowSelector & {
      sessionId?: string;
      taskId?: string;
      runId?: string;
      signal?: AbortSignal;
    },
  ): Promise<{
    frame: WindowCapture;
    session?: ComputerUseSessionSnapshot;
  }> {
    this.assertEnabledAndAllowed(selector.app);
    const ctrl = new AbortController();
    this.activeControllers.add(ctrl);
    const signal = selector.signal
      ? AbortSignal.any([selector.signal, ctrl.signal])
      : ctrl.signal;
    try {
      const bin = await this.driver.captureWindowBinary({
        ...selector,
        signal,
      });
      const frame = this.screenshotStore.put(bin);
      let session: ComputerUseSessionSnapshot | undefined;
      if (selector.sessionId || selector.app) {
        const s = this.ensureSession({
          sessionId: selector.sessionId,
          taskId: selector.taskId,
          runId: selector.runId,
          appName: selector.app || "Desktop",
          windowId: selector.windowId,
        });
        const internal = this.sessions.get(s.sessionId)!;
        internal.frameId = frame.frameId;
        internal.frameUrl = frame.url;
        internal.frameWidth = frame.width;
        internal.frameHeight = frame.height;
        internal.updatedAt = new Date().toISOString();
        this.emitLiveSnapshot(internal);
        session = this.toPublicSession(internal);
      }
      return { frame, ...(session ? { session } : {}) };
    } finally {
      this.activeControllers.delete(ctrl);
    }
  }

  async performAction(
    req: ComputerUseActionRequest & {
      sessionId?: string;
      taskId?: string;
      runId?: string;
      captureAfter?: boolean;
    },
  ): Promise<
    ComputerUseActionResult & {
      session: ComputerUseSessionSnapshot;
    }
  > {
    this.assertEnabledAndAllowed(req.app);
    if (req.sessionId) {
      const existing = this.sessions.get(req.sessionId);
      if (existing && existing.status === "stopped") {
        throw new TaskRunnerError(
          "invalid_state",
          409,
          "Computer Use session was emergency-stopped.",
        );
      }
      if (
        existing &&
        (existing.status === "takeover" || existing.status === "paused") &&
        req.action !== "activate_window"
      ) {
        throw new TaskRunnerError(
          "invalid_state",
          409,
          `Computer Use session is currently in "${existing.status}" state; click Resume before continuing.`,
        );
      }
    }

    const ctrl = new AbortController();
    this.activeControllers.add(ctrl);
    const signal = req.signal
      ? AbortSignal.any([req.signal, ctrl.signal])
      : ctrl.signal;

    try {
      let preInspection: WindowInspection | undefined;
      // Pre-check target window for CAPTCHA / password gate before any action!
      if (req.action !== "activate_window") {
        try {
          const preInspect = await this.driver.inspectWindow({
            app: req.app,
            windowId: req.windowId,
            windowIndex: req.windowIndex,
            signal,
          });
          preInspection = preInspect;
          this.assertEnabledAndAllowed(
            preInspect.window.appName,
            preInspect.window.title,
            preInspect.window.bundleIdOrProcess,
          );
          if (preInspect.gateDetected) {
            const s = this.ensureSession({
              sessionId: req.sessionId,
              taskId: req.taskId,
              runId: req.runId,
              appName: preInspect.window.appName,
              windowId: preInspect.window.windowId,
              windowTitle: preInspect.window.title,
            });
            const internal = this.sessions.get(s.sessionId)!;
            internal.latestInspection = preInspect;
            internal.windowBounds = { ...preInspect.window.bounds };
            await this.transitionToTakeoverForGate(
              internal,
              preInspect.gateDetected,
            );
            this.appendRecentAction(internal, {
              label: `Paused on ${preInspect.window.appName}`,
              detail: internal.note,
              status: "waiting_approval",
            });
            this.emitLiveSnapshot(internal, {
              id: `cu:gate:${internal.sessionId}`,
              kind: "computer_use",
              title: `${preInspect.window.appName} needs manual verification`,
              status: "takeover",
              detail: internal.note,
              chips: [preInspect.window.appName, "Takeover"],
              startedAt: Date.now(),
            });
            return {
              ok: false,
              action: req.action,
              verification: "unverified_noop",
              detail: internal.note || "Human verification required.",
              gateDetected: preInspect.gateDetected,
              window: preInspect.window,
              inspection: preInspect,
              session: this.toPublicSession(internal),
            };
          }
        } catch (err) {
          if (err instanceof TaskRunnerError) throw err;
          /* allow action to proceed or fail cleanly in driver */
        }
      }

      const startedAtMs = Date.now();
      const existingSession = req.sessionId
        ? this.sessions.get(req.sessionId)
        : undefined;
      const priorElements: AccessibilityElement[] =
        existingSession?.latestInspection?.elements ?? [];

      // Resolve virtual OCR element targets so Agents can click OCR text semantically
      // and highlight the exact OCR bounding box in ComputerUseViewport!
      const matchedOcrTarget =
        req.action === "click_element"
          ? priorElements.find(
              (el) =>
                el.source === "ocr" &&
                Boolean(el.bounds) &&
                ((req.elementIndex !== undefined &&
                  el.index === req.elementIndex) ||
                  (req.elementIndex === undefined &&
                    req.elementLabel &&
                    el.label
                      .toLowerCase()
                      .includes(req.elementLabel.toLowerCase()))),
            )
          : undefined;

      let effectiveReq: ComputerUseActionRequest = { ...req, signal };
      if (matchedOcrTarget?.bounds) {
        const cx = Math.round(
          matchedOcrTarget.bounds.x + matchedOcrTarget.bounds.width / 2,
        );
        const cy = Math.round(
          matchedOcrTarget.bounds.y + matchedOcrTarget.bounds.height / 2,
        );
        effectiveReq = {
          ...req,
          action: "click_xy",
          x: cx,
          y: cy,
          elementLabel: matchedOcrTarget.label,
          signal,
        };
      }

      const rawResult = await this.driver.performAction(effectiveReq);
      const result: ComputerUseActionResult = matchedOcrTarget?.bounds
        ? {
            ...rawResult,
            targetLabel: rawResult.targetLabel || matchedOcrTarget.label,
            targetElement: {
              index: matchedOcrTarget.index,
              role: matchedOcrTarget.role,
              label: matchedOcrTarget.label,
              actionLabel: "Click",
              bounds: { ...matchedOcrTarget.bounds },
            },
          }
        : rawResult;

      const resolvedApp = result.window?.appName || req.app || "Desktop";
      const s = this.ensureSession({
        sessionId: req.sessionId,
        taskId: req.taskId,
        runId: req.runId,
        appName: resolvedApp,
        windowId: result.window?.windowId || req.windowId,
        windowTitle: result.window?.title,
        status: "active",
      });
      const internal = this.sessions.get(s.sessionId)!;
      if (preInspection && !matchedOcrTarget) {
        internal.latestInspection = preInspection;
        internal.elementCount = preInspection.elements.length;
      }
      if (result.window?.bounds) {
        internal.windowBounds = { ...result.window.bounds };
      } else if (preInspection?.window.bounds) {
        internal.windowBounds = { ...preInspection.window.bounds };
      }

      // Resolve targetElement (prefer explicit driver targetElement, fallback to matched AX element)
      const matchedAx =
        preInspection?.elements.find(
          (e) =>
            (req.elementIndex !== undefined && e.index === req.elementIndex) ||
            (req.elementLabel &&
              e.label.toLowerCase().includes(req.elementLabel.toLowerCase())) ||
            (result.targetLabel && e.label === result.targetLabel),
        ) ??
        internal.latestInspection?.elements.find(
          (e) =>
            (req.elementIndex !== undefined && e.index === req.elementIndex) ||
            (result.targetLabel && e.label === result.targetLabel),
        );
      if (result.targetElement) {
        internal.targetElement = {
          ...result.targetElement,
          actionLabel:
            result.targetElement.actionLabel || actionLabelForRequest(req.action),
        };
      } else if (matchedAx) {
        internal.targetElement = {
          index: matchedAx.index,
          role: matchedAx.role,
          label: matchedAx.label,
          actionLabel: actionLabelForRequest(req.action),
          ...(matchedAx.bounds ? { bounds: { ...matchedAx.bounds } } : {}),
        };
      } else if (result.targetLabel || req.elementLabel) {
        internal.targetElement = {
          label: result.targetLabel || req.elementLabel || req.action,
          actionLabel: actionLabelForRequest(req.action),
        };
      }

      delete internal.pendingProposalId;
      internal.lastAction = result.targetLabel
        ? `${req.action}: ${result.targetLabel}`
        : req.action;
      internal.verification = result.verification;
      internal.updatedAt = new Date().toISOString();

      let frame: WindowCapture | undefined;
      if (req.captureAfter !== false) {
        try {
          const bin = await this.driver.captureWindowBinary({
            app: resolvedApp,
            windowId: internal.windowId,
            signal,
          });
          frame = this.screenshotStore.put(bin);
          internal.frameId = frame.frameId;
          internal.frameUrl = frame.url;
          internal.frameWidth = frame.width;
          internal.frameHeight = frame.height;
        } catch {
          /* ignore optional preview failure */
        }
      }

      const actionDesc = internal.targetElement
        ? `${internal.targetElement.actionLabel || actionLabelForRequest(req.action)} ${internal.targetElement.label}`
        : `${actionLabelForRequest(req.action)} in ${resolvedApp}`;
      this.appendRecentAction(internal, {
        label: actionDesc,
        detail: result.detail,
        verification: result.verification,
        status: result.ok ? "done" : "error",
      });
      const finishedAtMs = Date.now();
      this.emitLiveSnapshot(internal, {
        id: `cu:act:${internal.recentActions.length}`,
        kind: "computer_use",
        title: `${resolvedApp} · ${actionDesc}`,
        status: result.ok ? "done" : "error",
        detail: result.detail,
        chips: [
          resolvedApp,
          ...(result.verification === "verified" ? ["Verified ✓"] : [result.verification]),
        ],
        startedAt: startedAtMs,
        finishedAt: finishedAtMs,
        durationMs: Math.max(0, finishedAtMs - startedAtMs),
      });

      return {
        ...result,
        ...(frame ? { frame } : {}),
        session: this.toPublicSession(internal),
      };
    } finally {
      this.activeControllers.delete(ctrl);
    }
  }

  /**
   * Controls a live Computer Use session:
   * - `pause`: pauses session & releases task runner concurrency lease.
   * - `takeover`: pauses session & releases concurrency lease + optionally raises target app window for human.
   * - `resume`: re-inspects target window's fresh AX tree + captures updated frame so PA sees human changes!
   * - `emergency_stop`: immediately aborts and marks session `stopped`.
   */
  async controlSession(
    sessionId: string,
    action: ComputerUseSessionControlAction,
    opts?: { focusWindow?: boolean; signal?: AbortSignal },
  ): Promise<{
    session: ComputerUseSessionSnapshot;
    inspection?: WindowInspection;
    frame?: WindowCapture;
  }> {
    const internal = this.sessions.get(sessionId);
    if (!internal) {
      throw new TaskRunnerError(
        "not_found",
        404,
        `Computer Use session "${sessionId}" not found.`,
      );
    }

    const now = new Date().toISOString();

    if (action === "emergency_stop") {
      for (const c of this.activeControllers) c.abort();
      internal.status = "stopped";
      internal.note = "Stopped immediately by user.";
      internal.updatedAt = now;
      if (internal.runId && this.taskRegistry) {
        try {
          await this.taskRegistry.controlRun(internal.runId, "cancel");
        } catch {
          /* ignore */
        }
      }
      this.appendRecentAction(internal, {
        label: "Emergency stop",
        detail: internal.note,
        status: "error",
      });
      this.emitLiveSnapshot(internal);
      return { session: this.toPublicSession(internal) };
    }

    if (action === "pause" || action === "takeover") {
      internal.status = action === "takeover" ? "takeover" : "paused";
      internal.note =
        action === "takeover"
          ? "You have taken over control. Click Resume when ready to hand back to PA."
          : "Paused by user.";
      internal.updatedAt = now;

      // NON-STARVATION INVARIANT: pause associated task run so concurrency slot is released!
      if (internal.runId && this.taskRegistry) {
        try {
          await this.taskRegistry.controlRun(internal.runId, "pause");
        } catch {
          /* run may already be paused/absent */
        }
      }

      if (action === "takeover" && opts?.focusWindow !== false) {
        try {
          await this.driver.performAction({
            action: "activate_window",
            app: internal.appName,
            windowId: internal.windowId,
            signal: opts?.signal,
          });
        } catch {
          /* ignore window activation error */
        }
      }

      this.appendRecentAction(internal, {
        label: action === "takeover" ? "Human takeover" : "Paused",
        detail: internal.note,
        status: "done",
      });
      this.emitLiveSnapshot(internal);
      return { session: this.toPublicSession(internal) };
    }

    // resume: refresh fresh AX tree + window capture so PA sees what the human just did!
    if (internal.status === "stopped") {
      throw new TaskRunnerError(
        "invalid_state",
        409,
        "Cannot resume an emergency-stopped Computer Use session.",
      );
    }
    internal.status = "active";
    internal.gateDetected = null;
    internal.note = "Resumed — refreshed window state after human takeover.";
    internal.updatedAt = now;

    let inspection: WindowInspection | undefined;
    let frame: WindowCapture | undefined;
    try {
      const inspected = await this.inspectWindow({
        app: internal.appName,
        windowId: internal.windowId,
        sessionId: internal.sessionId,
        taskId: internal.taskId,
        runId: internal.runId,
        capturePreview: true,
        signal: opts?.signal,
      });
      inspection = inspected.inspection;
      frame = inspected.frame;
    } catch {
      /* keep resumed status if window already closed */
    }

    if (internal.runId && this.taskRegistry && internal.status === "active") {
      try {
        await this.taskRegistry.controlRun(internal.runId, "resume");
      } catch {
        /* run may not be paused or may have pending approval */
      }
    }

    this.emitLiveSnapshot(internal);
    return {
      session: this.toPublicSession(internal),
      ...(inspection ? { inspection } : {}),
      ...(frame ? { frame } : {}),
    };
  }

  /**
   * Global Emergency Stop (`Cmd+Shift+.` / `Ctrl+Shift+.` & Stop button):
   * Immediately aborts all active Computer Use operations and halts all active sessions.
   */
  async emergencyStopAll(): Promise<{
    stoppedCount: number;
    sessions: ComputerUseSessionSnapshot[];
  }> {
    for (const c of this.activeControllers) c.abort();
    this.activeControllers.clear();

    const now = new Date().toISOString();
    let stoppedCount = 0;
    const affected: ComputerUseSessionSnapshot[] = [];

    for (const s of this.sessions.values()) {
      if (s.status !== "completed" && s.status !== "stopped") {
        s.status = "stopped";
        s.note = "Halted by global emergency stop.";
        s.updatedAt = now;
        stoppedCount += 1;
        this.emitLiveSnapshot(s);
        if (s.runId && this.taskRegistry) {
          try {
            await this.taskRegistry.controlRun(s.runId, "cancel");
          } catch {
            /* ignore */
          }
        }
      }
      affected.push(this.toPublicSession(s));
    }

    return { stoppedCount, sessions: affected };
  }

  /**
   * Builds the `registerHostActionDriver("computer_use.", ...)` handler so TaskExecutionRegistry
   * executes Tier 0/1/approved-Tier-2 Computer Use actions through one unified pipeline.
   */
  createHostActionDriver(): HostActionDriver {
    return async (toolName, args, ctx) => {
      const sessionId =
        typeof args.sessionId === "string" ? args.sessionId : undefined;
      const taskId = typeof args.taskId === "string" ? args.taskId : "default";
      const runId = typeof args.runId === "string" ? args.runId : undefined;
      const app =
        typeof args.app === "string"
          ? args.app
          : typeof args.appName === "string"
            ? args.appName
            : undefined;
      const windowId =
        typeof args.windowId === "string" ? args.windowId : undefined;
      const windowIndex =
        typeof args.windowIndex === "number" ? args.windowIndex : undefined;

      if (toolName === "computer_use.list_windows") {
        const windows = await this.listWindows({ app, signal: ctx.signal });
        return { status: "ok", windows };
      }

      if (toolName === "computer_use.match_skill") {
        const match = this.matchSkill({
          appName: app,
          bundleId:
            typeof args.bundleId === "string" ? args.bundleId : undefined,
          processName:
            typeof args.processName === "string" ? args.processName : undefined,
          windowTitle:
            typeof args.windowTitle === "string" ? args.windowTitle : undefined,
          url: typeof args.url === "string" ? args.url : undefined,
          domain: typeof args.domain === "string" ? args.domain : undefined,
          query: typeof args.query === "string" ? args.query : undefined,
        });
        return {
          status: "ok",
          matched: Boolean(match),
          ...(match
            ? {
                skill: match.skill,
                score: match.score,
                matchedBy: match.matchedBy,
              }
            : {}),
          availableSkillIds: this.skillRegistry.list().map((s) => s.id),
        };
      }

      if (
        toolName === "computer_use.inspect_window" ||
        toolName === "computer_use.inspect"
      ) {
        const ocrMode =
          args.ocrMode === "auto" ||
          args.ocrMode === "always" ||
          args.ocrMode === "never"
            ? args.ocrMode
            : undefined;
        const res = await this.inspectWindow({
          app,
          windowId,
          windowIndex,
          ...(ocrMode ? { ocrMode } : {}),
          sessionId,
          taskId,
          runId,
          signal: ctx.signal,
        });
        return {
          status: res.inspection.gateDetected ? "takeover_required" : "ok",
          window: res.inspection.window,
          elements: res.inspection.elements,
          treeText: res.inspection.treeText,
          gateDetected: res.inspection.gateDetected,
          ...(res.inspection.ocr ? { ocr: res.inspection.ocr } : {}),
          ...(res.inspection.matchedSkill
            ? { matchedSkill: res.inspection.matchedSkill }
            : {}),
          session: res.session,
          ...(res.frame ? { frame: res.frame } : {}),
        };
      }

      if (
        toolName === "computer_use.capture_window" ||
        toolName === "computer_use.screenshot"
      ) {
        const res = await this.captureWindow({
          app,
          windowId,
          windowIndex,
          sessionId,
          taskId,
          runId,
          signal: ctx.signal,
        });
        return {
          status: "ok",
          frame: res.frame,
          ...(res.session ? { session: res.session } : {}),
        };
      }

      const action: ComputerUseActionType =
        (typeof args.action === "string"
          ? (args.action as ComputerUseActionType)
          : ACTION_BY_TOOL_NAME[toolName]) ?? "click_element";

      const actionRes = await this.performAction({
        action,
        app,
        windowId,
        windowIndex,
        elementIndex:
          typeof args.elementIndex === "number"
            ? args.elementIndex
            : typeof args.elementIndex === "string" && /^\d+$/.test(args.elementIndex)
              ? Number(args.elementIndex)
              : undefined,
        elementLabel:
          typeof args.elementLabel === "string"
            ? args.elementLabel
            : typeof args.target === "string"
              ? args.target
              : undefined,
        value: typeof args.value === "string" ? args.value : undefined,
        text: typeof args.text === "string" ? args.text : undefined,
        key: typeof args.key === "string" ? args.key : undefined,
        keys: Array.isArray(args.keys) ? args.keys.map(String) : undefined,
        direction:
          args.direction === "up" ||
          args.direction === "down" ||
          args.direction === "left" ||
          args.direction === "right"
            ? args.direction
            : undefined,
        amount: typeof args.amount === "number" ? args.amount : undefined,
        x: typeof args.x === "number" ? args.x : undefined,
        y: typeof args.y === "number" ? args.y : undefined,
        sessionId,
        taskId,
        runId,
        signal: ctx.signal,
      });

      return {
        status: actionRes.gateDetected
          ? "takeover_required"
          : actionRes.ok
            ? "executed"
            : "failed",
        action: actionRes.action,
        verification: actionRes.verification,
        detail: actionRes.detail,
        ...(actionRes.targetLabel ? { targetLabel: actionRes.targetLabel } : {}),
        ...(actionRes.readBackValue !== undefined
          ? { readBackValue: actionRes.readBackValue }
          : {}),
        ...(actionRes.gateDetected ? { gateDetected: actionRes.gateDetected } : {}),
        ...(actionRes.frame ? { frame: actionRes.frame } : {}),
        session: actionRes.session,
      };
    };
  }
}
