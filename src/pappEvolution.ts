import type {
  CrossAppPrefetchedData,
  ResearchVenueRecommendation,
} from "./crossAppResearchTypes.ts";
import { iso } from "./model.ts";
import type { ActiveSurfaceContext } from "./surfaceContext.ts";
import type { Row, Spec } from "./studio.ts";
import type { ArchetypeId } from "./ui/protocol.ts";
import type { EvolutionMode } from "./pappMorphCore.ts";

export {
  autoSnapshotBeforeMorph,
  computeSpecReplacementRatio,
  deriveProactiveSnapshotTitle,
  detectStructuralMorph,
  migrateMiniRowsForMorph,
  type EvolutionMeta,
  type EvolutionMode,
} from "./pappMorphCore.ts";

export type MorphClassification = {
  mode: EvolutionMode;
  reason: string;
  suggestedArchetype?: ArchetypeId;
  suggestedLayout?: "table" | "cards";
};

const PURE_SCHEMA_REFINE_RE =
  /^(?:新增|添加|增加|加|重命名|隐藏|显示|删除|移除).*(?:字段|列|图表|预算上限|统计|筛选项|选项)|^(?:add|rename|hide|show|remove)\s+(?:a\s+)?(?:field|column|chart|metric|budget|filter|option)\b/i;

const PURE_PAPP_REFINE_RE =
  /^(?:只看|筛选|过滤|按距离|按推荐|切到|切换(?:到|至)?(?:地图|卡片|候选|已选)|收藏|加入候选|取消收藏|移除候选|展开.*详情|查看.*详情|看.*路线|规划.*路线|再补充|再加|去掉|排除|清空筛选|重置筛选)|^(?:only\s+show|filter\s+by|sort\s+by|switch\s+to\s+(?:map|cards|shortlist)|shortlist|star|open\s+details?|show\s+route|add\s+\d+\s+more|remove\s+|reset\s+filters?)\b/i;

const MORPH_SCHEDULE_RE =
  /(?:围绕.*(?:继续安排|安排|规划)|按已选.*(?:安排|规划).*行程|排一个.*行程|完整行程|详细行程|半日游|一日游|下午到晚上|上午到下午|前后衔接|时间表|时间轴|日程安排|游玩路线.*用餐|含晚餐|行程规划|行程单|plan\s+(?:a\s+)?(?:detailed\s+)?(?:mini-?plan|itinerary|schedule|half-?day|full-?day)|(?:half-?day|full-?day)\s+(?:itinerary|schedule|plan|trip)|afternoon\s+to\s+evening|build\s+a\s+detailed\s+mini-?plan|turn\s+[^.!?\n]{1,24}\s+into\s+(?:a\s+)?[^.!?\n]{0,16}(?:schedule|itinerary|timeline))/i;

const MORPH_COMPARE_TABLE_RE =
  /(?:对比表(?:格)?|横向对比|对比矩阵|参数对比|做成(?:一个)?对比表|整理成对比表|comparison\s+matrix|side-?by-?side\s+comparison|compare\s+(?:them\s+)?in\s+a\s+table|comparison\s+table)/i;

const MORPH_BOARD_RE =
  /(?:(?:拆解成|做成|转成|改为|整理成)[^，。！？]{0,8}看板|执行清单看板|分工看板|待办看板|turn\s+into\s+(?:a\s+)?(?:kanban|task\s+board|action\s+board)|make\s+(?:a\s+)?(?:kanban|board)|checklist\s+board)/i;

const MORPH_DOC_RE =
  /(?:(?:整理成|写成|生成|做成|转成)[^，。！？]{0,8}(?:文档|手册|攻略笔记|简报|备忘录)|turn\s+into\s+(?:a\s+)?(?:guide|doc|document|memo|brief)|write\s+(?:a\s+)?structured\s+(?:guide|memo|doc))/i;

const MORPH_BUDGET_RE =
  /(?:做成(?:费用|出行|活动)?预算表|成本拆解|预算分配|花销估算表|budget\s+breakdown|cost\s+breakdown|turn\s+into\s+(?:a\s+)?budget)/i;

const MORPH_CHART_RE =
  /(?:做成(?:数据)?图表(?:看板|分析)?|可视化分析|指标趋势面板|chart\s+dashboard|data\s+breakdown\s+chart|visualize\s+as\s+(?:a\s+)?chart)/i;

const MORPH_EXPLICIT_REDESIGN_RE =
  /(?:重新设计(?:界面|应用)?|换一种界面|换个交互形态|重做这个(?:界面|应用|轻应用|PApp)|改造(?:成|为)|转换(?:成|为)|升级(?:成|为)|进入下一阶段|redesign\s+(?:this|the)\s+(?:ui|interface|app|view)|transform\s+into|convert\s+into|morph\s+into|rebuild\s+as\s+(?:a|an)\s+)/i;

