import "./team.css";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  Check,
  Inbox,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import { local as l, locale } from "./i18n";
import { IconButton, Modal } from "./ui";
import {
  currentId,
  saveProfile,
  share,
  skills,
  switchTo,
  type Capability,
  type Directory,
  type Profile,
} from "./identity";
import { resolveProfileAvatar } from "./avatars";
import {
  act,
  changePlan,
  dispatch,
  editPrivate,
  type Proposal,
  type Thread,
} from "./team";
import { perform, privateResult } from "./delegation";
import { iso, type Workspace } from "./model";
import { labels, type Mode } from "./protocol";
import { keyName } from "./personal";
import { useTeam } from "./useTeam";

export { useTeam };
type Team = ReturnType<typeof useTeam>;
type Run = (task: () => Promise<unknown>) => void;

const getTabs = () =>
  [
    [l("Assistants", "助手"), Users],
    [l("Inbox", "收件箱"), Inbox],
    [l("Daily plan", "每日计划"), CalendarDays],
    [l("Shared", "共享偏好"), SlidersHorizontal],
  ] as const;

const states = {
  get sent() {
    return l("Delivered", "已送达");
  },
  get pending() {
    return l("Awaiting acceptance", "待接收");
  },
  get running() {
    return l("Running", "执行中");
  },
  get review() {
    return l("Awaiting review", "待审核");
  },
  get returned() {
    return l("Returned", "已回传");
  },
  get declined() {
    return l("Declined", "已拒绝");
  },
  get cancelled() {
    return l("Cancelled", "已取消");
  },
  get failed() {
    return l("Failed", "失败");
  },
};

