import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectAuthOrCaptchaGate, formatCompactAxTree } from "./guards.ts";
import type {
  AccessibilityElement,
  ActionVerification,
  CapturedFrameBinary,
  ComputerUseActionRequest,
  ComputerUseActionResult,
  ComputerUseDriver,
  ComputerUsePermissions,
  WindowBounds,
  WindowInfo,
  WindowInspection,
  WindowSelector,
} from "./types.ts";

const DEFAULT_JXA_TIMEOUT_MS = 2500;
const MAX_AX_ELEMENTS = 80;

/**
 * Passive macOS TCC preflight script — NEVER pops a permission prompt!
 * Uses AXIsProcessTrusted() (no prompt options) and CGPreflightScreenCaptureAccess().
 */
export const MACOS_PASSIVE_PERMISSIONS_JXA = `
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
const ax = Boolean($.AXIsProcessTrusted());
const sr = Boolean($.CGPreflightScreenCaptureAccess());
JSON.stringify({ accessibility: ax, screenRecording: sr });
`.trim();

export function buildMacosOpenSettingsUrl(
  target: "accessibility" | "screenRecording",
): string {
  return target === "screenRecording"
    ? "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
    : "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
}

export function buildMacosScreencaptureArgs(opts: {
  windowId?: string;
  bounds?: WindowBounds;
  outPath: string;
}): string[] {
  const winNum =
    opts.windowId && /^\d+$/.test(opts.windowId.trim())
      ? opts.windowId.trim()
      : null;
  if (winNum) {
    // Window-scoped silent capture with no shadow (-x silent, -o no shadow, -l windowId)
    return ["-x", "-o", "-l", winNum, opts.outPath];
  }
  if (opts.bounds && opts.bounds.width > 0 && opts.bounds.height > 0) {
    const x = Math.round(opts.bounds.x);
    const y = Math.round(opts.bounds.y);
    const w = Math.round(opts.bounds.width);
    const h = Math.round(opts.bounds.height);
    return ["-x", "-o", "-R", `${x},${y},${w},${h}`, opts.outPath];
  }
  throw new Error(
    "Window ID or bounds are required for window-scoped screenshot capture.",
  );
}

/**
 * Builds the JXA script that reads its JSON request from stdin (NEVER shell argv!)
 * and executes list_windows, inspect_window, or perform_action with bounded depth & read-back verification.
 */
