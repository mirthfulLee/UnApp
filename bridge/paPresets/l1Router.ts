import type {
  ExecutionChannelId,
  PaSeedRecord,
  PluginAffinityEntry,
  PluginAffinityRole,
  ResolvedHarnessL1Policy,
} from "./types.ts";

/**
 * Minimal plugin descriptor shape compatible with `PublicServicePlugin`
 * (`src/servicePluginTypes.ts`) and built-in plugin definitions without pulling Node-only deps.
 */
export type RankablePlugin = {
  readonly id: string;
  readonly name: string;
  readonly nameZh?: string;
  readonly category: string;
  readonly enabled?: boolean;
  readonly configured?: boolean;
  readonly platformSupported?: boolean;
  readonly keywords: readonly string[];
  readonly methods: readonly {
    readonly name: string;
    readonly argKeys: readonly string[];
  }[];
};

export type RankedPaPlugin = {
  readonly id: string;
  readonly category: string;
  readonly methods: readonly string[];
  readonly score: number;
  readonly affinityWeight: number;
  readonly intentScore: number;
  readonly affinityRole?: PluginAffinityRole;
};

export type RankedPaTool = {
  readonly toolName: string;
  readonly score: number;
  readonly matchedBy: readonly string[];
};

const PLUGIN_CATEGORY_TO_CHANNELS: Record<string, readonly ExecutionChannelId[]> = {
  "search-info": ["agent-reach", "service-plugins"],
  "travel-lifestyle": ["service-plugins", "authenticated-browser"],
  shopping: ["authenticated-browser", "service-plugins"],
  "mail-calendar": ["apple-native", "service-plugins"],
  collaboration: ["im-native", "service-plugins"],
  media: ["authenticated-browser", "agent-reach", "service-plugins"],
  "developer-custom": ["coding-session", "authenticated-browser", "service-plugins"],
};

const TOOL_PREFIX_TO_CHANNEL: readonly [RegExp, ExecutionChannelId][] = [
  [/^coding_session_/i, "coding-session"],
  [/^im_(?:feishu|slack|telegram)_/i, "im-native"],
  [/^apple_/i, "apple-native"],
  [/^computer_/i, "computer-use-hybrid"],
  [/^(?:app_browser_|app_xiaohongshu_|app_ecommerce_)/i, "authenticated-browser"],
  [/^(?:agent_reach_|app_content_)/i, "agent-reach"],
  [/^local_files/i, "local-files"],
  [/^github/i, "coding-session"],
  [/^(?:web_search|weather|clipboard_or_export)/i, "service-plugins"],
];

function extractL1Policy(
  input: PaSeedRecord | ResolvedHarnessL1Policy,
): ResolvedHarnessL1Policy {
  return "l1Policy" in input ? input.l1Policy : input;
}

