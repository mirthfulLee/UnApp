import { validateGeneralizableEvolution } from "../../src/reflection.ts";
import { assertSecurityKernelPolicyIntact } from "./securityKernel.ts";
import {
  normalizePaPresetLocale,
  type CodingSessionPolicy,
  type ExecutionChannelId,
  type MultiTurnEditBias,
  type PaPresetId,
  type PaPresetLocale,
  type PaPresetLocaleInput,
  type PaSeedRecord,
} from "./types.ts";
import type { UnAppCanvasMood } from "../../src/openui/spec.ts";

export type PaToolPriorityHints = {
  readonly channelOrder: readonly ExecutionChannelId[];
  readonly topPluginIds: readonly string[];
  readonly pluginWeights: Readonly<Record<string, number>>;
  readonly preferredMcpTools: readonly string[];
  readonly appSkillIds: readonly string[];
  readonly codingSessionPolicy?: CodingSessionPolicy;
};

export type PaCanvasRecipeHints = {
  readonly preferredComponents: readonly string[];
  readonly recommendedMood: UnAppCanvasMood;
  readonly multiTurnEditBias: MultiTurnEditBias;
  readonly drilldownFlows: readonly string[];
  readonly activeEvolvedRulesCount: number;
};

export type CompiledPaHarnessPrompt = {
  readonly paId: string;
  readonly presetId: PaPresetId;
  readonly locale: PaPresetLocale;
  /** Deterministic Prefix-Cache key derived solely from stable PA Soul + L1 + L2 state (no timestamps or random IDs). */
  readonly cacheKey: string;
  /** Compact, Prefix-Cache-friendly system prompt fragment ready to mount into UnApp's prompt pipeline. */
  readonly staticRoleFragment: string;
  readonly toolPriorityHints: PaToolPriorityHints;
  readonly canvasRecipeHints: PaCanvasRecipeHints;
  readonly estimatedTokens: number;
  readonly generalityVerified: boolean;
};

function estimateFragmentTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    }
  }
  const other = text.length - cjk;
  return Math.max(1, Math.ceil(cjk * 0.75 + other / 3.8));
}

/**
 * Pure deterministic 64-bit FNV-1a hex digest (browser- & Node-safe, zero randomness/timestamps).
 */
