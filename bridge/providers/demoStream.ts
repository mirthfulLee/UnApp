import { BridgeError } from "../codex.ts";
import { say } from "../locale.ts";
import { MINI_RECORDS_DATASET_ID } from "../../src/data/store.ts";
import type { Command } from "../../src/protocol.ts";
import {
  streamEventSchema,
  validateStreamOp,
  type StreamEvent,
  type StreamOp,
} from "../../src/ui/stream.ts";
import type {
  ModelProvider,
  ProviderStatus,
  StreamContext,
  StreamEmit,
} from "./types.ts";

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function cleanTitle(raw: string, zh: boolean): string {
  const quoted = raw.match(
    /(?:titled|called|named|叫|名为)\s+["'“”]?([^"'“”,.。，\n]{2,22})["'“”]?/i,
  );
  const candidate = (quoted?.[1] ?? "").trim();
  if (candidate && /^[^\p{Cc}\p{Cf}<>]+$/u.test(candidate) && candidate.length <= 24)
    return candidate;
  const rules: [RegExp, string, string][] = [
    [/compare|comparison|对比|比价|tradeoff/i, "Comparison Insights", "动态对比分析"],
    [/deep detail|深度详情|detail analysis/i, "Detail Insights", "深度详情分析"],
    [/orbit/i, "Orbit Log", "轨道观测日志"],
    [/coffee|咖啡/i, "Coffee Tasting", "咖啡品鉴笔记"],
    [/habit|习惯/i, "Habit Tracker", "每日习惯追踪"],
    [/bug|issue|defect|缺陷/i, "Bug Triage", "缺陷分诊板"],
    [/budget|expense|开销|预算/i, "Project Budget", "项目开销账本"],
    [/read|book|阅读|读书/i, "Reading Tracker", "阅读进度记录"],
    [/schedule|timeline|agenda|日程|时间线/i, "Schedule Timeline", "日程时间线"],
    [/doc|markdown|reader|文档|批注/i, "Document Reader", "文档阅读批注"],
    [/chart|kpi|trend|metrics|图表|指标|趋势/i, "Metrics Chart", "指标趋势图表"],
    [/sprint|board|kanban|看板|任务/i, "Sprint Board", "冲刺任务看板"],
  ];
  const hit = rules.find(([re]) => re.test(raw));
  return hit ? (zh ? hit[2] : hit[1]) : zh ? "渐进应用草稿" : "Stream Workspace";
}

function buildDemoOps(
  data: Command,
  ctx: StreamContext,
): { title: string; ops: StreamOp[] } {
  const zh = (ctx.lang ?? data.lang) === "zh";
  const isMobile = (ctx.viewport ?? data.viewport) === "mobile";
  const text = data.text;
  const title = cleanTitle(text, zh);
  const wantTable = /table|表格|列表/i.test(text);
  const isOrbit = /orbit/i.test(text);
  const isBudget = /budget|expense|开销|预算/i.test(text);
  const needsNumeric =
    !isMobile ||
    /orbit|budget|expense|开销|预算|amount|金额|passes|次数|score|评分/i.test(text);

  const numFieldId = isOrbit ? "passes" : isBudget ? "amount" : "score";
  const numFieldLabel = isOrbit
    ? zh
      ? "过境次数"
      : "Passes"
    : isBudget
      ? zh
        ? "金额"
        : "Amount"
      : zh
        ? "评分"
        : "Score";
  const numFieldType: "integer" | "money" = isBudget && !isOrbit ? "money" : "integer";

  const ops: StreamOp[] = [
    {
      op: "initSkeleton",
      title,
      layout: wantTable ? "table" : "cards",
      fields: [
        {
          id: "name",
          label: isOrbit ? (zh ? "目标名称" : "Object name") : zh ? "条目名称" : "Item",
          type: "text",
          required: true,
          options: [],
        },
      ],
    },
    {
      op: "addField",
      field: {
        id: "status",
        label: zh ? "状态" : "Status",
        type: "choice",
        required: true,
        options: zh ? ["待开始", "进行中", "已完成"] : ["Queued", "Active", "Done"],
      },
    },
    { op: "setFilters", filters: ["status"], month: null },
    {
      op: "bindDataset",
      binding: {
        bindingId: "mini:records",
        nodeId: "records",
        slot: "rows",
        datasetId: MINI_RECORDS_DATASET_ID,
        requiredCapability: "local",
      },
    },
    ...(needsNumeric
      ? [
          {
            op: "addField" as const,
            field: {
              id: numFieldId,
              label: numFieldLabel,
              type: numFieldType,
              required: false,
              options: [],
            },
          },
        ]
      : []),
    {
      op: "addMetric",
      metric: {
        id: "total_items",
        label: zh ? "总条目" : "Total items",
        op: "count",
        field: null,
        where: null,
        equals: null,
        minus: null,
      },
    },
    ...(!isMobile && needsNumeric
      ? [
          {
            op: "addMetric" as const,
            metric: {
              id: "total_value",
              label: zh ? `${numFieldLabel}合计` : `Total ${numFieldLabel}`,
              op: "sum" as const,
              field: numFieldId,
              where: null,
              equals: null,
              minus: null,
            },
          },
        ]
      : []),
    {
      op: "setChart",
      chart: { metric: "total_items", group: "status", style: "bars" },
    },
    { op: "setLayout", value: wantTable ? "table" : "cards" },
    { op: "setViewState", search: "" },
  ];
  return { title, ops };
}

