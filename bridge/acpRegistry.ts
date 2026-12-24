import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";

export const ACP_PRESET_IDS = [
  "claude-acp",
  "antigravity-acp",
  "codex-acp",
  "cursor",
  "grok-build",
  "muse-code",
  "opencode",
  "minimax-code",
  "amp-acp",
  "qwen-code",
  "codebuddy-code",
  "kimi-code",
  "gemini",
  "github-copilot-cli",
] as const;

export type AcpPresetId = (typeof ACP_PRESET_IDS)[number];
export type AcpAgentId = AcpPresetId | "custom";
export type AcpTransport = "acp" | "claude-cli";

export type AcpCandidate = {
  readonly binary: string;
  readonly args: readonly string[];
  readonly transport: AcpTransport;
};

export type AcpPreset = {
  readonly id: AcpPresetId;
  readonly name: string;
  readonly vendor: string;
  readonly registryId: string;
  readonly candidates: readonly AcpCandidate[];
  readonly installHint: string;
};

export type AcpDetectedPreset = {
  id: AcpPresetId;
  name: string;
  vendor: string;
  registryId: string;
  installed: boolean;
  transport: AcpTransport | null;
  executable?: string;
  resolvedArgs?: string[];
  resolvedCommand: string;
  installHint: string;
};

export type AcpEnvironment = {
  HOME: string;
  PATH: string;
  LANG: string;
};

export type ResolvedAcpTarget =
  | {
      found: true;
      agentId: AcpAgentId;
      name: string;
      vendor: string;
      registryId: string;
      transport: AcpTransport;
      executable: string;
      args: string[];
      resolvedCommand: string;
      installHint: string;
      environment: AcpEnvironment;
    }
  | {
      found: false;
      agentId: AcpAgentId;
      name: string;
      vendor: string;
      registryId: string;
      installHint: string;
      reason: string;
    };

