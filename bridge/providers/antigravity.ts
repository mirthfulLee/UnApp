import {
  normalizeEffortOverride,
  normalizeModelOverride,
} from "../../src/protocol.ts";
import type { AgentCapabilities } from "@ag-ui/core";
import { executeAcp, streamAcp } from "../acp.ts";
import { resolveAcpTarget } from "../acpRegistry.ts";
import {
  ANTIGRAVITY_EFFORTS,
  checkAgyAcpSupport,
  checkAgyAvailability,
  executeAgy,
  streamAgy,
  type AntigravityEffort,
} from "../antigravity.ts";
import { say } from "../locale.ts";
import {
  readRuntimeConfigForEnv,
  resolveAuthorizedLocalDir,
} from "../runtimeConfig.ts";
import {
  probeAgUiCapabilities,
  runAgUiInfer,
  runAgUiStream,
  validateAgUiEndpointUrl,
} from "./agUi.ts";
import type { ModelProvider, ProviderStatus } from "./types.ts";

export type AntigravityMode = "cli" | "ag-ui";

export type AntigravityConfig = {
  mode: AntigravityMode;
  model?: string;
  effort?: AntigravityEffort;
  endpointUrl?: string;
  authToken?: string;
};

export function validateAntigravityEndpointUrl(raw: string): string | null {
  return validateAgUiEndpointUrl(raw);
}

export function readAntigravityConfig(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityConfig {
  const cfg = readRuntimeConfigForEnv(env);
  const saved = cfg.antigravity;
  const savedAgUi = cfg.agUi;
  const rawMode = (
    env.UNAPP_ANTIGRAVITY_MODE?.trim() ||
    saved?.mode ||
    "cli"
  ).toLowerCase();
  const mode: AntigravityMode = rawMode === "ag-ui" ? "ag-ui" : "cli";

  const model =
    env.UNAPP_ANTIGRAVITY_MODEL?.trim() || saved?.model?.trim() || undefined;
  const rawEffort = (
    env.UNAPP_ANTIGRAVITY_EFFORT?.trim() ||
    saved?.effort?.trim() ||
    ""
  ).toLowerCase();
  const effort = (ANTIGRAVITY_EFFORTS as readonly string[]).includes(rawEffort)
    ? (rawEffort as AntigravityEffort)
    : undefined;

  const rawUrl =
    env.UNAPP_ANTIGRAVITY_URL?.trim() ||
    env.UNAPP_AGUI_URL?.trim() ||
    saved?.endpointUrl?.trim() ||
    savedAgUi?.endpointUrl?.trim() ||
    "";
  const endpointUrl = rawUrl
    ? (validateAntigravityEndpointUrl(rawUrl) ?? undefined)
    : undefined;
  const authToken =
    env.UNAPP_ANTIGRAVITY_TOKEN?.trim() ||
    env.UNAPP_AGUI_TOKEN?.trim() ||
    saved?.authToken?.trim() ||
    savedAgUi?.authToken?.trim() ||
    undefined;

  return {
    mode,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(endpointUrl ? { endpointUrl } : {}),
    ...(authToken ? { authToken } : {}),
  };
}

export async function probeAntigravityCapabilities(
  cfg: AntigravityConfig,
  signal: AbortSignal,
): Promise<AgentCapabilities> {
  return probeAgUiCapabilities(cfg, signal);
}

export function createAntigravityProvider(
  explicitConfig?: AntigravityConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const getConfig = (): AntigravityConfig =>
    explicitConfig !== undefined && explicitConfig !== null
      ? explicitConfig
      : readAntigravityConfig(env);

  return {
    id: "antigravity",
    capabilities: Object.freeze({ streamingOps: true }),

    async status(signal: AbortSignal): Promise<ProviderStatus> {
      const cfg = getConfig();
      if (cfg.mode === "ag-ui") {
        if (!cfg.endpointUrl) {
          return {
            id: "antigravity",
            available: false,
            detail: say("未配置 Antigravity AG-UI 端点地址"),
            streamingOps: true,
          };
        }
        let host = cfg.endpointUrl;
        try {
          host = new URL(cfg.endpointUrl).host;
        } catch {
          /* fallback */
        }
        return {
          id: "antigravity",
          available: true,
          detail: `Antigravity AG-UI · ${host} (@ag-ui/antigravity)`,
          streamingOps: true,
        };
      }

      const cliCheck = await checkAgyAvailability(signal, env);
      return {
        id: "antigravity",
        available: cliCheck.available,
        detail: cliCheck.detail,
        streamingOps: true,
      };
    },

    async infer(data, signal, reportUsage) {
      const cfg = getConfig();
      const reqModel =
        "modelId" in data ? normalizeModelOverride(data.modelId) : undefined;
      const reqEffort =
        "effort" in data ? normalizeEffortOverride(data.effort) : undefined;
      const authorizedDir = resolveAuthorizedLocalDir(
        "localDir" in data ? data.localDir : undefined,
        env,
      );
      const effModel = reqModel ?? cfg.model;
      const effEffort = reqEffort ?? cfg.effort;
      if (cfg.mode === "ag-ui") {
        return runAgUiInfer(
          { ...cfg, model: effModel, effort: effEffort },
          data,
          signal,
          reportUsage,
        );
      }
      const acpProbe = await checkAgyAcpSupport(signal, env);
      if (acpProbe.found && acpProbe.acpSupported) {
        const target = resolveAcpTarget(
          { agentId: "antigravity-acp" },
          { env },
        );
        if (target.found) {
          return executeAcp(
            data,
            target,
            {
              agentId: "antigravity",
              model: effModel,
              effort: effEffort,
              providerId: "antigravity",
              ...(authorizedDir ? { authorizedDir } : {}),
            },
            signal,
            reportUsage,
          );
        }
      }
      return executeAgy(
        data,
        {
          model: effModel,
          effort: effEffort,
          ...(authorizedDir ? { authorizedDir } : {}),
        },
        signal,
        reportUsage,
        env,
      );
    },

    async inferStream(data, ctx, emit, signal, reportUsage) {
      const cfg = getConfig();
      const reqModel = normalizeModelOverride(data.modelId);
      const reqEffort = normalizeEffortOverride(data.effort);
      const authorizedDir = resolveAuthorizedLocalDir(data.localDir, env);
      const effModel = reqModel ?? cfg.model;
      const effEffort = reqEffort ?? cfg.effort;
      if (cfg.mode === "ag-ui") {
        return runAgUiStream(
          { ...cfg, model: effModel, effort: effEffort },
          data,
          ctx,
          emit,
          signal,
          reportUsage,
          "antigravity",
        );
      }
      const acpProbe = await checkAgyAcpSupport(signal, env);
      if (acpProbe.found && acpProbe.acpSupported) {
        const target = resolveAcpTarget(
          { agentId: "antigravity-acp" },
          { env },
        );
        if (target.found) {
          return streamAcp(
            data,
            target,
            {
              agentId: "antigravity",
              model: effModel,
              effort: effEffort,
              providerId: "antigravity",
              ...(authorizedDir ? { authorizedDir } : {}),
            },
            ctx,
            emit,
            signal,
            reportUsage,
          );
        }
      }
      return streamAgy(
        data,
        {
          model: effModel,
          effort: effEffort,
          ...(authorizedDir ? { authorizedDir } : {}),
        },
        ctx,
        emit,
        signal,
        reportUsage,
        env,
      );
    },
  };
}
