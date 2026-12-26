import { useEffect, useState } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";
import { local, locale, tr } from "./i18n";
import type { Memory } from "./personal";
import type { ReflectionControl } from "./useReflection";
import { dueAt } from "./reflection";
const when = (at: number) => new Date(at).toLocaleString(locale);
export function ReflectionPanel({
  m,
  edit,
  control,
}: {
  m: Memory;
  edit: (f: (m: Memory) => void) => void;
  control: ReflectionControl;
}) {
  const [confirm, ask] = useState(false);
  const r = m.evolution.reflection;
  const paused = r.paused || m.evolution.paused;
  const [, refresh] = useState(0);
  useEffect(() => {
    // Manual backoff can expire long before the next automatic check.
    const delay = r.retry - Date.now();
    if (delay <= 0 || !r.queue.length || paused) return;
    const timer = setTimeout(() => refresh((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [r.retry, r.queue.length, paused]);
  return (
    <section className="reflection">
      <div className="soulHeading">
        <h3>{local("Codex reflection", "Codex 定期反思")}</h3>
        {!r.enabled ? (
          <button className="secondary" onClick={() => ask(!confirm)}>
            {local("Set up reflection", "设置反思")}
          </button>
        ) : (
          <button
            className="secondary"
            onClick={() =>
              edit((x) => {
                x.evolution.reflection.paused = !r.paused;
                x.events.forEach((e) => delete e.task);
              })
            }
          >
            {r.paused ? (
              <>
                <Play />
                {local("Resume reflection", "恢复反思")}
              </>
            ) : (
              <>
                <Pause />
                {local("Pause reflection", "暂停反思")}
              </>
            )}
          </button>
        )}
      </div>
      {!r.enabled && confirm && (
        <>
          <p>
            {local(
              "Optional. Each check with new evidence uses your configured Codex account and may cost money. At most four new personal style notes (explicit feedback, confirmed preferences or repeated choices across tasks) and related learned habits are sent to the model provider. Only enter non-sensitive style preferences. No chats, task records, websites, credentials or demo data. Eligible changes apply automatically and can be undone.",
              "可选。有新证据时通过本机 Codex 账户推理，可能产生费用。仅向模型服务商发送最多四条新增个人风格证据（直接反馈、确认偏好或跨任务重复选择）及对应已学习习惯，请勿输入私人信息。不发送聊天、任务记录、网页、凭据或演示数据。合格修改自动生效，可撤销。",
            )}
          </p>
          <button
            className="primary"
            disabled={!control.available}
            onClick={() =>
              edit((x) => {
                x.evolution.reflection.enabled = true;
              })
            }
          >
            {local("Agree and enable", "同意并启用")}
          </button>
        </>
      )}
      {(r.enabled || confirm) && (
        <>
          <p>
            {local(
              "With Codex selected and this tab visible, the first check runs one minute after new evidence. Automatic checks need pending evidence and run at most once every 24 hours. Manual checks and failed attempts restart the 24-hour wait.",
              "仅在选择 Codex 且页面可见时运行。首条新证据一分钟后检查，此后有待处理证据时，每 24 小时最多自动反思一次。手动反思或请求失败后，自动反思也会等待 24 小时。",
            )}
          </p>
          {!control.available && (
            <small>
              {control.suspended
                ? local(
                    "Reflection suspended. Check browser storage and other tabs before reloading.",
                    "反思已停止。请检查浏览器存储和其他标签后刷新。",
                  )
                : local(
                    "Select Codex to use reflection.",
                    "请选择 Codex 后使用反思。",
                  )}
            </small>
          )}
        </>
      )}
      {r.enabled && (
        <>
          <div className="habitBar">
            <small role="status">
              {control.running
                ? local("Reflecting…", "反思中…")
                : paused
                  ? local("Paused", "已暂停")
                  : !r.queue.length
                    ? local("No new evidence", "暂无新证据")
                    : !control.eligibility.eligible &&
                        (control.eligibility.reason === "low-recent-frequency" ||
                          control.eligibility.reason === "insufficient-new-signals")
                      ? local(
                          "Pending: " + r.queue.length + " · Learns automatically during active use",
                          "待处理：" + r.queue.length + " · 日常频繁使用时自动整理学习",
                        )
                      : local("Pending: ", "待处理：") +
                        r.queue.length +
                        (control.suspended
                          ? ""
                          : " · " +
                            when(
                              dueAt(
                                m,
                                false,
                                control.reservedUntil,
                                control.eligibility,
                              ),
                            ))}
            </small>
            <button
              className="secondary"
              disabled={
                !control.available ||
                control.running ||
                !r.queue.length ||
                paused ||
                Date.now() < r.retry
              }
              onClick={control.run}
            >
              <RefreshCw />
              {local("Reflect now", "立即反思")}
            </button>
          </div>
          {r.last && (
            <small>
              {local("Last check: ", "上次反思：")}
              {when(r.last.at)} · {tr(r.last.result)}
              {r.last.count ? " · " + r.last.count : ""}
            </small>
          )}
          {!!r.queue.length && (
            <details>
              <summary>{local("Pending evidence", "待反思依据")}</summary>
              {r.queue.map((q) => (
                <p key={q.id}>
                  {tr(q.data.source)} · {q.data.text}
                </p>
              ))}
              <button
                className="secondary"
                onClick={() =>
                  edit((x) => {
                    x.evolution.reflection.queue = [];
                  })
                }
              >
                {local("Discard pending notes", "清空待反思证据")}
              </button>
            </details>
          )}
        </>
      )}
    </section>
  );
}
