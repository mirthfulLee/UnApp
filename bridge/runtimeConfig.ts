import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod/v4";
import { readPrivateJsonFile } from "./http.ts";
import {
  ACP_PRESET_IDS,
  validateCustomAcpArgs,
  validateCustomAcpCommand,
  type AcpAgentId,
} from "./acpRegistry.ts";
import { service, type Service } from "../src/services/contracts.ts";
import type { ModelProviderId } from "./providers/types.ts";

export class RuntimeConfigError extends Error {
  readonly code: "invalid_input" | "invalid_root" | "invalid_url" | "config_io";
  constructor(code: RuntimeConfigError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const providerIdSchema = z.enum([
  "codex",
  "antigravity",
  "acp",
  "openai-compatible",
  "demo-stream",
]);

const antigravityModeSchema = z.enum(["cli", "ag-ui"]);
const antigravityEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
const acpAgentIdSchema = z.enum([...ACP_PRESET_IDS, "custom"]);

const storedOpenAISchema = z.strictObject({
  apiBase: z.string().trim().max(512).optional(),
  model: z.string().trim().max(120).optional(),
  apiKey: z.string().max(4096).optional(),
});

const storedAntigravitySchema = z.strictObject({
  mode: antigravityModeSchema.optional(),
  model: z.string().trim().max(120).optional(),
  effort: antigravityEffortSchema.optional(),
  endpointUrl: z.string().trim().max(512).optional(),
  authToken: z.string().max(4096).optional(),
});

const storedAcpSchema = z.strictObject({
  agentId: acpAgentIdSchema.optional(),
  customCommand: z.string().trim().max(256).optional(),
  customArgs: z.array(z.string().trim().max(256)).max(16).optional(),
  model: z.string().trim().max(120).optional(),
});

const storedRuntimeConfigSchema = z.strictObject({
  activeProvider: providerIdSchema.optional(),
  antigravity: storedAntigravitySchema.optional(),
  acp: storedAcpSchema.optional(),
  openaiCompatible: storedOpenAISchema.optional(),
  localFilesRoot: z.string().trim().max(1024).nullable().optional(),
});

export type StoredRuntimeConfig = z.infer<typeof storedRuntimeConfigSchema>;

export const runtimeSettingsUpdateSchema = z.strictObject({
  activeProvider: providerIdSchema.optional(),
  antigravity: z
    .strictObject({
      mode: antigravityModeSchema.optional(),
      model: z.string().trim().max(120).optional(),
      effort: z.union([antigravityEffortSchema, z.literal("")]).optional(),
      endpointUrl: z.string().trim().max(512).optional(),
      authToken: z.string().max(4096).optional(),
      clearAuthToken: z.boolean().optional(),
    })
    .optional(),
  acp: z
    .strictObject({
      agentId: acpAgentIdSchema.optional(),
      customCommand: z.string().trim().max(256).optional(),
      customArgs: z.array(z.string().trim().max(256)).max(16).optional(),
      model: z.string().trim().max(120).optional(),
    })
    .optional(),
  openaiCompatible: z
    .strictObject({
      apiBase: z.string().trim().max(512).optional(),
      model: z.string().trim().max(120).optional(),
      apiKey: z.string().max(4096).optional(),
      clearApiKey: z.boolean().optional(),
    })
    .optional(),
  localFilesRoot: z.string().trim().max(1024).nullable().optional(),
});
export type RuntimeSettingsUpdate = z.infer<typeof runtimeSettingsUpdateSchema>;

export function resolveRuntimeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.UNAPP_RUNTIME_CONFIG?.trim();
  return custom ? resolve(custom) : join(homedir(), ".config", "unapp", "runtime.json");
}

function safeRealpath(target: string): string | null {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

function isSameOrInside(parent: string, candidate: string): boolean {
  return candidate === parent || candidate.startsWith(parent + sep);
}

const SENSITIVE_DIR_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".config",
  ".kube",
  ".docker",
  ".codex",
  ".git",
]);

const SYSTEM_BLOCKED_DIRS = [
  "/etc",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/proc",
  "/sys",
  "/dev",
  "/root",
  "/var/db",
  "/private/var/db",
  "/var/root",
  "/private/var/root",
];

const HOME_SENSITIVE_SUBDIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config",
  ".kube",
  ".docker",
  ".npm",
  ".codex",
  "Library/Keychains",
  "Library/Application Support",
];

