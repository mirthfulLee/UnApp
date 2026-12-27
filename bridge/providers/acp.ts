import {
  normalizeEffortOverride,
  normalizeModelOverride,
} from "../../src/protocol.ts";
import { checkClaudeCliVersion, executeAcp, streamAcp } from "../acp.ts";
import {
  isAcpAgentId,
  probeAcpRegistry,
  resolveAcpTarget,
  type AcpAgentId,
  type AcpDetectedPreset,
  type AcpPresetId,
} from "../acpRegistry.ts";
import { say } from "../locale.ts";
import {
  readRuntimeConfigForEnv,
  resolveAuthorizedLocalDir,
} from "../runtimeConfig.ts";
import type { ModelProvider, ProviderStatus } from "./types.ts";

export type AcpConfig = {
  agentId: AcpAgentId;
  customCommand?: string;
  customArgs?: string[];
  model?: string;
};

export type AcpStatusSummary = {
  available: boolean;
  detail: string;
  activeAgentId: AcpAgentId;
  installedCount: number;
  installedAgents: AcpPresetId[];
};

function truncateDetail(text: string): string {
  return text.length <= 150 ? text : text.slice(0, 147) + "...";
}

function defaultAgentIdForEnv(env: NodeJS.ProcessEnv): AcpPresetId {
  const detected = probeAcpRegistry({ env });
  const firstInstalled = detected.find((item) => item.installed);
  return firstInstalled ? firstInstalled.id : "claude-acp";
}

export function readAcpConfig(env: NodeJS.ProcessEnv = process.env): AcpConfig {
  const cfg = readRuntimeConfigForEnv(env);
  const saved = cfg.acp;
  const savedCustom = cfg.customAcp;
  const envAgent = env.UNAPP_ACP_AGENT?.trim();
  const rawAgent = envAgent || saved?.agentId || "";
  const agentId: AcpAgentId = isAcpAgentId(rawAgent)
    ? rawAgent
    : defaultAgentIdForEnv(env);

  const customCommand =
    (agentId === "custom" ? env.UNAPP_ACP_BIN?.trim() : undefined) ||
    savedCustom?.command?.trim() ||
    saved?.customCommand?.trim() ||
    undefined;
  const customArgs = savedCustom?.args?.length
    ? [...savedCustom.args]
    : saved?.customArgs
      ? [...saved.customArgs]
      : undefined;
  const model =
    env.UNAPP_ACP_MODEL?.trim() ||
    (agentId === "custom" ? savedCustom?.model?.trim() : undefined) ||
    saved?.model?.trim() ||
    undefined;

  return {
    agentId,
    ...(customCommand ? { customCommand } : {}),
    ...(customArgs && customArgs.length > 0 ? { customArgs } : {}),
    ...(model ? { model } : {}),
  };
}

export function listPublicAcpPresets(
  env: NodeJS.ProcessEnv = process.env,
): Array<Omit<AcpDetectedPreset, "executable" | "resolvedArgs">> {
  return probeAcpRegistry({ env }).map(
    ({ executable: _exe, resolvedArgs: _args, ...rest }) => rest,
  );
}

export async function summarizeAcpStatus(
  signal: AbortSignal,
  explicitConfig?: AcpConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AcpStatusSummary> {
  const cfg =
    explicitConfig !== undefined && explicitConfig !== null
      ? explicitConfig
      : readAcpConfig(env);
  const presets = probeAcpRegistry({ env });
  const installedAgents = presets.filter((p) => p.installed).map((p) => p.id);
  const installedCount = installedAgents.length;
  const target = resolveAcpTarget(cfg, { env });

  if (!target.found) {
    const suffix = target.installHint ? ` · ${target.installHint}` : "";
    return {
      available: false,
      detail: truncateDetail(
        `ACP · ${target.name} ${say("未安装")}${suffix}`,
      ),
      activeAgentId: cfg.agentId,
      installedCount,
      installedAgents,
    };
  }

  if (target.transport === "claude-cli") {
    const ver = await checkClaudeCliVersion(
      target.executable,
      target.environment,
      signal,
    );
    if (!ver.ok || !ver.version) {
      return {
        available: false,
        detail: truncateDetail(
          `ACP · ${target.name} (${say("本机 Claude CLI 版本检查未通过")})`,
        ),
        activeAgentId: cfg.agentId,
        installedCount,
        installedAgents,
      };
    }
    return {
      available: true,
      detail: truncateDetail(
        `ACP · ${target.name} · claude ${ver.version}${say("（只读回退）")} · ${installedCount} ${say("已就绪")}`,
      ),
      activeAgentId: cfg.agentId,
      installedCount,
      installedAgents,
    };
  }

  return {
    available: true,
    detail: truncateDetail(
      `ACP · ${target.name} (${target.resolvedCommand}) · ${installedCount} ${say("已就绪")}`,
    ),
    activeAgentId: cfg.agentId,
    installedCount,
    installedAgents,
  };
}

export function createAcpProvider(
  explicitConfig?: AcpConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const getConfig = (): AcpConfig =>
    explicitConfig !== undefined && explicitConfig !== null
      ? explicitConfig
      : readAcpConfig(env);

  return {
    id: "acp",
    capabilities: Object.freeze({ streamingOps: true }),

    async status(signal: AbortSignal): Promise<ProviderStatus> {
      const summary = await summarizeAcpStatus(signal, getConfig(), env);
      return {
        id: "acp",
        available: summary.available,
        detail: summary.detail,
        streamingOps: true,
      };
    },

    async infer(data, signal, reportUsage) {
      const cfg = getConfig();
      const target = resolveAcpTarget(cfg, { env });
      const reqModel =
        "modelId" in data ? normalizeModelOverride(data.modelId) : undefined;
      const reqEffort =
        "effort" in data ? normalizeEffortOverride(data.effort) : undefined;
      const authorizedDir = resolveAuthorizedLocalDir(
        "localDir" in data ? data.localDir : undefined,
        env,
      );
      const effectiveAgentId =
        "agentId" in data && typeof data.agentId === "string" && data.agentId.trim()
          ? data.agentId.trim()
          : cfg.agentId;
      return executeAcp(
        data,
        target,
        {
          agentId: effectiveAgentId,
          model: reqModel ?? cfg.model,
          ...(reqEffort ? { effort: reqEffort } : {}),
          ...(authorizedDir ? { authorizedDir } : {}),
        },
        signal,
        reportUsage,
      );
    },

    async inferStream(data, ctx, emit, signal, reportUsage) {
      const cfg = getConfig();
      const target = resolveAcpTarget(cfg, { env });
      const reqModel = normalizeModelOverride(data.modelId);
      const reqEffort = normalizeEffortOverride(data.effort);
      const authorizedDir = resolveAuthorizedLocalDir(data.localDir, env);
      const effectiveAgentId = data.agentId?.trim() || cfg.agentId;
      return streamAcp(
        data,
        target,
        {
          agentId: effectiveAgentId,
          model: reqModel ?? cfg.model,
          ...(reqEffort ? { effort: reqEffort } : {}),
          ...(authorizedDir ? { authorizedDir } : {}),
        },
        ctx,
        emit,
        signal,
        reportUsage,
      );
    },
  };
}
