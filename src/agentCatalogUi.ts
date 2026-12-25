import { local } from "./i18n.ts";
import type { UnifiedAgentStatusInfo } from "./protocol.ts";

export type AgentPoolSnapshot = {
  agents: UnifiedAgentStatusInfo[];
  enabledAgentIds: string[];
  defaultAgentId: string;
};

/**
 * Clean, user-facing Agent brand name — free of protocol/transport jargon.
 */
export function agentDisplayName(
  agent: Pick<UnifiedAgentStatusInfo, "id" | "name">,
): string {
  switch (agent.id) {
    case "antigravity":
      return "Antigravity";
    case "acp-custom":
      return local("Custom Assistant", "自定义助手");
    case "openai-compatible":
      return local("OpenAI-Compatible API", "OpenAI 兼容接口");
    case "ag-ui":
      return local("Remote Assistant Endpoint", "远程助手接口");
    default:
      return agent.name;
  }
}

/**
 * Optional bare semantic version extracted from backend probe detail (e.g. "v1.6.4"),
 * strictly stripped of transport/isolation/CLI implementation text.
 */
export function extractCleanAgentVersion(detail: string): string | null {
  const m = detail.match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/);
  return m ? `v${m[1]}` : null;
}

/**
 * Concise product status text for Settings & Agent rows — zero engineering jargon.
 */
export function agentStatusLabel(agent: UnifiedAgentStatusInfo): string {
  if (agent.available) {
    const ver =
      agent.category === "subscription"
        ? extractCleanAgentVersion(agent.detail)
        : null;
    return ver
      ? `${local("Ready", "已就绪")} · ${ver}`
      : local("Ready", "已就绪");
  }
  if (agent.category === "protocol") {
    return local("Needs setup", "需配置");
  }
  return local("Not installed", "未安装");
}

/**
 * Short secondary hint shown beneath an agent in Settings (only when needed).
 */
export function agentSubtitle(agent: UnifiedAgentStatusInfo): string {
  if (agent.category === "subscription") {
    if (agent.available) {
      return agent.vendor;
    }
    return local("Not installed on this device", "本机未安装");
  }
  if (agent.id === "openai-compatible") {
    return agent.available
      ? local("Custom API endpoint connected", "已配置自定义接口")
      : local("Configure API URL and model below", "在下方填写接口地址与模型");
  }
  if (agent.id === "ag-ui") {
    return agent.available
      ? local("Remote endpoint connected", "已配置远程端点")
      : local("Configure endpoint URL below", "在下方填写端点地址");
  }
  if (agent.id === "acp-custom") {
    return agent.available
      ? local("Custom local command ready", "已配置自定义命令")
      : local("Configure a local command below", "在下方填写本地命令");
  }
  return agent.vendor;
}

/**
 * Resolves the candidate pool for a window's Agent picker and smoothly falls back
 * if the window's stored `agentId` was disabled or became unavailable.
 */
export function resolveWindowAgentState(
  storedWindowAgentId: string | undefined,
  pool: AgentPoolSnapshot | null,
): {
  candidates: UnifiedAgentStatusInfo[];
  effectiveAgentId: string | undefined;
  effectiveAgent: UnifiedAgentStatusInfo | undefined;
  fellBack: boolean;
} {
  if (!pool || !pool.agents.length) {
    return {
      candidates: [],
      effectiveAgentId: storedWindowAgentId,
      effectiveAgent: undefined,
      fellBack: false,
    };
  }
  const byId = new Map(pool.agents.map((a) => [a.id, a]));
  const enabledAgents = pool.enabledAgentIds
    .map((id) => byId.get(id))
    .filter((a): a is UnifiedAgentStatusInfo => Boolean(a));

  const readyEnabled = enabledAgents.filter((a) => a.available);
  const candidates = readyEnabled.length > 0 ? readyEnabled : enabledAgents;
  const candidateIds = new Set(candidates.map((a) => a.id));

  if (storedWindowAgentId && candidateIds.has(storedWindowAgentId)) {
    return {
      candidates,
      effectiveAgentId: storedWindowAgentId,
      effectiveAgent: byId.get(storedWindowAgentId),
      fellBack: false,
    };
  }

  const fallbackId =
    (pool.defaultAgentId && candidateIds.has(pool.defaultAgentId)
      ? pool.defaultAgentId
      : candidates[0]?.id) ??
    pool.agents.find((a) => a.available)?.id ??
    pool.defaultAgentId;

  return {
    candidates,
    effectiveAgentId: fallbackId,
    effectiveAgent: fallbackId ? byId.get(fallbackId) : undefined,
    fellBack: Boolean(storedWindowAgentId && storedWindowAgentId !== fallbackId),
  };
}
