import { spawn } from "node:child_process";
import type {
  NativeCommandErrorResult,
  NativeCommandExecutionInput,
  NativeCommandExecutionOutput,
  NativeCommandRunner,
  PermissionRequiredResult,
  PlatformNotSupportedResult,
} from "./types.ts";

export const OSASCRIPT_PATH = "/usr/bin/osascript";
export const SHORTCUTS_CLI_PATH = "/usr/bin/shortcuts";

export const MACOS_FULL_DISK_ACCESS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
export const MACOS_AUTOMATION_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";

export const DEFAULT_NATIVE_TIMEOUT_MS = 10_000;
export const DEFAULT_NATIVE_MAX_BUFFER = 512 * 1024;

export function isMacOsPlatform(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "darwin";
}

export function makePlatformNotSupported(
  feature: string,
  platform: NodeJS.Platform = process.platform,
): PlatformNotSupportedResult {
  return {
    ok: false,
    status: "platform_not_supported",
    platform,
    supportedPlatform: "darwin",
    feature,
    message: `${feature} requires macOS (darwin); current platform is "${platform}".`,
    messageZh: `${feature} 仅支持在 macOS 系统运行，当前平台为 "${platform}"，已安全降级跳过。`,
  };
}

export function makeFullDiskAccessGuide(
  dbPath: string,
  diagnosticCode?: string,
): PermissionRequiredResult {
  return {
    ok: false,
    status: "permission_required",
    permission: "full_disk_access",
    targetApp: "Messages",
    settingsUrl: MACOS_FULL_DISK_ACCESS_URL,
    message:
      "macOS Full Disk Access permission is required to read iMessage history (~/Library/Messages/chat.db) in read-only mode.",
    messageZh:
      "读取本机「信息 (iMessage)」历史记录需要 macOS「完全磁盘访问权限」，当前尚未授权。",
    steps: [
      "Open macOS System Settings -> Privacy & Security -> Full Disk Access.",
      "Enable access for UnApp (or the terminal/Node host running UnApp).",
      `Restart UnApp if prompted, then retry reading ${dbPath}.`,
    ],
    stepsZh: [
      "打开 macOS「系统设置」→「隐私与安全性」→「完全磁盘访问权限」。",
      "在列表中勾选允许 UnApp（或当前运行 UnApp 的终端 / Node 宿主）。",
      `按系统提示重启后，再次重试只读访问 ${dbPath}。`,
    ],
    ...(diagnosticCode ? { diagnosticCode } : {}),
  };
}

export function makeAutomationPermissionGuide(
  targetApp: string,
  diagnosticCode?: string,
): PermissionRequiredResult {
  return {
    ok: false,
    status: "permission_required",
    permission: "automation",
    targetApp,
    settingsUrl: MACOS_AUTOMATION_SETTINGS_URL,
    message: `macOS Automation permission for "${targetApp}" was denied or is not yet enabled.`,
    messageZh: `尚未获得控制 macOS「${targetApp}」的自动化（Automation）系统授权。`,
    steps: [
      "Open macOS System Settings -> Privacy & Security -> Automation.",
      `Expand UnApp (or your terminal host) and enable "${targetApp}".`,
      "Retry your request once enabled.",
    ],
    stepsZh: [
      "打开 macOS「系统设置」→「隐私与安全性」→「自动化」。",
      `展开 UnApp（或运行宿主），勾选允许控制「${targetApp}」。`,
      "开启后重新尝试当前操作。",
    ],
    ...(diagnosticCode ? { diagnosticCode } : {}),
  };
}

export function isAutomationPermissionDeniedError(errText: string): boolean {
  const lower = errText.toLowerCase();
  return (
    lower.includes("-1743") ||
    lower.includes("not authorized to send apple events") ||
    lower.includes("not permitted to send apple events") ||
    lower.includes("errAEEventNotPermitted".toLowerCase()) ||
    lower.includes("不允许发送 apple 事件")
  );
}

/**
 * Default safe process runner using `spawn` with `shell: false`, optional stdin piping,
 * bounded stdout/stderr buffers, and timeout + AbortSignal cancellation.
 */
