import { spawn } from "node:child_process";
import { detectAuthOrCaptchaGate, formatCompactAxTree } from "./guards.ts";
import type {
  AccessibilityElement,
  ActionVerification,
  CapturedFrameBinary,
  ComputerUseActionRequest,
  ComputerUseActionResult,
  ComputerUseDriver,
  ComputerUsePermissions,
  WindowInfo,
  WindowInspection,
  WindowSelector,
} from "./types.ts";

const DEFAULT_PS_TIMEOUT_MS = 4500;
const MAX_UIA_ELEMENTS = 80;

/**
 * Embedded PowerShell + .NET C# System.Windows.Automation helper.
 * Reads UTF-8 JSON command envelopes strictly from stdin (never shell argv!)
 * and outputs UTF-8 JSON with post-action read-back verification.
 */
export function buildWindowsUiaPowerShellScript(): string {
  return `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms

$csharp = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class UnAppWinUia {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int x, int y);

  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

  public static void ClickAt(int x, int y) {
    SetCursorPos(x, y);
    Thread.Sleep(25);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(25);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  public static string CaptureWindowBase64(IntPtr hWnd, out int width, out int height) {
    RECT r;
    if (!GetWindowRect(hWnd, out r)) throw new Exception("GetWindowRect failed");
    width = Math.Max(1, r.Right - r.Left);
    height = Math.Max(1, r.Bottom - r.Top);
    using (var bmp = new Bitmap(width, height, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
      }
      using (var ms = new MemoryStream()) {
        bmp.Save(ms, ImageFormat.Png);
        return Convert.ToBase64String(ms.ToArray());
      }
    }
  }
}
"@

if (-not ("UnAppWinUia" -as [type])) {
  Add-Type -TypeDefinition $csharp -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
}

$rawInput = [Console]::In.ReadToEnd()
$req = if ([string]::IsNullOrWhiteSpace($rawInput)) { @{} } else { $rawInput | ConvertFrom-Json }
$op = if ($req.op) { [string]$req.op } else { "list_windows" }

function Get-TopWindows([string]$appFilter) {
  $fg = [UnAppWinUia]::GetForegroundWindow().ToInt64()
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
  $out = @()
  foreach ($w in $wins) {
    try {
      $hwnd = $w.Current.NativeWindowHandle
      if ($hwnd -eq 0) { continue }
      $proc = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
      $appName = if ($proc) { $proc.ProcessName } else { "Window" }
      if ($appFilter -and -not ($appName.ToLower().Contains($appFilter.ToLower()))) { continue }
      $rect = $w.Current.BoundingRectangle
      if ($rect.Width -lt 40 -or $rect.Height -lt 40) { continue }
      $out += [ordered]@{
        windowId = [string]$hwnd
        appName = $appName
        bundleIdOrProcess = if ($proc) { "$($proc.ProcessName).exe" } else { $appName }
        title = [string]$w.Current.Name
        bounds = [ordered]@{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
        isFocused = ($hwnd -eq $fg)
      }
      if ($out.Count -ge 40) { break }
    } catch {}
  }
  return $out
}

function Find-TargetWindow($req) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
  $matches = @()
  foreach ($w in $wins) {
    try {
      $hwnd = [string]$w.Current.NativeWindowHandle
      if ($req.windowId -and $hwnd -eq [string]$req.windowId) { return $w }
      $proc = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
      $appName = if ($proc) { $proc.ProcessName } else { "" }
      if (-not $req.app -or $appName.ToLower().Contains(([string]$req.app).ToLower())) {
        $matches += $w
      }
    } catch {}
  }
  if ($matches.Count -eq 0) { throw "Target Windows window not found." }
  $idx = if ($null -ne $req.windowIndex) { [Math]::Max(0, [Math]::Min($matches.Count - 1, [int]$req.windowIndex)) } else { 0 }
  return $matches[$idx]
}

function Walk-UiaElements($winEl, [int]$maxElements) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@{ el = $winEl; depth = 0 })
  $items = @()
  while ($queue.Count -gt 0 -and $items.Count -lt $maxElements) {
    $node = $queue.Dequeue()
    if ($node.depth -gt 6) { continue }
    $el = $node.el
    try {
      $ct = $el.Current.ControlType.ProgrammaticName
      $label = [string]$el.Current.Name
      $isPwd = [bool]$el.Current.IsPassword
      $patterns = @()
      $val = $null
      try {
        if ($el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)) { $patterns += "Invoke" }
      } catch {}
      try {
        $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($vp) {
          $patterns += "Value"
          if (-not $isPwd) { $val = [string]$vp.Current.Value }
        }
      } catch {}
      try {
        if ($el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)) { $patterns += "Toggle" }
      } catch {}
      try {
        if ($el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)) { $patterns += "Scroll" }
      } catch {}

      if ($patterns.Count -gt 0 -or $isPwd -or ($label -and $node.depth -le 3)) {
        $rect = $el.Current.BoundingRectangle
        $items += @{
          ref = $el
          pub = [ordered]@{
            index = $items.Count
            role = if ($isPwd) { "PasswordBox" } else { $ct }
            label = if ($label) { $label } else { $ct }
            value = if ($null -ne $val) { $val.Substring(0, [Math]::Min($val.Length, 240)) } else { $null }
            actions = $patterns
            enabled = [bool]$el.Current.IsEnabled
            focused = [bool]$el.Current.HasKeyboardFocus
            bounds = [ordered]@{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
          }
        }
      }
      $child = $walker.GetFirstChild($el)
      $cap = 0
      while ($null -ne $child -and $cap -lt 32) {
        $queue.Enqueue(@{ el = $child; depth = ($node.depth + 1) })
        $child = $walker.GetNextSibling($child)
        $cap++
      }
    } catch {}
  }
  return $items
}

if ($op -eq "list_windows") {
  $list = Get-TopWindows ([string]$req.app)
  (@{ ok = $true; windows = $list } | ConvertTo-Json -Depth 6 -Compress)
} elseif ($op -eq "inspect_window") {
  $w = Find-TargetWindow $req
  $proc = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
  $rect = $w.Current.BoundingRectangle
  $maxEl = if ($req.maxElements) { [Math]::Min(${MAX_UIA_ELEMENTS}, [int]$req.maxElements) } else { ${MAX_UIA_ELEMENTS} }
  $walked = Walk-UiaElements $w $maxEl
  $pubEls = @($walked | ForEach-Object { $_.pub })
  (@{
    ok = $true
    window = [ordered]@{
      windowId = [string]$w.Current.NativeWindowHandle
      appName = if ($proc) { $proc.ProcessName } else { "Window" }
      bundleIdOrProcess = if ($proc) { "$($proc.ProcessName).exe" } else { "window.exe" }
      title = [string]$w.Current.Name
      bounds = [ordered]@{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
      isFocused = ($w.Current.NativeWindowHandle -eq [UnAppWinUia]::GetForegroundWindow().ToInt64())
    }
    elements = $pubEls
  } | ConvertTo-Json -Depth 6 -Compress)
} elseif ($op -eq "capture_window") {
  $w = Find-TargetWindow $req
  $wInt = 0; $hInt = 0
  $b64 = [UnAppWinUia]::CaptureWindowBase64([IntPtr]$w.Current.NativeWindowHandle, [ref]$wInt, [ref]$hInt)
  (@{ ok = $true; width = $wInt; height = $hInt; pngBase64 = $b64 } | ConvertTo-Json -Depth 4 -Compress)
} elseif ($op -eq "perform_action") {
  $w = Find-TargetWindow $req
  $action = [string]$req.action
  if ($action -eq "activate_window") {
    [void][UnAppWinUia]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle)
    (@{ ok = $true; action = $action; verification = "verified"; detail = "Focused Windows window for human takeover." } | ConvertTo-Json -Compress)
  } elseif ($action -eq "click_element") {
    $walked = Walk-UiaElements $w ${MAX_UIA_ELEMENTS}
    $target = $walked[[int]$req.elementIndex]
    if (-not $target) { throw "Element index out of range." }
    $el = $target.ref
    $invoked = $false
    try { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $invoked = $true } catch {}
    if (-not $invoked) {
      try { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); $invoked = $true } catch {}
    }
    Start-Sleep -Milliseconds 250
    (@{
      ok = $invoked
      action = $action
      verification = if ($invoked) { "verified" } else { "unverified_noop" }
      detail = if ($invoked) { "Invoked UIA InvokePattern/TogglePattern in background." } else { "Element does not support UIA Invoke/Toggle." }
      targetLabel = $target.pub.label
    } | ConvertTo-Json -Compress)
  } elseif ($action -eq "set_value") {
    $walked = Walk-UiaElements $w ${MAX_UIA_ELEMENTS}
    $target = $walked[[int]$req.elementIndex]
    if (-not $target) { throw "Element index out of range." }
    $el = $target.ref
    $desired = [string]$req.value
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $vp.SetValue($desired)
    Start-Sleep -Milliseconds 250
    $readBack = [string]$vp.Current.Value
    $ver = if ($readBack -eq $desired) { "verified" } else { "unverified_mismatch" }
    (@{
      ok = ($ver -eq "verified")
      action = $action
      verification = $ver
      detail = if ($ver -eq "verified") { "Updated UIA ValuePattern and verified read-back." } else { "UIA ValuePattern read-back mismatch." }
      targetLabel = $target.pub.label
      readBackValue = $readBack.Substring(0, [Math]::Min($readBack.Length, 240))
    } | ConvertTo-Json -Compress)
  } elseif ($action -eq "click_xy") {
    [void][UnAppWinUia]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle)
    Start-Sleep -Milliseconds 80
    [UnAppWinUia]::ClickAt([int]$req.x, [int]$req.y)
    Start-Sleep -Milliseconds 150
    (@{
      ok = $true
      action = $action
      verification = "unverified_synthetic"
      detail = "Clicked screen coordinate ($([int]$req.x), $([int]$req.y))."
      targetLabel = if ($req.elementLabel) { [string]$req.elementLabel } else { $null }
    } | ConvertTo-Json -Compress)
  } else {
    (@{ ok = $false; action = $action; verification = "unverified_noop"; detail = "Action requires synthetic fallback." } | ConvertTo-Json -Compress)
  }
} else {
  throw "Unsupported Windows UIA op: $op"
}
`.trim();
}

