import "./flow.css";
import { tr, local } from "./i18n.ts";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import {
  CalendarCheck,
  Check,
  Clock3,
  FileSpreadsheet,
  Mail,
  MapPinned,
  Plug,
  RefreshCw,
  Route,
} from "lucide-react";
import { clock, mins, range } from "./model";
import { callMcpTool as call, mcpRpc as rpc } from "./mcpClient";
import {
  areas,
  components,
  places,
  stepNames,
  type Entry,
  type Flow,
  type Service,
  type Status,
  type Step,
} from "./services";
import { Modal, type Update } from "./ui";
import { observe } from "./personal";
import { sceneOf } from "./scenes";
import { dataChannel } from "./data/channel";
import {
  beginFlowDataset,
  failFlowDataset,
  flowReadKey,
  readFlowBinding,
  resetFlowDataset,
  resolveFlowDataset,
  revokeCapabilityInWorkspace,
  type FlowDatasetSlot,
} from "./data/store";
import { renderNode, serviceFor, needsWrite } from "./componentRegistry";

const GooglePanel = lazy(() =>
  import("./GooglePanel").then((m) => ({ default: m.GooglePanel })),
);

const names: Record<Service, string> = {
  get mail() {
    return tr("邀请邮件");
  },
  get calendar() {
    return tr("示例日历");
  },
  get map() {
    return tr("路线比较");
  },
  get files() {
    return tr("预算表格");
  },
  get road() {
    return tr("驾车路线");
  },
  get "local-files"() {
    return local("Local Workspace Files", "本地工作区文件");
  },
  get github() {
    return local("GitHub Issues & PRs", "GitHub Issue / PR");
  },
};
const hosts: Record<Service, string> = {
  get mail() {
    return tr("本地示例");
  },
  get calendar() {
    return tr("WSL 示例库");
  },
  get map() {
    return tr("上海示例");
  },
  get files() {
    return tr("meeting.csv · 示例");
  },
  get road() {
    return tr("OSRM · 公共地标坐标将发往外部");
  },
  get "local-files"() {
    return local(
      "Controlled · Whitelist root + two-phase write confirm",
      "受控连接器 · 白名单目录 + 两阶段写确认",
    );
  },
  get github() {
    return local(
      "Controlled · Offline Mock / REST + two-phase comment confirm",
      "受控连接器 · 离线模拟或 REST + 两阶段评论确认",
    );
  },
};
const icons = {
  inbox: Mail,
  agenda: CalendarCheck,
  routes: Route,
  sheet: FileSpreadsheet,
  save: CalendarCheck,
};
const REVOKE_MSG = () =>
  local("Authorization revoked. Cached data cleared.", "授权已撤销，已清空受控数据。");