export function buildMacosJxaStdinScript(): string {
  return `
ObjC.import("Foundation");
ObjC.import("CoreGraphics");
ObjC.import("AppKit");

function readStdinJson() {
  const fh = $.NSFileHandle.fileHandleWithStandardInput;
  const data = fh.readDataToEndOfFile;
  const str = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
  return str && str.trim() ? JSON.parse(str) : {};
}

function safeCall(fn, fallback) {
  try { return fn(); } catch (_) { return fallback; }
}

function listCgWindows(appFilter) {
  const filterLower = appFilter ? String(appFilter).toLowerCase() : "";
  const list = ObjC.deepUnwrap(
    $.CGWindowListCopyWindowInfo(
      $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
      $.kCGNullWindowID
    )
  ) || [];
  const frontApp = safeCall(() => {
    const ws = $.NSWorkspace.sharedWorkspace;
    const active = ws.frontmostApplication;
    return active ? ObjC.unwrap(active.localizedName) : "";
  }, "");
  const out = [];
  for (const item of list) {
    if (!item || Number(item.kCGWindowLayer || 0) !== 0) continue;
    const owner = String(item.kCGWindowOwnerName || "");
    if (!owner) continue;
    if (filterLower && !owner.toLowerCase().includes(filterLower)) continue;
    const b = item.kCGWindowBounds || {};
    const w = Number(b.Width || 0);
    const h = Number(b.Height || 0);
    if (w < 40 || h < 40) continue;
    out.push({
      windowId: String(item.kCGWindowNumber || ""),
      appName: owner,
      bundleIdOrProcess: String(item.kCGWindowOwnerPID || owner),
      title: String(item.kCGWindowName || owner),
      bounds: {
        x: Math.round(Number(b.X || 0)),
        y: Math.round(Number(b.Y || 0)),
        width: Math.round(w),
        height: Math.round(h)
      },
      isFocused: owner === frontApp
    });
    if (out.length >= 40) break;
  }
  return out;
}

function resolveProcessAndWindow(se, req) {
  const procs = se.applicationProcesses.whose({ backgroundOnly: false });
  const appLower = req.app ? String(req.app).toLowerCase() : "";
  let targetProc = null;
  for (let i = 0; i < procs.length; i++) {
    const p = procs[i];
    const name = safeCall(() => String(p.name()), "");
    const bundle = safeCall(() => String(p.bundleIdentifier() || ""), "");
    if (!appLower) {
      if (safeCall(() => p.frontmost(), false)) { targetProc = p; break; }
    } else if (name.toLowerCase() === appLower || name.toLowerCase().includes(appLower) || bundle.toLowerCase().includes(appLower)) {
      targetProc = p;
      break;
    }
  }
  if (!targetProc) throw new Error("Target application window not found.");
  const wins = safeCall(() => targetProc.windows(), []);
  if (!wins || wins.length === 0) throw new Error("Application has no visible windows.");
  const idx = Math.max(0, Math.min(wins.length - 1, Number(req.windowIndex || 0)));
  return { proc: targetProc, win: wins[idx] };
}

function walkAxElements(rootEl, maxElements) {
  const results = [];
  const queue = [{ el: rootEl, depth: 0 }];
  while (queue.length > 0 && results.length < maxElements) {
    const cur = queue.shift();
    if (!cur || cur.depth > 6) continue;
    const el = cur.el;
    const role = safeCall(() => String(el.role()), "");
    const title = safeCall(() => String(el.title() || ""), "");
    const desc = safeCall(() => String(el.description() || ""), "");
    const name = safeCall(() => String(el.name() || ""), "");
    const label = (title || desc || name || "").trim();
    const rawVal = safeCall(() => {
      const v = el.value();
      return v === null || v === undefined ? undefined : String(v);
    }, undefined);
    const enabled = safeCall(() => Boolean(el.enabled()), true);
    const focused = safeCall(() => Boolean(el.focused()), false);
    const actions = safeCall(() => {
      const acts = el.actions();
      const out = [];
      for (let i = 0; i < acts.length; i++) out.push(String(acts[i].name()));
      return out;
    }, []);
    const pos = safeCall(() => el.position(), null);
    const sz = safeCall(() => el.size(), null);
    const bounds = pos && sz ? { x: Math.round(pos[0]), y: Math.round(pos[1]), width: Math.round(sz[0]), height: Math.round(sz[1]) } : undefined;

    const interactive =
      role === "AXButton" ||
      role === "AXTextField" ||
      role === "AXTextArea" ||
      role === "AXSecureTextField" ||
      role === "AXCheckBox" ||
      role === "AXRadioButton" ||
      role === "AXPopUpButton" ||
      role === "AXMenuItem" ||
      role === "AXLink" ||
      role === "AXTab" ||
      actions.includes("AXPress");

    if (interactive || (label && role === "AXStaticText" && cur.depth <= 4)) {
      results.push({
        index: results.length,
        role: role || "AXUnknown",
        label: label || role || "element",
        ...(rawVal !== undefined && role !== "AXSecureTextField" ? { value: rawVal.slice(0, 240) } : {}),
        actions,
        enabled,
        focused,
        ...(bounds ? { bounds } : {}),
        _ref: el
      });
    }
    const children = safeCall(() => el.uiElements(), []);
    if (children && children.length > 0 && cur.depth < 6) {
      const cap = Math.min(children.length, 32);
      for (let i = 0; i < cap; i++) {
        queue.push({ el: children[i], depth: cur.depth + 1 });
      }
    }
  }
  return results;
}

const req = readStdinJson();
const op = req.op || "list_windows";

if (op === "list_windows") {
  JSON.stringify({ ok: true, windows: listCgWindows(req.app) });
} else if (op === "inspect_window") {
  const se = Application("System Events");
  const { proc, win } = resolveProcessAndWindow(se, req);
  const appName = safeCall(() => String(proc.name()), req.app || "App");
  const bundleId = safeCall(() => String(proc.bundleIdentifier() || appName), appName);
  const winTitle = safeCall(() => String(win.name() || appName), appName);
  const pos = safeCall(() => win.position(), [0, 0]);
  const sz = safeCall(() => win.size(), [800, 600]);
  const cgList = listCgWindows(appName);
  const matchedCg = cgList.find((w) => w.title === winTitle) || cgList[0];
  const maxEl = Math.max(1, Math.min(${MAX_AX_ELEMENTS}, Number(req.maxElements || ${MAX_AX_ELEMENTS})));
  const walked = walkAxElements(win, maxEl);
  const elements = walked.map(({ _ref, ...pub }) => pub);
  JSON.stringify({
    ok: true,
    window: {
      windowId: matchedCg ? matchedCg.windowId : "0",
      appName,
      bundleIdOrProcess: bundleId,
      title: winTitle,
      bounds: { x: Math.round(pos[0]), y: Math.round(pos[1]), width: Math.round(sz[0]), height: Math.round(sz[1]) },
      isFocused: safeCall(() => Boolean(proc.frontmost()), false)
    },
    elements
  });
} else if (op === "perform_action") {
  const se = Application("System Events");
  const { proc, win } = resolveProcessAndWindow(se, req);
  const action = String(req.action || "");
  if (action === "activate_window") {
    proc.frontmost = true;
    safeCall(() => win.actions.byName("AXRaise").perform(), null);
    JSON.stringify({ ok: true, action, verification: "verified", detail: "Brought window forward for human takeover." });
  } else if (action === "click_element") {
    const walked = walkAxElements(win, ${MAX_AX_ELEMENTS});
    const target = walked[Number(req.elementIndex ?? -1)];
    if (!target) throw new Error("Element index out of range.");
    const pressed = safeCall(() => { target._ref.actions.byName("AXPress").perform(); return true; }, false);
    if (!pressed) {
      JSON.stringify({ ok: false, action, verification: "unverified_noop", detail: "AXPress unavailable on target element.", targetLabel: target.label });
    } else {
      delay(0.25);
      JSON.stringify({ ok: true, action, verification: "verified", detail: "Invoked AXPress in background.", targetLabel: target.label });
    }
  } else if (action === "set_value") {
    const walked = walkAxElements(win, ${MAX_AX_ELEMENTS});
    const target = walked[Number(req.elementIndex ?? -1)];
    if (!target) throw new Error("Element index out of range.");
    const desired = String(req.value ?? "");
    const wrote = safeCall(() => { target._ref.value = desired; return true; }, false);
    delay(0.25);
    const readBack = safeCall(() => String(target._ref.value() ?? ""), "");
    let verification = "unverified_noop";
    if (wrote && readBack === desired) verification = "verified";
    else if (wrote && readBack !== desired) verification = "unverified_mismatch";
    JSON.stringify({
      ok: verification === "verified",
      action,
      verification,
      detail: verification === "verified" ? "Updated AXValue and verified read-back." : "AXValue read-back did not match desired value.",
      targetLabel: target.label,
      readBackValue: readBack.slice(0, 240)
    });
  } else if (action === "press_key" || action === "hotkey" || action === "type_text") {
    proc.frontmost = true;
    delay(0.1);
    if (action === "type_text") {
      se.keystroke(String(req.text ?? req.value ?? ""));
    } else if (action === "press_key") {
      const k = String(req.key || "");
      if (k.toLowerCase() === "enter" || k.toLowerCase() === "return") se.keyCode(36);
      else if (k.toLowerCase() === "escape" || k.toLowerCase() === "esc") se.keyCode(53);
      else if (k.toLowerCase() === "tab") se.keyCode(48);
      else se.keystroke(k);
    } else {
      const keys = Array.isArray(req.keys) ? req.keys : [];
      const mods = [];
      let mainKey = "";
      for (const k of keys) {
        const l = String(k).toLowerCase();
        if (l === "cmd" || l === "command" || l === "meta") mods.push("command down");
        else if (l === "shift") mods.push("shift down");
        else if (l === "alt" || l === "option") mods.push("option down");
        else if (l === "ctrl" || l === "control") mods.push("control down");
        else mainKey = String(k);
      }
      se.keystroke(mainKey, { using: mods });
    }
    JSON.stringify({ ok: true, action, verification: "unverified_synthetic", detail: "Dispatched synthetic keyboard event." });
  } else if (action === "click_xy") {
    const x = Number(req.x);
    const y = Number(req.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      JSON.stringify({ ok: false, action, verification: "unverified_noop", detail: "Valid numeric x and y coordinates are required for click_xy." });
    } else {
      proc.frontmost = true;
      safeCall(() => win.actions.byName("AXRaise").perform(), null);
      delay(0.08);
      const pt = $.CGPointMake(x, y);
      const down = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, pt, $.kCGMouseButtonLeft);
      const up = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, pt, $.kCGMouseButtonLeft);
      $.CGEventPost($.kCGHIDEventTap, down);
      delay(0.03);
      $.CGEventPost($.kCGHIDEventTap, up);
      delay(0.15);
      JSON.stringify({
        ok: true,
        action,
        verification: "unverified_synthetic",
        detail: "Clicked screen coordinate (" + Math.round(x) + ", " + Math.round(y) + ").",
        ...(req.elementLabel ? { targetLabel: String(req.elementLabel) } : {})
      });
    }
  } else {
    JSON.stringify({ ok: false, action, verification: "unverified_noop", detail: "Unsupported macOS action." });
  }
} else {
  throw new Error("Unknown op: " + op);
}
`.trim();
}