export const ACP_PRESETS: readonly AcpPreset[] = Object.freeze([
  {
    id: "claude-acp",
    name: "Claude Code",
    vendor: "Anthropic",
    registryId: "claude-acp",
    candidates: [
      { binary: "claude-agent-acp", args: [], transport: "acp" },
      { binary: "claude", args: [], transport: "claude-cli" },
    ],
    installHint: "npm i -g @zed-industries/claude-agent-acp  (or install claude CLI)",
  },
  {
    id: "antigravity-acp",
    name: "Google Antigravity",
    vendor: "Google",
    registryId: "antigravity-acp",
    candidates: [{ binary: "agy", args: ["acp"], transport: "acp" }],
    installHint: "Install Antigravity CLI (`agy`) and ensure `agy acp` is in PATH",
  },
  {
    id: "codex-acp",
    name: "Codex",
    vendor: "OpenAI",
    registryId: "codex-acp",
    candidates: [{ binary: "codex-acp", args: [], transport: "acp" }],
    installHint: "npm i -g @zed-industries/codex-acp",
  },
  {
    id: "cursor",
    name: "Cursor",
    vendor: "Cursor",
    registryId: "cursor",
    candidates: [
      { binary: "cursor-agent", args: ["acp"], transport: "acp" },
      { binary: "cursor", args: ["acp"], transport: "acp" },
    ],
    installHint: "Install Cursor CLI (`cursor-agent`) so `cursor-agent acp` is available",
  },
  {
    id: "grok-build",
    name: "Grok Build",
    vendor: "xAI",
    registryId: "grok-build",
    candidates: [{ binary: "grok", args: ["agent", "stdio"], transport: "acp" }],
    installHint: "Install Grok CLI (`grok`) with ACP `grok agent stdio` support",
  },
  {
    id: "muse-code",
    name: "Muse Code",
    vendor: "Muse",
    registryId: "muse-code",
    candidates: [{ binary: "muse-code", args: ["acp"], transport: "acp" }],
    installHint: "Install Muse Code CLI (`muse-code`) so `muse-code acp` is available",
  },
  {
    id: "opencode",
    name: "OpenCode",
    vendor: "Anomaly",
    registryId: "opencode",
    candidates: [{ binary: "opencode", args: ["acp"], transport: "acp" }],
    installHint: "brew install opencode  (or npm i -g opencode-ai)",
  },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    vendor: "MiniMax",
    registryId: "minimax-code",
    candidates: [
      { binary: "mcode", args: ["acp"], transport: "acp" },
      { binary: "minimax-code", args: ["acp"], transport: "acp" },
    ],
    installHint: "Install MiniMax Code CLI (`mcode` / `minimax-code`) with `acp` subcommand",
  },
  {
    id: "amp-acp",
    name: "Amp",
    vendor: "Sourcegraph",
    registryId: "amp-acp",
    candidates: [{ binary: "amp", args: ["acp"], transport: "acp" }],
    installHint: "npm i -g @sourcegraph/amp  (provides `amp acp`)",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    vendor: "Alibaba",
    registryId: "qwen-code",
    candidates: [{ binary: "qwen", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @qwen-code/qwen-code  (provides `qwen --acp`)",
  },
  {
    id: "codebuddy-code",
    name: "CodeBuddy Code",
    vendor: "Tencent",
    registryId: "codebuddy-code",
    candidates: [{ binary: "codebuddy", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @tencent-ai/codebuddy-code  (provides `codebuddy --acp`)",
  },
  {
    id: "kimi-code",
    name: "Kimi Code",
    vendor: "Moonshot AI",
    registryId: "kimi-code",
    candidates: [{ binary: "kimi", args: ["acp"], transport: "acp" }],
    installHint: "Install Kimi Code CLI (`kimi`) so `kimi acp` is available",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    vendor: "Google",
    registryId: "gemini",
    candidates: [{ binary: "gemini", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @google/gemini-cli  (provides `gemini --acp`)",
  },
  {
    id: "github-copilot-cli",
    name: "GitHub Copilot CLI",
    vendor: "GitHub",
    registryId: "github-copilot-cli",
    candidates: [{ binary: "copilot", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @github/copilot  (provides `copilot --acp`)",
  },
]);

const PRESET_MAP = new Map<AcpPresetId, AcpPreset>(
  ACP_PRESETS.map((p) => [p.id, p]),
);

const SAFE_COMMAND_TOKEN_RE = /^[a-zA-Z0-9._/@:+-]{1,256}$/;
const SAFE_ARG_TOKEN_RE = /^[a-zA-Z0-9._/:=@+-]{1,256}$/;
const PATH_TRAVERSAL_RE = /(^|[\\/])\.\.([\\/]|$)/;
const AUTO_DOWNLOAD_RUNNERS = new Set(["npx", "uvx", "pnpx", "bunx", "dlx"]);

export function isAcpPresetId(value: string): value is AcpPresetId {
  return PRESET_MAP.has(value as AcpPresetId);
}

export function isAcpAgentId(value: string): value is AcpAgentId {
  return value === "custom" || isAcpPresetId(value);
}

export function getAcpPreset(id: AcpPresetId): AcpPreset {
  const preset = PRESET_MAP.get(id);
  if (!preset) {
    throw new Error(`Unknown ACP preset: ${id}`);
  }
  return preset;
}

export function validateCustomAcpCommand(raw: string): {
  ok: true;
  command: string;
} | {
  ok: false;
  reason: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, command: "" };
  if (/[\p{Cc}\p{Cf}\r\n\0]/u.test(trimmed)) {
    return {
      ok: false,
      reason: "Custom ACP command contains invalid control characters.",
    };
  }
  if (PATH_TRAVERSAL_RE.test(trimmed)) {
    return {
      ok: false,
      reason: "Custom ACP command must not contain parent directory traversal (..).",
    };
  }
  if (!SAFE_COMMAND_TOKEN_RE.test(trimmed)) {
    return {
      ok: false,
      reason:
        "Custom ACP command must be a bare executable name or absolute path without spaces or shell metacharacters.",
    };
  }
  const base = basename(trimmed).toLowerCase();
  if (AUTO_DOWNLOAD_RUNNERS.has(base)) {
    return {
      ok: false,
      reason: `Blocked implicit package runner "${base}". Install the ACP binary locally instead.`,
    };
  }
  return { ok: true, command: trimmed };
}

export function validateCustomAcpArgs(rawArgs: readonly string[]): {
  ok: true;
  args: string[];
} | {
  ok: false;
  reason: string;
} {
  if (rawArgs.length > 16) {
    return {
      ok: false,
      reason: "Custom ACP args support at most 16 arguments.",
    };
  }
  const cleaned: string[] = [];
  for (const raw of rawArgs) {
    const token = raw.trim();
    if (!token) continue;
    if (/[\p{Cc}\p{Cf}\r\n\0]/u.test(token)) {
      return {
        ok: false,
        reason: "Custom ACP argument contains invalid control characters.",
      };
    }
    if (PATH_TRAVERSAL_RE.test(token)) {
      return {
        ok: false,
        reason: "Custom ACP argument must not contain path traversal (..).",
      };
    }
    if (!SAFE_ARG_TOKEN_RE.test(token)) {
      return {
        ok: false,
        reason:
          "Custom ACP arguments only allow safe flag/path characters (no shell metacharacters or spaces).",
      };
    }
    cleaned.push(token);
  }
  return { ok: true, args: cleaned };
}

export type ProbeOptions = {
  execPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  exists?: (path: string) => boolean;
};

export function buildAcpEnvironment(
  executable: string,
  opts: ProbeOptions = {},
): AcpEnvironment {
  const execPath = opts.execPath ?? process.execPath;
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? homedir();
  const nodeBin = dirname(execPath);

  const pathParts: string[] = [nodeBin];
  const exeDir = dirname(executable);
  if (exeDir && exeDir !== "." && !pathParts.includes(exeDir)) {
    pathParts.push(exeDir);
  }
  const localBin = join(home, ".local", "bin");
  if (!pathParts.includes(localBin)) pathParts.push(localBin);
  if (platform === "darwin") {
    for (const extra of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      if (!pathParts.includes(extra)) pathParts.push(extra);
    }
  } else {
    for (const extra of ["/usr/local/bin"]) {
      if (!pathParts.includes(extra)) pathParts.push(extra);
    }
  }
  for (const sys of ["/usr/bin", "/bin"]) {
    if (!pathParts.includes(sys)) pathParts.push(sys);
  }

  return {
    HOME: home,
    PATH: pathParts.join(":"),
    LANG: "en_US.UTF-8",
  };
}

export function locateLocalBinary(
  binary: string,
  opts: ProbeOptions = {},
): string | null {
  const execPath = opts.execPath ?? process.execPath;
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const exists = opts.exists ?? existsSync;

  const trimmed = binary.trim();
  if (!trimmed) return null;

  if (isAbsolute(trimmed)) {
    return exists(trimmed) ? trimmed : null;
  }

  const dirs: string[] = [
    join(home, ".local", "bin"),
    dirname(execPath),
  ];
  if (platform === "darwin") {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  } else {
    dirs.push("/usr/local/bin", "/usr/bin");
  }
  for (const part of (env.PATH ?? "").split(delimiter)) {
    const dir = part.trim();
    if (dir && !dirs.includes(dir)) dirs.push(dir);
  }

  for (const dir of dirs) {
    const candidate = join(dir, trimmed);
    if (exists(candidate)) return candidate;
  }
  return null;
}

function formatResolvedCommand(
  binaryOrPath: string,
  args: readonly string[],
  transport: AcpTransport,
): string {
  const name = basename(binaryOrPath);
  if (transport === "claude-cli") {
    return `${name} -p --output-format stream-json --tools ""`;
  }
  return args.length ? `${name} ${args.join(" ")}` : name;
}

export function probeAcpRegistry(opts: ProbeOptions = {}): AcpDetectedPreset[] {
  const env = opts.env ?? process.env;
  const claudeOverride = env.UNAPP_CLAUDE_BIN?.trim();

  return ACP_PRESETS.map((preset) => {
    for (const candidate of preset.candidates) {
      let foundPath: string | null = null;
      if (candidate.transport === "claude-cli" && claudeOverride) {
        foundPath = locateLocalBinary(claudeOverride, opts);
      } else {
        foundPath = locateLocalBinary(candidate.binary, opts);
      }
      if (foundPath) {
        return {
          id: preset.id,
          name: preset.name,
          vendor: preset.vendor,
          registryId: preset.registryId,
          installed: true,
          transport: candidate.transport,
          executable: foundPath,
          resolvedArgs: [...candidate.args],
          resolvedCommand: formatResolvedCommand(
            foundPath,
            candidate.args,
            candidate.transport,
          ),
          installHint: preset.installHint,
        };
      }
    }
    const primary = preset.candidates[0];
    return {
      id: preset.id,
      name: preset.name,
      vendor: preset.vendor,
      registryId: preset.registryId,
      installed: false,
      transport: null,
      resolvedCommand: formatResolvedCommand(
        primary.binary,
        primary.args,
        primary.transport,
      ),
      installHint: preset.installHint,
    };
  });
}

export function resolveAcpTarget(
  cfg: {
    agentId: AcpAgentId;
    customCommand?: string;
    customArgs?: readonly string[];
  },
  opts: ProbeOptions = {},
): ResolvedAcpTarget {
  const env = opts.env ?? process.env;
  const overrideBin = env.UNAPP_ACP_BIN?.trim();

  if (cfg.agentId === "custom") {
    const rawCmd = overrideBin || cfg.customCommand?.trim() || "";
    if (!rawCmd) {
      return {
        found: false,
        agentId: "custom",
        name: "Custom ACP Command",
        vendor: "Custom",
        registryId: "custom",
        installHint: "Configure a local ACP executable path and safe arguments.",
        reason: "No custom ACP command configured.",
      };
    }
    const cmdCheck = validateCustomAcpCommand(rawCmd);
    if (!cmdCheck.ok) {
      return {
        found: false,
        agentId: "custom",
        name: "Custom ACP Command",
        vendor: "Custom",
        registryId: "custom",
        installHint: "Provide a valid local executable name or absolute path.",
        reason: cmdCheck.reason,
      };
    }
    const argsCheck = validateCustomAcpArgs(cfg.customArgs ?? []);
    if (!argsCheck.ok) {
      return {
        found: false,
        agentId: "custom",
        name: "Custom ACP Command",
        vendor: "Custom",
        registryId: "custom",
        installHint: "Provide safe ACP CLI arguments without shell metacharacters.",
        reason: argsCheck.reason,
      };
    }
    const resolved = locateLocalBinary(cmdCheck.command, opts);
    if (!resolved) {
      return {
        found: false,
        agentId: "custom",
        name: "Custom ACP Command",
        vendor: "Custom",
        registryId: "custom",
        installHint: `Ensure "${cmdCheck.command}" is installed locally and executable.`,
        reason: `Local ACP executable not found: ${cmdCheck.command}`,
      };
    }
    return {
      found: true,
      agentId: "custom",
      name: "Custom ACP Command",
      vendor: "Custom",
      registryId: "custom",
      transport: "acp",
      executable: resolved,
      args: argsCheck.args,
      resolvedCommand: formatResolvedCommand(resolved, argsCheck.args, "acp"),
      installHint: "",
      environment: buildAcpEnvironment(resolved, opts),
    };
  }

  const preset = getAcpPreset(cfg.agentId);

  if (overrideBin) {
    const cmdCheck = validateCustomAcpCommand(overrideBin);
    if (!cmdCheck.ok) {
      return {
        found: false,
        agentId: preset.id,
        name: preset.name,
        vendor: preset.vendor,
        registryId: preset.registryId,
        installHint: preset.installHint,
        reason: cmdCheck.reason,
      };
    }
    const resolved = locateLocalBinary(cmdCheck.command, opts);
    if (!resolved) {
      return {
        found: false,
        agentId: preset.id,
        name: preset.name,
        vendor: preset.vendor,
        registryId: preset.registryId,
        installHint: preset.installHint,
        reason: `UNAPP_ACP_BIN executable not found: ${overrideBin}`,
      };
    }
    const primaryArgs = [...preset.candidates[0].args];
    return {
      found: true,
      agentId: preset.id,
      name: preset.name,
      vendor: preset.vendor,
      registryId: preset.registryId,
      transport: "acp",
      executable: resolved,
      args: primaryArgs,
      resolvedCommand: formatResolvedCommand(resolved, primaryArgs, "acp"),
      installHint: preset.installHint,
      environment: buildAcpEnvironment(resolved, opts),
    };
  }

  const detected = probeAcpRegistry(opts).find((item) => item.id === preset.id);
  if (detected?.installed && detected.executable && detected.transport) {
    const args = detected.resolvedArgs ?? [];
    return {
      found: true,
      agentId: preset.id,
      name: preset.name,
      vendor: preset.vendor,
      registryId: preset.registryId,
      transport: detected.transport,
      executable: detected.executable,
      args,
      resolvedCommand: detected.resolvedCommand,
      installHint: preset.installHint,
      environment: buildAcpEnvironment(detected.executable, opts),
    };
  }

  return {
    found: false,
    agentId: preset.id,
    name: preset.name,
    vendor: preset.vendor,
    registryId: preset.registryId,
    installHint: preset.installHint,
    reason: `${preset.name} is not installed locally.`,
  };
}
