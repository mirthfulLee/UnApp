import { codexProvider, createCodexProvider } from "./codex.ts";
import {
  createAcpProvider,
  listPublicAcpPresets,
  readAcpConfig,
  summarizeAcpStatus,
  type AcpConfig,
  type AcpStatusSummary,
} from "./acp.ts";
import {
  createAgUiProvider,
  probeAgUiCapabilities,
  readAgUiConfig,
  validateAgUiEndpointUrl,
  type AgUiConfig,
} from "./agUi.ts";
import {
  createAntigravityProvider,
  probeAntigravityCapabilities,
  readAntigravityConfig,
  validateAntigravityEndpointUrl,
  type AntigravityConfig,
  type AntigravityMode,
} from "./antigravity.ts";
import {
  AGENT_CATALOG,
  UNIFIED_AGENT_IDS,
  getAgentCatalogEntry,
  isTestDemoEnabled,
  isUnifiedAgentId,
  normalizeAgentId,
  probeUnifiedAgentCatalog,
  unifiedAgentToAcpAgentId,
  unifiedAgentToLegacyProvider,
  type AgentCapabilities,
  type AgentCatalogEntry,
  type AgentCategory,
  type AgentDriverKind,
  type AgentTransportKind,
  type ReadOnlyIsolation,
  type UnifiedAgentId,
  type UnifiedAgentStatus,
} from "./catalog.ts";
import { BridgeError } from "../codex.ts";
import { say } from "../locale.ts";
import { demoStreamProvider } from "./demoStream.ts";
import {
  createOpenAICompatibleProvider,
  readOpenAIConfig,
} from "./openaiCompatible.ts";
import {
  readRuntimeConfigForEnv,
  type StoredRuntimeConfig,
} from "../runtimeConfig.ts";
import type {
  ModelProvider,
  ModelProviderId,
  ProviderStatus,
} from "./types.ts";

export {
  AGENT_CATALOG,
  UNIFIED_AGENT_IDS,
  getAgentCatalogEntry,
  isTestDemoEnabled,
  isUnifiedAgentId,
  normalizeAgentId,
  probeUnifiedAgentCatalog,
  unifiedAgentToAcpAgentId,
  unifiedAgentToLegacyProvider,
  codexProvider,
  createCodexProvider,
  demoStreamProvider,
  createAcpProvider,
  listPublicAcpPresets,
  readAcpConfig,
  summarizeAcpStatus,
  createAgUiProvider,
  probeAgUiCapabilities,
  readAgUiConfig,
  validateAgUiEndpointUrl,
  createAntigravityProvider,
  probeAntigravityCapabilities,
  readAntigravityConfig,
  validateAntigravityEndpointUrl,
  createOpenAICompatibleProvider,
  readOpenAIConfig,
  type AcpConfig,
  type AcpStatusSummary,
  type AgUiConfig,
  type AgentCapabilities,
  type AgentCatalogEntry,
  type AgentCategory,
  type AgentDriverKind,
  type AgentTransportKind,
  type AntigravityConfig,
  type AntigravityMode,
  type ReadOnlyIsolation,
  type UnifiedAgentId,
  type UnifiedAgentStatus,
};
export {
  intentToStreamEvents,
  type ModelProvider,
  type ModelProviderCapabilities,
  type ModelProviderId,
  type ProviderStatus,
  type StreamContext,
  type StreamEmit,
  type StreamFaultMode,
} from "./types.ts";

export const NO_READY_AGENT_MESSAGE_ZH =
  "未检测到已就绪的 Agent，请在设置中启用本地 Agent 或配置远程端点";

export function resolveEnabledAgentIds(
  agents: readonly UnifiedAgentStatus[],
  saved: StoredRuntimeConfig,
  env: NodeJS.ProcessEnv = process.env,
): UnifiedAgentId[] {
  const demoEnabled = isTestDemoEnabled(env);
  const validIds = new Set(
    agents
      .filter((a) => demoEnabled || a.category !== "demo")
      .map((a) => a.id),
  );
  if (Array.isArray(saved.enabledAgentIds)) {
    const filtered: UnifiedAgentId[] = [];
    for (const id of saved.enabledAgentIds) {
      if (!validIds.has(id)) continue;
      if (!demoEnabled && id === "demo-stream") continue;
      if (!filtered.includes(id)) filtered.push(id);
    }
    if (filtered.length > 0 || saved.enabledAgentIds.length === 0) {
      return filtered;
    }
  }
  // Zero-config auto-discovery (or migration from legacy single-activeAgentId config):
  // enable all currently available real backends + legacy selected real backend.
  const discovered: UnifiedAgentId[] = [];
  for (const agent of agents) {
    if (agent.category !== "demo" && agent.available && validIds.has(agent.id)) {
      if (!discovered.includes(agent.id)) discovered.push(agent.id);
    }
  }
  const legacySaved = saved.defaultAgentId ?? saved.activeAgentId;
  if (
    legacySaved &&
    validIds.has(legacySaved) &&
    (demoEnabled || legacySaved !== "demo-stream") &&
    !discovered.includes(legacySaved)
  ) {
    discovered.push(legacySaved);
  }
  if (demoEnabled && validIds.has("demo-stream") && !discovered.includes("demo-stream")) {
    discovered.push("demo-stream");
  }
  return discovered;
}