export function buildMacosActionStdinPayload(
  req: ComputerUseActionRequest,
): string {
  return JSON.stringify({
    op: "perform_action",
    action: req.action,
    ...(req.app ? { app: req.app } : {}),
    ...(req.windowId ? { windowId: req.windowId } : {}),
    ...(req.windowIndex !== undefined ? { windowIndex: req.windowIndex } : {}),
    ...(req.elementIndex !== undefined ? { elementIndex: req.elementIndex } : {}),
    ...(req.elementLabel ? { elementLabel: req.elementLabel } : {}),
    ...(req.value !== undefined ? { value: req.value } : {}),
    ...(req.text !== undefined ? { text: req.text } : {}),
    ...(req.key !== undefined ? { key: req.key } : {}),
    ...(req.keys !== undefined ? { keys: req.keys } : {}),
    ...(req.direction !== undefined ? { direction: req.direction } : {}),
    ...(req.amount !== undefined ? { amount: req.amount } : {}),
    ...(req.x !== undefined ? { x: req.x } : {}),
    ...(req.y !== undefined ? { y: req.y } : {}),
  });
}

export function parseMacosVerificationResponse(
  rawStdout: string,
  fallbackAction: ComputerUseActionRequest["action"],
): ComputerUseActionResult {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    return {
      ok: false,
      action: fallbackAction,
      verification: "unverified_noop",
      detail: "macOS JXA returned empty response.",
    };
  }
  const parsed = JSON.parse(trimmed) as {
    ok?: boolean;
    action?: ComputerUseActionRequest["action"];
    verification?: ActionVerification;
    detail?: string;
    targetLabel?: string;
    readBackValue?: string;
  };
  const validVerification: ActionVerification =
    parsed.verification === "verified" ||
    parsed.verification === "unverified_noop" ||
    parsed.verification === "unverified_mismatch" ||
    parsed.verification === "unverified_synthetic"
      ? parsed.verification
      : "unverified_noop";
  return {
    ok: Boolean(parsed.ok),
    action: parsed.action ?? fallbackAction,
    verification: validVerification,
    detail: parsed.detail || "Completed macOS action.",
    ...(parsed.targetLabel ? { targetLabel: parsed.targetLabel } : {}),
    ...(parsed.readBackValue !== undefined
      ? { readBackValue: parsed.readBackValue }
      : {}),
  };
}