function useLinks(onRevoke?: (id: Service) => void) {
  const [list, set] = useState<Status[]>([]);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  async function run(job: () => Promise<void>) {
    lock(true);
    warn("");
    try {
      await job();
    } catch (e) {
      warn(e instanceof Error ? e.message : tr("操作失败"));
    } finally {
      lock(false);
    }
  }
  async function change(op: string, id?: Service, scope?: string) {
    const next = await rpc<Status[]>({ op, id, scope });
    set(next);
    if ((op === "revoke" || op === "disconnect") && id) onRevoke?.(id);
    return next;
  }
  useEffect(() => {
    const refresh = () =>
      void change("status").catch(() => warn(tr("服务状态暂不可用，请刷新。")));
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return { list, busy, error, run, change };
}

function Manager({
  links,
  update,
  onLaunched,
}: {
  links: ReturnType<typeof useLinks>;
  update?: Update;
  onLaunched?: () => void;
}) {
  const { list, busy, error, run, change } = links;
  const [google, setGoogle] = useState(
    ["#google", "#google-mock"].includes(location.hash),
  );
  useEffect(() => {
    if (location.hash === "#google") history.replaceState(null, "", location.pathname);
  }, []);
  const opBtn = (
    label: string,
    op: string,
    id: Service,
    scope?: string,
    cls = "secondary",
  ) => (
    <button
      className={cls}
      disabled={busy}
      onClick={() => run(() => change(op, id, scope).then(() => {}))}
    >
      {label}{" "}
    </button>
  );
  const launchers = [
    {
      label: local("Open Workspace Files (Inbox)", "打开工作区文件（收件箱）"),
      launch: (m: typeof import("./connectors")) => m.launchLocalFilesInbox(update!),
    },
    {
      label: local(
        "Open GitHub Issues (Inbox · Mock)",
        "打开 GitHub Issues（收件箱 · 离线）",
      ),
      launch: (m: typeof import("./connectors")) =>
        m.launchGitHubIssuesInbox(update!, { mode: "mock" }),
    },
    {
      label: local("Open GitHub PR Board (Board · Mock)", "打开 GitHub PR 看板（离线）"),
      launch: (m: typeof import("./connectors")) =>
        m.launchGitHubPrBoard(update!, { mode: "mock" }),
    },
  ];
  return (
    <div className="manage">
      <div className="providerTabs">
        <button aria-pressed={!google} onClick={() => setGoogle(false)}>
          {tr("已注册服务")}{" "}
        </button>
        <button aria-pressed={google} onClick={() => setGoogle(true)}>
          Google Workspace
        </button>
      </div>
      {google ? (
        <Suspense fallback={null}>
          <GooglePanel />
        </Suspense>
      ) : (
        <>
          <p>
            {tr(
              "服务授权限当前浏览器，空闲 10 分钟后失效。撤销或断开将立即清空对应受控数据集，已确认写入的回执不受影响。",
            )}
          </p>
          {list.map(({ id, connected, names: tools, grant, external }) => (
            <div className="linkRow" key={id}>
              <div>
                <strong>{external && id === "calendar" ? tr("日历") : names[id]}</strong>{" "}
                · {external ? tr("外部 MCP · 只读") : hosts[id]}
              </div>
              <small>
                {connected
                  ? {
                      none: tr("未授权"),
                      read: tr("只读"),
                      write: tr("读写 · 需确认"),
                    }[grant] +
                    " · " +
                    tools.join(" / ")
                  : tr("未连接")}
              </small>
              <div className="flowActions">
                {!connected ? (
                  opBtn(tr("连接"), "connect", id)
                ) : (
                  <>
                    {grant === "none" &&
                      opBtn(tr("授权读取"), "grant", id, "read", "primary")}
                    {id === "calendar" &&
                      !external &&
                      grant !== "write" &&
                      opBtn(tr("授权读写"), "grant", id, "write")}
                    {grant !== "none" && opBtn(tr("撤销授权"), "revoke", id)}
                    {opBtn(tr("断开"), "disconnect", id)}
                  </>
                )}
              </div>
            </div>
          ))}
          {update && (
            <div className="connectorGuides" data-connector-guides="">
              <h3>
                {local("Quick read-only connector views", "一键启动受控只读连接器视图")}
              </h3>
              <p>
                {local(
                  "local-files uses UNAPP_LOCAL_FILES_ROOT (falls back to built-in sample-workspace) with symlink & secret guards. github runs zero-config Offline Mock or live REST with optional env GITHUB_TOKEN (never stored in browser/SQLite). External HTTPS MCP overrides still live in ~/.config/unapp/services.json.",
                  "local-files 默认指向内置样例目录（可用 UNAPP_LOCAL_FILES_ROOT 指定本地白名单目录，内置符号链接与敏感文件拦截）；github 支持零配置离线模拟与环境变量 GITHUB_TOKEN 实连（绝不写入浏览器或 SQLite）；外部 HTTPS MCP 仍可通过 ~/.config/unapp/services.json 替换。",
                )}
              </p>
              <div className="flowActions">
                {launchers.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await item.launch(await import("./connectors"));
                        onLaunched?.();
                      })
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

export function Connections({ close, update }: { close: () => void; update?: Update }) {
  const links = useLinks((id) =>
    update?.((s) => revokeCapabilityInWorkspace(s, id, REVOKE_MSG())),
  );
  return (
    <Modal title={tr("MCP 服务")} close={close}>
      <Manager links={links} update={update} onLaunched={close} />
    </Modal>
  );
}

function Summary({ item }: { item: Entry }) {
  const { invite: e, route, origin, buffer } = item;
  return (
    <div className="receipt">
      <b>{e.title}</b>
      <div>
        {e.date} · {range(e)} · {tr(e.place)}
      </div>
      {route && (
        <div>
          {clock(mins(e.start) - route.minutes - buffer)} {tr("从")}
          {tr(origin)}
          {tr("出发 ·")} {route.mode} {route.minutes} {tr("分钟 · 提前")} {buffer}{" "}
          {tr("分钟")}{" "}
        </div>
      )}
    </div>
  );
}

export function FlowBoard({ task: t, update }: { task: Flow; update: Update }) {
  const [html, render] = useState("");
  const links = useLinks((id) => {
    if (id === "files") render("");
    update((s) => revokeCapabilityInWorkspace(s, id, REVOKE_MSG()));
  });
  const { list, busy, error, run, change } = links;
  const [settings, manage] = useState(false);
  const [pending, preview] = useState<{ token: string; item: Entry }>();
  const [filter, search] = useState("");
  useEffect(
    () =>
      dataChannel.subscribeCapabilityRevocation((evt) => {
        if (evt.capability === "files") render("");
      }),
    [],
  );
  let plan: Step[];
  try {
    plan = components(t);
  } catch {
    return <p>{tr("任务结构无效，请重新创建任务。")}</p>;
  }
  const required = [...new Set(plan.map(serviceFor))];
  const link = (id: Service) => list.find((x) => x.id === id);
  const readonly = link("calendar")?.external || link("mail")?.external;
  const lacks = required.filter(
    (id) =>
      !link(id)?.connected ||
      link(id)?.grant === "none" ||
      (!readonly && needsWrite(plan, id) && link(id)?.grant !== "write"),
  );
  const external = required.some((id) => link(id)?.external);
  const binds = {
    inbox: readFlowBinding(t, "inbox"),
    agenda: readFlowBinding(t, "agenda"),
    routes: readFlowBinding(t, "routes"),
    road: readFlowBinding(t, "road"),
    sheet: readFlowBinding(t, "sheet"),
  };
  const invites = binds.inbox.data;
  const events = binds.agenda.data;
  const mapRoutes = binds.routes.data;
  const roadRoutes = binds.road.data;
  const sheetRows = binds.sheet.data;
  const e = invites ? t.selected : undefined;
  const ready = !plan.includes("inbox") || !!e;
  const depart = mins(t.start) - (t.choice ? t.choice.minutes + t.buffer : 0);
  const conflict = events?.find(
    (x) => mins(x.end) > depart && x.start < (e?.end ?? t.start),
  );
  const { date, origin, place } = t;
  const trip = { origin, place };
  const routes = [
    ...(mapRoutes ?? []).map((route) => ({ route, via: "map" as const })),
    ...(roadRoutes ?? []).map((route) => ({ route, via: "road" as const })),
  ];
  if (t.order && t.order !== "默认") {
    routes.sort(
      (a, b) => (a.route.minutes - b.route.minutes) * (t.order === "耗时最短" ? 1 : -1),
    );
  }
  const mutate = (fn: (target: Flow) => void) =>
    update((s) => {
      const target = s.tasks.find((x) => x.id === t.id);
      if (target?.kind === "flow") fn(target);
    });
  const remember = (key: string, value: string) =>
    update((s) => {
      const a = s.tasks.find((x) => x.id === t.id);
      if (a?.kind !== "flow") return;
      if (key === "order") a.order = value as Flow["order"];
      observe(s.personal.demo, sceneOf(a).scope, key, value, "路线比较");
    });
  const edit = (patch: Partial<Flow>, resetSlots: FlowDatasetSlot[] = []) =>
    mutate((target) => {
      Object.assign(target, patch);
      for (const slot of resetSlots) resetFlowDataset(target, slot);
    });
  const cancel = () => {
    if (!pending || busy) return;
    void run(async () => {
      try {
        await rpc({ op: "cancel", token: pending.token });
      } finally {
        preview(undefined);
      }
    });
  };
  async function readSlot(slot: FlowDatasetSlot) {
    const rk = flowReadKey(t, slot);
    mutate((target) => beginFlowDataset(target, slot, rk));
    try {
      if (slot === "inbox") {
        const items = (await call("invites", { date })).items;
        mutate((target) => {
          resolveFlowDataset(target, "inbox", items, rk);
          delete target.selected;
          delete target.choice;
          delete target.via;
          for (const s of ["agenda", "routes", "road"] as const)
            resetFlowDataset(target, s);
        });
      } else if (slot === "agenda") {
        const items = (await call("events", { date })).items;
        mutate((target) => resolveFlowDataset(target, "agenda", items, rk));
      } else if (slot === "routes" || slot === "road") {
        const items = (await call(slot === "routes" ? "compare" : "driving", trip)).items;
        mutate((target) => {
          resolveFlowDataset(target, slot, items, rk);
          delete target.choice;
          if (slot === "routes") resetFlowDataset(target, "road");
        });
      } else {
        const data = await call("table", {});
        mutate((target) => resolveFlowDataset(target, "sheet", data.rows, rk));
        render(data.html ?? "");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr("操作失败");
      mutate((target) => failFlowDataset(target, slot, msg, rk));
      throw err;
    }
  }
  const read = (k: Step) => (k === "save" ? Promise.resolve() : readSlot(k));
  function statusNotice(
    binding: { status: string; error?: string; stale: boolean },
    retry?: () => void,
  ) {
    if (binding.status === "loading" || binding.status === "revoked") {
      return (
        <div className="datasetNotice" data-status={binding.status} role="status">
          {binding.status === "loading"
            ? local("Refreshing data…", "正在刷新数据…")
            : REVOKE_MSG()}
        </div>
      );
    }
    if (binding.status === "error") {
      return (
        <div className="datasetNotice" data-status="error" role="alert">
          <span>
            {binding.error}
            {binding.stale
              ? " · " + local("Showing previous snapshot.", "保留上次快照。")
              : ""}
          </span>
          {retry && (
            <button type="button" className="secondary" disabled={busy} onClick={retry}>
              {local("Retry", "重试")}
            </button>
          )}
        </div>
      );
    }
    return null;
  }
  const begin = async () => {
    for (const id of lacks) {
      if (!link(id)?.connected) {
        const current = await change("connect", id);
        if (current.find((x) => x.id === id)?.external)
          throw Error(tr("外部服务需单独授权"));
      }
      await change("grant", id, needsWrite(plan, id) ? "write" : "read");
    }
    if (!invites && !events && !mapRoutes && !sheetRows) await read(plan[0]);
  };
  const refresh = (k: Step, label: string, loaded: boolean, disabled = false) => (
    <button
      disabled={busy || disabled || !date}
      className="secondary"
      onClick={() => run(() => read(k))}
    >
      {loaded && <RefreshCw />}
      {loaded ? local("Refresh ", "刷新") + stepNames[k] : label}
    </button>
  );
  const content: Record<Step, () => ReactNode> = {
    inbox: () => (
      <>
        {refresh("inbox", tr("读取邀请"), !!invites)}
        {statusNotice(binds.inbox, () => run(() => read("inbox")))}
        {invites?.length === 0 && <p>{tr("当天没有邀请")}</p>}
        <div className="pick">
          {invites?.map((item) => (
            <button
              key={item.id}
              disabled={busy}
              aria-pressed={e?.id === item.id}
              onClick={() =>
                edit(
                  {
                    selected: item,
                    start: item.start,
                    place: item.place,
                    choice: undefined,
                  },
                  ["agenda", "routes", "road"],
                )
              }
            >
              <strong>{item.title}</strong>
              <small>
                {range(item)} · {tr(item.place)}
              </small>
              <small>{item.from}</small>
            </button>
          ))}
        </div>
      </>
    ),
    agenda: () => (
      <>
        {refresh("agenda", tr("检查日历"), !!events, !ready)}
        {statusNotice(binds.agenda, ready ? () => run(() => read("agenda")) : undefined)}
        {events && (
          <>
            {e && (
              <p className={conflict ? "clash" : "clear"}>
                {conflict
                  ? tr("与「") + conflict.title + tr("」") + " " + range(conflict)
                  : tr("所选时段无冲突")}
              </p>
            )}
            {events.map((event, i) => (
              <div key={i} className="agendaLine">
                <Clock3 size={15} />
                {range(event)}
                <b>{event.title}</b>
              </div>
            ))}
            {!events.length && <p>{tr("当天暂无日程")}</p>}
          </>
        )}
      </>
    ),
    routes: () => (
      <>
        <div className="flowActions">
          {(
            [
              [
                tr("出发地"),
                origin,
                areas,
                (v: string) =>
                  edit({ origin: v as Flow["origin"], choice: undefined }, [
                    "routes",
                    "road",
                  ]),
                true,
              ],
              [
                tr("目的地"),
                place,
                places,
                (v: string) =>
                  edit({ place: v as Flow["place"], choice: undefined }, [
                    "routes",
                    "road",
                  ]),
                !plan.includes("inbox"),
              ],
            ] as const
          ).map(([lbl, val, opts, onChange, visible]) =>
            visible ? (
              <label key={lbl}>
                {lbl}{" "}
                <select
                  disabled={busy}
                  value={val}
                  onChange={(x) => onChange(x.target.value)}
                >
                  {opts.map((x) => (
                    <option key={x} value={x}>
                      {tr(x)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null,
          )}
          {!plan.includes("inbox") && (
            <label>
              {tr("到达")}{" "}
              <input
                type="time"
                value={t.start}
                disabled={busy}
                onChange={(x) => edit({ start: x.target.value })}
              />
            </label>
          )}
          <label>
            {tr("提前（分）")}{" "}
            <input
              type="number"
              min={0}
              max={90}
              value={t.buffer}
              onBlur={(ev) => {
                if (ev.currentTarget.dataset.original !== String(t.buffer))
                  remember("buffer", String(t.buffer));
              }}
              onFocus={(ev) => (ev.currentTarget.dataset.original = String(t.buffer))}
              disabled={busy}
              onChange={(x) =>
                edit({
                  buffer: Math.trunc(Math.max(0, Math.min(90, +x.target.value))),
                })
              }
            />
          </label>
        </div>
        <div className="flowActions">
          {refresh("routes", tr("比较路线"), !!mapRoutes, !ready || !t.start)}
          <button
            className="secondary"
            disabled={busy || !ready || !t.start}
            onClick={() =>
              run(async () => {
                if (!link("road")?.connected || link("road")?.grant === "none") {
                  manage(true);
                  return;
                }
                await readSlot("road");
              })
            }
          >
            <MapPinned />
            {tr("真实驾车路线")}{" "}
          </button>
        </div>
        <div className="habitBar">
          <label>
            {tr("排序")}{" "}
            <select
              aria-label={tr("路线排序")}
              disabled={busy}
              value={t.order ?? "默认"}
              onChange={(ev) => remember("order", ev.target.value)}
            >
              {(["默认", "耗时最短", "耗时最长"] as const).map((o) => (
                <option key={o} value={o}>
                  {tr(o)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {statusNotice(
          binds.routes,
          ready && t.start ? () => run(() => read("routes")) : undefined,
        )}
        {binds.road.status !== "idle" &&
          statusNotice(
            binds.road,
            ready && t.start ? () => run(() => readSlot("road")) : undefined,
          )}
        <div className="pick">
          {routes.map(({ route, via }, i) => {
            const start = clock(mins(t.start) - route.minutes - t.buffer);
            return (
              <button
                key={i}
                disabled={busy || !start}
                aria-pressed={t.choice?.mode === route.mode}
                onClick={() => edit({ choice: route, via })}
              >
                <strong>
                  {route.mode} · {route.minutes} {tr("分钟")}{" "}
                </strong>
                <span>{start ? start + " " + tr("出发") : tr("跨日不可用")}</span>
                <small>{route.detail}</small>
              </button>
            );
          })}
        </div>
        {roadRoutes && (
          <small>
            {link("road")?.external
              ? tr("外部 MCP")
              : tr("OSRM · © OpenStreetMap contributors · 不含实时路况")}
          </small>
        )}
      </>
    ),
    sheet: () => (
      <>
        {refresh("sheet", tr("读取表格"), !!sheetRows)}
        {statusNotice(binds.sheet, () => run(() => read("sheet")))}
        {sheetRows && (
          <>
            <input
              className="field"
              placeholder={tr("筛选表格")}
              value={filter}
              onChange={(x) => search(x.target.value)}
            />
            <table>
              <tbody>
                {sheetRows
                  .filter((r, i) => !i || r.join(" ").includes(filter))
                  .map((r, i) => (
                    <tr key={i}>
                      {r.map((cell, j) => (
                        <td key={j}>{cell}</td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
            {html && (
              <iframe
                title={tr("预算汇总")}
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={html}
              />
            )}
          </>
        )}
      </>
    ),
    save: () =>
      readonly ? (
        <p>{tr("外部邮件和日历仅供查询，不写入日历。")}</p>
      ) : (
        <button
          className="primary"
          disabled={
            busy ||
            !e ||
            !events ||
            !!conflict ||
            !!lacks.length ||
            (plan.includes("routes") && (!t.choice || depart < 0))
          }
          onClick={() =>
            run(async () =>
              preview(
                await rpc({
                  op: "preview",
                  item: {
                    invite: e,
                    route: t.choice ?? null,
                    via: t.via,
                    origin,
                    buffer: t.buffer,
                  },
                }),
              ),
            )
          }
        >
          {tr("预览加入示例日历")}{" "}
        </button>
      ),
  };
  return (
    <div className="flow">
      <div className="row between">
        <span className="status">
          {tr(t.source)} · {external || t.road ? tr("含外部服务") : tr("示例数据")}{" "}
          {tr("· 上海时间")}{" "}
        </span>
        <button className="secondary" disabled={busy} onClick={() => manage(true)}>
          <Plug />
          {tr("服务")}{" "}
        </button>
      </div>
      <h1>{t.title}</h1>
      <div className="flowTrail">{plan.map((k) => stepNames[k]).join("  ›  ")}</div>
      {t.saved ? (
        <>
          <h2 className="clear">
            <Check />
            {tr("已加入示例日历")}{" "}
          </h2>
          <Summary item={t.saved} />
        </>
      ) : (
        <>
          {!!lacks.length && !!list.length && (
            <div className="needs">
              <div>
                {tr("待授权：")}{" "}
                {lacks
                  .map(
                    (id) =>
                      (id === "calendar" && link(id)?.external ? tr("日历") : names[id]) +
                      (!readonly && needsWrite(plan, id)
                        ? tr("（读写，写入需确认）")
                        : tr("（只读）")),
                  )
                  .join(tr("、"))}
              </div>
              <button
                className="primary"
                disabled={busy}
                onClick={() => (external ? manage(true) : run(begin))}
              >
                {external ? tr("管理服务") : tr("授权示例服务并继续")}
              </button>
            </div>
          )}
          {(plan.includes("inbox") || plan.includes("agenda")) && (
            <label>
              {tr("日期")}{" "}
              <input
                type="date"
                disabled={busy}
                value={date}
                onChange={(x) =>
                  edit(
                    {
                      date: x.target.value,
                      selected: undefined,
                      choice: undefined,
                    },
                    ["inbox", "agenda", "routes", "road"],
                  )
                }
              />
            </label>
          )}
          {plan.map((k, i) => {
            const Icon = icons[k];
            const secBind = k === "save" ? undefined : binds[k];
            return (
              <section
                key={k}
                data-step={k}
                data-dataset-id={secBind?.binding.datasetId}
                data-dataset-status={secBind?.status}
                data-dataset-rev={secBind?.revision}
              >
                <h2>
                  <Icon size={18} />
                  {i + 1}. {stepNames[k]}
                </h2>
                {renderNode(k, content)}
              </section>
            );
          })}
        </>
      )}
      {(busy || error) && (
        <div className="flowFeedback" role="status">
          {busy ? tr("服务处理中…") : error}
        </div>
      )}
      {settings && (
        <Modal title={tr("MCP 服务")} close={() => manage(false)}>
          <Manager links={links} />
        </Modal>
      )}
      {pending && (
        <Modal title={tr("加入示例日历？")} close={cancel}>
          <Summary item={pending.item} />
          <p>{tr("仅写入 WSL 的示例日历，不发送通知或回复邀请。")}</p>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={cancel}>
              {tr("取消")}{" "}
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const saved = await rpc<Entry>({
                    op: "confirm",
                    token: pending.token,
                  });
                  edit({ saved });
                  preview(undefined);
                })
              }
            >
              {tr("确认加入")}{" "}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