/**
 * Classifies a follow-up turn on an existing PApp into `"refine"` vs `"morph"`.
 */
export function classifyMultiTurnEvolution(
  text: string,
  surfaceContext?: ActiveSurfaceContext,
): MorphClassification {
  const q = text.trim();
  if (!q || !surfaceContext) {
    return { mode: "refine", reason: "default_refine" };
  }

  if (PURE_SCHEMA_REFINE_RE.test(q) && !MORPH_EXPLICIT_REDESIGN_RE.test(q)) {
    return { mode: "refine", reason: "schema_refine" };
  }
  if (MORPH_SCHEDULE_RE.test(q)) {
    return { mode: "morph", reason: "phase_shift_itinerary", suggestedArchetype: "schedule" };
  }
  if (MORPH_COMPARE_TABLE_RE.test(q)) {
    return {
      mode: "morph",
      reason: "phase_shift_comparison_matrix",
      suggestedArchetype: "explore",
      suggestedLayout: "table",
    };
  }
  if (MORPH_BOARD_RE.test(q)) {
    return { mode: "morph", reason: "phase_shift_action_board", suggestedArchetype: "board" };
  }
  if (MORPH_DOC_RE.test(q)) {
    return { mode: "morph", reason: "phase_shift_structured_doc", suggestedArchetype: "doc" };
  }
  if (MORPH_BUDGET_RE.test(q)) {
    return { mode: "morph", reason: "phase_shift_budget", suggestedArchetype: "budget" };
  }
  if (MORPH_CHART_RE.test(q)) {
    return { mode: "morph", reason: "phase_shift_chart", suggestedArchetype: "chart" };
  }
  if (MORPH_EXPLICIT_REDESIGN_RE.test(q)) {
    return { mode: "morph", reason: "explicit_redesign" };
  }
  if (PURE_PAPP_REFINE_RE.test(q)) {
    return { mode: "refine", reason: "papp_operation_refine" };
  }
  if (
    surfaceContext.pappState &&
    /(?:用餐|晚餐|午饭|美食|餐厅).*(?:路线|交通|时间|衔接|安排)|(?:路线|交通|时间|衔接|安排).*(?:用餐|晚餐|午饭|美食|餐厅)|(?:food|dinner|lunch).*(?:timing|transit|plan)|(?:timing|transit|plan).*(?:food|dinner|lunch)/i.test(
      q,
    )
  ) {
    return {
      mode: "morph",
      reason: "briefing_to_itinerary_morph",
      suggestedArchetype: "schedule",
    };
  }

  return { mode: "refine", reason: "same_phase_refine" };
}

function selectFocusRecommendations(
  research: CrossAppPrefetchedData,
  promptText = "",
): ResearchVenueRecommendation[] {
  const all = research.recommendations ?? [];
  if (!all.length) return [];
  const interaction = research.interactionState;
  const ordered: ResearchVenueRecommendation[] = [];
  const seen = new Set<string>();
  const push = (rec?: ResearchVenueRecommendation) => {
    if (!rec || seen.has(rec.id)) return;
    seen.add(rec.id);
    ordered.push(rec);
  };

  const qLower = promptText.toLowerCase();
  for (const r of all) {
    const name = (r.title || r.name).toLowerCase();
    if (name.length >= 2 && qLower.includes(name)) push(r);
  }
  if (interaction?.activeDetailItemId) {
    push(all.find((r) => r.id === interaction.activeDetailItemId));
  }
  for (const sid of interaction?.shortlistedIds ?? []) {
    push(all.find((r) => r.id === sid));
  }
  for (const r of all) {
    if (ordered.length >= 5) break;
    push(r);
  }
  return ordered;
}

/**
 * Projects rich initial rows for a newly morphed Mini `ViewSpec` from outgoing
 * `CrossAppPrefetchedData` so the morphed interface is richly populated right away.
 */