function tokenizeIntent(intentText: string): string[] {
  return intentText
    .trim()
    .toLowerCase()
    .split(/[\s,，。！？!?；;：:、/()（）[\]]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

/**
 * Ranks and prunes enabled Service Market plugins according to the active PA's
 * L1 affinity policy, execution channel priorities, and current intent text.
 *
 * - Even on broad or ambiguous queries, the PA's high-affinity plugins surface first.
 * - When an intent explicitly names another plugin or domain keyword, intent relevance
 *   still lifts that plugin cleanly so the PA stays generalizable and never tunnel-visions.
 */
export function rankPluginsForPa(
  paOrPolicy: PaSeedRecord | ResolvedHarnessL1Policy,
  plugins: readonly RankablePlugin[],
  intentText = "",
  opts: {
    topK?: number;
    includeDisabled?: boolean;
    minScore?: number;
  } = {},
): RankedPaPlugin[] {
  const policy = extractL1Policy(paOrPolicy);
  const topK = Math.max(1, Math.min(24, opts.topK ?? 5));
  const minScore = opts.minScore ?? 0.5;
  const query = intentText.trim().toLowerCase();
  const tokens = query ? tokenizeIntent(query) : [];

  const affinityMap = new Map<string, PluginAffinityEntry>();
  for (const entry of policy.pluginAffinities) {
    const prev = affinityMap.get(entry.pluginId);
    if (!prev || entry.weight > prev.weight) {
      affinityMap.set(entry.pluginId, entry);
    }
  }

  const channelRankBonus = (category: string): number => {
    const channels = PLUGIN_CATEGORY_TO_CHANNELS[category] ?? ["service-plugins"];
    let bestBonus = 0;
    for (const ch of channels) {
      const idx = policy.channelPriorities.indexOf(ch);
      if (idx >= 0) {
        bestBonus = Math.max(bestBonus, Math.max(0.5, 4 - idx * 0.7));
      }
    }
    return bestBonus;
  };

  const scored: RankedPaPlugin[] = [];
  for (const plugin of plugins) {
    if (!opts.includeDisabled && plugin.enabled === false) continue;

    const affinity = affinityMap.get(plugin.id);
    const affinityWeight = affinity?.weight ?? 0;
    // Scale 1..100 affinity weight to 0..16 score so strong PA role affinity meaningfully
    // governs tie-breaking and general context pruning while still respecting explicit user intent.
    const affinityScore = affinityWeight > 0 ? Number(((affinityWeight / 100) * 16).toFixed(2)) : 0;

    let intentScore = 0;
    if (query) {
      if (query.includes(plugin.id.toLowerCase())) intentScore += 12;
      if (query.includes(plugin.name.toLowerCase())) intentScore += 9;
      if (plugin.nameZh && query.includes(plugin.nameZh.toLowerCase())) {
        intentScore += 9;
      }
      for (const kw of plugin.keywords) {
        const k = kw.toLowerCase();
        if (!k) continue;
        if (query.includes(k)) {
          intentScore += k.length >= 4 ? 5 : 3;
        } else if (tokens.includes(k)) {
          intentScore += 4;
        }
      }
    }

    const readinessBonus =
      plugin.configured !== false && plugin.platformSupported !== false ? 0.5 : 0;
    const chBonus = affinityWeight > 0 || intentScore > 0 ? channelRankBonus(plugin.category) : 0;
    const total = Number((affinityScore + intentScore + chBonus + readinessBonus).toFixed(2));

    if (total < minScore) continue;
    if (!query && affinityWeight === 0) continue;

    scored.push({
      id: plugin.id,
      category: plugin.category,
      methods: plugin.methods.map(
        (m) => `${m.name}(${m.argKeys.slice(0, 4).join(",")})`,
      ),
      score: total,
      affinityWeight,
      intentScore: Number(intentScore.toFixed(2)),
      ...(affinity ? { affinityRole: affinity.role } : {}),
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.affinityWeight - a.affinityWeight ||
      a.id.localeCompare(b.id),
  );

  return scored.slice(0, topK);
}

/**
 * Ranks and prunes available MCP / runtime tool names using the PA's L1 policy
 * (`preferredMcpTools`, `channelPriorities`, `codingSessionPolicy`) and optional intent text.
 */
export function rankToolsForPa(
  paOrPolicy: PaSeedRecord | ResolvedHarnessL1Policy,
  toolNames: readonly string[],
  intentText = "",
  opts: { topK?: number } = {},
): RankedPaTool[] {
  const policy = extractL1Policy(paOrPolicy);
  const topK = Math.max(1, Math.min(40, opts.topK ?? 10));
  const query = intentText.trim().toLowerCase();
  const tokens = query ? tokenizeIntent(query) : [];

  const preferredIndex = new Map<string, number>();
  policy.preferredMcpTools.forEach((name, idx) => {
    if (!preferredIndex.has(name)) preferredIndex.set(name, idx);
  });

  const uniqueTools = Array.from(new Set(toolNames));
  const ranked: RankedPaTool[] = [];

  for (const toolName of uniqueTools) {
    let score = 0;
    const matchedBy: string[] = [];

    const prefIdx = preferredIndex.get(toolName);
    if (prefIdx !== undefined) {
      const prefBoost = Math.max(6, 20 - prefIdx * 1.2);
      score += prefBoost;
      matchedBy.push(`preferred#${prefIdx + 1}`);
    }

    for (const [pattern, channel] of TOOL_PREFIX_TO_CHANNEL) {
      if (pattern.test(toolName)) {
        const chIdx = policy.channelPriorities.indexOf(channel);
        if (chIdx >= 0) {
          score += Math.max(1, 10 - chIdx * 1.5);
          matchedBy.push(`channel:${channel}`);
        }
        break;
      }
    }

    if (policy.codingSessionPolicy?.enabled) {
      if (/^coding_session_/i.test(toolName)) {
        score += 6;
        matchedBy.push("coding-session-policy");
        if (
          policy.codingSessionPolicy.investigateReadOnlyFirst &&
          /^coding_session_(?:inspect|list)$/i.test(toolName)
        ) {
          score += 3;
          matchedBy.push("coding-readonly-first");
        } else if (
          !policy.codingSessionPolicy.investigateReadOnlyFirst &&
          /^coding_session_(?:start|send)$/i.test(toolName)
        ) {
          score += 3;
          matchedBy.push("coding-persistent-subsession");
        }
      } else if (/^(?:github|local_files)/i.test(toolName)) {
        score += 4;
        matchedBy.push("coding-session-policy");
      }
    }

    if (query) {
      const lowerTool = toolName.toLowerCase();
      if (query.includes(lowerTool)) {
        score += 14;
        matchedBy.push("intent:exact");
      } else {
        const toolParts = lowerTool.split(/[._-]+/).filter((p) => p.length >= 3);
        const overlap = toolParts.filter(
          (p) => query.includes(p) || tokens.includes(p),
        );
        if (overlap.length > 0) {
          score += Math.min(10, overlap.length * 4);
          matchedBy.push(`intent:${overlap.join("+")}`);
        }
      }
    }

    if (score > 0) {
      ranked.push({
        toolName,
        score: Number(score.toFixed(2)),
        matchedBy,
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score || a.toolName.localeCompare(b.toolName));
  return ranked.slice(0, topK);
}

/**
 * Returns the PA's effective ordered execution channels, optionally nudging a channel
 * when the current request explicitly demands it without losing the PA's baseline order.
 */
export function resolveEffectiveChannelOrder(
  paOrPolicy: PaSeedRecord | ResolvedHarnessL1Policy,
  intentText = "",
): ExecutionChannelId[] {
  const policy = extractL1Policy(paOrPolicy);
  const base = [...policy.channelPriorities];
  const query = intentText.trim().toLowerCase();
  if (!query) return base;

  const promote = (channel: ExecutionChannelId) => {
    const idx = base.indexOf(channel);
    if (idx > 0) {
      base.splice(idx, 1);
      base.unshift(channel);
    } else if (idx === -1) {
      base.unshift(channel);
    }
  };

  if (/\b(?:pdf|xlsx|pptx|docx|csv)\b|表格解析|文档解析|导出\s*(?:ppt|excel|pdf)/i.test(query)) {
    promote("doc-parser");
  }
  if (/微信|wechat/i.test(query)) {
    promote("computer-use-hybrid");
  }
  return base;
}
