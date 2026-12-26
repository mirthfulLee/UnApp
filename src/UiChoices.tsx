import { recordMiniHarnessTrace } from "./harness/trace";
import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { local, tr } from "./i18n";
import { active } from "./model";
import { observe } from "./personal";
import { sceneOf } from "./scenes";
import { tree } from "./studio";
import { extensions } from "./extensions/index";
import type { Update } from "./ui";
import {
  type ChoiceApp,
  choicesKey,
  clearLearning,
  combinations,
  hasViewportOverride,
  observeChoice,
  readChoices,
  resetChoices,
  resetViewportDefaults,
  resolveDefaults,
  saveChoices,
  setViewportDefault,
} from "./uiChoices";
import { useViewport } from "./useViewport";
import type { ViewportClass } from "./ui/responsive";
import "./uiChoices.css";

const labels = {
  get cards() {
    return tr("卡片");
  },
  get table() {
    return tr("表格");
  },
  get compact() {
    return local("Compact", "紧凑");
  },
  get comfortable() {
    return local("Comfortable", "舒展");
  },
  get auto() {
    return local("Auto", "自动");
  },
};
const targets = {
  get density() {
    return local("Whole app", "整个应用");
  },
  get metricsSpacing() {
    return local("Metrics", "统计");
  },
  get recordsSpacing() {
    return local("Records", "记录");
  },
  get chartSpacing() {
    return local("Chart", "图表");
  },
};
type Target = keyof typeof targets;
const getDensityLabel = () => local("Density", "密度");
const getFailedLabel = () =>
  local(
    "Could not save preferences in this browser.",
    "此浏览器无法保存偏好。",
  );
const layoutOptions = () =>
  (["cards", "table"] as const).map((value) => (
    <option key={value} value={value}>
      {labels[value]}
    </option>
  ));
const densityOptions = () =>
  (["comfortable", "compact"] as const).map((value) => (
    <option key={value} value={value}>
      {labels[value]}
    </option>
  ));

const viewportLabels: Record<ViewportClass, string> = {
  get desktop() {
    return local("Desktop", "桌面端");
  },
  get tablet() {
    return local("Tablet", "平板端");
  },
  get mobile() {
    return local("Mobile", "手机端");
  },
};

