import { local } from "./i18n.ts";
import {
  openTask,
  uid,
  type PAppBuildingStageEntry,
  type Task,
  type Workspace,
} from "./model.ts";
import type { ReasoningEffort } from "./protocol.ts";
import { compile, type Mini, type Spec } from "./studio.ts";

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}<>]/gu;
const LEADING_FILLER_ZH_RE =
  /^(?:请帮我|帮我|给我|请你|请|能不能帮我|能不能|我想|想要|麻烦帮我|麻烦|查一下|搜一下|搜索一下|看看|做一个|新建一个|创建一个|生成一个|做个|建个)\s*/u;
const LEADING_FILLER_EN_RE =
  /^(?:please\s+|can\s+you\s+|could\s+you\s+|help\s+me\s+|i\s+want\s+to\s+|build\s+(?:a|an|me\s+a)\s+|create\s+(?:a|an|me\s+a)\s+|make\s+(?:a|an|me\s+a)\s+)/i;

/**
 * Derives a clean, concise provisional PApp title from the user's raw prompt
 * for 0ms optimistic sidebar & stage creation.
 */
export function deriveProvisionalPAppTitle(prompt: string): string {
  let clean = prompt
    .replace(CONTROL_CHARS_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return local("New PApp", "新轻应用");

  // Take first clause before sentence terminator if multi-sentence
  const firstClause = clean.split(/[。！？!?\n]/)[0]?.trim() || clean;
  clean = firstClause;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = clean
      .replace(LEADING_FILLER_ZH_RE, "")
      .replace(LEADING_FILLER_EN_RE, "")
      .replace(/^[，,：:；;\-\s]+/, "")
      .trim();
    if (!next || next === clean) break;
    clean = next;
  }
  if (!clean) clean = firstClause;

  const isCjk = /[\u4e00-\u9fff]/.test(clean);
  const maxLen = isCjk ? 18 : 28;
  if (clean.length <= maxLen) return clean;

  const sliced = clean.slice(0, maxLen - 1);
  if (!isCjk) {
    const lastSpace = sliced.lastIndexOf(" ");
    if (lastSpace >= Math.floor(maxLen * 0.55)) {
      return sliced.slice(0, lastSpace).trim() + "…";
    }
  }
  return sliced.trim() + "…";
}

function buildPlaceholderSpec(title: string): Spec {
  const safeTitle = title.trim().slice(0, 24) || local("PApp", "轻应用");
  return {
    title: safeTitle,
    layout: "cards",
    fields: [
      {
        id: "title",
        label: local("Title", "名称"),
        type: "text",
        required: true,
        options: [],
      },
    ],
    month: null,
    filters: [],
    metrics: [
      {
        id: "total",
        label: local("Total", "总数"),
        op: "count",
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    ],
    chart: null,
    limit: null,
    progress: null,
  };
}

/**
 * Synchronously inserts an optimistic building PApp shell into `s.tasks` and
 * activates it at T = 0ms so the user immediately leaves the welcome screen.
 */
export function createOptimisticBuildingPApp(
  s: Workspace,
  opts: {
    id?: string;
    prompt: string;
    agentId?: string;
    modelId?: string;
    effort?: ReasoningEffort;
    localDir?: string;
    now?: number;
  },
): Task {
  const id = opts.id ?? uid();
  const now = opts.now ?? Date.now();
  const title = deriveProvisionalPAppTitle(opts.prompt);
  const spec = buildPlaceholderSpec(title);
  const maxPos = Math.max(0, ...s.tasks.map((t) => t.position ?? 0));

  const shell: Mini & Task = {
    kind: "mini",
    id,
    title,
    input: "",
    note: "",
    source: local("Building", "生成中"),
    surface: compile(id, spec),
    layout: "cards",
    rows: [],
    month: "",
    filter: {},
    search: "",
    limit: "",
    position: maxPos + 1,
    ...(opts.agentId ? { agentId: opts.agentId } : {}),
    ...(opts.modelId ? { modelId: opts.modelId } : {}),
    ...(opts.effort ? { effort: opts.effort } : {}),
    ...(opts.localDir ? { localDir: opts.localDir } : {}),
    building: {
      status: "building",
      prompt: opts.prompt.trim().slice(0, 280),
      startedAt: now,
      stages: [
        {
          stage: "understand",
          label: local(
            "Understanding request and planning services…",
            "正在理解需求并规划服务…",
          ),
          at: now,
        },
      ],
    },
  };

  s.tasks.push(shell);
  openTask(s, id);
  s.goal = "";
  s.question = "";
  delete s.draftAgentId;
  delete s.draftModelId;
  delete s.draftEffort;
  delete s.draftLocalDir;
  return shell;
}

/**
 * Merges an incoming SSE stage event into a PApp's ordered live stage list.
 * Heartbeat (`thinking`) updates refresh the active trailing stage label
 * without spamming duplicate checklist entries.
 */
export function appendBuildingStageEntry(
  existing: readonly PAppBuildingStageEntry[],
  stage: string,
  label: string,
  now: number = Date.now(),
): PAppBuildingStageEntry[] {
  const cleanLabel = label.trim().slice(0, 160);
  if (!cleanLabel) return [...existing];
  const cleanStage = stage.trim().slice(0, 40) || "progress";
  const list = [...existing];
  const last = list.at(-1);
  if (last && last.stage === cleanStage) {
    list[list.length - 1] = { stage: cleanStage, label: cleanLabel, at: now };
    return list;
  }
  if (last && last.label === cleanLabel) {
    return list;
  }
  list.push({ stage: cleanStage, label: cleanLabel, at: now });
  return list.slice(-10);
}