export const defaultNativeCommandRunner: NativeCommandRunner = async (
  input: NativeCommandExecutionInput,
): Promise<NativeCommandExecutionOutput> => {
  const timeoutMs = input.timeoutMs ?? DEFAULT_NATIVE_TIMEOUT_MS;
  const maxBuffer = input.maxBuffer ?? DEFAULT_NATIVE_MAX_BUFFER;

  return await new Promise<NativeCommandExecutionOutput>((resolve, reject) => {
    const child = spawn(input.command, input.args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      reject(err);
    };

    const onAbort = () => {
      finishError(new Error("Native macOS command was aborted."));
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      finishError(new Error(`Native macOS command timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        finishError(new Error("Native command stdout exceeded safe buffer limit."));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) {
        finishError(new Error("Native command stderr exceeded safe buffer limit."));
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      finishError(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode: typeof code === "number" ? code : 1,
      });
    });

    if (input.stdin !== undefined) {
      child.stdin.write(input.stdin, "utf8");
    }
    child.stdin.end();
  });
};

/**
 * Shared JXA stdin JSON helper embedded in macOS scripts so arbitrary user text
 * NEVER enters shell arguments or string interpolation.
 */
export const JXA_READ_STDIN_HELPER = `
ObjC.import("Foundation");
function readStdinPayload() {
  var fh = $.NSFileHandle.fileHandleWithStandardInput;
  var data = fh.readDataToEndOfFile;
  var str = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
  return str && str.trim() ? JSON.parse(str) : {};
}
`.trim();

export function buildOsascriptJxaCommand(
  script: string,
  payload: Record<string, unknown>,
  opts?: { timeoutMs?: number; signal?: AbortSignal },
): NativeCommandExecutionInput {
  return {
    command: OSASCRIPT_PATH,
    args: ["-l", "JavaScript", "-e", script],
    stdin: JSON.stringify(payload),
    timeoutMs: opts?.timeoutMs ?? DEFAULT_NATIVE_TIMEOUT_MS,
    signal: opts?.signal,
  };
}

export async function runJxaJson<T>(
  runner: NativeCommandRunner,
  targetApp: string,
  script: string,
  payload: Record<string, unknown>,
  opts?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<
  | { ok: true; data: T }
  | PermissionRequiredResult
  | NativeCommandErrorResult
> {
  try {
    const cmd = buildOsascriptJxaCommand(script, payload, opts);
    const out = await runner(cmd);
    if (out.exitCode !== 0) {
      const errText = (out.stderr || out.stdout || "").trim();
      if (isAutomationPermissionDeniedError(errText)) {
        return makeAutomationPermissionGuide(targetApp, "-1743");
      }
      return {
        ok: false,
        status: "command_failed",
        message: `macOS Automation failed for ${targetApp}: ${errText.slice(0, 200) || `exit ${out.exitCode}`}`,
        messageZh: `调用 macOS「${targetApp}」失败：${errText.slice(0, 200) || `退出码 ${out.exitCode}`}`,
        detail: errText.slice(0, 400),
      };
    }

    const trimmed = out.stdout.trim();
    if (!trimmed) {
      return { ok: true, data: {} as T };
    }
    try {
      return { ok: true, data: JSON.parse(trimmed) as T };
    } catch {
      return {
        ok: false,
        status: "command_failed",
        message: `macOS Automation for ${targetApp} returned invalid JSON output.`,
        messageZh: `macOS「${targetApp}」返回了无法解析的脚本结果。`,
        detail: trimmed.slice(0, 240),
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isAutomationPermissionDeniedError(msg)) {
      return makeAutomationPermissionGuide(targetApp, "-1743");
    }
    return {
      ok: false,
      status: "command_failed",
      message: `Failed executing osascript for ${targetApp}: ${msg.slice(0, 200)}`,
      messageZh: `执行 macOS「${targetApp}」脚本异常：${msg.slice(0, 200)}`,
      detail: msg.slice(0, 400),
    };
  }
}