function runCommandWithStdin(
  cmd: string,
  args: string[],
  opts: { stdin?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error, code = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) rejectPromise(err);
      else resolvePromise({ stdout, stderr, code });
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error("Computer Use command aborted."));
    };
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error(`Command "${cmd}" timed out.`));
    }, opts.timeoutMs ?? DEFAULT_JXA_TIMEOUT_MS);
    timer.unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.once("error", (err) => finish(err));
    child.once("close", (code) => finish(undefined, code ?? 1));

    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin, "utf8");
    }
    child.stdin.end();
  });
}

export class MacosComputerUseDriver implements ComputerUseDriver {
  readonly name = "macos" as const;

  async checkPermissions(): Promise<ComputerUsePermissions> {
    if (process.platform !== "darwin") {
      return {
        platform: process.platform === "win32" ? "win32" : "linux",
        supported: false,
        accessibility: "not_applicable",
        screenRecording: "not_applicable",
        notes: "macOS driver is only available on darwin.",
      };
    }
    try {
      const res = await runCommandWithStdin(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", MACOS_PASSIVE_PERMISSIONS_JXA],
        { timeoutMs: 2500 },
      );
      if (res.code !== 0) {
        return {
          platform: "darwin",
          supported: true,
          accessibility: "denied",
          screenRecording: "denied",
          notes: "Unable to query macOS permissions passively.",
        };
      }
      const parsed = JSON.parse(res.stdout.trim() || "{}") as {
        accessibility?: boolean;
        screenRecording?: boolean;
      };
      return {
        platform: "darwin",
        supported: true,
        accessibility: parsed.accessibility ? "granted" : "denied",
        screenRecording: parsed.screenRecording ? "granted" : "denied",
      };
    } catch {
      return {
        platform: "darwin",
        supported: true,
        accessibility: "denied",
        screenRecording: "denied",
        notes: "Passive permission check timed out.",
      };
    }
  }

