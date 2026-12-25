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
import { demoStreamProvider } from "./demoStream.ts";
import {
  createOpenAICompatibleProvider,
  readOpenAIConfig,
} from "./openaiCompatible.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import type {
  ModelProvider,
  ModelProviderId,
  ProviderStatus,
} from "./types.ts";

export {
  AGENT_CATALOG,
  UNIFIED_AGENT_IDS,
  getAgentCatalogEntry,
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

export function activeAgentId(
  env: NodeJS.ProcessEnv = process.env,
): UnifiedAgentId {
  const envAgent = normalizeAgentId(env.UNAPP_AGENT);
  if (envAgent) {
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
    if (envProvider === "demo-stream") return "demo-stream";
    if (envProvider === "codex") return "codex";
  }

  const saved = readRuntimeConfigForEnv(env);
  if (saved.activeAgentId) {
    if (saved.activeAgentId === "openai-compatible" && !readOpenAIConfig(env)) {
      return "codex";
    }
    return saved.activeAgentId;
  }
  return "codex";
}

export function activeProviderId(
  env: NodeJS.ProcessEnv = process.env,
): ModelProviderId {
  const envAgent = normalizeAgentId(env.UNAPP_AGENT);
  if (envAgent) {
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
  if (configured === "demo-stream") return "demo-stream";
  if (configured === "codex") return "codex";

  if (saved.activeAgentId) {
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
  if (agentId === "demo-stream") return demoStreamProvider;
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
  if (requested === "demo-stream") return demoStreamProvider;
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
    const active = activeProviderId(env);
    const enabled =
      Boolean(cfg) &&
      (active === "openai-compatible" ||
        env.UNAPP_PROVIDER?.trim() === "openai-compatible" ||
        env.UNAPP_AGENT?.trim() === "openai-compatible" ||
        readRuntimeConfigForEnv(env).activeProvider === "openai-compatible" ||
        readRuntimeConfigForEnv(env).activeAgentId === "openai-compatible");
    return createOpenAICompatibleProvider(enabled ? cfg : null, env);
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
  return active === "demo-stream"
    ? demoStreamProvider
    : createCodexProvider(undefined, env);
}

export async function allProviderStatuses(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  activeAgentId: UnifiedAgentId;
  agents: UnifiedAgentStatus[];
  codex: { available: boolean; detail: string };
  antigravity: { available: boolean; detail: string };
  acp: AcpStatusSummary;
  provider: ProviderStatus;
  providers: Record<ModelProviderId, ProviderStatus>;
}> {
  const saved = readRuntimeConfigForEnv(env);
  const acpCfg = readAcpConfig(env);
  const [agents, acpSummary] = await Promise.all([
    probeUnifiedAgentCatalog(signal, {
      env,
      customAcp: {
        command: saved.customAcp?.command ?? acpCfg.customCommand,
        args: saved.customAcp?.args ?? acpCfg.customArgs,
      },
    }),
    summarizeAcpStatus(signal, undefined, env),
  ]);

  const byId = new Map(agents.map((a) => [a.id, a]));
  const codexAgent = byId.get("codex")!;
  const agAgent = byId.get("antigravity")!;
  const agUiAgent = byId.get("ag-ui")!;
  const openaiAgent = byId.get("openai-compatible")!;
  const demoAgent = byId.get("demo-stream")!;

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

  const providers: Record<ModelProviderId, ProviderStatus> = {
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
    "demo-stream": {
      id: "demo-stream",
      available: demoAgent.available,
      detail: demoAgent.detail,
      streamingOps: true,
    },
  };

  const effAgentId = activeAgentId(env);
  const effAgent = byId.get(effAgentId);
  const activeLegacyProvider = providers[activeProviderId(env)];

  const activeSummary = effAgent
    ? { available: effAgent.available, detail: effAgent.detail }
    : {
        available: activeLegacyProvider.available,
        detail: activeLegacyProvider.detail,
      };

  return {
    activeAgentId: effAgentId,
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
