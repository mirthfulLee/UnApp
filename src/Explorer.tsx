import "./explore.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ExternalLink, LoaderCircle, RotateCcw, Search } from "lucide-react";
import type { z } from "zod/v4";
import { Repositories } from "./Repositories";
import { Shopping } from "./Shopping";
import { readKey, recipe } from "./workspace";
import { local, locale, tr } from "./i18n.ts";
import { lookup } from "./agent";
import {
  empty,
  inputs,
  term,
  views,
  type Data,
  type Discover,
  type Panel,
  type Tool,
} from "./discover";
import { active, type Task } from "./model";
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

const VIEW_SLOT: Record<Discover["view"], DiscoverDatasetSlot> = {
  repos: "repos",
  web: "web",
  shop: "results",
  nav: "trip",
};

const TOOL_SLOT: Partial<Record<Tool, DiscoverDatasetSlot>> = {
  repositories: "repos",
  webSearch: "web",
  products: "results",
  planRoute: "trip",
};

const VIEW_HINT: Partial<Record<Discover["view"], string>> = {
  shop: "品牌店美元起价 · 仅选定店铺，未含税费运费，非实时结算价。不下单或付款。",
  nav: "Photon 地点 · OSRM 驾车规划 · OpenStreetMap 底图。只发送主动查询的地点或所选坐标，不获取定位，不含实时路况。",
  web: "必应 RSS · 个人非商业阅读。仅提交搜索词，最多展示本次订阅源返回的条目。",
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

export function Explorer({ task, update }: { task: Discover & Task; update: Update }) {
  const { mode, view } = task;
  const p = task[mode];
  const mock = mode === "mock";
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
          : tool === "planRoute"
            ? tr("未取得可用驾车路线，请检查起终点、道路可达性后重试。")
            : tool === "products"
              ? tr("未取得可核实的美元报价，请检查店铺或稍后重试。")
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
    if (p.initialRead || linked) refresh();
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
      data-dataset-id={activeBinding.binding.datasetId}
      data-dataset-status={activeBinding.status}
      data-dataset-rev={activeBinding.revision}
    >
      <div className="exHeading">
        <h1>{task.alias || tr(views[view])}</h1>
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
      </div>
      {mock ? (
        <div className="exInfo">
          {tr("离线模拟 · 固定样例，不访问外部服务。与真实结果及清单隔离。")}
        </div>
      ) : VIEW_HINT[view] ? (
        <p>
          {tr(VIEW_HINT[view]!)} {tr("请勿输入私人信息。")}{" "}
        </p>
      ) : null}
      {busy && (
        <div role="status" className="habitBar">
          <LoaderCircle />
          {tr("正在查询…")}
          <button onClick={stop}>{tr("取消")}</button>
        </div>
      )}
      {task.pin?.kind === "view" && !linked && (
        <p>
          {local(
            "Refresh paused: pin again to use these parameters.",
            "查询条件已变更，重新固定后可自动刷新。",
          )}
        </p>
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
          <Navigation key={mode} {...controls} />
        </Suspense>
      ) : (
        <>
          <form
            className="exForm"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !p.query.trim()) return;
              if (view === "web")
                void run("webSearch", { q: p.query }, (x, r) => {
                  x.web = r;
                  x.count = 5;
                });
              else
                void run(
                  "products",
                  { q: term(p.query).q, store: p.store },
                  (x, r) => (x.results = r),
                );
            }}
          >
            <input
              className="field"
              aria-label={view === "web" ? tr("网页关键词") : tr("商品关键词")}
              placeholder={
                view === "web" ? tr("上海博物馆") : tr("键盘、耳机、充电器、背包")
              }
              maxLength={140}
              value={p.query}
              onChange={(e) =>
                edit((x) => {
                  x.query = e.target.value;
                  delete x.web;
                  delete x.results;
                  x.store = term(x.query).store;
                }, true)
              }
            />
            <button className="primary" disabled={busy || !p.query.trim()}>
              <Search />
              {mock ? tr("模拟查询") : tr("查询")}
            </button>
          </form>
          {view === "shop" ? (
            <Shopping {...controls} />
          ) : p.web ? (
            <div>
              <small>
                {mock ? tr("模拟") : "Bing RSS"} ·{" "}
                {new Date(p.web.at).toLocaleString(locale)} · {p.web.items.length}{" "}
                {tr("条")}{" "}
              </small>
              {!p.web.items.length && <p>{tr("没有匹配的网页，请换个关键词。")}</p>}
              {p.web.items.slice(0, p.count).map((item) => (
                <article key={item.url}>
                  <small>{new URL(item.url).hostname}</small>
                  <h3>
                    {mock ? (
                      item.title
                    ) : (
                      <a target="_blank" rel="noopener noreferrer" href={item.url}>
                        {item.title} <ExternalLink />
                      </a>
                    )}
                  </h3>
                  <p>{item.summary || tr("来源未提供摘要")}</p>
                </article>
              ))}
              {p.count < p.web.items.length && (
                <button className="secondary" onClick={() => edit((x) => (x.count += 5))}>
                  {tr("加载更多")}{" "}
                </button>
              )}
            </div>
          ) : (
            <div className="habitBar">
              {[tr("上海博物馆"), "TypeScript", tr("城市骑行")].map((q) => (
                <button
                  className="secondary"
                  key={q}
                  onClick={() => edit((x) => (x.query = q), true)}
                >
                  {q}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
