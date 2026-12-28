import "./decision.css";
import { lazy, Suspense } from "react";
import { Check, SlidersHorizontal, GitBranch } from "lucide-react";
import { local as l } from "./i18n";
import { skills } from "./identity";
import { active } from "./model";
import { SafeMarkdown } from "./SafeMarkdown";
import type { Decision, Report } from "./collaboration";
import type { PAppInteractionState } from "./crossAppResearchTypes";
import type { LiveSurfaceState } from "./surfaceContext";
import type { PAppRouteHandle } from "./pappRouter";
import type { Update } from "./ui";

const CrossAppBriefing = lazy(() =>
  import("./CrossAppBriefing").then((m) => ({ default: m.CrossAppBriefing })),
);

export { Progress } from "./CoordinationProgress";
function cell(report: Report, ref: number) {
  return report.rows.find((row) => row.ref === ref)!;
}
export function matching(t: Decision) {
  return (
    t.summary?.ranking.filter((ref) =>
      t.reports.every((r, i) => {
        const value = cell(r, ref).value;
        return !t.limits[i] || (value !== null && value <= Number(t.limits[i]));
      }),
    ) ?? []
  );
}
export function DecisionBoard({
  task: t,
  update,
  onSurfaceStateChange,
  onAskPa,
  onRegisterRouteController,
  getScrollTop,
  setScrollTop,
}: {
  task: Decision;
  update: Update;
  onSurfaceStateChange?: (state: LiveSurfaceState) => void;
  onAskPa?: (prompt: string) => void;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
  getScrollTop?: () => number;
  setScrollTop?: (top: number) => void;
}) {
  const { plan: p, summary, reports } = t;
  function edit(fn: (task: Decision) => void) {
    update((n) => {
      const task = active(n);
      if (task?.kind === "decision" && task.id === t.id) fn(task);
    });
  }
  const handlePAppInteractionChange = (next: PAppInteractionState) => {
    edit((x) => {
      if (x.research) x.research = { ...x.research, interactionState: next };
    });
    onSurfaceStateChange?.({
      taskId: t.id,
      pappInteraction: next,
    });
  };
  const visible = matching(t);
  const hasRichInteractiveResearch = Boolean(
    t.research &&
      (t.research.recommendations.length > 0 ||
        Boolean(t.research.weather) ||
        Boolean(t.research.anchor)),
  );
  // R73: Never double-render a long Markdown essay wall above a rich interactive CrossAppBriefing!
  const showVerdictSection = Boolean(summary || !hasRichInteractiveResearch);
  return (
    <article className="decision">
      <h1>{t.title}</h1>
      {t.routingNote && <p className="routingNote">{t.routingNote}</p>}
      {showVerdictSection && (
        <section className="verdict">
          {summary && <b>{l("Summary", "综合建议")}</b>}
          <SafeMarkdown text={summary?.answer ?? p.answer} />
        </section>
      )}
      {hasRichInteractiveResearch && t.research && (
        <Suspense fallback={null}>
          <CrossAppBriefing
            research={t.research}
            onInteractionStateChange={handlePAppInteractionChange}
            onAskPa={onAskPa}
            onRegisterRouteController={onRegisterRouteController}
            getScrollTop={getScrollTop}
            setScrollTop={setScrollTop}
          />
        </Suspense>
      )}
      {summary && (
        <>
          <div className="limits">
            <SlidersHorizontal size={18} />
            {reports.map(
              (r, i) =>
                r.rows.some((c) => c.value !== null) && (
                  <label key={i}>
                    {r.metric} ≤ {r.unit}
                    <input
                      type="number"
                      min="0"
                      step="any"
                      placeholder={l("Any", "不限")}
                      value={t.limits[i]}
                      onChange={(e) => {
                        const v = e.target.value;
                        edit((x) => {
                          x.limits[i] = v;
                          if (x.chosen && !matching(x).includes(x.chosen))
                            delete x.chosen;
                        });
                      }}
                    />
                  </label>
                ),
            )}
            <button
              disabled={!t.limits.some(Boolean)}
              onClick={() =>
                edit((x) => {
                  x.limits = x.limits.map(() => "");
                })
              }
            >
              {l("Reset filters", "重置筛选")}
            </button>
          </div>
          <div className="byline">
            {visible.length}/{p.subjects.length} ·{" "}
            {t.chosen
              ? l("Selected", "已选") + " · " + p.subjects[t.chosen - 1]
              : visible.length
                ? l("Best remaining", "当前优先") +
                  " · " +
                  p.subjects[visible[0] - 1]
                : l("No match. Relax a limit.", "无匹配方案，请放宽条件。")}
          </div>
          {visible.map((ref) => (
            <section
              key={ref}
              className="choice"
              data-selected={t.chosen === ref}
            >
              <div className="choiceHead">
                <strong>{p.subjects[ref - 1]}</strong>
                <button
                  aria-pressed={t.chosen === ref}
                  onClick={() =>
                    edit((x) => {
                      x.chosen = x.chosen === ref ? undefined : ref;
                    })
                  }
                >
                  {t.chosen === ref ? (
                    <>
                      <Check size={15} />
                      {l("Selected", "已选")}
                    </>
                  ) : (
                    l("Choose", "选择")
                  )}
                </button>
              </div>
              <div className="metrics">
                {reports.map((r, i) => {
                  const c = cell(r, ref);
                  return (
                    <div key={i}>
                      <small>
                        {r.metric} · {p.steps[i].pa}
                      </small>
                      {c.value !== null && (
                        <strong>
                          {c.value.toLocaleString()} {r.unit}
                        </strong>
                      )}
                      <span>{c.detail}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          <small>
            {l(
              "Selection stays here. Nothing will be booked or sent.",
              "选择只保存在本地，不会预订或发送。",
            )}
          </small>
          <details>
            <summary>
              <GitBranch size={16} /> {l("Assignments & sources", "分工与来源")}{" "}
              · {p.steps.length}
            </summary>
            {p.steps.map((s, i) => (
              <section key={i}>
                <b>
                  {i + 1} · {s.pa} / {skills[s.skill]}
                </b>{" "}
                ·{" "}
                {s.after.length
                  ? l("Uses steps ", "依赖步骤 ") + s.after.join(", ")
                  : l("Independent", "独立执行")}
                <p>{s.brief}</p>
                {reports[i].rows.map((row) => (
                  <div key={row.ref}>
                    {p.subjects[row.ref - 1]} ·{" "}
                    {row.value === null
                      ? ""
                      : row.value + " " + reports[i].unit + " · "}
                    {row.detail}
                  </div>
                ))}
              </section>
            ))}
            <small>
              {t.lead} ← {p.steps.map((s) => s.pa).join(" + ")} ·{" "}
              {l(
                "User input and model analysis only. No live lookups.",
                "仅使用用户输入和模型分析，未查询实时数据。",
              )}
            </small>
          </details>
        </>
      )}
    </article>
  );
}