export function TeamPanel({
  team,
  close,
  mode,
  s,
  proposal,
  clear,
  soul,
  canSwitch,
  busy,
}: {
  team: Team;
  close: () => void;
  mode: Mode;
  s: Workspace;
  proposal?: Proposal;
  clear: () => void;
  soul: () => void;
  canSwitch: boolean;
  busy: boolean;
}) {
  const { directory, me, threads, agenda } = team;
  const [tab, select] = useState(proposal ? 1 : 0);
  useEffect(() => {
    if (tab === 1) team.read();
  }, [tab, threads]);
  const [error, warn] = useState("");
  const [editing, edit] = useState<Profile | null>();
  const [day, date] = useState(() => iso());
  const [plan, setPlan] = useState<(typeof agenda)[number]>();
  const [draft, compose] = useState(
    proposal?.to === currentId ? { ...proposal, to: "" } : proposal,
  );
  const [token, renew] = useState<string>(() => crypto.randomUUID());
  const others = directory.profiles.filter((a) => a.id !== currentId);
  const run: Run = async (fn) => {
    warn("");
    try {
      await fn();
    } catch (e) {
      warn(
        e instanceof Error && e.name === "Error"
          ? e.message
          : l(
              "Cannot save. Check length, name, browser storage or capacity.",
              "无法保存，请检查长度、名称、浏览器存储或容量。",
            ),
      );
    }
  };
  const name = (id: string) => directory.profiles.find((a) => a.id === id)?.name;
  const today = agenda.filter((a) => a.day === day);

  return (
    <Modal title={me.name + " · " + l("PA center", "PA 中心")} close={close} kind="team">
      <div className="teamTabs">
        {getTabs().map(([label, Icon], i) => (
          <button
            key={i}
            aria-pressed={tab === i}
            onClick={() => {
              select(i);
              warn("");
            }}
          >
            <Icon />
            {label}
            {i === 1 && team.attention > 0 && " · " + team.attention}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {team.broken ? (
        <p role="alert">
          {l(
            "Local data unavailable. Existing records are preserved.",
            "本机数据不可用，已保留原记录。",
          )}
        </p>
      ) : (
        <>
          {tab === 0 && (
            <>
              <p>
                {l(
                  "Switch assistant to open its own space, memory and queue.",
                  "切换助手会打开它独立的空间、记忆和队列。",
                )}
              </p>
              {!canSwitch && (
                <small>
                  {l(
                    "Finish your edits or resolve the storage conflict before switching.",
                    "切换前请完成编辑或解决存储冲突。",
                  )}
                </small>
              )}
              {busy && (
                <small>
                  {l(
                    "Switching stops active requests. Resume the paused queue when you return.",
                    "切换将中止执行中的请求，回来后可继续队列。",
                  )}
                </small>
              )}
              {directory.profiles.map((p, idx) => {
                const av = resolveProfileAvatar(p, idx);
                return (
                <div key={p.id} className="teamRow" data-self={p.id === currentId}>
                  <img className="paAvatar" src={av.src} alt={p.name} />
                  <div className="paGrow">
                    <b>{p.name}</b>
                    <small>{p.role}</small>
                    {!!p.grants?.length && (
                      <small>
                        {l("Auto · ", "自动 · ")}
                        {p.grants.map((k) => skills[k]).join(" / ")}
                      </small>
                    )}
                  </div>
                  {p.id === currentId ? (
                    <>
                      <IconButton label={l("Edit PA", "编辑 PA")} onClick={() => edit(p)}>
                        <Pencil />
                      </IconButton>
                      <Check size={18} />
                    </>
                  ) : (
                    <button
                      className="secondary"
                      disabled={!canSwitch}
                      onClick={() => run(async () => switchTo(p.id))}
                    >
                      {l("Switch", "切换")}
                      <ArrowRight />
                    </button>
                  )}
                </div>
                );
              })}
              {editing === undefined ? (
                <div className="teamActions">
                  <button className="secondary" onClick={() => edit(null)}>
                    <Plus />
                    {l("New PA", "新建 PA")}
                  </button>
                  <button className="secondary" onClick={soul}>
                    {l("Soul & memory", "Soul 与记忆")}
                  </button>
                </div>
              ) : (
                <form
                  className="teamForm"
                  key={editing?.id ?? "new"}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    const p = {
                      id: editing?.id ?? crypto.randomUUID(),
                      name: String(fields.get("name")).trim(),
                      role: String(fields.get("role")).trim(),
                      grants: fields.getAll("grants") as Capability[],
                      coordinate: fields.get("coordinate") === "off" ? false : undefined,
                    };
                    run(async () => {
                      await saveProfile(p, editing ?? undefined);
                      edit(undefined);
                    });
                  }}
                >
                  <label>
                    {l("PA name", "PA 名称")}
                    <input
                      autoFocus
                      name="name"
                      required
                      maxLength={24}
                      defaultValue={editing?.name}
                      placeholder="Atlas"
                    />
                  </label>
                  <label>
                    {l("Role", "定位")}
                    <input
                      name="role"
                      required
                      maxLength={96}
                      defaultValue={editing?.role}
                      placeholder={l("Research editor", "研究编辑")}
                    />
                  </label>
                  <fieldset className="permissions">
                    <legend>
                      {l("Automatic assignments · Codex", "自动接单 · Codex")}
                    </legend>
                    <small>
                      {l(
                        "Allow any local lead to send read-only briefs for these skills and receive results automatically. No private memory or tools. Clear to revoke.",
                        "允许本机其他主 PA 就勾选的能力发送只读简报，用已配置模型自动执行并回传。不含私有记忆或工具。取消勾选可撤销。",
                      )}
                    </small>
                    {Object.entries(skills).map(([key, title]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          name="grants"
                          value={key}
                          defaultChecked={editing?.grants?.includes(key as Capability)}
                        />
                        {title}
                      </label>
                    ))}
                  </fieldset>
                  <label>
                    {l(
                      "As lead · Solo by default, up to 6 calls with a team",
                      "作为主 PA · 默认独立完成，协作时最多调用 6 次",
                    )}
                    <select
                      name="coordinate"
                      defaultValue={editing?.coordinate !== false ? "default" : "off"}
                    >
                      <option value="default">
                        {l(
                          "Collaborate on request or when necessary",
                          "按要求或确有需要时协作",
                        )}
                      </option>
                      <option value="off">{l("Manual only", "仅手动委派")}</option>
                    </select>
                  </label>
                  <small>
                    {l(
                      "Names and roles appear in the switcher. Use letters, numbers, spaces, _ or - for names.",
                      "名称和定位在切换器中可见。名称支持中英文、数字、空格、下划线和短横线。",
                    )}
                  </small>
                  <div className="teamActions">
                    <button className="primary">
                      {editing ? l("Save PA", "保存 PA") : l("Create PA", "创建 PA")}
                    </button>
                    <button type="button" onClick={() => edit(undefined)}>
                      {l("Cancel", "取消")}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
          {tab === 1 && (
            <>
              {!others.length ? (
                <p>
                  {l("Create another PA to start a conversation.", "请先创建另一位 PA。")}
                </p>
              ) : draft ? (
                <form
                  className="teamForm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(async () => {
                      await dispatch(draft, token);
                      compose(undefined);
                      renew(crypto.randomUUID());
                      if (proposal) clear();
                    });
                  }}
                >
                  <div className="teamActions">
                    <b>{me.name}</b>
                    <ArrowRight size={16} />
                    <select
                      aria-label={l("Recipient", "接收方")}
                      value={draft.to}
                      onChange={(e) => compose({ ...draft, to: e.target.value })}
                    >
                      {!draft.to && (
                        <option value="" disabled>
                          {l("Choose PA", "请选择 PA")}
                        </option>
                      )}
                      {others.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={l("Kind", "类型")}
                      value={draft.kind}
                      onChange={(e) =>
                        compose({ ...draft, kind: e.target.value as Proposal["kind"] })
                      }
                    >
                      <option value="task">{l("Task", "任务")}</option>
                      <option value="message">{l("Message", "消息")}</option>
                    </select>
                  </div>
                  <textarea
                    required
                    maxLength={280}
                    aria-label={l("Brief", "任务正文")}
                    value={draft.text}
                    onChange={(e) => compose({ ...draft, text: e.target.value })}
                    placeholder={l("Checklist: map, tickets", "清单：地图、车票")}
                  />
                  <small>
                    {l(
                      "Only this text and routing details will be shared. Omit sensitive information.",
                      "只共享正文和收发信息，请勿填写敏感内容。",
                    )}
                  </small>
                  <div className="teamActions">
                    <button
                      className="primary"
                      disabled={!draft.to || draft.to === currentId || !draft.text.trim()}
                    >
                      {draft.kind === "task"
                        ? l("Delegate", "分派")
                        : l("Send message", "发送消息")}
                    </button>
                    <button type="button" onClick={() => compose(undefined)}>
                      {l("Cancel", "取消")}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="teamActions">
                    <button
                      className="secondary"
                      onClick={() =>
                        compose({ kind: "task", text: "", to: others[0].id })
                      }
                    >
                      <Plus />
                      {l("New conversation", "新会话")}
                    </button>
                  </div>
                  <p>
                    {l("From the main input, try “Ask ", "在主输入框试试“让 ")}
                    {others[0].name}
                    {l(" to total: 5, 7” or “Message ", " 合计：5，7”或“告诉 ")}
                    {others[0].name}
                    {l(": Ready”", "：准备好了”")}
                  </p>
                </>
              )}
              {threads.map((t) => (
                <ThreadCard key={t.id} {...{ t, run, mode, name, s, busy }} />
              ))}
              {!threads.length && !!others.length && (
                <small>{l("No conversations yet.", "暂无会话。")}</small>
              )}
            </>
          )}
          {tab === 2 && (
            <>
              <div className="teamActions">
                <input
                  type="date"
                  aria-label={l("Day", "日期")}
                  value={day}
                  onChange={(e) => {
                    date(e.target.value);
                    setPlan(undefined);
                  }}
                />
                <b>
                  {today.filter((a) => a.done).length} / {today.length}
                </b>
              </div>
              <p>
                {l(
                  "Private to this PA. Plans do not run automatically.",
                  "仅此 PA 可见，计划不会自动执行。",
                )}
              </p>
              <form
                key={plan?.id ?? day}
                className="teamActions"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const text = String(new FormData(form).get("plan")).trim();
                  if (text)
                    run(async () => {
                      await changePlan(day, text, plan, plan?.done);
                      form.reset();
                      setPlan(undefined);
                    });
                }}
              >
                <input
                  className="paGrow"
                  name="plan"
                  aria-label={l("Plan item", "计划项")}
                  maxLength={280}
                  required
                  defaultValue={plan?.text}
                  placeholder={l("Add a priority…", "添加今日重点…")}
                />
                <button className="primary" disabled={!day}>
                  {plan ? l("Save", "保存") : l("Add", "添加")}
                </button>
                {plan && (
                  <button type="button" onClick={() => setPlan(undefined)}>
                    {l("Cancel", "取消")}
                  </button>
                )}
              </form>
              {today.map((a) => (
                <div key={a.id} className="teamRow">
                  <input
                    type="checkbox"
                    aria-label={a.text}
                    checked={a.done}
                    onChange={() => run(() => changePlan(day, a.text, a, !a.done))}
                  />
                  <span className="paGrow">{a.done ? <s>{a.text}</s> : a.text}</span>
                  <IconButton
                    label={l("Edit plan", "编辑计划")}
                    onClick={() => setPlan(a)}
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label={l("Remove plan", "删除计划")}
                    onClick={() =>
                      run(async () => {
                        await changePlan(day, "", a);
                        if (plan?.id === a.id) setPlan(undefined);
                      })
                    }
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              ))}
            </>
          )}
          {tab === 3 && <Sharing shared={directory.shared} run={run} />}
        </>
      )}
    </Modal>
  );
}