export function validateLocalFilesRoot(
  rawPath: string,
  opts: { home?: string; tempDir?: string } = {},
): { realPath: string; label: string } {
  const trimmed = rawPath.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new RuntimeConfigError(
      "invalid_root",
      "Directory path is empty or contains invalid characters.",
    );
  }
  const home = opts.home ?? homedir();
  const expanded =
    trimmed === "~"
      ? home
      : trimmed.startsWith("~/")
        ? join(home, trimmed.slice(2))
        : trimmed;
  const resolved = resolve(expanded);
  let realPath: string;
  try {
    realPath = realpathSync(resolved);
    if (!statSync(realPath).isDirectory()) {
      throw new RuntimeConfigError(
        "invalid_root",
        "Configured local-files root must be an existing directory.",
      );
    }
  } catch (err) {
    if (err instanceof RuntimeConfigError) throw err;
    throw new RuntimeConfigError(
      "invalid_root",
      "Configured local-files root does not exist or is not accessible.",
    );
  }

  if (realPath === parse(realPath).root) {
    throw new RuntimeConfigError(
      "invalid_root",
      "Blocked: filesystem root (/) cannot be used as local-files root.",
    );
  }

  const realTmp = safeRealpath(opts.tempDir ?? tmpdir());
  const insideTmp = Boolean(realTmp && isSameOrInside(realTmp, realPath));

  const segments = realPath.split(sep).filter(Boolean);
  for (const seg of segments) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase())) {
      throw new RuntimeConfigError(
        "invalid_root",
        `Blocked: sensitive directory "${seg}" cannot be exposed as local-files root.`,
      );
    }
  }

  const realHome = safeRealpath(home);
  if (realHome) {
    if (realPath === realHome) {
      throw new RuntimeConfigError(
        "invalid_root",
        "Blocked: home directory root (~) is too broad; select a dedicated workspace subfolder.",
      );
    }
    for (const relSub of HOME_SENSITIVE_SUBDIRS) {
      const candidate = resolve(realHome, relSub);
      const subReal = safeRealpath(candidate) ?? candidate;
      if (isSameOrInside(subReal, realPath)) {
        throw new RuntimeConfigError(
          "invalid_root",
          "Blocked: user credential or configuration directory cannot be exposed.",
        );
      }
    }
  }

  if (!insideTmp) {
    for (const sysDir of SYSTEM_BLOCKED_DIRS) {
      const sysReal = safeRealpath(sysDir) ?? sysDir;
      if (isSameOrInside(sysReal, realPath)) {
        throw new RuntimeConfigError(
          "invalid_root",
          "Blocked: system directory cannot be exposed as local-files root.",
        );
      }
    }
  }

  return {
    realPath,
    label: (basename(realPath) || "workspace").slice(0, 64),
  };
}

export function validateOpenAIBaseUrl(raw: string): string {
  return validateHttpEndpointUrl(raw, "OpenAI-compatible API base URL");
}

export function validateHttpEndpointUrl(raw: string, label = "Endpoint URL"): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RuntimeConfigError("invalid_url", `Invalid ${label}.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new RuntimeConfigError(
      "invalid_url",
      `${label} must use http:// or https://.`,
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new RuntimeConfigError(
      "invalid_url",
      `${label} must not include credentials, query, or hash.`,
    );
  }
  return trimmed.replace(/\/+$/, "");
}