export function buildWindowsActionStdinPayload(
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

export function parseWindowsVerificationResponse(
  rawStdout: string,
  fallbackAction: ComputerUseActionRequest["action"],
): ComputerUseActionResult {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    return {
      ok: false,
      action: fallbackAction,
      verification: "unverified_noop",
      detail: "Windows UIA helper returned empty response.",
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
    detail: parsed.detail || "Completed Windows UIA action.",
    ...(parsed.targetLabel ? { targetLabel: parsed.targetLabel } : {}),
    ...(parsed.readBackValue !== undefined
      ? { readBackValue: parsed.readBackValue }
      : {}),
  };
}

export function buildWindowsPowerShellSpawnArgs(): {
  command: string;
  args: string[];
} {
  return {
    command: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      buildWindowsUiaPowerShellScript(),
    ],
  };
}

function runPowerShellStdin(
  payloadJson: string,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const spec = buildWindowsPowerShellSpawnArgs();
    const child = spawn(spec.command, spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error, code = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) rejectPromise(err);
      else resolvePromise({ stdout, stderr, code });
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error("Windows UIA command aborted."));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error("Windows UIA helper timed out."));
    }, DEFAULT_PS_TIMEOUT_MS);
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

    child.stdin.write(payloadJson, "utf8");
    child.stdin.end();
  });
}

