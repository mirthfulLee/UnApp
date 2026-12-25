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
import {
  UNIFIED_AGENT_IDS,
  isTestDemoEnabled,
  normalizeAgentId,
  unifiedAgentToAcpAgentId,
  unifiedAgentToLegacyProvider,
  type UnifiedAgentId,
} from "./providers/agentIds.ts";
import { service, type Service } from "../src/services/contracts.ts";
import {
  storedServicePluginsConfigSchema,
  type StoredServicePluginsConfig,
} from "../src/servicePluginTypes.ts";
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
  "ag-ui",
  "openai-compatible",
  "demo-stream",
]);

const unifiedAgentIdSchema = z.enum(UNIFIED_AGENT_IDS);
const antigravityModeSchema = z.enum(["cli", "ag-ui"]);
const antigravityEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
const acpAgentIdSchema = z.enum([...ACP_PRESET_IDS, "custom"]);

const storedOpenAISchema = z.strictObject({
  apiBase: z.string().trim().max(512).optional(),
  model: z.string().trim().max(120).optional(),
  apiKey: z.string().max(4096).optional(),
});

const storedAgUiSchema = z.strictObject({
  endpointUrl: z.string().trim().max(512).optional(),
  authToken: z.string().max(4096).optional(),
  model: z.string().trim().max(120).optional(),
});

const storedCustomAcpSchema = z.strictObject({
  command: z.string().trim().max(256).optional(),
  args: z.array(z.string().trim().max(256)).max(16).optional(),
  model: z.string().trim().max(120).optional(),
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
  activeAgentId: unifiedAgentIdSchema.optional(),
  defaultAgentId: unifiedAgentIdSchema.optional(),
  enabledAgentIds: z.array(unifiedAgentIdSchema).max(64).optional(),
  activeProvider: providerIdSchema.optional(),
  antigravity: storedAntigravitySchema.optional(),
  agUi: storedAgUiSchema.optional(),
  acp: storedAcpSchema.optional(),
  customAcp: storedCustomAcpSchema.optional(),
  openaiCompatible: storedOpenAISchema.optional(),
  localFilesRoot: z.string().trim().max(1024).nullable().optional(),
  allowedLocalDirs: z.array(z.string().trim().min(1).max(1024)).max(16).optional(),
  servicePlugins: storedServicePluginsConfigSchema.optional(),
});

export type StoredRuntimeConfig = z.infer<typeof storedRuntimeConfigSchema>;