export function readRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): StoredRuntimeConfig {
  const filePath = resolveRuntimeConfigPath(env);
  if (!existsSync(filePath)) return {};
  try {
    const raw = readPrivateJsonFile(filePath, { maxSize: 64 * 1024, lstat: true });
    if (!raw) return {};
    const parsed = storedRuntimeConfigSchema.safeParse(raw);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function readRuntimeConfigForEnv(
  env: NodeJS.ProcessEnv = process.env,
): StoredRuntimeConfig {
  if (env !== process.env && !env.UNAPP_RUNTIME_CONFIG) return {};
  return readRuntimeConfig(env);
}

export function writeRuntimeConfig(
  config: StoredRuntimeConfig,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const filePath = resolveRuntimeConfigPath(env);
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = join(dir, `.runtime.${randomBytes(6).toString("hex")}.tmp`);
  const payload = JSON.stringify(config, null, 2) + "\n";
  writeFileSync(tmpFile, payload, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmpFile, 0o600);
  renameSync(tmpFile, filePath);
  chmodSync(filePath, 0o600);
}

export function effectiveLocalFilesRoot(
  env: NodeJS.ProcessEnv = process.env,
): { root?: string; source: "env" | "config" | "sample" } {
  const envRoot = env.UNAPP_LOCAL_FILES_ROOT?.trim();
  if (envRoot) return { root: envRoot, source: "env" };
  const cfg = readRuntimeConfig(env);
  if (cfg.localFilesRoot?.trim()) {
    try {
      const checked = validateLocalFilesRoot(cfg.localFilesRoot);
      return { root: checked.realPath, source: "config" };
    } catch {
      return { root: undefined, source: "sample" };
    }
  }
  return { root: undefined, source: "sample" };
}

export function updateRuntimeSettings(
  rawPatch: unknown,
  env: NodeJS.ProcessEnv = process.env,
): { config: StoredRuntimeConfig; localFilesRootChanged: boolean } {
  const parsed = runtimeSettingsUpdateSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new RuntimeConfigError("invalid_input", "Invalid runtime settings payload.");
  }
  const patch = parsed.data;
  const current = readRuntimeConfig(env);
  const next: StoredRuntimeConfig = {
    ...(current.activeProvider ? { activeProvider: current.activeProvider } : {}),
    ...(current.antigravity ? { antigravity: { ...current.antigravity } } : {}),
    ...(current.acp
      ? {
          acp: {
            ...current.acp,
            ...(current.acp.customArgs
              ? { customArgs: [...current.acp.customArgs] }
              : {}),
          },
        }
      : {}),
    ...(current.openaiCompatible
      ? { openaiCompatible: { ...current.openaiCompatible } }
      : {}),
    ...(current.localFilesRoot !== undefined
      ? { localFilesRoot: current.localFilesRoot }
      : {}),
  };

  if (patch.activeProvider !== undefined) {
    next.activeProvider = patch.activeProvider;
  }

  if (patch.antigravity !== undefined) {
    const ag = { ...(next.antigravity ?? {}) };
    if (patch.antigravity.mode !== undefined) {
      ag.mode = patch.antigravity.mode;
    }
    if (patch.antigravity.model !== undefined) {
      const m = patch.antigravity.model.trim();
      if (/[\p{Cc}\p{Cf}]/u.test(m)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Antigravity model name contains invalid control characters.",
        );
      }
      if (m) ag.model = m;
      else delete ag.model;
    }
    if (patch.antigravity.effort !== undefined) {
      if (patch.antigravity.effort === "") delete ag.effort;
      else ag.effort = patch.antigravity.effort;
    }
    if (patch.antigravity.endpointUrl !== undefined) {
      const cleaned = validateHttpEndpointUrl(
        patch.antigravity.endpointUrl,
        "Antigravity AG-UI endpoint URL",
      );
      if (cleaned) ag.endpointUrl = cleaned;
      else delete ag.endpointUrl;
    }
    if (patch.antigravity.clearAuthToken) {
      delete ag.authToken;
    } else if (patch.antigravity.authToken !== undefined) {
      const tok = patch.antigravity.authToken.trim();
      if (/[\r\n\0]/.test(tok)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Auth token contains invalid control characters.",
        );
      }
      if (tok) ag.authToken = tok;
      else delete ag.authToken;
    }
    if (Object.keys(ag).length > 0) next.antigravity = ag;
    else delete next.antigravity;
  }

  if (patch.acp !== undefined) {
    const acpCfg = {
      ...(next.acp ?? {}),
      ...(next.acp?.customArgs ? { customArgs: [...next.acp.customArgs] } : {}),
    };
    if (patch.acp.agentId !== undefined) {
      acpCfg.agentId = patch.acp.agentId;
    }
    if (patch.acp.customCommand !== undefined) {
      const check = validateCustomAcpCommand(patch.acp.customCommand);
      if (!check.ok) {
        throw new RuntimeConfigError("invalid_input", check.reason);
      }
      if (check.command) acpCfg.customCommand = check.command;
      else delete acpCfg.customCommand;
    }
    if (patch.acp.customArgs !== undefined) {
      const check = validateCustomAcpArgs(patch.acp.customArgs);
      if (!check.ok) {
        throw new RuntimeConfigError("invalid_input", check.reason);
      }
      if (check.args.length > 0) acpCfg.customArgs = check.args;
      else delete acpCfg.customArgs;
    }
    if (patch.acp.model !== undefined) {
      const m = patch.acp.model.trim();
      if (/[\p{Cc}\p{Cf}]/u.test(m)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "ACP model name contains invalid control characters.",
        );
      }
      if (m) acpCfg.model = m;
      else delete acpCfg.model;
    }
    if (Object.keys(acpCfg).length > 0) next.acp = acpCfg;
    else delete next.acp;
  }

  if (patch.openaiCompatible !== undefined) {
    const oc = { ...(next.openaiCompatible ?? {}) };
    if (patch.openaiCompatible.apiBase !== undefined) {
      const cleaned = validateOpenAIBaseUrl(patch.openaiCompatible.apiBase);
      if (cleaned) oc.apiBase = cleaned;
      else delete oc.apiBase;
    }
    if (patch.openaiCompatible.model !== undefined) {
      const m = patch.openaiCompatible.model.trim();
      if (/[\p{Cc}\p{Cf}]/u.test(m)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Model name contains invalid control characters.",
        );
      }
      if (m) oc.model = m;
      else delete oc.model;
    }
    if (patch.openaiCompatible.clearApiKey) {
      delete oc.apiKey;
    } else if (patch.openaiCompatible.apiKey !== undefined) {
      const key = patch.openaiCompatible.apiKey.trim();
      if (/[\r\n\0]/.test(key)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "API key contains invalid control characters.",
        );
      }
      if (key) oc.apiKey = key;
      else delete oc.apiKey;
    }
    if (Object.keys(oc).length > 0) next.openaiCompatible = oc;
    else delete next.openaiCompatible;
  }

  let localFilesRootChanged = false;
  if (patch.localFilesRoot !== undefined) {
    const prevRoot = current.localFilesRoot ?? null;
    if (patch.localFilesRoot === null || patch.localFilesRoot === "") {
      next.localFilesRoot = null;
      localFilesRootChanged = prevRoot !== null;
    } else {
      const validated = validateLocalFilesRoot(patch.localFilesRoot);
      next.localFilesRoot = validated.realPath;
      localFilesRootChanged = prevRoot !== validated.realPath;
    }
  }

  writeRuntimeConfig(next, env);
  return { config: next, localFilesRootChanged };
}