export function projectMorphedRowsFromResearch(
  research: CrossAppPrefetchedData,
  spec: Spec,
  archetypeId: ArchetypeId | undefined,
  lang: "en" | "zh",
  promptText = "",
): Row[] {
  const picks = selectFocusRecommendations(research, promptText);
  if (!picks.length || !spec.fields.length) return [];

  const today = iso();
  const anchorLabel = research.anchor?.label || research.anchor?.city || "";
  const weatherBrief = research.weather?.tomorrow
    ? `${research.weather.tomorrow.tempMin}°-${research.weather.tomorrow.tempMax}°${research.weather.unit} ${
        lang === "zh"
          ? research.weather.tomorrow.conditionZh || research.weather.tomorrow.condition
          : research.weather.tomorrow.conditionEn || research.weather.tomorrow.condition
      }`
    : research.weather?.today
      ? `${research.weather.today.tempMin}°-${research.weather.today.tempMax}°${research.weather.unit}`
      : "";

  const setSafeChoice = (fieldId: string, preferred?: string): string | undefined => {
    const f = spec.fields.find((x) => x.id === fieldId);
    if (!f) return undefined;
    if (f.type === "choice" && f.options.length > 0) {
      if (preferred && f.options.includes(preferred)) return preferred;
      return f.options[0];
    }
    return preferred;
  };

  if (archetypeId === "schedule") {
    const primary = picks[0];
    const secondary = picks[1];
    const primaryName = primary.title || primary.name;
    const transitHint =
      (lang === "zh" ? primary.proximityLabelZh : primary.proximityLabelEn) ||
      (anchorLabel
        ? lang === "zh"
          ? `从${anchorLabel}出发`
          : `Depart from ${anchorLabel}`
        : "");

    const slots = [
      {
        id: "morph-slot-1",
        title: lang === "zh" ? `出发前往「${primaryName}」` : `Depart for ${primaryName}`,
        time: "14:00",
        notes: [transitHint, weatherBrief].filter(Boolean).join(" · "),
      },
      {
        id: "morph-slot-2",
        title: lang === "zh" ? `核心游玩：${primaryName}` : `Main visit: ${primaryName}`,
        time: "15:00",
        notes: [
          primary.summary || primary.highlights,
          primary.tips ? (lang === "zh" ? `贴士：${primary.tips}` : `Tip: ${primary.tips}`) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      },
      {
        id: "morph-slot-3",
        title: lang === "zh" ? `${primaryName}周边晚餐与休整` : `Dinner & break near ${primaryName}`,
        time: "18:00",
        notes:
          lang === "zh"
            ? `建议提前取号或预订${primaryName}周边热门餐厅，避开晚高峰。`
            : `Reserve nearby dining around ${primaryName} ahead of evening peak.`,
      },
      ...(secondary
        ? [
            {
              id: "morph-slot-4",
              title:
                lang === "zh"
                  ? `晚间衔接：${secondary.title || secondary.name}`
                  : `Evening stop: ${secondary.title || secondary.name}`,
              time: "19:45",
              notes: [
                secondary.summary || secondary.highlights,
                lang === "zh" ? secondary.proximityLabelZh : secondary.proximityLabelEn,
              ]
                .filter(Boolean)
                .join(" · "),
            },
          ]
        : []),
    ];

    return slots.map((slot) => {
      const values: Record<string, string> = {};
      for (const f of spec.fields) {
        if (f.id === "title" || f.id === spec.fields[0].id) {
          values[f.id] = slot.title.slice(0, 140);
        } else if (f.type === "date" || f.id === "date") {
          values[f.id] = today;
        } else if (f.id === "time") {
          values[f.id] = slot.time;
        } else if (f.type === "choice") {
          values[f.id] = f.options[0] ?? "";
        } else if (/note|desc|detail|备注|说明/i.test(f.id)) {
          values[f.id] = slot.notes.slice(0, 155);
        } else if (f.required) {
          values[f.id] = slot.title.slice(0, 100);
        }
      }
      return { id: slot.id, values };
    });
  }

  return picks.map((rec, i) => {
    const title = (rec.title || rec.name).slice(0, 140);
    const notes = [
      rec.summary || rec.highlights,
      lang === "zh" ? rec.proximityLabelZh : rec.proximityLabelEn,
      rec.contextFit || (lang === "zh" ? rec.weatherFitZh : rec.weatherFitEn),
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 155);

    const values: Record<string, string> = {};
    for (let fi = 0; fi < spec.fields.length; fi += 1) {
      const f = spec.fields[fi];
      if (fi === 0) {
        values[f.id] = title;
      } else if (f.type === "choice") {
        values[f.id] = setSafeChoice(f.id, rec.category) ?? f.options[0] ?? "";
      } else if (f.type === "date") {
        values[f.id] = today;
      } else if (f.type === "text") {
        if (/note|content|summary|desc|detail|highlight|备注|说明|正文/i.test(`${f.id} ${f.label}`)) {
          values[f.id] = notes;
        } else if (/tag|category|分类|标签/i.test(`${f.id} ${f.label}`)) {
          values[f.id] = (rec.tags?.join(" / ") || rec.category).slice(0, 80);
        } else if (/addr|loc|dist|place|位置|距离/i.test(`${f.id} ${f.label}`)) {
          values[f.id] = (
            (lang === "zh" ? rec.proximityLabelZh : rec.proximityLabelEn) ||
            rec.address ||
            anchorLabel
          ).slice(0, 120);
        } else if (f.required) {
          values[f.id] = notes || title;
        }
      } else if (f.required) {
        values[f.id] = f.type === "percent" ? "80" : "0";
      }
    }
    return { id: rec.id || `morph-row-${i + 1}`, values };
  });
}
