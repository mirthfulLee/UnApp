import { basename } from "node:path";
import {
  buildSandboxedEnv,
  locateLocalBinary,
  type SandboxedEnvironment,
  type SandboxProbeOptions,
} from "./sandboxRunner.ts";
import {
  getAcpDialect,
  type AcpDialectId,
  type AcpLaunchSpec,
  type AcpTransport,
} from "./acpDialect.ts";

export { locateLocalBinary, type AcpTransport };

export const ACP_PRESET_IDS = [
  "claude-acp",
  "antigravity-acp",
  "codex-acp",
  "cursor",
  "grok-build",
  "muse-code",
  "opencode",
  "minimax-code",
  "mimo-code",
  "amp-acp",
  "qwen-code",
  "codebuddy-code",
  "kimi-code",
  "gemini",
  "github-copilot-cli",
] as const;

export type AcpPresetId = (typeof ACP_PRESET_IDS)[number];
export type AcpAgentId = AcpPresetId | "custom";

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
  readonly dialectId: AcpDialectId;
  readonly candidates: readonly AcpCandidate[];
  readonly installHint: string;
};

export type AcpDetectedPreset = {
  id: AcpPresetId;
  name: string;
  vendor: string;
  registryId: string;
  dialectId: AcpDialectId;
  installed: boolean;
  transport: AcpTransport | null;
  executable?: string;
  resolvedArgs?: string[];
  resolvedCommand: string;
  installHint: string;
};

export type AcpEnvironment = SandboxedEnvironment;
export type ProbeOptions = SandboxProbeOptions;

export type ResolvedAcpTarget =
  | {
      found: true;
      agentId: AcpAgentId;
      name: string;
      vendor: string;
      registryId: string;
      dialectId: AcpDialectId;
      transport: AcpTransport;
      executable: string;
      args: string[];
      resolvedCommand: string;
      installHint: string;
      environment: AcpEnvironment;
      launchSpec: AcpLaunchSpec;
    }
  | {
      found: false;
      agentId: AcpAgentId;
      name: string;
      vendor: string;
      registryId: string;
      dialectId: AcpDialectId;
      installHint: string;
      reason: string;
    };