export type ExternalMcpSummary = {
  id: Service;
  external: boolean;
  externalHost?: string;
  supportsTwoPhaseWrite: boolean;
  writeTools: string[];
};

const WRITE_TOOLS_BY_SERVICE: Partial<Record<Service, string[]>> = {
  calendar: ["insert"],
  "local-files": ["append_note", "create_draft"],
  github: ["comment_issue"],
};

export function summarizeMcpConnectors(): ExternalMcpSummary[] {
  const servicesPath = resolve(homedir(), ".config/unapp/services.json");
  let raw: Record<string, unknown> | undefined;
  try {
    raw = readPrivateJsonFile(servicesPath) as Record<string, unknown> | undefined;
  } catch {
    raw = undefined;
  }
  return service.options.map((id) => {
    const entry = raw?.[id] as { url?: unknown } | undefined;
    let external = false;
    let externalHost: string | undefined;
    if (entry && typeof entry === "object" && typeof entry.url === "string") {
      try {
        const u = new URL(entry.url);
        if (u.protocol === "https:") {
          external = true;
          externalHost = u.host;
        }
      } catch {
        /* ignore malformed entry */
      }
    }
    const writeTools = external ? [] : (WRITE_TOOLS_BY_SERVICE[id] ?? []);
    return {
      id,
      external,
      ...(externalHost ? { externalHost } : {}),
      supportsTwoPhaseWrite: writeTools.length > 0,
      writeTools,
    };
  });
}

export type PublicRuntimeSettings = {
  activeProvider: ModelProviderId;
  effectiveProvider: ModelProviderId;
  envOverrides: {
    provider: boolean;
    antigravityMode: boolean;
    antigravityModel: boolean;
    antigravityEffort: boolean;
    antigravityUrl: boolean;
    antigravityToken: boolean;
    acpAgent: boolean;
    acpBin: boolean;
    acpModel: boolean;
    openaiBase: boolean;
    openaiModel: boolean;
    openaiKey: boolean;
    localFilesRoot: boolean;
  };
  antigravity: {
    mode: "cli" | "ag-ui";
    model: string;
    effort: "" | "low" | "medium" | "high" | "xhigh";
    endpointUrl: string;
    hasAuthToken: boolean;
    tokenSource: "env" | "config" | "none";
  };
  acp: {
    agentId: AcpAgentId;
    customCommand: string;
    customArgs: string[];
    model: string;
    installedCount: number;
    installedAgents: string[];
  };
  openaiCompatible: {
    apiBase: string;
    model: string;
    hasApiKey: boolean;
    keySource: "env" | "config" | "none";
  };
  localFiles: {
    configuredRoot: string | null;
    effectiveLabel: string;
    mode: "custom" | "sample";
    source: "env" | "config" | "sample";
  };
  mcpConnectors: ExternalMcpSummary[];
};