export function ChoiceSettings() {
  const viewport = useViewport();
  const [state, setState] = useState(readChoices);
  const [error, warn] = useState(false);
  useEffect(() => {
    const refresh = () => setState(readChoices());
    window.addEventListener("storage", refresh);
    window.addEventListener(choicesKey, refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener(choicesKey, refresh);
    };
  }, []);
  const save = (edit: Parameters<typeof saveChoices>[0]) => warn(!saveChoices(edit));
  const rules = combinations(state);
  const defaults = resolveDefaults(state, viewport);
  const canRestore =
    Boolean(defaults.layout || defaults.density) || hasViewportOverride(state, viewport);
  return (
    <section className="choiceSettings" data-choice-viewport={viewport}>
      <div className="choiceSettingsHead">
        <h3>{local("Interface defaults", "界面默认设置")}</h3>
        <span className="choiceViewportBadge" data-viewport-tier={viewport}>
          {local("Current tier:", "当前设备档位：")} {viewportLabels[viewport]}
        </span>
      </div>
      <p>
        {local(
          "Saved separately per device tier (Desktop, Tablet, Mobile) for new PApps. Existing PApps keep their view.",
          "按设备档位（桌面端、平板端、手机端）独立保存，仅作用于新建 PApp，互不覆盖。已有 PApp 保留原视图。",
        )}
      </p>
      <div className="habitBar">
        <label>
          {tr("布局")}
          <select
            aria-label={local("Default layout", "默认布局")}
            value={defaults.layout ?? "auto"}
            onChange={(e) =>
              save((s) => setViewportDefault(s, viewport, "layout", e.target.value))
            }
          >
            <option value="auto">{labels.auto}</option>
            {layoutOptions()}
          </select>
        </label>
        <label>
          {getDensityLabel()}
          <select
            aria-label={local("Default density", "默认密度")}
            value={defaults.density ?? "auto"}
            onChange={(e) =>
              save((s) => setViewportDefault(s, viewport, "density", e.target.value))
            }
          >
            <option value="auto">{labels.auto}</option>
            {densityOptions()}
          </select>
        </label>
        <button
          type="button"
          disabled={!canRestore}
          onClick={() => save((s) => resetViewportDefaults(s, viewport))}
        >
          {local("Restore defaults", "恢复默认设置")}
        </button>
      </div>
      <label className="choiceToggle">
        <input
          type="checkbox"
          checked={!state.paused}
          onChange={(e) =>
            save((s) => {
              s.paused = !e.target.checked;
            })
          }
        />
        {local("Learn from similar apps", "从相似应用中学习")}
      </label>
      <p>
        {local(
          "Matching choices in two similar apps refine your defaults for each component. Turn off to pause learning and reuse.",
          "两个相似应用中的相同选择会按组件细化默认设置。关闭后暂停学习和复用。",
        )}
      </p>
      {rules.map((rule, i) => (
        <p key={i}>
          {[
            rule.lane === "demo" ? local("Demo", "演示") : local("Personal", "个人"),
            rule.progress
              ? local("Progress", "进度")
              : rule.limit
                ? local("Budget", "预算")
                : local("Records", "记录"),
            rule.chart && local("Chart", "图表"),
            rule.layout && labels[rule.layout],
            rule.density && labels[rule.density],
            ...(["metricsSpacing", "recordsSpacing", "chartSpacing"] as const).map(
              (k) => rule[k] && targets[k] + " " + labels[rule[k]],
            ),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
      <button
        type="button"
        disabled={!state.samples.length}
        onClick={() => save(clearLearning)}
      >
        {local("Clear learned combinations", "清除已学组合")}
      </button>
      {error && <p role="alert">{getFailedLabel()}</p>}
    </section>
  );
}

export function UiChoices({
  task,
  update,
  viewport: viewportProp,
}: {
  task: ChoiceApp;
  update: Update;
  viewport?: ViewportClass;
}) {
  const detectedViewport = useViewport();
  const viewport = viewportProp ?? detectedViewport;
  const [error, warn] = useState(false);
  const [scope, select] = useState<Target>("density");
  const { spec } = tree(task);
  const layout = task.layout ?? spec.layout;
  const target = !spec.chart && scope === "chartSpacing" ? "density" : scope;
  const spacing = task.density ?? "comfortable";
  function change(key: "layout" | Target | "reset", value = "") {
    let saved = true;
    update((s) => {
      const current = active(s);
      if (current?.kind !== "mini" || current.id !== task.id) return;
      const app: ChoiceApp = current;
      if (key === "reset") {
        saved = resetChoices(app, viewport);
        return;
      }
      const { scope, lane } = sceneOf(app);
      const memory = s.personal[lane];
      if (key === "layout" && (value === "cards" || value === "table")) {
        const prevLayout = app.layout ?? spec.layout;
        app.layout = value;
        // Preserve existing same-scene preference history and its controls.
        if (!readChoices().paused)
          observe(
            memory,
            scope,
            key,
            value === "cards" ? "卡片" : "表格",
            app.title,
            app.id,
          );
        const h = extensions.getHarness();
        if (h && prevLayout !== value) {
          recordMiniHarnessTrace(h, {
            taskId: app.id,
            fallbackCue: app.title,
            archetypeId: app.archetype?.id,
            fallbackArch: spec.progress ? "progress" : spec.limit ? "budget" : "custom",
            spec,
            initialLayout: prevLayout,
            correction: { kind: "layout", from: prevLayout, to: value },
            outcome: { finalLayout: value },
          });
        }
      } else if (key !== "layout" && (value === "compact" || value === "comfortable")) {
        app[key] = value;
      } else return;
      if (!memory.paused && !memory.evolution.paused)
        saved = observeChoice(app, key, value);
    });
    warn(!saved);
  }
  return (
    <>
      <label>
        {tr("布局")}
        <select
          aria-label={tr("记录布局")}
          value={layout}
          onChange={(e) => change("layout", e.target.value)}
        >
          {layoutOptions()}
        </select>
      </label>
      <label
        data-choice-density={spacing}
        data-choice-metrics={task.metricsSpacing ?? spacing}
        data-choice-records={task.recordsSpacing ?? spacing}
        data-choice-chart={task.chartSpacing ?? spacing}
      >
        {local("Spacing for", "间距范围")}
        <select
          aria-label={local("Spacing for", "间距范围")}
          value={target}
          onChange={(e) => select(e.target.value as Target)}
        >
          {(Object.keys(targets) as Target[])
            .filter((k) => k !== "chartSpacing" || spec.chart)
            .map((k) => (
              <option key={k} value={k}>
                {targets[k]}
              </option>
            ))}
        </select>
      </label>
      <label>
        {getDensityLabel()}
        <select
          aria-label={local("App density", "当前密度")}
          value={task[target] ?? spacing}
          onChange={(e) => change(target, e.target.value)}
        >
          {densityOptions()}
        </select>
      </label>
      <button
        className="choiceReset"
        type="button"
        onClick={() => change("reset")}
        title={local("Apply current defaults to this app", "将最新默认设置应用到此应用")}
      >
        <RotateCcw />
        {local("Reset this view", "重置当前视图")}
      </button>
      {error && <small role="alert">{getFailedLabel()}</small>}
    </>
  );
}
