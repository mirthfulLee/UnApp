import type { AcpPresetId } from "../acpRegistry.ts";
import type { ModelProviderId } from "./types.ts";

export const UNIFIED_AGENT_IDS = [
  // Local subscription agents (15 unique entries — zero duplicates)
  "antigravity",
  "codex",
  "claude",
  "cursor",
  "grok-build",
  "muse-code",
  "opencode",
  "minimax-code",
  "mimo-code",
  "amp",
  "qwen-code",
  "codebuddy-code",
  "kimi-code",
  "gemini",
  "github-copilot-cli",
  // Protocol endpoints (3 unique entries)
  "openai-compatible",
  "ag-ui",
  "acp-custom",
  // Offline demo (1 unique entry)
  "demo-stream",
] as const;

export type UnifiedAgentId = (typeof UNIFIED_AGENT_IDS)[number];

export function isTestDemoEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.UNAPP_ENABLE_TEST_DEMO?.trim() === "1";
}

const UNIFIED_AGENT_SET = new Set<string>(UNIFIED_AGENT_IDS);

const LEGACY_AGENT_ALIASES: Record<string, UnifiedAgentId> = {
  "antigravity-acp": "antigravity",
  "claude-acp": "claude",
  "codex-acp": "codex",
  "amp-acp": "amp",
  custom: "acp-custom",
  "custom-acp": "acp-custom",
};

const AGENT_TO_ACP_PRESET: Partial<Record<UnifiedAgentId, AcpPresetId | "custom">> = {
  antigravity: "antigravity-acp",
  codex: "codex-acp",
  claude: "claude-acp",
  cursor: "cursor",
  "grok-build": "grok-build",
  "muse-code": "muse-code",
  opencode: "opencode",
  "minimax-code": "minimax-code",
  "mimo-code": "mimo-code",
  amp: "amp-acp",
  "qwen-code": "qwen-code",
  "codebuddy-code": "codebuddy-code",
  "kimi-code": "kimi-code",
  gemini: "gemini",
  "github-copilot-cli": "github-copilot-cli",
  "acp-custom": "custom",
};

export function isUnifiedAgentId(value: string): value is UnifiedAgentId {
  return UNIFIED_AGENT_SET.has(value);
}

export function normalizeAgentId(
  raw: string | null | undefined,
): UnifiedAgentId | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (isUnifiedAgentId(trimmed)) return trimmed;
  return LEGACY_AGENT_ALIASES[trimmed] ?? null;
}

export function unifiedAgentToLegacyProvider(
  agentId: UnifiedAgentId,
): ModelProviderId {
  if (agentId === "codex") return "codex";
  if (agentId === "antigravity") return "antigravity";
  if (agentId === "ag-ui") return "ag-ui";
  if (agentId === "openai-compatible") return "openai-compatible";
  if (agentId === "demo-stream") return "demo-stream";
  return "acp";
}

export function unifiedAgentToAcpAgentId(
  agentId: UnifiedAgentId,
): AcpPresetId | "custom" | null {
  return AGENT_TO_ACP_PRESET[agentId] ?? null;
}
