import "./explore.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LoaderCircle, RotateCcw } from "lucide-react";
import type { z } from "zod/v4";
import { Repositories } from "./Repositories";
import { readKey, recipe } from "./workspace";
import { local, tr } from "./i18n.ts";
import { lookup } from "./agent";
import {
  empty,
  inputs,
  views,
  type Data,
  type Discover,
  type Panel,
  type Tool,
} from "./discover";
import { active, type Task } from "./model";
import type { PAppRouteHandle } from "./pappRouter";
import type { Update } from "./ui";
import { observe } from "./personal";
import { sceneOf } from "./scenes";
import { canRefreshBinding } from "./ui/datasets";
import {
  beginDiscoverDataset,
  failDiscoverDataset,
  readDiscoverBinding,
  resetDiscoverDataset,
  resolveDiscoverDataset,
  type DiscoverDatasetSlot,
} from "./data/store";

const Navigation = lazy(() =>
  import("./Navigation").then((m) => ({ default: m.Navigation })),
);
const ShoppingDrilldownView = lazy(() =>
  import("./AppDrilldownViews").then((m) => ({ default: m.ShoppingDrilldownView })),
);
const ArticleReaderDrilldownView = lazy(() =>
  import("./AppDrilldownViews").then((m) => ({ default: m.ArticleReaderDrilldownView })),
);
const MailInboxDrilldownView = lazy(() =>
  import("./AppDrilldownViews").then((m) => ({ default: m.MailInboxDrilldownView })),
);

const VIEW_SLOT: Record<Discover["view"], DiscoverDatasetSlot> = {
  repos: "repos",
  web: "web",
  shop: "results",
  nav: "trip",
  mail: "web",
};

const TOOL_SLOT: Partial<Record<Tool, DiscoverDatasetSlot>> = {
  repositories: "repos",
  webSearch: "web",
  products: "results",
  planRoute: "trip",
};

const VIEW_HINT: Partial<Record<Discover["view"], string>> = {
  shop: "支持全网搜品、点击秒进商品详情查看规格参数与优缺点，以及多款横向比价。",
  nav: "点击地图标记或地点卡片即可查看店铺详情与目的地天气，并直接在同图规划驾车/骑行/步行路线。",
  web: "支持全网资讯、社区攻略、百科与论文检索，点击结果可在应用内清爽精读正文。",
  mail: "只读浏览邮箱收件箱，点击任一邮件可进入正文详情。",
};

function syncDiscoverTitle(t: Discover & Task, panel: Panel) {
  if (panel.web || panel.results || panel.trip || panel.repos) {
    t.title = [
      tr(views[t.view]),
      t.view === "nav" ? panel.from.q : panel.query,
      t.view === "nav" ? panel.to.q : "",
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 65);
  }
}

function resetViewDatasets(
  t: Discover & Task,
  mode: Discover["mode"],
  onlyMissing: boolean,
) {
  const panel = t[mode];
  const slots: [DiscoverDatasetSlot, unknown][] =
    t.view === "nav"
      ? [
          ["fromMatches", panel.from.matches],
          ["toMatches", panel.to.matches],
          ["trip", panel.trip],
        ]
      : [[VIEW_SLOT[t.view], panel[VIEW_SLOT[t.view] as "repos" | "web" | "results"]]];
  for (const [slot, val] of slots) {
    if (!onlyMissing || !val) resetDiscoverDataset(t, mode, slot);
  }
}

export type Controls = {
  p: Panel;
  mock: boolean;
  busy: boolean;
  edit: (fn: (p: Panel) => void, cancel?: boolean, order?: string) => void;
  run: <T extends Tool>(
    tool: T,
    args: z.infer<(typeof inputs)[T]>,
    apply: (p: Panel, r: Data<T>) => void,
    slot?: DiscoverDatasetSlot,
  ) => Promise<void>;
};