export function resolveRequestAgentId(
  requested: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): UnifiedAgentId | null {
  const normalized = normalizeAgentId(requested);
  if (!normalized) return null;
  const demoEnabled = isTestDemoEnabled(env);
  if (normalized === "demo-stream" && !demoEnabled) return null;
  const saved = readRuntimeConfigForEnv(env);
  if (
    Array.isArray(saved.enabledAgentIds) &&
    saved.enabledAgentIds.length > 0 &&
    !saved.enabledAgentIds.includes(normalized) &&
    !(demoEnabled && normalized === "demo-stream")
  ) {
    return activeAgentId(env);
  }
  if (normalized === "openai-compatible" && !readOpenAIConfig(env)) {
    return activeAgentId(env);
  }
  if (normalized === "ag-ui" && !readAgUiConfig(env).endpointUrl) {
    return activeAgentId(env);
  }
  return normalized;
}

export function activeAgentId(
  env: NodeJS.ProcessEnv = process.env,
): UnifiedAgentId {
  const demoEnabled = isTestDemoEnabled(env);
  const envAgent = normalizeAgentId(env.UNAPP_AGENT);
  if (envAgent) {
    if (envAgent === "demo-stream" && !demoEnabled) {
      return "codex";
    }
    if (envAgent === "openai-compatible" && !readOpenAIConfig(env)) {
      return "codex";
    }
    return envAgent;
  }

  const envProvider = env.UNAPP_PROVIDER?.trim();
  if (envProvider) {
    if (envProvider === "antigravity") {
      return readAntigravityConfig(env).mode === "ag-ui"
        ? "ag-ui"
        : "antigravity";
    }
    if (envProvider === "ag-ui") return "ag-ui";
    if (envProvider === "acp") {
      return normalizeAgentId(readAcpConfig(env).agentId) ?? "claude";
    }
    if (envProvider === "openai-compatible") {
      return readOpenAIConfig(env) ? "openai-compatible" : "codex";
    }
    if (envProvider === "demo-stream") {
      return demoEnabled ? "demo-stream" : "codex";
    }
    if (envProvider === "codex") return "codex";
  }

  const saved = readRuntimeConfigForEnv(env);
  const savedAgent = saved.defaultAgentId ?? saved.activeAgentId;
  if (savedAgent) {
    if (savedAgent === "demo-stream" && !demoEnabled) {
      return "codex";
    }
    if (savedAgent === "openai-compatible" && !readOpenAIConfig(env)) {
      return "codex";
    }
    return savedAgent;
  }
  if (Array.isArray(saved.enabledAgentIds) && saved.enabledAgentIds.length > 0) {
    const first = saved.enabledAgentIds.find(
      (id) =>
        (demoEnabled || id !== "demo-stream") &&
        (id !== "openai-compatible" || Boolean(readOpenAIConfig(env))),
    );
    if (first) return first;
  }
  return "codex";
}

export function activeProviderId(
  env: NodeJS.ProcessEnv = process.env,
): ModelProviderId {
  const demoEnabled = isTestDemoEnabled(env);
  const envAgent = normalizeAgentId(env.UNAPP_AGENT);
  if (envAgent) {
    if (envAgent === "demo-stream" && !demoEnabled) {
      return "codex";
    }
    if (envAgent === "openai-compatible" && !readOpenAIConfig(env)) {
      return "codex";
    }
    return unifiedAgentToLegacyProvider(envAgent);
  }

  const envConfigured = env.UNAPP_PROVIDER?.trim();
  const saved = readRuntimeConfigForEnv(env);
  const configured = envConfigured || saved.activeProvider;
  if (configured === "antigravity") return "antigravity";
  if (configured === "ag-ui") return "ag-ui";
  if (configured === "acp") return "acp";
  if (configured === "openai-compatible" && readOpenAIConfig(env))
    return "openai-compatible";
  if (configured === "demo-stream") {
    return demoEnabled ? "demo-stream" : "codex";
  }
  if (configured === "codex") return "codex";

  if (saved.activeAgentId) {
    if (saved.activeAgentId === "demo-stream" && !demoEnabled) {
      return "codex";
    }
    if (saved.activeAgentId === "openai-compatible" && !readOpenAIConfig(env)) {
      return "codex";
    }
    return unifiedAgentToLegacyProvider(saved.activeAgentId);
  }
  return "codex";
}