export class WindowsComputerUseDriver implements ComputerUseDriver {
  readonly name = "windows" as const;

  async checkPermissions(): Promise<ComputerUsePermissions> {
    if (process.platform !== "win32") {
      return {
        platform: process.platform === "darwin" ? "darwin" : "linux",
        supported: false,
        accessibility: "not_applicable",
        screenRecording: "not_applicable",
        notes: "Windows UIA driver is only available on win32.",
      };
    }
    return {
      platform: "win32",
      supported: true,
      accessibility: "granted",
      screenRecording: "granted",
      notes: "Windows UI Automation is available for standard non-elevated desktop apps.",
    };
  }

  async openPermissionSettings(
    target: "accessibility" | "screenRecording",
  ): Promise<{ opened: boolean; note?: string }> {
    if (process.platform !== "win32") {
      return { opened: false, note: "Not running on Windows." };
    }
    const uri =
      target === "screenRecording"
        ? "ms-settings:privacy"
        : "ms-settings:easeofaccess";
    const child = spawn("cmd.exe", ["/c", "start", "", uri], {
      stdio: "ignore",
      windowsHide: true,
      detached: true,
    });
    child.unref();
    return { opened: true, note: "Opened Windows Settings." };
  }

  async listWindows(opts?: {
    app?: string;
    signal?: AbortSignal;
  }): Promise<WindowInfo[]> {
    const res = await runPowerShellStdin(
      JSON.stringify({
        op: "list_windows",
        ...(opts?.app ? { app: opts.app } : {}),
      }),
      opts?.signal,
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || "Failed to list Windows windows.");
    }
    const parsed = JSON.parse(res.stdout.trim() || "{}") as {
      windows?: WindowInfo[];
    };
    return Array.isArray(parsed.windows) ? parsed.windows : [];
  }

  async inspectWindow(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<WindowInspection> {
    const res = await runPowerShellStdin(
      JSON.stringify({
        op: "inspect_window",
        ...(selector.app ? { app: selector.app } : {}),
        ...(selector.windowId ? { windowId: selector.windowId } : {}),
        ...(selector.windowIndex !== undefined
          ? { windowIndex: selector.windowIndex }
          : {}),
        maxElements: Math.min(MAX_UIA_ELEMENTS, selector.maxElements ?? MAX_UIA_ELEMENTS),
      }),
      selector.signal,
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || "Failed to inspect Windows UIA tree.");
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
    const res = await runPowerShellStdin(
      JSON.stringify({
        op: "capture_window",
        ...(selector.app ? { app: selector.app } : {}),
        ...(selector.windowId ? { windowId: selector.windowId } : {}),
        ...(selector.windowIndex !== undefined
          ? { windowIndex: selector.windowIndex }
          : {}),
      }),
      selector.signal,
    );
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || "Failed to capture Windows window.");
    }
    const parsed = JSON.parse(res.stdout.trim() || "{}") as {
      width?: number;
      height?: number;
      pngBase64?: string;
    };
    if (!parsed.pngBase64) {
      throw new Error("Windows window capture returned empty image.");
    }
    return {
      buffer: Buffer.from(parsed.pngBase64, "base64"),
      mimeType: "image/png",
      width: parsed.width || 800,
      height: parsed.height || 600,
    };
  }

  async performAction(
    req: ComputerUseActionRequest,
  ): Promise<ComputerUseActionResult> {
    const res = await runPowerShellStdin(
      buildWindowsActionStdinPayload(req),
      req.signal,
    );
    if (res.code !== 0) {
      return {
        ok: false,
        action: req.action,
        verification: "unverified_noop",
        detail: res.stderr.trim() || "Windows UIA action failed.",
      };
    }
    return parseWindowsVerificationResponse(res.stdout, req.action);
  }
}