function Sharing({ shared, run }: { shared: Directory["shared"]; run: Run }) {
  return (
    <>
      <p>
        {l(
          "Optional defaults for all your PAs. Codex may receive these values. Private preferences take priority. Revoke to stop future use.",
          "可选，适用于你的所有 PA，可能随请求发送给 Codex。私有偏好优先。撤销后不再用于新请求。",
        )}
      </p>
      {(["style", "habit", "rule"] as const).map((k) => (
        <form
          className="teamForm"
          key={k + shared[k]}
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(new FormData(e.currentTarget).get(k));
            if (value.trim()) run(() => share(k, value, shared[k]));
          }}
        >
          <label>
            {keyName(k)}
            <input
              name={k}
              required
              maxLength={96}
              defaultValue={shared[k]}
              placeholder={l("Not shared", "未共享")}
            />
          </label>
          <div className="teamActions">
            <button className="secondary">
              {shared[k]
                ? l("Update for all", "更新共享")
                : l("Share with all", "共享给所有 PA")}
            </button>
            {shared[k] && (
              <button type="button" onClick={() => run(() => share(k, "", shared[k]))}>
                {l("Revoke", "撤销")}
              </button>
            )}
          </div>
        </form>
      ))}
    </>
  );
}

function ThreadCard({
  t,
  run,
  mode,
  name,
  s,
  busy,
}: {
  t: Thread;
  run: Run;
  mode: Mode;
  name: (id: string) => string | undefined;
  s: Workspace;
  busy: boolean;
}) {
  const recipient = t.to === currentId;
  const open = ["pending", "failed", "review", "running"].includes(t.status);
  const canRun = recipient && (t.status === "pending" || t.status === "failed");
  const [reply, write] = useState("");
  const [, revise] = useState(0);
  const [respond, toggle] = useState(false);
  const result = recipient && t.status === "review" ? privateResult(t) : "";

  return (
    <article className="thread">
      <div className="teamActions">
        <b>
          {name(t.from)} → {name(t.to)}
        </b>
        <span className="paState">{states[t.status]}</span>
      </div>
      <small>
        {t.kind === "message" ? l("Message", "消息") : l("Task", "任务")} ·{" "}
        {new Date(t.created).toLocaleString(locale)}
        {t.attempts > 0 && " · " + l("Attempt ", "尝试 ") + t.attempts}
      </small>
      <p>{t.text}</p>
      {t.replies.map((r, i) => (
        <div className="paReply" key={i}>
          <b>
            {name(r.by)}
            {r.result && " · " + l("Result", "结果")}
          </b>
          <p>{r.text}</p>
        </div>
      ))}
      {!recipient && t.status === "pending" && (
        <small>
          {l("Switch to ", "切换至 ")}
          {name(t.to)}
          {l(" and open Inbox to accept or decline.", "，打开收件箱以接受或拒绝。")}
        </small>
      )}
      {canRun && (
        <small>
          {l(
            "Run a read-only draft with the brief and this PA’s role, Soul and preferences. Conversation and records stay local. Review before returning.",
            "仅使用任务正文和此 PA 的定位、Soul 与偏好只读起草，不传会话与记录。审核后回传。",
          )}
        </small>
      )}
      {t.status === "failed" && (
        <small>
          {l(
            "No result sent. Check the brief or provider, then retry or cancel.",
            "未回传结果。请检查正文或模型后重试或取消。",
          )}
        </small>
      )}
      {recipient && t.status === "review" && (
        <>
          <small>
            {l(
              "Private draft · remove sensitive details before returning.",
              "私有草稿 · 回传前请移除敏感信息。",
            )}
          </small>
          <textarea
            aria-label={l("Result draft", "结果草稿")}
            maxLength={1600}
            value={result}
            onChange={(e) => {
              const value = e.target.value;
              run(async () => {
                editPrivate(t, result, value);
                revise((x) => x + 1);
              });
            }}
          />
        </>
      )}
      <div className="teamActions">
        {canRun && t.attempts < 5 && (
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              run(() =>
                perform(t, mode, s.personal[mode === "demo" ? "demo" : "personal"]),
              )
            }
          >
            {t.status === "failed" ? l("Retry", "重试") : l("Accept & run", "接受并执行")}{" "}
            · {labels[mode]}
          </button>
        )}
        {recipient && t.status === "review" && (
          <button
            className="primary"
            disabled={!result.trim()}
            onClick={() => run(() => act(t, "return", result))}
          >
            {l("Return result", "回传结果")}
          </button>
        )}
        {open && (
          <button
            className="secondary"
            onClick={() => run(() => act(t, recipient ? "decline" : "cancel"))}
          >
            {recipient ? l("Decline", "拒绝") : l("Cancel task", "取消任务")}
          </button>
        )}
        {t.replies.length < (open ? 39 : 40) && (
          <button className="secondary" onClick={() => toggle(!respond)}>
            {l("Reply", "回复")}
          </button>
        )}
        {!open && (
          <IconButton
            label={l("Delete conversation", "删除会话")}
            onClick={() => {
              if (
                confirm(l("Delete this conversation for both PAs?", "删除双方的会话？"))
              )
                run(() => act(t, "remove"));
            }}
          >
            <Trash2 />
          </IconButton>
        )}
      </div>
      {respond && (
        <form
          className="teamActions"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await act(t, "reply", reply);
              write("");
              toggle(false);
            });
          }}
        >
          <input
            className="paGrow"
            required
            maxLength={280}
            aria-label={l("Reply text", "回复内容")}
            value={reply}
            onChange={(e) => write(e.target.value)}
          />
          <button className="primary">{l("Send reply", "发送回复")}</button>
        </form>
      )}
    </article>
  );
}