  async openPermissionSettings(
    target: "accessibility" | "screenRecording",
  ): Promise<{ opened: boolean; note?: string }> {
    if (process.platform !== "darwin") {
      return { opened: false, note: "Not running on macOS." };
    }
    const url = buildMacosOpenSettingsUrl(target);
    const res = await runCommandWithStdin("/usr/bin/open", [url], {
      timeoutMs: 3000,
    });
    return {
      opened: res.code === 0,
      note:
        res.code === 0
          ? "Opened macOS System Settings."
          : res.stderr.trim() || "Failed to open System Settings.",
    };
  }

  async listWindows(opts?: {
    app?: string;
    signal?: AbortSignal;
  }): Promise<WindowInfo[]> {
    const payload = JSON.stringify({
      op: "list_windows",
      ...(opts?.app ? { app: opts.app } : {}),
    });
    const res = await runCommandWithStdin(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", buildMacosJxaStdinScript()],
      { stdin: payload, timeoutMs: DEFAULT_JXA_TIMEOUT_MS, signal: opts?.signal },
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || "Failed to list macOS windows.");
    }
    const parsed = JSON.parse(res.stdout.trim() || "{}") as {
      windows?: WindowInfo[];
    };
    return Array.isArray(parsed.windows) ? parsed.windows : [];
  }

  async inspectWindow(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<WindowInspection> {
    const payload = JSON.stringify({
      op: "inspect_window",
      ...(selector.app ? { app: selector.app } : {}),
      ...(selector.windowId ? { windowId: selector.windowId } : {}),
      ...(selector.windowIndex !== undefined
        ? { windowIndex: selector.windowIndex }
        : {}),
      maxElements: Math.min(MAX_AX_ELEMENTS, selector.maxElements ?? MAX_AX_ELEMENTS),
    });
    const res = await runCommandWithStdin(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", buildMacosJxaStdinScript()],
      {
        stdin: payload,
        timeoutMs: DEFAULT_JXA_TIMEOUT_MS,
        signal: selector.signal,
      },
    );
    if (res.code !== 0) {
      throw new Error(
        res.stderr.trim() || "Failed to inspect macOS Accessibility tree.",
      );
    }
    const parsed = JSON.parse(res.stdout.trim() || "{}") as {
      window: WindowInfo;
      elements: AccessibilityElement[];
    };
    const elements = Array.isArray(parsed.elements) ? parsed.elements : [];
    const treeText = formatCompactAxTree(parsed.window, elements);
    const gateDetected = detectAuthOrCaptchaGate(
      parsed.window.title,
      elements,
      treeText,
    );
    return {
      window: parsed.window,
      elements,
      treeText,
      gateDetected,
    };
  }

  async captureWindowBinary(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<CapturedFrameBinary> {
    const windows = await this.listWindows({
      app: selector.app,
      signal: selector.signal,
    });
    const chosen =
      (selector.windowId
        ? windows.find((w) => w.windowId === selector.windowId)
        : undefined) ??
      windows[selector.windowIndex ?? 0];
    if (!chosen) {
      throw new Error("Target window not found for screenshot capture.");
    }
    const tmpDir = mkdtempSync(join(tmpdir(), "unapp-cu-cap-"));
    const outPath = join(tmpDir, "window.png");
    try {
      const args = buildMacosScreencaptureArgs({
        windowId: chosen.windowId,
        bounds: chosen.bounds,
        outPath,
      });
      const res = await runCommandWithStdin("/usr/sbin/screencapture", args, {
        timeoutMs: 4000,
        signal: selector.signal,
      });
      if (res.code !== 0) {
        throw new Error(
          res.stderr.trim() || "macOS window screenshot capture failed.",
        );
      }
      const buffer = readFileSync(outPath);
      return {
        buffer,
        mimeType: "image/png",
        width: chosen.bounds.width || 800,
        height: chosen.bounds.height || 600,
      };
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  async performAction(
    req: ComputerUseActionRequest,
  ): Promise<ComputerUseActionResult> {
    const payload = buildMacosActionStdinPayload(req);
    const res = await runCommandWithStdin(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", buildMacosJxaStdinScript()],
      {
        stdin: payload,
        timeoutMs: 4000,
        signal: req.signal,
      },
    );
    if (res.code !== 0) {
      return {
        ok: false,
        action: req.action,
        verification: "unverified_noop",
        detail: res.stderr.trim() || "macOS Accessibility action failed.",
      };
    }
    return parseMacosVerificationResponse(res.stdout, req.action);
  }
}
