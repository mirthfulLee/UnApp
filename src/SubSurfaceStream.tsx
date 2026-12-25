import { useEffect, useRef, useState } from "react";
import { Sparkles, Square } from "lucide-react";
import { lang, local } from "./i18n.ts";
import { iso, uid } from "./model.ts";
import {
  isTestDemoUiEnabled,
  normalizeEffortOverride,
  normalizeModelOverride,
  postStream,
  type ReasoningEffort,
  type StreamProviderId,
} from "./protocol.ts";
import type { Field, Row } from "./studio.ts";
import { formatStudioNumber } from "./studioFields.tsx";
import {
  createSubSurfaceStream,
  type DraftProjection,
  type StreamStatus,
  type SubSurfaceStreamState,
} from "./ui/stream.ts";

function requestedDelayMs(): number {
  try {
    const raw = new URLSearchParams(window.location.search).get("delayMs");
    if (raw !== null && /^\d+$/.test(raw)) {
      const n = Number(raw);
      if (n >= 0 && n <= 2000) return n;
    }
  } catch {
    /* ignore */
  }
  return 65;
}

function summarizeLocalRows(rows: Row[], fields: Field[]) {
  const highlights = fields
    .filter((f) => !["text", "choice", "date"].includes(f.type))
    .slice(0, 2)
    .map((field) => {
      const nums = rows
        .map((r) => Number(r.values[field.id]))
        .filter((n) => Number.isFinite(n) && n > 0);
      return {
        field,
        avg: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null,
        min: nums.length ? Math.min(...nums) : null,
        max: nums.length ? Math.max(...nums) : null,
      };
    });
  return { count: rows.length, highlights };
}

