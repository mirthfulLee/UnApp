import type { Failure } from "../src/protocol.ts";
import {
  classifyCliFailure,
  runSandboxedProbe,
  type SandboxedEnvironment,
} from "./sandboxRunner.ts";

export type AcpDialectId =
  | "default"
  | "antigravity"
  | "claude"
  | "cursor"
  | "grok"
  | "opencode";

export type AcpTransport = "acp" | "claude-cli" | "agy-cli";

export type AcpLaunchSpec = {
  readonly id: string;
  readonly name: string;
  readonly vendor: string;
  readonly registryId: string;
  readonly binary: string;
  readonly args: readonly string[];
  readonly transport: AcpTransport;
  readonly dialectId: AcpDialectId;
  readonly installHint: string;
};

export type AcpDialectSupportProbe = {
  supported: boolean;
  version: string | null;
  reason?: string;
};

export type AcpDialect = {
  readonly id: AcpDialectId;
  /** Transform launch arguments before spawning the ACP agent. */
  prepareLaunchArgs?: (
    baseArgs: readonly string[],
    opts: { model?: string; effort?: string },
  ) => string[];
  /** Optional environment hygiene adjustments on top of SandboxedEnvironment. */
  prepareEnv?: (env: SandboxedEnvironment) => SandboxedEnvironment;
  /** Classify dialect-specific auth/quota/unavailable errors. */
  classifyError?: (errorText: string) => Failure | null;
  /** Normalize text chunks from ACP session/update notifications. */
  extractTextChunk?: (update: unknown) => string | null;
  /** Normalize usage metadata from ACP prompt responses. */
  extractUsage?: (meta: unknown) => unknown;
  /** Zero-quota read-only probe verifying whether a binary supports ACP stdio. */
  probeAcpSupport?: (
    executable: string,
    env: SandboxedEnvironment,
    signal: AbortSignal,
  ) => Promise<AcpDialectSupportProbe>;
};

const VERSION_RE = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,24})?)\b/;

export function parseSemverVersion(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (
    !trimmed ||
    trimmed.length > 256 ||
    /[\p{Cc}\p{Cf}]/u.test(trimmed.replace(/\r?\n/g, ""))
  ) {
    return null;
  }
  const match = trimmed.match(VERSION_RE);
  return match ? match[1] : null;
}

function defaultExtractTextChunk(update: unknown): string | null {
  if (!update || typeof update !== "object") return null;
  const u = update as Record<string, unknown>;
  if (u.sessionUpdate !== "agent_message_chunk") return null;
  const content = u.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    const c = content as Record<string, unknown>;
    if (c.type === "text" && typeof c.text === "string") return c.text;
  }
  return null;
}

function defaultExtractUsage(meta: unknown): unknown {
  if (!meta || typeof meta !== "object") return undefined;
  const rec = meta as Record<string, unknown>;
  if ("usage" in rec && rec.usage !== undefined) return rec.usage;
  if ("tokenUsage" in rec && rec.tokenUsage !== undefined) return rec.tokenUsage;
  return undefined;
}

const DEFAULT_DIALECT: AcpDialect = Object.freeze({
  id: "default",
  prepareLaunchArgs: (baseArgs) => [...baseArgs],
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => classifyCliFailure(text),
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
});

const ANTIGRAVITY_DIALECT: AcpDialect = Object.freeze({
  id: "antigravity",
  prepareLaunchArgs: (baseArgs) => {
    const out = [...baseArgs];
    if (out[0] === "acp") {
      if (!out.includes("--stdio")) out.push("--stdio");
      if (!out.includes("--sandbox")) out.push("--sandbox");
      if (!out.includes("--disable-telemetry")) out.push("--disable-telemetry");
    }
    return out;
  },
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => {
    if (
      /quota|media.budget|rate[\s._-]?limit|usage[\s._-]?limit|exhausted|\b429\b/i.test(
        text,
      )
    ) {
      return "limit";
    }
    if (
      /verification.required|not logged in|login required|unauthorized|unauthenticated|sign in|\b401\b|\b403\b|-32000/i.test(
        text,
      )
    ) {
      return "login";
    }
    return classifyCliFailure(text);
  },
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
  async probeAcpSupport(executable, env, signal) {
    const [verRes, helpRes] = await Promise.all([
      runSandboxedProbe({
        executable,
        args: ["--version"],
        env,
        signal,
        cwdPrefix: "unapp-agy-ver-",
        timeoutMs: 5000,
        maxStdoutBytes: 4096,
      }),
      runSandboxedProbe({
        executable,
        args: ["acp", "--help"],
        env,
        signal,
        cwdPrefix: "unapp-agy-acp-",
        timeoutMs: 5000,
        maxStdoutBytes: 16 * 1024,
      }),
    ]);

    const version =
      verRes.ok && !verRes.exceeded && verRes.code === 0
        ? parseSemverVersion(verRes.stdout)
        : null;

    const helpOutput = helpRes.ok ? `${helpRes.stdout}\n${helpRes.stderr}` : "";
    if (
      helpRes.ok &&
      !helpRes.exceeded &&
      helpRes.code === 0 &&
      /\bacp\b/i.test(helpOutput)
    ) {
      return { supported: true, version };
    }
    return {
      supported: false,
      version,
      reason: "Installed agy CLI does not expose the `agy acp` subcommand.",
    };
  },
});

const CLAUDE_DIALECT: AcpDialect = Object.freeze({
  id: "claude",
  prepareLaunchArgs: (baseArgs) => [...baseArgs],
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => {
    if (/credit|rate[\s._-]?limit|overloaded|quota|\b429\b/i.test(text)) {
      return "limit";
    }
    if (
      /not logged in|login|authentication|invalid api key|unauthorized|\b401\b|\b403\b/i.test(
        text,
      )
    ) {
      return "login";
    }
    return classifyCliFailure(text);
  },
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
});

const CURSOR_DIALECT: AcpDialect = Object.freeze({
  id: "cursor",
  prepareLaunchArgs: (baseArgs) => [...baseArgs],
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => classifyCliFailure(text),
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
});

const GROK_DIALECT: AcpDialect = Object.freeze({
  id: "grok",
  prepareLaunchArgs: (baseArgs) => [...baseArgs],
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => classifyCliFailure(text),
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
});

const OPENCODE_DIALECT: AcpDialect = Object.freeze({
  id: "opencode",
  prepareLaunchArgs: (baseArgs) => [...baseArgs],
  prepareEnv: (env) => ({ ...env }),
  classifyError: (text) => classifyCliFailure(text),
  extractTextChunk: defaultExtractTextChunk,
  extractUsage: defaultExtractUsage,
});

const DIALECTS: Record<AcpDialectId, AcpDialect> = {
  default: DEFAULT_DIALECT,
  antigravity: ANTIGRAVITY_DIALECT,
  claude: CLAUDE_DIALECT,
  cursor: CURSOR_DIALECT,
  grok: GROK_DIALECT,
  opencode: OPENCODE_DIALECT,
};

export function getAcpDialect(id: AcpDialectId = "default"): AcpDialect {
  return DIALECTS[id] ?? DEFAULT_DIALECT;
}