export function Explorer({
  task,
  update,
  onRegisterRouteController,
}: {
  task: Discover & Task;
  update: Update;
  onRegisterRouteController?: (handle: PAppRouteHandle | null) => void;
}) {
  const { mode, view } = task;
  const p = task[mode];
  const mock = mode === "mock";
  const isPluginDrilldownView =
    view === "shop" || view === "nav" || view === "web" || view === "mail";
  const activeBinding = readDiscoverBinding(task, mode, VIEW_SLOT[view]);
  const controller = useRef<AbortController | null>(null);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => () => controller.current?.abort(), []);

  function stop() {
    controller.current?.abort();
    controller.current = null;
    wait(false);
    warn("");
  }

  function edit(fn: (p: Panel) => void, cancel = false, order?: string) {
    if (cancel) stop();
    update((s) => {
      const t = active(s);
      if (t.kind !== "discover" || t.id !== task.id || t.mode !== mode) return;
      t.note = "";
      const before = JSON.stringify([t.mode, recipe(t)]);
      fn(t[mode]);
      if (before !== JSON.stringify([t.mode, recipe(t)])) {
        delete t.intentKey;
        delete t[mode].stale;
        delete t[mode].initialRead;
        resetViewDatasets(t, mode, true);
      }
      syncDiscoverTitle(t, t[mode]);
      if (order) {
        const scene = sceneOf(t);
        observe(s.personal[scene.lane], scene.scope, "order", order, views[view], t.id);
      }
    });
  }

  const run: Controls["run"] = async (tool, args, apply, slot) => {
    const targetSlot: DiscoverDatasetSlot = slot ?? TOOL_SLOT[tool] ?? "fromMatches";
    const rk = JSON.stringify([mode, { tool, args }]);
    stop();
    const c = (controller.current = new AbortController());
    wait(true);
    update((s) => {
      const t = active(s);
      if (t.kind === "discover" && t.id === task.id && t.mode === mode)
        beginDiscoverDataset(t, mode, targetSlot, rk);
    });
    try {
      const data = await lookup(task, tool, args, c.signal);
      if (!c.signal.aborted)
        update((s) => {
          const t = active(s);
          if (t.kind !== "discover" || t.id !== task.id || t.mode !== mode) return;
          t.note = "";
          const panel = t[mode];
          delete panel.stale;
          delete panel.initialRead;
          resolveDiscoverDataset(t, mode, targetSlot, data as never, rk);
          apply(panel, data);
          if (
            (targetSlot === "fromMatches" || targetSlot === "toMatches") &&
            !panel.trip
          ) {
            resetDiscoverDataset(t, mode, "trip");
          }
          syncDiscoverTitle(t, panel);
        });
    } catch {
      if (!c.signal.aborted) {
        const msg = mock
          ? tr("模拟查询失败。")
          : tr("查询失败或请求过快，请稍后重试。");
        update((s) => {
          const t = active(s);
          if (t.kind !== "discover" || t.id !== task.id || t.mode !== mode) return;
          delete t[mode].initialRead;
          failDiscoverDataset(t, mode, targetSlot, msg, rk);
        });
        warn(msg);
      }
    } finally {
      if (!c.signal.aborted) {
        wait(false);
        controller.current = null;
      }
    }
  };

  function refresh() {
    const r = recipe(task);
    if (!r || !readKey(task)) return;
    if (r.tool === "repositories") void run(r.tool, r.args, (x, v) => (x.repos = v));
    else if (r.tool === "webSearch") void run(r.tool, r.args, (x, v) => (x.web = v));
    else if (r.tool === "products") void run(r.tool, r.args, (x, v) => (x.results = v));
    else if (r.tool === "planRoute") void run(r.tool, r.args, (x, v) => (x.trip = v));
  }

  const currentReadKey = readKey(task);
  const linked =
    task.pin?.kind === "view" &&
    !!task.pin.read &&
    canRefreshBinding({
      binding: { ...activeBinding.binding, readKey: currentReadKey },
      dataset: activeBinding.dataset,
      expectedReadKey: task.pin.read,
    }).allowed;
  useEffect(() => {
    if (!isPluginDrilldownView && (p.initialRead || linked)) refresh();
  }, []);

  const controls = { p, mock, busy, edit, run };
  function toggle() {
    stop();
    update((s) => {
      const t = active(s);
      if (t.kind === "discover") {
        delete t.intentKey;
        t.mode = mock ? "live" : "mock";
        t.note = "";
        t.title = tr(views[t.view]);
      }
    });
  }

  return (
    <div
      className="explore"
      data-discover-view={view}
      data-dataset-id={activeBinding.binding.datasetId}
      data-dataset-status={activeBinding.status}
      data-dataset-rev={activeBinding.revision}
    >
      <div className="exHeading">
        <h1>{task.alias || tr(views[view])}</h1>
        {!isPluginDrilldownView && (
          <div className="habitBar">
            <button aria-pressed={!mock} onClick={() => mock && toggle()}>
              {tr("真实查询")}{" "}
            </button>
            <button aria-pressed={mock} onClick={() => !mock && toggle()}>
              {tr("离线模拟")}{" "}
            </button>
            {mock && (
              <button
                className="secondary"
                onClick={() =>
                  update((s) => {
                    stop();
                    const t = active(s);
                    if (t.kind !== "discover" || t.id !== task.id || t.mode !== mode)
                      return;
                    const x = t[mode];
                    for (const k of Object.keys(x)) Reflect.deleteProperty(x, k);
                    Object.assign(x, empty(view, true));
                    resetViewDatasets(t, mode, false);
                  })
                }
              >
                <RotateCcw />
                {tr("重置样例")}{" "}
              </button>
            )}
          </div>
        )}
      </div>

      {!isPluginDrilldownView && mock ? (
        <div className="exInfo">
          {tr("离线模拟 · 固定样例，不访问外部服务。与真实结果及清单隔离。")}
        </div>
      ) : VIEW_HINT[view] ? (
        <p>{local(
          view === "shop"
            ? "Search products, open full specs & pros/cons instantly, and compare favorites side by side."
            : view === "nav"
              ? "Click any map pin or place card to inspect details, live weather, and plan driving, cycling, or walking routes on the same map."
              : view === "web"
                ? "Search articles, guides, encyclopedias, or papers, and read clean ad-free text in-app."
                : "Browse your inbox read-only and open any message for clean full-text reading.",
          VIEW_HINT[view]!,
        )}</p>
      ) : null}

      {busy && (
        <div role="status" className="habitBar">
          <LoaderCircle />
          {tr("正在查询…")}
          <button onClick={stop}>{tr("取消")}</button>
        </div>
      )}
      {!error && p.stale && (
        <p role="alert">
          {local(
            "Last refresh failed. Showing any previous results.",
            "上次刷新失败，保留已有结果。",
          )}
        </p>
      )}
      {error && (
        <p role="alert">
          {error} {tr("已有结果为上次快照。")}
        </p>
      )}
      {task.note && <p role="alert">{task.note}</p>}

      {view === "repos" ? (
        <Repositories {...controls} refresh={refresh} />
      ) : view === "nav" ? (
        <Suspense fallback={null}>
          <Navigation
            key={task.id}
            {...controls}
            onRegisterRouteController={onRegisterRouteController}
          />
        </Suspense>
      ) : view === "shop" ? (
        <Suspense fallback={null}>
          <ShoppingDrilldownView
            key={task.id}
            surfaceId={task.id}
            initialQuery={p.query}
            initialBudget={p.budget}
            onRegisterRouteController={onRegisterRouteController}
            onQueryChange={(q) =>
              edit((x) => {
                x.query = q;
              })
            }
            onBudgetChange={(b) =>
              edit((x) => {
                x.budget = b;
              })
            }
          />
        </Suspense>
      ) : view === "web" ? (
        <Suspense fallback={null}>
          <ArticleReaderDrilldownView
            key={task.id}
            initialQuery={p.query}
            onRegisterRouteController={onRegisterRouteController}
            onQueryChange={(q) =>
              edit((x) => {
                x.query = q;
              })
            }
          />
        </Suspense>
      ) : (
        <Suspense fallback={null}>
          <MailInboxDrilldownView
            key={task.id}
            onRegisterRouteController={onRegisterRouteController}
          />
        </Suspense>
      )}
    </div>
  );
}
