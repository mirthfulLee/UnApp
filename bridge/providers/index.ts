import { codexProvider } from "./codex.ts";
import {
  createAcpProvider,
  listPublicAcpPresets,
  readAcpConfig,
  summarizeAcpStatus,
  type AcpConfig,
  type AcpStatusSummary,
} from "./acp.ts";
import {
  createAntigravityProvider,
  probeAntigravityCapabilities,
  readAntigravityConfig,
  validateAntigravityEndpointUrl,
  type AntigravityConfig,
  type AntigravityMode,
} from "./antigravity.ts";
import { demoStreamProvider } from "./demoStream.ts";
import { createOpenAICompatibleProvider, readOpenAIConfig } from "./openaiCompatible.ts";
import { readRuntimeConfigForEnv } from "../runtimeConfig.ts";
import type { ModelProvider, ModelProviderId, ProviderStatus } from "./types.ts";

export {
  codexProvider,
  demoStreamProvider,
  createAcpProvider,
  listPublicAcpPresets,
  readAcpConfig,
  summarizeAcpStatus,
  createAntigravityProvider,
  probeAntigravityCapabilities,
  readAntigravityConfig,
  validateAntigravityEndpointUrl,
  createOpenAICompatibleProvider,
  readOpenAIConfig,
  type AcpConfig,
  type AcpStatusSummary,
  type AntigravityConfig,
  type AntigravityMode,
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

export function activeProviderId(env: NodeJS.ProcessEnv = process.env): ModelProviderId {
  const envConfigured = env.UNAPP_PROVIDER?.trim();
  const savedConfigured = readRuntimeConfigForEnv(env).activeProvider;
  const configured = envConfigured || savedConfigured;
  if (configured === "antigravity") return "antigravity";
  if (configured === "acp") return "acp";
  if (configured === "openai-compatible" && readOpenAIConfig(env))
    return "openai-compatible";
  return configured === "demo-stream" ? "demo-stream" : "codex";
}

export function resolveProvider(
  requested?: ModelProviderId,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  if (requested === "demo-stream") return demoStreamProvider;
  if (requested === "antigravity") {
    return createAntigravityProvider(undefined, env);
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
        readRuntimeConfigForEnv(env).activeProvider === "openai-compatible");
    return createOpenAICompatibleProvider(enabled ? cfg : null, env);
  }
  const active = activeProviderId(env);
  if (active === "antigravity") return createAntigravityProvider(undefined, env);
  if (active === "acp") return createAcpProvider(undefined, env);
  if (active === "openai-compatible")
    return createOpenAICompatibleProvider(undefined, env);
  return active === "demo-stream" ? demoStreamProvider : codexProvider;
}

export async function allProviderStatuses(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  codex: { available: boolean; detail: string };
  antigravity: { available: boolean; detail: string };
  acp: AcpStatusSummary;
  provider: ProviderStatus;
  providers: Record<ModelProviderId, ProviderStatus>;
}> {
  const antigravity = createAntigravityProvider(undefined, env);
  const openai = createOpenAICompatibleProvider(readOpenAIConfig(env), env);
  const [codexStatus, antigravityStatus, acpSummary, openaiStatus, demoStatus] =
    await Promise.all([
      codexProvider.status(signal),
      antigravity.status(signal),
      summarizeAcpStatus(signal, undefined, env),
      openai.status(signal),
      demoStreamProvider.status(signal),
    ]);
  const acpStatus: ProviderStatus = {
    id: "acp",
    available: acpSummary.available,
    detail: acpSummary.detail,
    streamingOps: true,
  };
  const providers: Record<ModelProviderId, ProviderStatus> = {
    codex: codexStatus,
    antigravity: antigravityStatus,
    acp: acpStatus,
    "openai-compatible": openaiStatus,
    "demo-stream": demoStatus,
  };
  const active = providers[activeProviderId(env)];
  return {
    codex: { available: active.available, detail: active.detail },
    antigravity: {
      available: antigravityStatus.available,
      detail: antigravityStatus.detail,
    },
    acp: acpSummary,
    provider: active,
    providers,
  };
}