export function resolveAgentProvider(
  agentId: UnifiedAgentId,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  if (agentId === "demo-stream") {
    if (isTestDemoEnabled(env)) return demoStreamProvider;
    const fallback = activeAgentId(env);
    return fallback === "demo-stream"
      ? createCodexProvider(undefined, env)
      : resolveAgentProvider(fallback, env);
  }
  if (agentId === "codex") return createCodexProvider(undefined, env);
  if (agentId === "antigravity") {
    const cfg = readAntigravityConfig(env);
    return createAntigravityProvider({ ...cfg, mode: "cli" }, env);
  }
  if (agentId === "ag-ui") {
    return createAgUiProvider(undefined, env);
  }
  if (agentId === "openai-compatible") {
    return createOpenAICompatibleProvider(readOpenAIConfig(env), env);
  }
  const acpId = unifiedAgentToAcpAgentId(agentId) ?? "claude-acp";
  const baseAcp = readAcpConfig(env);
  return createAcpProvider(
    {
      ...baseAcp,
      agentId: acpId,
    },
    env,
  );
}

export function resolveProvider(
  requested?: ModelProviderId | UnifiedAgentId,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const demoEnabled = isTestDemoEnabled(env);
  if (requested === "demo-stream") {
    if (demoEnabled) return demoStreamProvider;
    // In production mode, never silently serve synthetic demo data; resolve real active backend instead.
    requested = undefined;
  }
  if (requested === "antigravity") {
    return createAntigravityProvider(undefined, env);
  }
  if (requested === "ag-ui") {
    return createAgUiProvider(undefined, env);
  }
  if (requested === "acp") {
    return createAcpProvider(undefined, env);
  }
  if (requested === "openai-compatible") {
    const cfg = readOpenAIConfig(env);
    return createOpenAICompatibleProvider(cfg, env);
  }
  if (requested === "codex") {
    return createCodexProvider(undefined, env);
  }
  if (requested) {
    const normalized = normalizeAgentId(requested);
    if (normalized) return resolveAgentProvider(normalized, env);
  }

  const active = activeProviderId(env);
  if (active === "antigravity") return createAntigravityProvider(undefined, env);
  if (active === "ag-ui") return createAgUiProvider(undefined, env);
  if (active === "acp") {
    const effAgent = activeAgentId(env);
    const acpId = unifiedAgentToAcpAgentId(effAgent);
    if (acpId) {
      const baseAcp = readAcpConfig(env);
      return createAcpProvider({ ...baseAcp, agentId: acpId }, env);
    }
    return createAcpProvider(undefined, env);
  }
  if (active === "openai-compatible")
    return createOpenAICompatibleProvider(undefined, env);
  return active === "demo-stream" && demoEnabled
    ? demoStreamProvider
    : createCodexProvider(undefined, env);
}

/**
 * Resolves a real backend provider when a legacy client or config requests `demo-stream`
 * outside test mode: picks the active real backend if available, otherwise the first
 * available real backend, or throws BridgeError("unavailable") if none is ready.
 */
export async function resolveFallbackRealProvider(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  opts?: {
    probeAgents?: (
      signal: AbortSignal,
    ) => Promise<UnifiedAgentStatus[]>;
  },
): Promise<ModelProvider> {
  const status = await allProviderStatuses(signal, env, opts);
  const current = status.agents.find(
    (a) => a.id === status.activeAgentId && a.category !== "demo",
  );
  if (current?.available) {
    return resolveAgentProvider(current.id, env);
  }
  const firstAvailable = status.agents.find(
    (a) => a.category !== "demo" && a.available,
  );
  if (firstAvailable) {
    return resolveAgentProvider(firstAvailable.id, env);
  }
  throw new BridgeError("unavailable", say(NO_READY_AGENT_MESSAGE_ZH));
}

export type ProviderStatusMap = Record<
  Exclude<ModelProviderId, "demo-stream">,
  ProviderStatus
> & {
  "demo-stream"?: ProviderStatus;
};