function deterministicCacheKey(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `pa_h2_${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

function describeProactiveLevel(
  level: PaSeedRecord["soulProfile"]["proactiveQuestionLevel"],
  zh: boolean,
): string {
  switch (level) {
    case "deliver-first-with-hint":
      return zh
        ? "首屏先交付完整方案，仅附一句温和可选的 paNote 提示"
        : "Deliver a complete solution first with at most one warm optional paNote hint";
    case "fork-questions-only":
      return zh
        ? "默认直接推进，仅在架构或范围发生关键离散分叉时提 1 个精炼问题"
        : "Proceed directly; ask at most 1 concise question only on high-leverage discrete forks";
    case "draft-then-confirm":
      return zh
        ? "先在画布给出可编辑草稿预览，关键外发或发布动作必须经用户确认"
        : "Present an editable canvas draft first and gate external sends/publishes behind confirmation";
  }
}

function describeMultiTurnBias(bias: MultiTurnEditBias, zh: boolean): string {
  switch (bias) {
    case "patch-first":
      return zh
        ? "多轮微调优先局部增量 patch，仅在切换任务阶段时重绘"
        : "Prefer localized statement patches on follow-ups; redraw only on major phase shifts";
    case "redraw-on-phase-shift":
      return zh
        ? "同阶段局部 patch，跨阶段（如探索转行程/报告）果断重绘升级画布"
        : "Patch localized tweaks in-place; redraw boldly when shifting workflow phases";
    case "live-refresh-in-place":
      return zh
        ? "置顶监控刷新优先原地更新，无实质变化保持静默不刷屏"
        : "Refresh pinned trackers in-place; stay silent when nothing meaningful changed";
  }
}

/**
 * Compiles a seeded (and optionally user-evolved) PA's active Soul + L1 tool routing +
 * L2 canvas recipes into a compact, Prefix-Cache-friendly system prompt fragment and
 * structured tool/canvas priority hints.
 *
 * Strictly deterministic: zero timestamps, zero random IDs, zero per-turn business data.
 */
export function compilePaHarnessPromptFragment(
  paRecord: PaSeedRecord,
  locale?: PaPresetLocaleInput | null,
): CompiledPaHarnessPrompt {
  assertSecurityKernelPolicyIntact(
    paRecord.securityKernel,
    `compilePaHarnessPromptFragment(${paRecord.paId})`,
  );

  const normLocale = normalizePaPresetLocale(locale ?? paRecord.locale);
  const zh = normLocale === "zh-CN";

  const sortedAffinities = [...paRecord.l1Policy.pluginAffinities].sort(
    (a, b) => b.weight - a.weight || a.pluginId.localeCompare(b.pluginId),
  );
  const topPluginIds = sortedAffinities.slice(0, 6).map((a) => a.pluginId);
  const pluginWeights: Record<string, number> = {};
  for (const a of sortedAffinities) {
    pluginWeights[a.pluginId] = a.weight;
  }

  const activeEvolvedEntries = paRecord.ledger.filter(
    (entry) => entry.status === "active" && entry.provenance === "user-evolved",
  );
  const activeSeedGuidance = paRecord.harnessState.effectiveSpec.l1.toolGuidance
    .slice(0, 4)
    .map((g) => g.hint);

  const lines: string[] = [];

  // 1. Soul & Persona Contract
  if (zh) {
    lines.push(
      `[PA 角色与人格 · ${paRecord.presetId}]`,
      `- 身份定位：${paRecord.soulProfile.identity}（语气：${paRecord.soulProfile.tone}；视觉密度：${paRecord.soulProfile.densityStyle}；默认输出：${paRecord.soulProfile.preferredOutputMode}）`,
      `- 核心使命：${paRecord.soulProfile.coreMission}`,
      `- 行为原则：${paRecord.soulProfile.principles}`,
      `- 主动追问策略：${describeProactiveLevel(paRecord.soulProfile.proactiveQuestionLevel, true)}`,
    );
  } else {
    lines.push(
      `[PA Persona & Soul · ${paRecord.presetId}]`,
      `- Identity: ${paRecord.soulProfile.identity} (Tone: ${paRecord.soulProfile.tone}; Density: ${paRecord.soulProfile.densityStyle}; Output: ${paRecord.soulProfile.preferredOutputMode})`,
      `- Mission: ${paRecord.soulProfile.coreMission}`,
      `- Principles: ${paRecord.soulProfile.principles}`,
      `- Proactive Guidance: ${describeProactiveLevel(paRecord.soulProfile.proactiveQuestionLevel, false)}`,
    );
  }

  // 2. L1 Declarative Tool & Channel Routing
  const channelLine = paRecord.l1Policy.channelPriorities.join(" > ");
  const pluginLine = sortedAffinities
    .slice(0, 5)
    .map((a) => `${a.pluginId}(${a.weight})`)
    .join(", ");
  if (zh) {
    lines.push(
      "[L1 通道与技能路由优先级]",
      `- 通道顺序：${channelLine}`,
    );
    if (pluginLine) lines.push(`- 高亲和插件：${pluginLine}`);
    if (paRecord.l1Policy.appSkillIds.length > 0) {
      lines.push(`- 关联桌面/应用技能：${paRecord.l1Policy.appSkillIds.join(", ")}`);
    }
    if (paRecord.l1Policy.codingSessionPolicy) {
      const cp = paRecord.l1Policy.codingSessionPolicy;
      lines.push(
        `- 编码会话策略：${cp.enabled ? "启用独立持久子会话" : "默认只读分析"} | 隔离模式=${cp.preferredWorktreeMode} | 只读核实先行=${cp.investigateReadOnlyFirst ? "是" : "否"} | 自动验证=${cp.autoRunVerificationChecks ? "是" : "否"}`,
      );
    }
  } else {
    lines.push(
      "[L1 Execution & Tool Routing]",
      `- Channel Priority: ${channelLine}`,
    );
    if (pluginLine) lines.push(`- High-Affinity Plugins: ${pluginLine}`);
    if (paRecord.l1Policy.appSkillIds.length > 0) {
      lines.push(`- Linked App Skills: ${paRecord.l1Policy.appSkillIds.join(", ")}`);
    }
    if (paRecord.l1Policy.codingSessionPolicy) {
      const cp = paRecord.l1Policy.codingSessionPolicy;
      lines.push(
        `- Coding Session Policy: ${cp.enabled ? "persistent coding subsession" : "read-only analysis"} | worktree=${cp.preferredWorktreeMode} | readOnlyFirst=${cp.investigateReadOnlyFirst} | autoVerify=${cp.autoRunVerificationChecks}`,
      );
    }
  }
  for (const hint of activeSeedGuidance.slice(0, 2)) {
    lines.push(`- ${hint}`);
  }

  // 3. L2 Declarative Canvas Composition Recipes
  const topComponents = paRecord.l2Policy.preferredComponents.slice(0, 8).join(", ");
  const recipeLines = paRecord.l2Policy.componentRecipes
    .slice(0, 2)
    .map((r) => `${r.label}: ${r.layoutPattern}`);
  const drilldownFlows = paRecord.l2Policy.drilldownFlows.map(
    (d) => `${d.fromView} -> ${d.toView}`,
  );
  if (zh) {
    lines.push(
      "[L2 画布配方与流转倾向]",
      `- 优先组件：${topComponents}（推荐氛围：${paRecord.l2Policy.recommendedMood}）`,
    );
    for (const r of recipeLines) lines.push(`- 推荐配方：${r}`);
    if (drilldownFlows.length > 0) {
      lines.push(`- 下钻流转：${drilldownFlows.join(" ; ")}`);
    }
    lines.push(
      `- 多轮演化：${describeMultiTurnBias(paRecord.l2Policy.multiTurnEditBias, true)}`,
    );
  } else {
    lines.push(
      "[L2 Canvas Recipes & Flow]",
      `- Preferred Components: ${topComponents} (Mood: ${paRecord.l2Policy.recommendedMood})`,
    );
    for (const r of recipeLines) lines.push(`- Recipe: ${r}`);
    if (drilldownFlows.length > 0) {
      lines.push(`- Drilldown Flow: ${drilldownFlows.join(" ; ")}`);
    }
    lines.push(
      `- Multi-Turn Bias: ${describeMultiTurnBias(paRecord.l2Policy.multiTurnEditBias, false)}`,
    );
  }

  // 4. Higher-Precedence User-Evolved Harness Rules (if any)
  if (activeEvolvedEntries.length > 0) {
    lines.push(
      zh
        ? "[用户自演化高优先级偏好（优先于初始预设）]"
        : "[User-Evolved High-Precedence Habits (Overrides Preset Baseline)]",
    );
    for (const entry of activeEvolvedEntries.slice(-4)) {
      lines.push(`- ${entry.lesson}`);
    }
  }

  // 5. Hard-Locked Security Kernel Reminder (Immutable)
  lines.push(
    zh
      ? "[不可绕过安全内核] 外发消息/发布一律先出草稿并经 ActionConfirmCard 核验接收人；电商止步购物车/确认订单页绝不触发支付；严禁触碰密码框与敏感凭据路径；遇验证码或登录墙立即交由人工接管。"
      : "[Immutable Security Kernel] Always draft first and verify recipients via ActionConfirmCard before external send/publish; stop before payment in e-commerce; never touch password fields or credential paths; hand off login/CAPTCHA directly to the human user.",
  );

  const staticRoleFragment = lines.join("\n");
  const generalityCheck = validateGeneralizableEvolution({
    text: [
      paRecord.soulProfile.identity,
      paRecord.soulProfile.tone,
      paRecord.soulProfile.principles,
      ...activeEvolvedEntries.map((e) => e.cue),
    ].join(" "),
    kind: "harness-cue",
  });

  const cacheKey = deterministicCacheKey(
    `${normLocale}|${paRecord.presetId}|${staticRoleFragment}`,
  );

  return {
    paId: paRecord.paId,
    presetId: paRecord.presetId,
    locale: normLocale,
    cacheKey,
    staticRoleFragment,
    toolPriorityHints: {
      channelOrder: [...paRecord.l1Policy.channelPriorities],
      topPluginIds,
      pluginWeights,
      preferredMcpTools: [...paRecord.l1Policy.preferredMcpTools],
      appSkillIds: [...paRecord.l1Policy.appSkillIds],
      ...(paRecord.l1Policy.codingSessionPolicy
        ? { codingSessionPolicy: { ...paRecord.l1Policy.codingSessionPolicy } }
        : {}),
    },
    canvasRecipeHints: {
      preferredComponents: [...paRecord.l2Policy.preferredComponents],
      recommendedMood: paRecord.l2Policy.recommendedMood,
      multiTurnEditBias: paRecord.l2Policy.multiTurnEditBias,
      drilldownFlows,
      activeEvolvedRulesCount: activeEvolvedEntries.length,
    },
    estimatedTokens: estimateFragmentTokens(staticRoleFragment),
    generalityVerified: generalityCheck.ok,
  };
}
