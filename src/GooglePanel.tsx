import "./google.css";
import {currentId} from "./identity.ts"
import { lang, tr,local } from "./i18n.ts";
import { isAuthProtected, notifyAuthRequired } from "./authClient.ts";
import { apiFetch } from "./desktopLinkClient.ts";
import { useLayoutEffect, useRef, useState } from "react";
import {
  CalendarDays,
  FileSpreadsheet,
  FolderSearch,
  Mail,
  Radio,
  ShieldCheck,
  RotateCcw,
  FlaskConical,
} from "lucide-react";
import { iso } from "./model";
import {
  products,
  redirect,
  sheetId,
  states,
  example,
  scenarios,
  type Scenario,
  query as querySchema,
  type Action,
  type Reply,
  type Grid,
  type Status,
  type Product,
} from "./google";

const icons = { gmail: Mail, calendar: CalendarDays, drive: FolderSearch, sheets: FileSpreadsheet };
async function api(action: Action, signal: AbortSignal, scenario?: Scenario): Promise<Reply> {
  const mock = scenario !== undefined;
  const dataIn = mock ? { scenario, action: querySchema.parse(action) } : action;
  const res = await apiFetch(mock ? "/api/mock-google" : "/api/google", {
    method: "POST",
    credentials: mock && !isAuthProtected() ? "omit" : "same-origin",
    redirect: "error",
    headers: {
      "X-UnApp-Language": lang,
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(58000)]),
    body: JSON.stringify(dataIn),
  });
  if (res.status === 401) notifyAuthRequired();
  if (!res.ok) throw Error();
  const data = await res.json();
  if (!Array.isArray(data.list) || (data.mock === true) !== mock || (mock && data.login))
    throw Error();
  return data;
}
export function GooglePanel() {
  const secondary=currentId!=="default"
  const [mock, switchMode] = useState(secondary||location.hash === "#google-mock");
  const [scenario, choose] = useState<Scenario>("normal");
  const [version, reset] = useState(0);
  function mode(value: boolean) {
    if (value === mock) return;
    choose("normal");
    switchMode(value);
    history.replaceState(null, "", location.pathname + (value ? "#google-mock" : ""));
  }
  return (
    <>
      <div className="googleMode" role="group" aria-label={tr("数据来源")}>
        <button disabled={secondary} aria-pressed={!mock} onClick={() => mode(false)}>
          {tr("真实 Google")}{" "}
        </button>
        <button aria-pressed={mock} onClick={() => mode(true)}>
          <FlaskConical />
          {tr("离线 Mock")}{" "}
        </button>
      </div>
      {secondary&&<p>{local("Live Google access is limited to the original PA.","仅最初的 PA 可使用真实 Google 服务。")}</p>}
      {mock && (
        <div className="mockControls">
          <label>
            {tr("测试场景")}{" "}
            <select
              aria-label={tr("测试场景")}
              value={scenario}
              onChange={(e) => choose(e.target.value as Scenario)}
            >
              {Object.entries(scenarios).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <button
            className="secondary"
            onClick={() => {
              choose("normal");
              reset((n) => n + 1);
            }}
          >
            <RotateCcw />
            {tr("重置样例")}{" "}
          </button>
        </div>
      )}
      <WorkspacePanel
        key={mock ? scenario + version : "google"}
        scenario={mock ? scenario : undefined}
      />
    </>
  );
}
function WorkspacePanel({ scenario }: { scenario?: Scenario }) {
  const mock = scenario !== undefined;
  const [list, set] = useState<Status[]>([]);
  const request = useRef<AbortController | null>(null);
  const [meeting, pick] = useState(0);
  const [busyRows, showBusy] = useState<string[][]>();
  const invite = example.meetings[meeting];
  const clash = busyRows?.some(
    ([start, end]) =>
      start < example.date + " " + invite.end && end > example.date + " " + invite.start,
  );
  const [busy, lock] = useState("");
  const [error, warn] = useState("");
  const [result, display] = useState<{ id: Product; grid: Grid }>();
  const [date, day] = useState(mock ? example.date : iso());
  const [id, select] = useState(mock ? example.sheet : "");
  const [name, title] = useState(mock ? example.title : "");
  const [email, attendee] = useState(mock ? example.attendee : "");
  const [informed, consent] = useState(false);
  // Mode switches, resets and scene changes unmount the whole request owner.
  useLayoutEffect(() => {
    const owner = new AbortController();
    request.current = owner;
    if (!mock)
      void api({ op: "status" }, owner.signal)
        .then((r) => {
          if (owner.signal.aborted) return;
          set(r.list);
          warn(r.message ?? "");
        })
        .catch(() => {
          if (!owner.signal.aborted) warn(tr("无法连接部署机"));
        });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [mock]);
  async function run(service: Product, a: Action) {
    request.current?.abort();
    const owner = new AbortController();
    request.current = owner;
    lock(service);
    warn("");
    display(undefined);
    try {
      const r = await api(a, owner.signal, scenario);
      if (owner.signal.aborted) return;
      if (!mock && r.login) {
        const url = new URL(r.login);
        if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth")
          throw Error();
        location.assign(url.href);
        return;
      }
      set(r.list);
      warn(r.message ?? "");
      if (mock && a.op === "busy") showBusy(r.grid?.rows);
      if (r.grid) display({ id: service, grid: r.grid });
    } catch {
      if (!owner.signal.aborted) warn(tr("请求失败，请检查参数或部署机连接。"));
    } finally {
      if (!owner.signal.aborted) lock("");
    }
  }
  function query(service: Product) {
    const submit = (a: Action) => run(service, a);
    return (
      <fieldset disabled={!!busy || (!mock && !informed)} className="googleRead">
        {service === "gmail" && (
          <button className="primary" onClick={() => submit({ op: "invites" })}>
            {tr("查收件箱 ICS 邀请")}{" "}
          </button>
        )}
        {service === "calendar" && (
          <>
      {mock && (
              <div className="mockMeeting">
                <label>
                  {tr("示例邀请")}{" "}
                  <select
                    aria-label={tr("示例邀请")}
                    value={meeting}
                    onChange={(e) => pick(Number(e.target.value))}
                  >
                    {example.meetings.map((m, i) => (
                      <option key={m.title} value={i}>
                        {m.start} {tr(m.title)}
                      </option>
                    ))}
                  </select>
                </label>
                {busyRows && date === example.date && (
                  <strong className={clash ? "overlap" : "available"}>
                    {clash ? tr("时间冲突") : tr("无冲突")}
                  </strong>
                )}
              </div>
            )}
            <input
              className="field"
              aria-label={tr("查询日期")}
              type="date"
              value={date}
              onChange={(e) => {
                day(e.target.value);
                showBusy(undefined);
                display(undefined);
              }}
            />
            <button
              className="primary"
              disabled={!date}
              onClick={() => submit({ op: "busy", date })}
            >
              {tr("查忙闲 · 上海时间")}{" "}
            </button>
            <input
              className="field"
              autoComplete="off"
              aria-label={tr("测试日历邮箱")}
              placeholder={tr("本人测试日历邮箱")}
              type="email"
              value={email}
              onChange={(e) => attendee(e.target.value)}
            />
            <button
              className="secondary"
              disabled={!date || !email}
              onClick={() => submit({ op: "slots", date, attendee: email })}
            >
              {tr("建议时段 · 09 至 18 时")}{" "}
            </button>
          </>
        )}
        {service === "drive" && (
          <>
            <input
              className="field"
              autoComplete="off"
              aria-label={tr("表格标题")}
              placeholder={tr("标题关键词（至少两字）")}
              maxLength={60}
              value={name}
              onChange={(e) => title(e.target.value)}
            />
            <button
              className="primary"
              disabled={name.trim().length < 2}
              onClick={() => submit({ op: "find", title: name })}
            >
              {tr("搜索表格")}{" "}
            </button>
          </>
        )}
        {service === "sheets" && (
          <>
            <input
              className="field"
              autoComplete="off"
              aria-label={tr("表格 ID")}
              placeholder={tr("测试表格 ID")}
              value={id}
              onChange={(e) => select(e.target.value.trim())}
            />
            <button
              className="primary"
              disabled={!sheetId.safeParse(id).success}
              onClick={() => submit({ op: "cells", id })}
            >
              {tr("读取 A1:C20")}{" "}
            </button>
          </>
        )}
      </fieldset>
    );
  }
  return (
    <div className="googlePanel">
      {!mock && (
        <p>
          {tr(
            "真实服务 · 只读。仅限非私人测试账号。登录只检查工具，不查询内容。关闭面板即清除本次查询结果。",
          )}{" "}
        </p>
      )}
      {!mock && !list.every((l) => l.configured) && (
        <details>
          <summary>{tr("配置 Google OAuth 客户端")}</summary>
          <p>{tr("Web 应用 · 启用 AI 代理选项。回调地址：")}</p>
          <code>{redirect}</code>
          <p>{tr("部署机配置：~/.config/unapp/google.json（权限 600）。请勿在网页中填写密钥。")}</p>
        </details>
      )}
      {!mock && list.some((l) => l.authorized) && (
        <label>
          <input
            type="checkbox"
            checked={informed}
            onChange={(e) => {
              consent(e.target.checked);
              display(undefined);
            }}
          />
          {tr("确认仅查询已获授权的非私人测试数据")}{" "}
        </label>
      )}
      {(mock
        ? (["gmail", "calendar", "drive", "sheets"] as const).map(
            (service): Status =>
              list.find((l) => l.service === service) ?? {
                service,
                state: "ready",
                authorized: false,
                configured: false,
              },
          )
        : list
      ).map(({ service, state, configured, authorized, check }) => {
        const item = products[service],
          Icon = icons[service];
        return (
          <section key={service} className="googleService">
            <div className="row between">
              <h3>
                <Icon size={17} />
                {item.title}
              </h3>
              <span
                className={
                  "status " +
                  (state === "connected" ? "confirmed" : state === "unreachable" ? "draft" : "")
                }
              >
                {mock ? tr("Mock · 示例") : states[state]}
              </span>
            </div>
            {!mock && (
              <small>
                {item.purpose} · {item.scope}
              </small>
            )}
            {check && (
              <div className="googleCheck">
                {Object.entries(check).map(([key, ok]) => (
                  <span key={key} data-ok={ok}>
                    {tr(key)} {ok ? tr("正常") : tr("不可达")}
                  </span>
                ))}
              </div>
            )}
            {!mock && (
              <div className="flowActions">
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => run(service, { op: "probe", service })}
                >
                  <Radio />
                  {busy === service ? tr("处理中…") : tr("检查连接")}
                </button>
                {authorized || state === "pending" ? (
                  <button
                    className="secondary"
                    disabled={!!busy}
                    onClick={() => run(service, { op: "disconnect", service })}
                  >
                    {tr("断开并清除令牌")}{" "}
                  </button>
                ) : (
                  <button
                    disabled={!configured || !!busy}
                    className="primary"
                    onClick={() => run(service, { op: "login", service })}
                  >
                    <ShieldCheck />
                    {tr("登录授权")}{" "}
                  </button>
                )}
              </div>
            )}
            {(mock || authorized) && query(service)}
            {mock && busy === service && <small>{tr("查询中…")}</small>}
            {mock && error && (state === "failure" || state === "expired") && (
              <p role="alert">{error}</p>
            )}
            {result?.id === service && (
              <div className="googleGrid">
                {result.grid.rows.length ? (
                  <table>
                    <thead>
                      <tr>
                        {result.grid.columns.map((c) => (
                          <th key={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.grid.rows.map((r, i) => (
                        <tr key={i}>
                          {r.map((v, j) => (
                            <td key={j}>
                              {service === "drive" && j === 1 ? (
                                <button
                                  className="secondary"
                                  onClick={() => {
                                    select(v);
                                    display(undefined);
                                  }}
                                >
                                  {tr("选用此表")}{" "}
                                </button>
                              ) : mock && service === "gmail" && j === 0 ? (
                                <button
                                  className="secondary"
                                  onClick={() => {
                                    pick(i);
                                    day(example.date);
                                    showBusy(undefined);
                                    display(undefined);
                                  }}
                                >
                                  {v} · {example.meetings[i]?.start}
                                </button>
                              ) : (
                                v
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>{tr("本次未返回记录。")}</p>
                )}
                {result.grid.limited && <small>{tr("仅显示部分结果")}</small>}
              </div>
            )}
          </section>
        );
      })}
      {error && (!mock || !list.some((l) => l.state === "expired" || l.state === "failure")) && (
        <p role="alert">{error}</p>
      )}
      {!mock && (
        <small>
          {tr("断开仅清除此浏览器会话的本地授权。")}{" "}
          <a target="_blank" rel="noreferrer" href="https://myaccount.google.com/connections">
            {tr("管理 Google 授权")}{" "}
          </a>
        </small>
      )}
    </div>
  );
}