export async function allProviderStatuses(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  opts?: {
    probeAgents?: (
      signal: AbortSignal,
    ) => Promise<UnifiedAgentStatus[]>;
  },
): Promise<{
  activeAgentId: UnifiedAgentId;
  defaultAgentId: UnifiedAgentId;
  enabledAgentIds: UnifiedAgentId[];
  agents: UnifiedAgentStatus[];
  codex: { available: boolean; detail: string };
  antigravity: { available: boolean; detail: string };
  acp: AcpStatusSummary;
  provider: ProviderStatus;
  providers: ProviderStatusMap;
}> {
  const demoEnabled = isTestDemoEnabled(env);
  const saved = readRuntimeConfigForEnv(env);
  const acpCfg = readAcpConfig(env);
  const [rawAgents, acpSummary] = await Promise.all([
    opts?.probeAgents
      ? opts.probeAgents(signal)
      : probeUnifiedAgentCatalog(signal, {
          env,
          customAcp: {
            command: saved.customAcp?.command ?? acpCfg.customCommand,
            args: saved.customAcp?.args ?? acpCfg.customArgs,
          },
        }),
    summarizeAcpStatus(signal, undefined, env),
  ]);
  const agents = demoEnabled
    ? rawAgents
    : rawAgents.filter((a) => a.category !== "demo");

  const byId = new Map(agents.map((a) => [a.id, a]));
  const codexAgent = byId.get("codex")!;
  const agAgent = byId.get("antigravity")!;
  const agUiAgent = byId.get("ag-ui")!;
  const openaiAgent = byId.get("openai-compatible")!;
  const demoAgent = byId.get("demo-stream");

  const agCfg = readAntigravityConfig(env);
  const legacyAntigravityStatus: ProviderStatus =
    agCfg.mode === "ag-ui"
      ? {
          id: "antigravity",
          available: agUiAgent.available,
          detail: agUiAgent.detail,
          streamingOps: true,
        }
      : {
          id: "antigravity",
          available: agAgent.available,
          detail: agAgent.detail,
          streamingOps: true,
        };

  const providers: ProviderStatusMap = {
    codex: {
      id: "codex",
      available: codexAgent.available,
      detail: codexAgent.detail,
      streamingOps: codexAgent.capabilities.streaming,
    },
    antigravity: legacyAntigravityStatus,
    acp: {
      id: "acp",
      available: acpSummary.available,
      detail: acpSummary.detail,
      streamingOps: true,
    },
    "ag-ui": {
      id: "ag-ui",
      available: agUiAgent.available,
      detail: agUiAgent.detail,
      streamingOps: true,
    },
    "openai-compatible": {
      id: "openai-compatible",
      available: openaiAgent.available,
      detail: openaiAgent.detail,
      streamingOps: true,
    },
    ...(demoEnabled && demoAgent
      ? {
          "demo-stream": {
            id: "demo-stream" as const,
            available: demoAgent.available,
            detail: demoAgent.detail,
            streamingOps: true,
          },
        }
      : {}),
  };

  const enabledAgentIds = resolveEnabledAgentIds(agents, saved, env);

  const demoRequestedInProd =
    !demoEnabled &&
    (saved.activeAgentId === "demo-stream" ||
      saved.defaultAgentId === "demo-stream" ||
      saved.activeProvider === "demo-stream" ||
      env.UNAPP_AGENT?.trim() === "demo-stream" ||
      env.UNAPP_PROVIDER?.trim() === "demo-stream");

  const firstRealAvailable = agents.find(
    (a) => a.category !== "demo" && a.available,
  );

  let effAgentId = activeAgentId(env);
  if (demoRequestedInProd) {
    effAgentId = firstRealAvailable ? firstRealAvailable.id : "codex";
  } else if (
    !env.UNAPP_AGENT?.trim() &&
    !env.UNAPP_PROVIDER?.trim()
  ) {
    if (enabledAgentIds.length > 0 && !enabledAgentIds.includes(effAgentId)) {
      const firstReadyInPool = enabledAgentIds.find(
        (id) => byId.get(id)?.available,
      );
      effAgentId = firstReadyInPool ?? enabledAgentIds[0];
    } else if (
      !saved.activeAgentId &&
      !saved.defaultAgentId &&
      !byId.get(effAgentId)?.available &&
      firstRealAvailable
    ) {
      effAgentId = firstRealAvailable.id;
    }
  }

  const effAgent = byId.get(effAgentId);
  const effLegacyProviderId = unifiedAgentToLegacyProvider(effAgentId);
  let activeLegacyProvider =
    providers[effLegacyProviderId] ?? providers.codex;

  let activeSummary = effAgent
    ? { available: effAgent.available, detail: effAgent.detail }
    : {
        available: activeLegacyProvider.available,
        detail: activeLegacyProvider.detail,
      };

  if (!demoEnabled && !firstRealAvailable && !activeSummary.available) {
    const noReadyDetail = say(NO_READY_AGENT_MESSAGE_ZH);
    activeSummary = { available: false, detail: noReadyDetail };
    activeLegacyProvider = {
      ...activeLegacyProvider,
      available: false,
      detail: noReadyDetail,
    };
  }

  return {
    activeAgentId: effAgentId,
    defaultAgentId: effAgentId,
    enabledAgentIds,
    agents,
    codex: activeSummary,
    antigravity: {
      available: legacyAntigravityStatus.available,
      detail: legacyAntigravityStatus.detail,
    },
    acp: acpSummary,
    provider: activeLegacyProvider,
    providers,
  };
}