export const ACP_PRESETS: readonly AcpPreset[] = Object.freeze([
  {
    id: "claude-acp",
    name: "Claude Code",
    vendor: "Anthropic",
    registryId: "claude-acp",
    dialectId: "claude",
    candidates: [
      { binary: "claude-agent-acp", args: [], transport: "acp" },
      { binary: "claude", args: [], transport: "claude-cli" },
    ],
    installHint:
      "npm i -g @zed-industries/claude-agent-acp  (or install claude CLI)",
  },
  {
    id: "antigravity-acp",
    name: "Google Antigravity",
    vendor: "Google",
    registryId: "antigravity-acp",
    dialectId: "antigravity",
    candidates: [
      {
        binary: "agy",
        args: ["acp", "--stdio", "--sandbox", "--disable-telemetry"],
        transport: "acp",
      },
    ],
    installHint:
      "Install Antigravity CLI (`agy`) and ensure `agy acp` is in PATH",
  },
  {
    id: "codex-acp",
    name: "Codex",
    vendor: "OpenAI",
    registryId: "codex-acp",
    dialectId: "default",
    candidates: [{ binary: "codex-acp", args: [], transport: "acp" }],
    installHint: "npm i -g @zed-industries/codex-acp",
  },
  {
    id: "cursor",
    name: "Cursor",
    vendor: "Cursor",
    registryId: "cursor",
    dialectId: "cursor",
    candidates: [
      { binary: "cursor-agent", args: ["acp"], transport: "acp" },
      { binary: "cursor", args: ["acp"], transport: "acp" },
    ],
    installHint:
      "Install Cursor CLI (`cursor-agent`) so `cursor-agent acp` is available",
  },
  {
    id: "grok-build",
    name: "Grok Build",
    vendor: "xAI",
    registryId: "grok-build",
    dialectId: "grok",
    candidates: [{ binary: "grok", args: ["agent", "stdio"], transport: "acp" }],
    installHint:
      "Install Grok CLI (`grok`) with ACP `grok agent stdio` support",
  },
  {
    id: "muse-code",
    name: "Muse Code",
    vendor: "Muse",
    registryId: "muse-code",
    dialectId: "default",
    candidates: [{ binary: "muse-code", args: ["acp"], transport: "acp" }],
    installHint:
      "Install Muse Code CLI (`muse-code`) so `muse-code acp` is available",
  },
  {
    id: "opencode",
    name: "OpenCode",
    vendor: "Anomaly",
    registryId: "opencode",
    dialectId: "opencode",
    candidates: [{ binary: "opencode", args: ["acp"], transport: "acp" }],
    installHint: "brew install opencode  (or npm i -g opencode-ai)",
  },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    vendor: "MiniMax",
    registryId: "minimax-code",
    dialectId: "default",
    candidates: [
      { binary: "mcode", args: ["acp"], transport: "acp" },
      { binary: "minimax-code", args: ["acp"], transport: "acp" },
    ],
    installHint:
      "Install MiniMax Code CLI (`mcode` / `minimax-code`) with `acp` subcommand",
  },
  {
    id: "mimo-code",
    name: "MiMo Code",
    vendor: "Xiaomi",
    registryId: "mimo-code",
    dialectId: "default",
    candidates: [
      { binary: "mimo-code", args: ["acp"], transport: "acp" },
      { binary: "mimo", args: ["acp"], transport: "acp" },
    ],
    installHint:
      "Install MiMo Code CLI (`mimo-code` / `mimo`) locally with `acp` subcommand",
  },
  {
    id: "amp-acp",
    name: "Amp",
    vendor: "Sourcegraph",
    registryId: "amp-acp",
    dialectId: "default",
    candidates: [{ binary: "amp", args: ["acp"], transport: "acp" }],
    installHint: "npm i -g @sourcegraph/amp  (provides `amp acp`)",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    vendor: "Alibaba",
    registryId: "qwen-code",
    dialectId: "default",
    candidates: [{ binary: "qwen", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @qwen-code/qwen-code  (provides `qwen --acp`)",
  },
  {
    id: "codebuddy-code",
    name: "CodeBuddy Code",
    vendor: "Tencent",
    registryId: "codebuddy-code",
    dialectId: "default",
    candidates: [{ binary: "codebuddy", args: ["--acp"], transport: "acp" }],
    installHint:
      "npm i -g @tencent-ai/codebuddy-code  (provides `codebuddy --acp`)",
  },
  {
    id: "kimi-code",
    name: "Kimi Code",
    vendor: "Moonshot AI",
    registryId: "kimi-code",
    dialectId: "default",
    candidates: [{ binary: "kimi", args: ["acp"], transport: "acp" }],
    installHint: "Install Kimi Code CLI (`kimi`) so `kimi acp` is available",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    vendor: "Google",
    registryId: "gemini",
    dialectId: "default",
    candidates: [{ binary: "gemini", args: ["--acp"], transport: "acp" }],
    installHint: "npm i -g @google/gemini-cli  (provides `gemini --acp`)",
  },
  {
    id: "github-copilot-cli",
    name: "GitHub Copilot CLI",
    vendor: "GitHub",
    registryId: "github-copilot-cli",
    dialectId: "default",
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

export function validateCustomAcpCommand(raw: string):
  | { ok: true; command: string }
  | { ok: false; reason: string } {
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
      reason:
        "Custom ACP command must not contain parent directory traversal (..).",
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

export function validateCustomAcpArgs(rawArgs: readonly string[]):
  | { ok: true; args: string[] }
  | { ok: false; reason: string } {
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

export function buildAcpEnvironment(
  executable: string,
  opts: ProbeOptions = {},
): AcpEnvironment {
  return buildSandboxedEnv(executable, opts);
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
  if (transport === "agy-cli") {
    return `${name} -p --output-format stream-json --sandbox`;
  }
  return args.length ? `${name} ${args.join(" ")}` : name;
}

export function probeAcpRegistry(opts: ProbeOptions = {}): AcpDetectedPreset[] {
  const env = opts.env ?? process.env;
  const claudeOverride = env.UNAPP_CLAUDE_BIN?.trim();
  const agyOverride = env.UNAPP_AGY_BIN?.trim();

  return ACP_PRESETS.map((preset) => {
    for (const candidate of preset.candidates) {
      let foundPath: string | null = null;
      if (candidate.transport === "claude-cli" && claudeOverride) {
        foundPath = locateLocalBinary(claudeOverride, opts);
      } else if (preset.id === "antigravity-acp" && agyOverride) {
        foundPath = locateLocalBinary(agyOverride, opts);
      } else {
        foundPath = locateLocalBinary(candidate.binary, opts);
      }
      if (foundPath) {
        const dialect = getAcpDialect(preset.dialectId);
        const preparedArgs = dialect.prepareLaunchArgs
          ? dialect.prepareLaunchArgs(candidate.args, {})
          : [...candidate.args];
        return {
          id: preset.id,
          name: preset.name,
          vendor: preset.vendor,
          registryId: preset.registryId,
          dialectId: preset.dialectId,
          installed: true,
          transport: candidate.transport,
          executable: foundPath,
          resolvedArgs: preparedArgs,
          resolvedCommand: formatResolvedCommand(
            foundPath,
            preparedArgs,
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
      dialectId: preset.dialectId,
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
        dialectId: "default",
        installHint:
          "Configure a local ACP executable path and safe arguments.",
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
        dialectId: "default",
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
        dialectId: "default",
        installHint:
          "Provide safe ACP CLI arguments without shell metacharacters.",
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
        dialectId: "default",
        installHint: `Ensure "${cmdCheck.command}" is installed locally and executable.`,
        reason: `Local ACP executable not found: ${cmdCheck.command}`,
      };
    }
    const environment = buildAcpEnvironment(resolved, opts);
    return {
      found: true,
      agentId: "custom",
      name: "Custom ACP Command",
      vendor: "Custom",
      registryId: "custom",
      dialectId: "default",
      transport: "acp",
      executable: resolved,
      args: argsCheck.args,
      resolvedCommand: formatResolvedCommand(resolved, argsCheck.args, "acp"),
      installHint: "",
      environment,
      launchSpec: {
        id: "custom",
        name: "Custom ACP Command",
        vendor: "Custom",
        registryId: "custom",
        binary: resolved,
        args: argsCheck.args,
        transport: "acp",
        dialectId: "default",
        installHint: "",
      },
    };
  }

  const preset = getAcpPreset(cfg.agentId);
  const dialect = getAcpDialect(preset.dialectId);

  if (overrideBin) {
    const cmdCheck = validateCustomAcpCommand(overrideBin);
    if (!cmdCheck.ok) {
      return {
        found: false,
        agentId: preset.id,
        name: preset.name,
        vendor: preset.vendor,
        registryId: preset.registryId,
        dialectId: preset.dialectId,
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
        dialectId: preset.dialectId,
        installHint: preset.installHint,
        reason: `UNAPP_ACP_BIN executable not found: ${overrideBin}`,
      };
    }
    const baseArgs = [...preset.candidates[0].args];
    const args = dialect.prepareLaunchArgs
      ? dialect.prepareLaunchArgs(baseArgs, {})
      : baseArgs;
    const baseEnv = buildAcpEnvironment(resolved, opts);
    const environment = dialect.prepareEnv ? dialect.prepareEnv(baseEnv) : baseEnv;
    return {
      found: true,
      agentId: preset.id,
      name: preset.name,
      vendor: preset.vendor,
      registryId: preset.registryId,
      dialectId: preset.dialectId,
      transport: "acp",
      executable: resolved,
      args,
      resolvedCommand: formatResolvedCommand(resolved, args, "acp"),
      installHint: preset.installHint,
      environment,
      launchSpec: {
        id: preset.id,
        name: preset.name,
        vendor: preset.vendor,
        registryId: preset.registryId,
        binary: resolved,
        args,
        transport: "acp",
        dialectId: preset.dialectId,
        installHint: preset.installHint,
      },
    };
  }

  const detected = probeAcpRegistry(opts).find((item) => item.id === preset.id);
  if (detected?.installed && detected.executable && detected.transport) {
    const args = detected.resolvedArgs ?? [];
    const baseEnv = buildAcpEnvironment(detected.executable, opts);
    const environment = dialect.prepareEnv ? dialect.prepareEnv(baseEnv) : baseEnv;
    return {
      found: true,
      agentId: preset.id,
      name: preset.name,
      vendor: preset.vendor,
      registryId: preset.registryId,
      dialectId: preset.dialectId,
      transport: detected.transport,
      executable: detected.executable,
      args,
      resolvedCommand: detected.resolvedCommand,
      installHint: preset.installHint,
      environment,
      launchSpec: {
        id: preset.id,
        name: preset.name,
        vendor: preset.vendor,
        registryId: preset.registryId,
        binary: detected.executable,
        args,
        transport: detected.transport,
        dialectId: preset.dialectId,
        installHint: preset.installHint,
      },
    };
  }

  return {
    found: false,
    agentId: preset.id,
    name: preset.name,
    vendor: preset.vendor,
    registryId: preset.registryId,
    dialectId: preset.dialectId,
    installHint: preset.installHint,
    reason: `${preset.name} is not installed locally.`,
  };
}