export function SubSurfaceStream({
  parentSurfaceId,
  slotId,
  prompt,
  rows,
  fields,
  agentId,
  modelId,
  effort,
  autoStart = false,
  buttonLabel,
}: {
  parentSurfaceId: string;
  slotId: string;
  prompt: string;
  rows: Row[];
  fields: Field[];
  agentId?: string;
  modelId?: string;
  effort?: ReasoningEffort;
  autoStart?: boolean;
  buttonLabel?: string;
}) {
  const subRef = useRef<SubSurfaceStreamState | null>(null);
  const [status, setStatus] = useState<StreamStatus>("idle");
  const [opCount, setOpCount] = useState(0);
  const [projection, setProjection] = useState<DraftProjection | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const mountedRef = useRef(true);

  const stopStream = (reason = "user_cancelled") => {
    if (!subRef.current) return;
    subRef.current.abort(reason);
    subRef.current = null;
    if (mountedRef.current) setStatus("aborted");
  };

  const startStream = async () => {
    subRef.current?.abort("restarted");
    subRef.current = null;
    setErrorMsg("");
    const runId = uid();
    const sub = createSubSurfaceStream({
      parentSurfaceId,
      slotId,
      runId,
      lang,
    });
    subRef.current = sub;
    setStatus("streaming");
    setOpCount(0);
    setProjection(null);
    const delayMs = requestedDelayMs();
    const useTestDemo = isTestDemoUiEnabled();
    const streamProvider: StreamProviderId = useTestDemo
      ? "demo-stream"
      : "codex";
    const streamQuery = useTestDemo
      ? `provider=demo-stream&delayMs=${delayMs}`
      : agentId
        ? `agentId=${encodeURIComponent(agentId)}&delayMs=${delayMs}`
        : `delayMs=${delayMs}`;
    const safeModelId = normalizeModelOverride(modelId);
    const safeEffort = normalizeEffortOverride(effort);
    try {
      const result = await postStream(
        {
          lang,
          provider: streamProvider,
          ...(!useTestDemo && agentId ? { agentId } : {}),
          ...(!useTestDemo && safeModelId ? { modelId: safeModelId } : {}),
          ...(!useTestDemo && safeEffort ? { effort: safeEffort } : {}),
          text: prompt.slice(0, 240),
          today: iso(),
          activePlan: null,
          activeList: null,
          plans: [],
          lists: [],
          stream: { runId, surfaceId: sub.surfaceId, baseRevision: 0, delayMs },
        },
        (rawEvent) => {
          if (subRef.current !== sub || sub.controller.signal.aborted) return;
          const res = sub.apply(rawEvent);
          if (!res.accepted || !mountedRef.current) return;
          setOpCount(sub.session.opCount);
          const proj = sub.project();
          if (proj.ready && proj.spec) setProjection(proj);
          setStatus(sub.session.status);
        },
        sub.controller.signal,
        undefined,
        streamQuery,
      );
      if (!mountedRef.current || subRef.current !== sub) return;
      if (result.fallback) {
        setStatus("error");
        setErrorMsg(
          local(
            "Progressive analysis is unavailable in this session.",
            "当前会话暂不支持动态分析。",
          ),
        );
      } else if (sub.session.status === "streaming") {
        setStatus("committed");
      }
    } catch {
      if (!mountedRef.current || subRef.current !== sub || sub.controller.signal.aborted)
        return;
      setStatus("error");
      setErrorMsg(
        local("Dynamic sub-surface stream interrupted.", "动态子内容流式加载已中断。"),
      );
    } finally {
      if (subRef.current === sub && sub.session.status !== "streaming")
        subRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    if (autoStart) void startStream();
    return () => {
      mountedRef.current = false;
      subRef.current?.abort("overlay_or_subview_closed");
      subRef.current = null;
    };
  }, [parentSurfaceId, slotId, prompt, autoStart]);

  const localSummary = summarizeLocalRows(rows, fields);
  const spec = projection?.spec ?? null;

  return (
    <section
      className="stSubStream"
      data-sub-stream-slot={slotId}
      data-sub-stream-status={status}
      data-sub-stream-ops={opCount}
      aria-label={local("On-demand dynamic analysis", "按需动态分析")}
    >
      <div className="stSubStreamHead">
        <div className="stSubStreamTitle">
          <Sparkles size={16} />
          <strong>
            {spec?.title ?? local("On-demand dynamic analysis", "按需动态分析")}
          </strong>
          {status !== "idle" && (
            <span className="stBadge" data-sub-stream-badge={status}>
              {status === "streaming"
                ? local("Generating…", "生成中…")
                : status === "committed"
                  ? local("Ready", "已完成")
                  : status === "aborted"
                    ? local("Cancelled", "已取消")
                    : local("Unavailable", "暂不可用")}
            </span>
          )}
        </div>
        <div className="stSubStreamActions">
          {status === "streaming" ? (
            <button
              type="button"
              className="secondary"
              onClick={() => stopStream("user_cancelled")}
            >
              <Square size={14} />
              {local("Stop", "停止")}
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              data-sub-stream-trigger="true"
              onClick={() => void startStream()}
            >
              <Sparkles size={14} />
              {buttonLabel ??
                (status === "committed"
                  ? local("Refresh dynamic analysis", "重新展开动态分析")
                  : local("Expand dynamic comparison analysis", "展开动态对比分析"))}
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <p className="error" role="alert">
          {errorMsg}
        </p>
      )}

      {spec && (
        <div className="stSubStreamBody" data-sub-stream-ready="true">
          <div className="stSubStreamMetrics">
            <div className="stSubMetric">
              <span>{local("Analyzed items", "分析条目数")}</span>
              <strong>{localSummary.count}</strong>
            </div>
            {localSummary.highlights.map(({ field, avg, min, max }) => (
              <div key={field.id} className="stSubMetric">
                <span>
                  {field.label} ({local("avg / range", "均值 / 区间")})
                </span>
                <strong>
                  {avg !== null ? formatStudioNumber(avg, field.type) : "—"}
                </strong>
                {min !== null && max !== null && (
                  <small>
                    {formatStudioNumber(min, field.type)} –{" "}
                    {formatStudioNumber(max, field.type)}
                  </small>
                )}
              </div>
            ))}
          </div>
          <div className="stSubStreamChips">
            {spec.fields.map((f) => (
              <span key={f.id} className="stBadge" data-sub-field={f.id}>
                {f.label}
              </span>
            ))}
          </div>
          {spec.metrics.length > 0 && (
            <div
              className="stSubStreamInsights"
              data-sub-metrics-count={spec.metrics.length}
            >
              {spec.metrics.map((m) => (
                <div key={m.id} className="stSubInsight">
                  <span>{m.label}</span>
                  <small>{m.op}</small>
                </div>
              ))}
            </div>
          )}
          {spec.chart && (
            <div className="stSubStreamChart" data-sub-chart={spec.chart.group}>
              <small>
                {local("Dynamic grouping:", "动态分组维度：")} {spec.chart.group} ·{" "}
                {spec.chart.style}
              </small>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