export const demoStreamProvider: ModelProvider = {
  id: "demo-stream",
  capabilities: Object.freeze({ streamingOps: true }),

  async status(): Promise<ProviderStatus> {
    return {
      id: "demo-stream",
      available: true,
      detail: say("离线可控流式演示（零外网、零计费）"),
      streamingOps: true,
    };
  },

  async infer(data) {
    if ("pappTask" in data || !("text" in data)) throw new BridgeError("invalid");
    const { ops } = buildDemoOps(data, {
      runId: "sync",
      surfaceId: "00000000-0000-4000-8000-000000000001",
      baseRevision: 0,
      lang: data.lang,
      viewport: data.viewport,
    });
    const init = ops[0];
    if (init.op !== "initSkeleton") throw new BridgeError("invalid");
    const fields = [...(init.fields ?? [])];
    const metrics = [];
    let filters: string[] = [];
    let chart = null;
    for (const op of ops.slice(1)) {
      if (op.op === "addField") fields.push(op.field);
      else if (op.op === "setFilters") filters = op.filters;
      else if (op.op === "addMetric") metrics.push(op.metric);
      else if (op.op === "setChart") chart = op.chart;
    }
    return {
      intent: {
        action: "design",
        spec: {
          title: init.title,
          layout: init.layout ?? "cards",
          fields,
          month: null,
          filters,
          metrics,
          chart,
          limit: null,
          progress: null,
        },
      },
    };
  },

  async inferStream(
    data: Command,
    ctx: StreamContext,
    emit: StreamEmit,
    signal: AbortSignal,
    reportUsage?: (header: string) => void,
  ) {
    reportUsage?.("none");
    const delayMs = Math.max(0, Math.min(2000, Math.round(ctx.delayMs ?? 110)));
    const fault = ctx.fault ?? "none";
    const { title, ops } = buildDemoOps(data, ctx);
    let seq = 0;
    const env = () => ({
      runId: ctx.runId,
      surfaceId: ctx.surfaceId,
      baseRevision: ctx.baseRevision,
      seq: ++seq,
    });

    emit(
      streamEventSchema.parse({
        type: "start",
        ...env(),
        mode: "create",
        provider: "demo-stream",
        title,
      }),
    );

    for (let i = 0; i < ops.length; i++) {
      if (i > 0 && !(await sleep(delayMs, signal))) return;
      if (signal.aborted) return;
      const ev: StreamEvent = streamEventSchema.parse({
        type: "op",
        ...env(),
        op: validateStreamOp(ops[i]),
      });
      emit(ev);

      if (i === 1 && fault === "out_of_order") {
        emit({ ...ev, seq });
        emit({ ...ev, seq: Math.max(1, seq - 1) });
      } else if (i === 1 && fault === "malicious") {
        emit({
          type: "op",
          runId: ctx.runId,
          surfaceId: ctx.surfaceId,
          baseRevision: ctx.baseRevision,
          seq: seq + 1,
          op: {
            op: "setTitle",
            value: "Injected",
            rows: [{ id: "evil" }],
            grant: "write",
          },
        } as unknown as StreamEvent);
      } else if (i === 1 && (fault === "abort" || fault === "error")) {
        if (!(await sleep(delayMs, signal))) return;
        emit(
          streamEventSchema.parse(
            fault === "abort"
              ? { type: "abort", ...env(), reason: "simulated_abort" }
              : {
                  type: "error",
                  ...env(),
                  code: "failed",
                  message: "Simulated stream failure",
                },
          ),
        );
        return;
      }
    }

    if (!(await sleep(delayMs, signal)) || signal.aborted) return;
    emit(streamEventSchema.parse({ type: "commit", ...env() }));
  },
};
