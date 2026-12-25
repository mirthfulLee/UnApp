import "./personal.css";
import { useState } from "react";
import { ReflectionPanel } from "./ReflectionPanel";
import type { ReflectionControl } from "./useReflection";
import { local, locale, tr } from "./i18n";
import {
  Pin,
  PinOff,
  Trash2,
  Pencil,
  Check,
  X,
  Plus,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { active, type Workspace } from "./model";
import { isTestDemoUiEnabled } from "./protocol";
import { Modal, IconButton, type Update } from "./ui";
import { bookmark, launch, sceneOf } from "./scenes";
import { dimension, feedback, forgetFeedback, pauseEvolution, undo } from "./evolution";
import {
  confirm,
  effective,
  effectiveSoul,
  forget,
  keyName,
  manualOverride,
  resetUI,
  soul,
  suggested,
  uiKey,
  type Lane,
  type Memory,
  type Preference,
  type Soul,
} from "./personal";

const areas = { demo: "本地演示", personal: "个人" };
const tabs = ["基础人格", "用户画像", "记忆中心", "界面习惯", "场景库"] as const;
const CHOICE_VALUES = [
  "卡片",
  "表格",
  "默认",
  "低价优先",
  "高价优先",
  "耗时最短",
  "耗时最长",
  "最新录入",
  "最早录入",
  "首列升序",
];
type Edit = (fn: (m: Memory) => void) => void;
type PersonalityProps = { m: Memory; edit: Edit; control?: ReflectionControl };

const showScope = (scope: string) =>
  scope.startsWith("应用 · ")
    ? tr("应用 ·") + " " + scope.slice(5)
    : scope.startsWith("服务 · ")
      ? tr("服务 ·") + " " + tr(scope.slice(5))
      : tr(scope);
const date = (at: string) => new Date(at).toLocaleString(locale, { hour12: false });

function PauseBtn({
  paused,
  resumeLabel,
  pauseLabel,
  onClick,
}: {
  paused: boolean;
  resumeLabel: string;
  pauseLabel: string;
  onClick: () => void;
}) {
  return (
    <button className="secondary" onClick={onClick}>
      {paused ? <Play /> : <Pause />}
      {paused ? resumeLabel : pauseLabel}{" "}
    </button>
  );
}

function Evolution({ m, edit, control }: PersonalityProps) {
  const e = m.evolution;
  const [input, set] = useState("");
  const [status, notify] = useState("");
  const current = effectiveSoul(m);
  const hasDirectFeedback =
    e.history.some(
      (x) => x.after.source === "直接反馈" || x.after.detail?.source === "直接反馈",
    ) || e.reflection.queue.some((q) => q.data.source === "直接反馈");
  return (
    <>
      <div className="habitBar">
        <h3>{e.paused ? tr("仅手动更新") : tr("自动演化中")}</h3>
        <PauseBtn
          paused={e.paused}
          resumeLabel={tr("恢复自动演化")}
          pauseLabel={tr("暂停自动演化")}
          onClick={() => {
            edit((x) => pauseEvolution(x, !e.paused));
            notify("");
          }}
        />
      </div>
      <div className="soulNow">
        <strong>
          {current.identity} · {current.tone}
        </strong>
        <p>{current.principles}</p>
      </div>
      <small>
        {tr("当前指令和手动原则优先。")}{" "}
        {e.paused
          ? tr("已有规则仍生效，暂停期间不补学。")
          : tr("依据直接反馈、全局偏好和同场景重复选择更新。")}
      </small>
      <form
        className="habitBar"
        onSubmit={(ev) => {
          ev.preventDefault();
          edit((x) => notify(feedback(x, input)));
          set("");
        }}
      >
        <input
          className="field"
          aria-label={tr("人格反馈")}
          disabled={e.paused}
          maxLength={120}
          placeholder={tr("例如：简短，先给结论")}
          value={input}
          onChange={(ev) => set(ev.target.value)}
        />
        <button className="primary" disabled={e.paused || !input.trim()}>
          {tr("提交反馈")}{" "}
        </button>
      </form>
      {status && (status !== tr("已加入下次反思") || e.reflection.queue.length > 0) && (
        <small role="status">{status}</small>
      )}
      {control && <ReflectionPanel m={m} edit={edit} control={control} />}
      {(e.history.length > 0 || hasDirectFeedback) && (
        <section className="soulLog">
          <div className="soulHeading">
            <h3>{tr("演化记录")}</h3>
            {hasDirectFeedback && (
              <button
                className="secondary"
                onClick={() => {
                  if (
                    window.confirm(
                      tr(
                        "遗忘当前空间的全部直接反馈与对应演化记录？不会删除已保存的用户画像或手动人格。",
                      ),
                    )
                  ) {
                    edit(forgetFeedback);
                    notify("");
                  }
                }}
              >
                <Trash2 />
                {tr("遗忘直接反馈")}{" "}
              </button>
            )}
          </div>
          {e.history.map(({ after: a, before, undone }) => {
            const canUndo = e.current.some((x) => x.id === a.id);
            return (
              <div className="habitBar" key={a.id}>
                <div>
                  <strong>{tr(dimension[a.key])}</strong> · {showScope(a.scope)}
                  <p>
                    <del>
                      {(before?.value &&
                        (before.detail ? before.value : tr(before.value))) ||
                        tr("跟随基础设置")}
                    </del>{" "}
                    →{" "}
                    <strong>
                      {(a.detail ? a.value : tr(a.value)) || local("Removed", "已移除")}
                    </strong>
                  </p>
                  <small>
                    {tr(a.source)}
                    {a.source === "重复选择" ? " " + tr("2 次") : ""} · {date(a.at)}
                  </small>
                  {a.detail && (
                    <p>
                      {tr(a.detail.source)} · {a.detail.reason}
                    </p>
                  )}
                  {a.evidence.length > 0 && (
                    <details>
                      <summary>{tr("依据时间")}</summary>
                      {a.evidence.map(date).join(" / ")}
                    </details>
                  )}
                  {undone && (
                    <small>
                      {" "}
                      {tr("· 已撤销")} {date(undone)}
                    </small>
                  )}
                  {canUndo && manualOverride(m, a.key) && (
                    <small> {tr("· 手动人格优先")}</small>
                  )}
                </div>
                {canUndo && (
                  <button
                    className="secondary"
                    onClick={() => {
                      edit((x) => undo(x, a.id));
                      notify("");
                    }}
                  >
                    <RotateCcw />
                    {tr("撤销")}{" "}
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

function Personality({ m, edit, control }: PersonalityProps) {
  const [values, set] = useState(m.soul);
  const [preview, show] = useState(false);
  const [saved, done] = useState(false);
  const proposal = suggested(m);
  const labels: Record<keyof Soul, [string, number]> = {
    identity: [tr("身份"), 60],
    tone: [tr("语气"), 48],
    principles: [tr("行为原则"), 300],
  };
  return (
    <>
      <Evolution m={m} edit={edit} control={control} />
      <section>
        <h3>{tr("手动人格")}</h3>
        <small>{tr("独立保存。遗忘偏好不会修改手动人格。")}</small>
      </section>
      {(["identity", "tone", "principles"] as const).map((k) => (
        <label key={k}>
          {labels[k][0]}
          <input
            className="field"
            maxLength={labels[k][1]}
            value={values[k]}
            onChange={(e) => {
              set({ ...values, [k]: e.target.value });
              show(false);
              done(false);
            }}
          />
        </label>
      ))}
      <div className="habitBar">
        <button
          className="secondary"
          disabled={JSON.stringify(proposal) === JSON.stringify(m.soul)}
          onClick={() => {
            set(proposal);
            show(true);
            done(false);
          }}
        >
          {tr("汇总偏好建议")}{" "}
        </button>
        <button
          className="primary"
          disabled={!soul.safeParse(values).success}
          onClick={() => show(true)}
        >
          {tr("预览人格")}{" "}
        </button>
      </div>
      {preview && (
        <section>
          <h3>{tr("确认前预览")}</h3>
          {(Object.keys(values) as (keyof Soul)[]).map((k) => (
            <p key={k}>
              {m.soul[k] === values[k] ? (
                values[k]
              ) : (
                <>
                  <del>{m.soul[k]}</del> → <strong>{values[k]}</strong>
                </>
              )}
            </p>
          ))}
          <div className="habitBar">
            <button
              className="secondary"
              onClick={() => {
                show(false);
                set(m.soul);
              }}
            >
              {tr("取消")}{" "}
            </button>
            <button
              className="primary"
              onClick={() => {
                edit((x) => (x.soul = soul.parse(values)));
                show(false);
                done(true);
              }}
            >
              {tr("确认更新人格")}{" "}
            </button>
          </div>
        </section>
      )}
      {saved && <p role="status">{tr("基础人格已保存")}</p>}
    </>
  );
}

function Preferences({
  m,
  edit,
  scope,
  tab,
}: {
  m: Memory;
  edit: Edit;
  scope: string;
  tab: (typeof tabs)[number];
}) {
  const [text, set] = useState("");
  const [key, select] = useState("style");
  const [localOnly, limit] = useState(false);
  const [editing, open] = useState("");
  const [value, change] = useState("");
  const profile = tab === "用户画像";
  const ui = tab === "界面习惯";
  const items = m.prefs.filter((p) =>
    profile ? p.state === "confirmed" : ui ? uiKey(p.key) : true,
  );
  const normalize = (p: Preference, val: string) =>
    ["layout", "order"].includes(p.key)
      ? (CHOICE_VALUES.find((k) => tr(k).toLowerCase() === val.trim().toLowerCase()) ??
        val)
      : val;
  const valid = (p: Preference, val: string) => {
    if (p.key === "buffer") return /^\d{1,2}$/.test(val) && +val <= 90;
    if (p.key === "layout") return ["卡片", "表格"].includes(val);
    if (p.key === "order")
      return (
        p.scope === "服务 · 商品购物"
          ? ["默认", "低价优先", "高价优先"]
          : p.scope.startsWith("服务")
            ? ["默认", "耗时最短", "耗时最长"]
            : ["最新录入", "最早录入", "首列升序"]
      ).includes(val);
    return !!val.trim();
  };
  const sourceLabels = {
    observed: tr("推断"),
    explicit: tr("显式"),
    corrected: tr("已纠正"),
  };
  return (
    <>
      {profile ? (
        <>
          <p>
            {tr("当前明确指令优先，其次是当前场景「")}
            {showScope(scope)}
            {tr("」，最后是全局。相同范围与类别只保留最新确认值。")}{" "}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) {
                edit((x) =>
                  confirm(x, { scope: localOnly ? scope : "全局", key, value: text }),
                );
                set("");
              }
            }}
          >
            <div className="habitBar">
              <select
                aria-label={tr("偏好类别")}
                value={key}
                onChange={(e) => select(e.target.value)}
              >
                {["style", "rule", "habit"].map((k) => (
                  <option key={k} value={k}>
                    {keyName(k)}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr("偏好范围")}
                value={localOnly ? "local" : "global"}
                onChange={(e) => limit(e.target.value === "local")}
              >
                <option value="global">{tr("全局")}</option>
                <option value="local">{tr("当前场景")}</option>
              </select>
            </div>
            <input
              className="field"
              aria-label={tr("偏好内容")}
              placeholder={tr("例如：标题用动词开头")}
              maxLength={key === "style" ? 48 : 96}
              value={text}
              onChange={(e) => set(e.target.value)}
            />
            <button className="primary" disabled={!text.trim()}>
              <Plus />
              {tr("保存偏好")}{" "}
            </button>
          </form>
        </>
      ) : (
        <>
          <p>
            {tr(
              "只记录布局、排序、筛选与提前分钟等选择，最近 60 次中重复两次产生建议。自动演化开启时，布局、排序和提前分钟可自动用于同类新任务；采纳后固定偏好。",
            )}{" "}
          </p>
          <div className="habitBar">
            <PauseBtn
              paused={m.paused}
              resumeLabel={tr("恢复学习")}
              pauseLabel={tr("暂停学习")}
              onClick={() => edit((x) => (x.paused = !x.paused))}
            />
            {ui && (
              <button
                className="secondary"
                onClick={() => {
                  if (window.confirm(tr("清除该空间的界面习惯及证据？已有任务不变。")))
                    edit(resetUI);
                }}
              >
                <RotateCcw />
                {tr("重置界面习惯")}{" "}
              </button>
            )}
            <small>
              {m.paused ? tr("已暂停") : tr("学习中")} · {m.events.length} {tr("次")}{" "}
            </small>
          </div>
          {!ui && (
            <details>
              <summary>{tr("最近选择")}</summary>
              {m.events.map((e, i) => (
                <p key={i}>
                  {e.scope.startsWith("服务 · ") ? tr(e.origin) : e.origin} ·{" "}
                  {keyName(e.key)}
                  {tr("：")}
                  {e.key.startsWith("filter:") ? e.value : tr(e.value)} · {date(e.at)}
                </p>
              ))}
            </details>
          )}
        </>
      )}
      {!items.length && (
        <p>{locale === "en-US" ? "No entries yet" : "暂无" + tab + "记录"}</p>
      )}
      {items.map((p) => {
        const pending = p.state === "pending";
        const actual = effective(m, scope, p.key);
        const decision = pending
          ? tr("待确认")
          : actual?.id === p.id
            ? tr("当前适用")
            : p.scope === "全局"
              ? tr("当前场景优先")
              : tr("其他场景");
        return (
          <section key={p.id}>
            <small>
              {decision} · {showScope(p.scope)} · {keyName(p.key)}
            </small>
            <h3>
              {uiKey(p.key) && !p.key.startsWith("filter:") ? tr(p.value) : p.value}
            </h3>
            <details>
              <summary>
                {sourceLabels[p.source]} ·{" "}
                {p.origin === "手动填写" || p.scope.startsWith("服务 · ")
                  ? tr(p.origin)
                  : p.origin}{" "}
                · {date(p.at)}
              </summary>
              {p.evidence.length ? (
                p.evidence.map((at, i) => (
                  <p key={i}>
                    {tr("选择记录")} {i + 1} · {date(at)}
                  </p>
                ))
              ) : (
                <p>{tr("用户直接指定")}</p>
              )}
            </details>
            {editing === p.id ? (
              <div className="habitBar">
                <input
                  className="field"
                  aria-label={tr("更正偏好")}
                  maxLength={96}
                  value={value}
                  onChange={(e) => change(e.target.value)}
                />
                <button
                  className="primary"
                  disabled={!valid(p, normalize(p, value))}
                  onClick={() => {
                    edit((x) =>
                      confirm(
                        x,
                        { key: p.key, scope: p.scope, value: normalize(p, value) },
                        p.id,
                      ),
                    );
                    open("");
                  }}
                >
                  {tr("确认更正")}{" "}
                </button>
                <button className="secondary" onClick={() => open("")}>
                  {tr("取消")}{" "}
                </button>
              </div>
            ) : (
              <div className="habitBar">
                {pending && (
                  <button
                    className="primary"
                    onClick={() =>
                      edit((x) =>
                        confirm(x, { scope: p.scope, key: p.key, value: p.value }, p.id),
                      )
                    }
                  >
                    <Check />
                    {tr("采纳")}{" "}
                  </button>
                )}
                <button
                  className="secondary"
                  onClick={() => {
                    change(["layout", "order"].includes(p.key) ? tr(p.value) : p.value);
                    open(p.id);
                  }}
                >
                  <Pencil />
                  {tr("编辑")}{" "}
                </button>
                <button
                  className="secondary"
                  onClick={() => edit((x) => forget(x, p.id))}
                >
                  {pending ? <X /> : <Trash2 />}
                  {pending ? tr("拒绝") : tr("遗忘")}{" "}
                </button>
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

function Library({
  s,
  update,
  lane,
  close,
}: {
  s: Workspace;
  update: Update;
  lane: Lane;
  close: () => void;
}) {
  const t = active(s);
  const [name, set] = useState(t?.title.slice(0, 40) ?? "");
  const scenes = s.personal.scenes
    .filter((x) => x.lane === lane)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return (
    <>
      <p>
        {tr(
          "重开保留原数据。模板仅复制应用结构或服务步骤，不带记录、查询结果、凭据和授权。",
        )}
      </p>
      {t &&
      (t.kind === "mini" || t.kind === "flow" || t.kind === "discover") &&
      sceneOf(t).lane === lane ? (
        <div className="habitBar">
          <input
            className="field"
            aria-label={tr("场景名称")}
            maxLength={40}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
          <button
            className="primary"
            disabled={!name.trim() || s.personal.scenes.length >= 48}
            onClick={() => {
              update((n) => bookmark(n, name));
              set("");
            }}
          >
            {tr("保存当前场景")}{" "}
          </button>
        </div>
      ) : (
        <p>{tr("可在所属空间保存动态应用或服务任务。")}</p>
      )}
      {scenes.map((x) => (
        <section key={x.id}>
          <div className="habitBar">
            <h3>{x.name}</h3>
            <IconButton
              label={x.pinned ? tr("取消固定") : tr("固定场景")}
              onClick={() =>
                update(
                  (n) =>
                    (n.personal.scenes.find((y) => y.id === x.id)!.pinned = !x.pinned),
                )
              }
            >
              {x.pinned ? <PinOff /> : <Pin />}
            </IconButton>
            <IconButton
              label={tr("重命名场景")}
              onClick={() => {
                const v = window.prompt(tr("场景名称"), x.name)?.trim();
                if (v && v.length <= 40)
                  update((n) => (n.personal.scenes.find((y) => y.id === x.id)!.name = v));
              }}
            >
              <Pencil />
            </IconButton>
            <IconButton
              label={tr("移除场景")}
              onClick={() =>
                update(
                  (n) =>
                    (n.personal.scenes = n.personal.scenes.filter((y) => y.id !== x.id)),
                )
              }
            >
              <Trash2 />
            </IconButton>
          </div>
          <small>
            {x.template.kind === "mini" ? tr("动态应用") : tr("服务任务")}
            {x.pinned ? " " + tr("· 已固定") : ""}
          </small>
          <div className="habitBar">
            {[true, false].map((original) => (
              <button
                className="secondary"
                key={String(original)}
                disabled={original && !s.tasks.some((t) => t.id === x.original)}
                onClick={() => {
                  update((n) => launch(n, x.id, original));
                  close();
                }}
              >
                {original ? tr("重开原任务") : tr("从模板新建")}
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

export function PersonalCenter({
  library,
  control,
  s,
  update,
  close,
  onOpenHarness,
}: {
  library?: boolean;
  control: ReflectionControl;
  s: Workspace;
  update: Update;
  close: () => void;
  onOpenHarness?: () => void;
}) {
  const testDemoUi = isTestDemoUiEnabled();
  const scene = active(s)
    ? sceneOf(active(s))
    : { scope: "全局", lane: "personal" as const };
  const [tab, select] = useState<(typeof tabs)[number]>(library ? "场景库" : "记忆中心");
  const [lane, set] = useState<Lane>(testDemoUi ? scene.lane : "personal");
  const edit: Edit = (fn) => update((n) => fn(n.personal[lane]));
  const m = s.personal[lane];
  return (
    <Modal title={tr("个人智能")} close={close} kind="personalCenter">
      <div className="habitBar">
        {testDemoUi &&
          (["demo", "personal"] as const).map((k) => (
            <button key={k} aria-pressed={lane === k} onClick={() => set(k)}>
              {tr(areas[k])}
            </button>
          ))}
        {onOpenHarness && (
          <button
            type="button"
            className="secondary"
            data-open-harness-from-personal="true"
            onClick={onOpenHarness}
          >
            {local("Harness evolution", "Harness 自演化")}
          </button>
        )}
      </div>
      <small>
        {testDemoUi && lane === "demo"
          ? tr("示例与演示应用 · 不发送给模型")
          : local(
              "Only active preferences and persona are shared with your chosen agent.",
              "仅将有效人格与相关的已确认偏好发送给当前窗口所选 Agent。",
            )}
      </small>
      <div className="habitBar tabs">
        {tabs.map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => select(k)}>
            {tr(k)}
          </button>
        ))}
      </div>
      <div key={lane + tab}>
        {tab === "基础人格" ? (
          <Personality
            m={m}
            edit={edit}
            control={lane === "personal" ? control : undefined}
          />
        ) : tab === "场景库" ? (
          <Library s={s} update={update} lane={lane} close={close} />
        ) : (
          <Preferences m={m} edit={edit} scope={scene.scope} tab={tab} />
        )}
      </div>
    </Modal>
  );
}