export const runtimeSettingsUpdateSchema = z.strictObject({
  activeAgentId: z
    .string()
    .trim()
    .max(64)
    .refine((v) => normalizeAgentId(v) !== null, {
      message: "Unknown agent ID.",
    })
    .optional(),
  defaultAgentId: z
    .string()
    .trim()
    .max(64)
    .refine((v) => normalizeAgentId(v) !== null, {
      message: "Unknown agent ID.",
    })
    .optional(),
  enabledAgentIds: z
    .array(
      z
        .string()
        .trim()
        .max(64)
        .refine((v) => normalizeAgentId(v) !== null, {
          message: "Unknown agent ID.",
        }),
    )
    .max(64)
    .optional(),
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
  agUi: z
    .strictObject({
      endpointUrl: z.string().trim().max(512).optional(),
      authToken: z.string().max(4096).optional(),
      clearAuthToken: z.boolean().optional(),
      model: z.string().trim().max(120).optional(),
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
  customAcp: z
    .strictObject({
      command: z.string().trim().max(256).optional(),
      args: z.array(z.string().trim().max(256)).max(16).optional(),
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
  allowedLocalDirs: z.array(z.string().trim().min(1).max(1024)).max(16).optional(),
});
export type RuntimeSettingsUpdate = z.infer<typeof runtimeSettingsUpdateSchema>;

/**
 * Lossless in-memory migration from legacy runtime.json schemas:
 * - `activeProvider: "antigravity"` + `antigravity.mode: "ag-ui"` -> `activeAgentId: "ag-ui"` + `agUi`
 * - `activeProvider: "antigravity"` + `mode: "cli"` (or omitted) -> `activeAgentId: "antigravity"`
 * - `activeProvider: "acp"` + `acp.agentId` -> normalized canonical `activeAgentId` (e.g. `claude`, `acp-custom`)
 * - `activeProvider: "codex" | "openai-compatible" | "demo-stream"` -> same `activeAgentId`
 */
export function migrateRuntimeConfig(
  raw: StoredRuntimeConfig,
): StoredRuntimeConfig {
  const migrated: StoredRuntimeConfig = {
    ...raw,
    ...(raw.enabledAgentIds
      ? { enabledAgentIds: Array.from(new Set(raw.enabledAgentIds)) }
      : {}),
    ...(raw.antigravity ? { antigravity: { ...raw.antigravity } } : {}),
    ...(raw.agUi ? { agUi: { ...raw.agUi } } : {}),
    ...(raw.acp
      ? {
          acp: {
            ...raw.acp,
            ...(raw.acp.customArgs
              ? { customArgs: [...raw.acp.customArgs] }
              : {}),
          },
        }
      : {}),
    ...(raw.customAcp
      ? {
          customAcp: {
            ...raw.customAcp,
            ...(raw.customAcp.args ? { args: [...raw.customAcp.args] } : {}),
          },
        }
      : {}),
    ...(raw.openaiCompatible
      ? { openaiCompatible: { ...raw.openaiCompatible } }
      : {}),
    ...(raw.allowedLocalDirs
      ? { allowedLocalDirs: Array.from(new Set(raw.allowedLocalDirs)) }
      : {}),
    ...(raw.servicePlugins
      ? {
          servicePlugins: {
            ...(raw.servicePlugins.enabledPluginIds
              ? { enabledPluginIds: Array.from(new Set(raw.servicePlugins.enabledPluginIds)) }
              : {}),
            ...(raw.servicePlugins.pluginPrefs
              ? {
                  pluginPrefs: Object.fromEntries(
                    Object.entries(raw.servicePlugins.pluginPrefs).map(([k, v]) => [k, { ...v }]),
                  ),
                }
              : {}),
            ...(raw.servicePlugins.customPlugins
              ? { customPlugins: raw.servicePlugins.customPlugins.map((c) => ({ ...c })) }
              : {}),
          },
        }
      : {}),
  };

  if (
    !migrated.allowedLocalDirs &&
    typeof migrated.localFilesRoot === "string" &&
    migrated.localFilesRoot.trim()
  ) {
    migrated.allowedLocalDirs = [migrated.localFilesRoot.trim()];
  } else if (
    migrated.allowedLocalDirs &&
    migrated.allowedLocalDirs.length > 0 &&
    migrated.localFilesRoot === undefined
  ) {
    migrated.localFilesRoot = migrated.allowedLocalDirs[0];
  }

  if (
    !migrated.agUi &&
    (migrated.antigravity?.endpointUrl || migrated.antigravity?.authToken)
  ) {
    migrated.agUi = {
      ...(migrated.antigravity.endpointUrl
        ? { endpointUrl: migrated.antigravity.endpointUrl }
        : {}),
      ...(migrated.antigravity.authToken
        ? { authToken: migrated.antigravity.authToken }
        : {}),
      ...(migrated.antigravity.model
        ? { model: migrated.antigravity.model }
        : {}),
    };
  }

  if (
    !migrated.customAcp &&
    (migrated.acp?.customCommand || migrated.acp?.customArgs?.length)
  ) {
    migrated.customAcp = {
      ...(migrated.acp.customCommand
        ? { command: migrated.acp.customCommand }
        : {}),
      ...(migrated.acp.customArgs?.length
        ? { args: [...migrated.acp.customArgs] }
        : {}),
      ...(migrated.acp.model ? { model: migrated.acp.model } : {}),
    };
  }

  if (!migrated.activeAgentId && migrated.defaultAgentId) {
    migrated.activeAgentId = migrated.defaultAgentId;
  } else if (!migrated.activeAgentId && migrated.activeProvider) {
    if (migrated.activeProvider === "antigravity") {
      migrated.activeAgentId =
        migrated.antigravity?.mode === "ag-ui" ? "ag-ui" : "antigravity";
    } else if (migrated.activeProvider === "acp") {
      migrated.activeAgentId =
        normalizeAgentId(migrated.acp?.agentId) ?? "claude";
    } else if (migrated.activeProvider === "ag-ui") {
      migrated.activeAgentId = "ag-ui";
    } else if (migrated.activeProvider === "openai-compatible") {
      migrated.activeAgentId = "openai-compatible";
    } else if (migrated.activeProvider === "demo-stream") {
      migrated.activeAgentId = "demo-stream";
    } else {
      migrated.activeAgentId = "codex";
    }
  }
  if (!migrated.defaultAgentId && migrated.activeAgentId) {
    migrated.defaultAgentId = migrated.activeAgentId;
  }

  return migrated;
}

export function resolveRuntimeConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const custom = env.UNAPP_RUNTIME_CONFIG?.trim();
  return custom
    ? resolve(custom)
    : join(homedir(), ".config", "unapp", "runtime.json");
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

export function validateHttpEndpointUrl(
  raw: string,
  label = "Endpoint URL",
): string {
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
    const raw = readPrivateJsonFile(filePath, {
      maxSize: 64 * 1024,
      lstat: true,
    });
    if (!raw) return {};
    const parsed = storedRuntimeConfigSchema.safeParse(raw);
    return parsed.success ? migrateRuntimeConfig(parsed.data) : {};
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
  const candidate = cfg.localFilesRoot?.trim() || cfg.allowedLocalDirs?.[0]?.trim();
  if (candidate) {
    try {
      const checked = validateLocalFilesRoot(candidate);
      return { root: checked.realPath, source: "config" };
    } catch {
      return { root: undefined, source: "sample" };
    }
  }
  return { root: undefined, source: "sample" };
}

export function effectiveAllowedLocalDirs(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const out: string[] = [];
  const pushValid = (raw?: string | null) => {
    if (!raw?.trim()) return;
    try {
      const checked = validateLocalFilesRoot(raw);
      if (!out.includes(checked.realPath)) out.push(checked.realPath);
    } catch {
      /* skip invalid or missing persisted dir */
    }
  };
  pushValid(env.UNAPP_LOCAL_FILES_ROOT);
  const cfg = readRuntimeConfigForEnv(env);
  if (Array.isArray(cfg.allowedLocalDirs)) {
    for (const dir of cfg.allowedLocalDirs) pushValid(dir);
  }
  pushValid(cfg.localFilesRoot);
  return out;
}

/**
 * Resolve an authorized read-only local folder for underlying Coding Agents (R13).
 * - When `requestedDir` is provided, it MUST pass `validateLocalFilesRoot` AND sit inside
 *   one of the configured `allowedLocalDirs` (fail-closed: throws RuntimeConfigError otherwise).
 * - When `requestedDir` is omitted, returns the first configured allowed dir only if `fallbackDefault` is true.
 */
export function resolveAuthorizedLocalDir(
  requestedDir?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  opts: { fallbackDefault?: boolean } = {},
): string | undefined {
  const allowedDirs = effectiveAllowedLocalDirs(env);
  if (requestedDir && requestedDir.trim()) {
    const validated = validateLocalFilesRoot(requestedDir);
    const permitted = allowedDirs.some((allowed) =>
      isSameOrInside(allowed, validated.realPath),
    );
    if (!permitted) {
      throw new RuntimeConfigError(
        "invalid_root",
        "Blocked: requested localDir is not in authorized allowedLocalDirs.",
      );
    }
    return validated.realPath;
  }
  if (opts.fallbackDefault && allowedDirs.length > 0) {
    return allowedDirs[0];
  }
  return undefined;
}

export function readServicePluginsConfig(
  env: NodeJS.ProcessEnv = process.env,
): StoredServicePluginsConfig {
  return readRuntimeConfigForEnv(env).servicePlugins ?? {};
}

export function writeServicePluginsConfig(
  servicePlugins: StoredServicePluginsConfig,
  env: NodeJS.ProcessEnv = process.env,
): StoredServicePluginsConfig {
  const checked = storedServicePluginsConfigSchema.parse(servicePlugins);
  const current = readRuntimeConfig(env);
  const next: StoredRuntimeConfig = {
    ...current,
    servicePlugins: checked,
  };
  writeRuntimeConfig(next, env);
  return checked;
}

export function updateRuntimeSettings(
  rawPatch: unknown,
  env: NodeJS.ProcessEnv = process.env,
): { config: StoredRuntimeConfig; localFilesRootChanged: boolean } {
  const parsed = runtimeSettingsUpdateSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new RuntimeConfigError(
      "invalid_input",
      "Invalid runtime settings payload.",
    );
  }
  const patch = parsed.data;
  const current = readRuntimeConfig(env);
  const next: StoredRuntimeConfig = {
    ...(current.activeAgentId ? { activeAgentId: current.activeAgentId } : {}),
    ...(current.defaultAgentId ? { defaultAgentId: current.defaultAgentId } : {}),
    ...(current.enabledAgentIds
      ? { enabledAgentIds: [...current.enabledAgentIds] }
      : {}),
    ...(current.activeProvider
      ? { activeProvider: current.activeProvider }
      : {}),
    ...(current.antigravity ? { antigravity: { ...current.antigravity } } : {}),
    ...(current.agUi ? { agUi: { ...current.agUi } } : {}),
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
    ...(current.customAcp
      ? {
          customAcp: {
            ...current.customAcp,
            ...(current.customAcp.args
              ? { args: [...current.customAcp.args] }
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
    ...(current.allowedLocalDirs
      ? { allowedLocalDirs: [...current.allowedLocalDirs] }
      : {}),
    ...(current.servicePlugins
      ? { servicePlugins: current.servicePlugins }
      : {}),
  };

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
      // Keep agUi synced when legacy antigravity.endpointUrl is updated
      const agUiNext = { ...(next.agUi ?? {}) };
      if (cleaned) agUiNext.endpointUrl = cleaned;
      else delete agUiNext.endpointUrl;
      if (Object.keys(agUiNext).length > 0) next.agUi = agUiNext;
      else delete next.agUi;
    }
    if (patch.antigravity.clearAuthToken) {
      delete ag.authToken;
      if (next.agUi) {
        delete next.agUi.authToken;
        if (Object.keys(next.agUi).length === 0) delete next.agUi;
      }
    } else if (patch.antigravity.authToken !== undefined) {
      const tok = patch.antigravity.authToken.trim();
      if (/[\r\n\0]/.test(tok)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Auth token contains invalid control characters.",
        );
      }
      if (tok) {
        ag.authToken = tok;
        next.agUi = { ...(next.agUi ?? {}), authToken: tok };
      } else {
        delete ag.authToken;
      }
    }
    if (Object.keys(ag).length > 0) next.antigravity = ag;
    else delete next.antigravity;
  }

  if (patch.agUi !== undefined) {
    const agUiCfg = { ...(next.agUi ?? {}) };
    if (patch.agUi.endpointUrl !== undefined) {
      const cleaned = validateHttpEndpointUrl(
        patch.agUi.endpointUrl,
        "AG-UI endpoint URL",
      );
      if (cleaned) agUiCfg.endpointUrl = cleaned;
      else delete agUiCfg.endpointUrl;
    }
    if (patch.agUi.model !== undefined) {
      const m = patch.agUi.model.trim();
      if (/[\p{Cc}\p{Cf}]/u.test(m)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "AG-UI model name contains invalid control characters.",
        );
      }
      if (m) agUiCfg.model = m;
      else delete agUiCfg.model;
    }
    if (patch.agUi.clearAuthToken) {
      delete agUiCfg.authToken;
      if (next.antigravity) {
        delete next.antigravity.authToken;
        if (Object.keys(next.antigravity).length === 0) delete next.antigravity;
      }
    } else if (patch.agUi.authToken !== undefined) {
      const tok = patch.agUi.authToken.trim();
      if (/[\r\n\0]/.test(tok)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Auth token contains invalid control characters.",
        );
      }
      if (tok) agUiCfg.authToken = tok;
      else delete agUiCfg.authToken;
    }
    if (Object.keys(agUiCfg).length > 0) next.agUi = agUiCfg;
    else delete next.agUi;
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
      const customNext = { ...(next.customAcp ?? {}) };
      if (check.command) customNext.command = check.command;
      else delete customNext.command;
      if (Object.keys(customNext).length > 0) next.customAcp = customNext;
      else delete next.customAcp;
    }
    if (patch.acp.customArgs !== undefined) {
      const check = validateCustomAcpArgs(patch.acp.customArgs);
      if (!check.ok) {
        throw new RuntimeConfigError("invalid_input", check.reason);
      }
      if (check.args.length > 0) acpCfg.customArgs = check.args;
      else delete acpCfg.customArgs;
      const customNext = { ...(next.customAcp ?? {}) };
      if (check.args.length > 0) customNext.args = [...check.args];
      else delete customNext.args;
      if (Object.keys(customNext).length > 0) next.customAcp = customNext;
      else delete next.customAcp;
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

  if (patch.customAcp !== undefined) {
    const customNext = {
      ...(next.customAcp ?? {}),
      ...(next.customAcp?.args ? { args: [...next.customAcp.args] } : {}),
    };
    const acpNext = {
      ...(next.acp ?? {}),
      ...(next.acp?.customArgs ? { customArgs: [...next.acp.customArgs] } : {}),
    };
    if (patch.customAcp.command !== undefined) {
      const check = validateCustomAcpCommand(patch.customAcp.command);
      if (!check.ok) {
        throw new RuntimeConfigError("invalid_input", check.reason);
      }
      if (check.command) {
        customNext.command = check.command;
        acpNext.customCommand = check.command;
      } else {
        delete customNext.command;
        delete acpNext.customCommand;
      }
    }
    if (patch.customAcp.args !== undefined) {
      const check = validateCustomAcpArgs(patch.customAcp.args);
      if (!check.ok) {
        throw new RuntimeConfigError("invalid_input", check.reason);
      }
      if (check.args.length > 0) {
        customNext.args = check.args;
        acpNext.customArgs = [...check.args];
      } else {
        delete customNext.args;
        delete acpNext.customArgs;
      }
    }
    if (patch.customAcp.model !== undefined) {
      const m = patch.customAcp.model.trim();
      if (/[\p{Cc}\p{Cf}]/u.test(m)) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Custom ACP model name contains invalid control characters.",
        );
      }
      if (m) {
        customNext.model = m;
        acpNext.model = m;
      } else {
        delete customNext.model;
      }
    }
    if (Object.keys(customNext).length > 0) next.customAcp = customNext;
    else delete next.customAcp;
    if (Object.keys(acpNext).length > 0) next.acp = acpNext;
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

  const demoAllowed = isTestDemoEnabled(env);
  const applyDefaultAgent = (agentId: UnifiedAgentId) => {
    next.defaultAgentId = agentId;
    next.activeAgentId = agentId;
    next.activeProvider = unifiedAgentToLegacyProvider(agentId);
    const acpId = unifiedAgentToAcpAgentId(agentId);
    if (next.activeProvider === "acp" && acpId) {
      next.acp = { ...(next.acp ?? {}), agentId: acpId };
    } else if (agentId === "antigravity") {
      next.antigravity = { ...(next.antigravity ?? {}), mode: "cli" };
    }
  };

  if (patch.enabledAgentIds !== undefined) {
    const deduped: UnifiedAgentId[] = [];
    for (const rawId of patch.enabledAgentIds) {
      const normalized = normalizeAgentId(rawId);
      if (!normalized) {
        throw new RuntimeConfigError("invalid_input", "Unknown agent ID.");
      }
      if (normalized === "demo-stream" && !demoAllowed) {
        throw new RuntimeConfigError(
          "invalid_input",
          "Offline demo backend is only available in automated test mode.",
        );
      }
      if (!deduped.includes(normalized)) deduped.push(normalized);
    }
    next.enabledAgentIds = deduped;
  }

  const requestedDefault = patch.defaultAgentId ?? patch.activeAgentId;
  const explicitDefaultProvided =
    requestedDefault !== undefined || patch.activeProvider !== undefined;

  if (requestedDefault !== undefined) {
    const normalized = normalizeAgentId(requestedDefault);
    if (!normalized) {
      throw new RuntimeConfigError("invalid_input", "Unknown agent ID.");
    }
    if (normalized === "demo-stream" && !demoAllowed) {
      throw new RuntimeConfigError(
        "invalid_input",
        "Offline demo backend is only available in automated test mode.",
      );
    }
    applyDefaultAgent(normalized);
  } else if (patch.activeProvider !== undefined) {
    if (patch.activeProvider === "demo-stream" && !demoAllowed) {
      throw new RuntimeConfigError(
        "invalid_input",
        "Offline demo backend is only available in automated test mode.",
      );
    }
    next.activeProvider = patch.activeProvider;
    let mapped: UnifiedAgentId = "codex";
    if (patch.activeProvider === "antigravity") {
      mapped = next.antigravity?.mode === "ag-ui" ? "ag-ui" : "antigravity";
    } else if (patch.activeProvider === "acp") {
      mapped = normalizeAgentId(next.acp?.agentId) ?? "claude";
    } else if (patch.activeProvider === "ag-ui") {
      mapped = "ag-ui";
    } else if (patch.activeProvider === "openai-compatible") {
      mapped = "openai-compatible";
    } else if (patch.activeProvider === "demo-stream") {
      mapped = "demo-stream";
    }
    next.activeAgentId = mapped;
    next.defaultAgentId = mapped;
  } else if (
    patch.acp?.agentId !== undefined &&
    next.activeProvider === "acp"
  ) {
    const normalized = normalizeAgentId(patch.acp.agentId);
    if (normalized) {
      next.activeAgentId = normalized;
      next.defaultAgentId = normalized;
    }
  } else if (
    patch.antigravity?.mode !== undefined &&
    (next.activeProvider === "antigravity" ||
      next.activeAgentId === "antigravity" ||
      next.activeAgentId === "ag-ui")
  ) {
    const mapped =
      patch.antigravity.mode === "ag-ui" ? "ag-ui" : "antigravity";
    next.activeAgentId = mapped;
    next.defaultAgentId = mapped;
  }

  if (next.enabledAgentIds !== undefined) {
    const filteredPool = demoAllowed
      ? next.enabledAgentIds
      : next.enabledAgentIds.filter((id) => id !== "demo-stream");
    next.enabledAgentIds = filteredPool;
    const currentDefault = next.defaultAgentId ?? next.activeAgentId;
    if (
      explicitDefaultProvided &&
      currentDefault &&
      patch.enabledAgentIds === undefined &&
      !filteredPool.includes(currentDefault)
    ) {
      next.enabledAgentIds = [...filteredPool, currentDefault];
    } else if (
      filteredPool.length > 0 &&
      (!currentDefault || !filteredPool.includes(currentDefault))
    ) {
      applyDefaultAgent(filteredPool[0]);
    }
  }

  let localFilesRootChanged = false;
  if (patch.allowedLocalDirs !== undefined) {
    const validatedDirs: string[] = [];
    for (const rawDir of patch.allowedLocalDirs) {
      const checked = validateLocalFilesRoot(rawDir);
      if (!validatedDirs.includes(checked.realPath)) {
        validatedDirs.push(checked.realPath);
      }
    }
    const prevFirst = current.localFilesRoot ?? current.allowedLocalDirs?.[0] ?? null;
    next.allowedLocalDirs = validatedDirs;
    if (patch.localFilesRoot === undefined) {
      next.localFilesRoot = validatedDirs[0] ?? null;
      localFilesRootChanged = prevFirst !== next.localFilesRoot;
    }
  }
  if (patch.localFilesRoot !== undefined) {
    const prevRoot = current.localFilesRoot ?? null;
    if (patch.localFilesRoot === null || patch.localFilesRoot === "") {
      next.localFilesRoot = null;
      if (patch.allowedLocalDirs === undefined) {
        next.allowedLocalDirs = (next.allowedLocalDirs ?? []).filter(
          (d) => d !== prevRoot,
        );
      }
      localFilesRootChanged = prevRoot !== null;
    } else {
      const validated = validateLocalFilesRoot(patch.localFilesRoot);
      next.localFilesRoot = validated.realPath;
      if (patch.allowedLocalDirs === undefined) {
        const rest = (next.allowedLocalDirs ?? []).filter(
          (d) => d !== validated.realPath,
        );
        next.allowedLocalDirs = [validated.realPath, ...rest].slice(0, 16);
      }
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
  activeAgentId: UnifiedAgentId;
  defaultAgentId: UnifiedAgentId;
  effectiveAgentId: UnifiedAgentId;
  enabledAgentIds: UnifiedAgentId[];
  activeProvider: ModelProviderId;
  effectiveProvider: ModelProviderId;
  envOverrides: {
    agent: boolean;
    provider: boolean;
    antigravityMode: boolean;
    antigravityModel: boolean;
    antigravityEffort: boolean;
    antigravityUrl: boolean;
    antigravityToken: boolean;
    agUiUrl: boolean;
    agUiToken: boolean;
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
  agUi: {
    endpointUrl: string;
    model: string;
    hasAuthToken: boolean;
    tokenSource: "env" | "config" | "none";
  };
  customAcp: {
    command: string;
    args: string[];
    model: string;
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
    allowedDirs?: string[];
    effectiveLabel: string;
    mode: "custom" | "sample";
    source: "env" | "config" | "sample";
  };
  mcpConnectors: ExternalMcpSummary[];
};
