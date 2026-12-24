import { rationale } from "./routing";
import { Check, Users } from "lucide-react";
import { local as l } from "./i18n";
import { skills } from "./identity";
import { budget, cost } from "./coordinate";
import type { Checkpoint } from "./collaboration";

export function Progress({
  state: c,
  paused,
  retry,
  cancel,
  blocked,
}: {
  state: Checkpoint;
  paused: boolean;
  retry: (i: number) => void;
  cancel: () => void;
  blocked: boolean;
}) {
  const steps = c.plan?.steps ?? [];
  const labels = [
    l("Plan", "规划"),
    ...steps.map(
      (s, i) =>
        i +
        1 +
        " · " +
        s.pa +
        " / " +
        skills[s.skill] +
        (s.after.length ? " ← " + s.after.join(", ") : ""),
    ),
    ...(steps.length ? [l("Synthesis", "汇总")] : []),
  ];
  return (
    <section className="coord" aria-live="polite">
      <div>
        <Users size={15} />
        <b>{l("Read-only", "只读协作")}</b> · Codex {cost(c)}/{budget}
        <button onClick={cancel}>{l("Cancel run", "取消协作")}</button>
      </div>
      {c.advice && <p className="routingNote">{rationale(c.advice)}</p>}
      {labels.map((label, i) => {
        const failed = paused && c.failed.includes(i);
        return (
          <div key={i} className={failed ? "rejected" : ""}>
            <span>{label}</span>
            {failed ? (
              <>
                <b>{l("Failed", "失败")}</b>
                {c.attempts[i] < 2 && cost(c) < budget ? (
                  <button
                    className="secondary"
                    disabled={blocked}
                    onClick={() => retry(i)}
                  >
                    {l("Retry", "重试")} · {label}
                  </button>
                ) : (
                  l("Limit reached", "次数已用完")
                )}
              </>
            ) : c.pending.includes(i) ? (
              l("Running…", "执行中…")
            ) : c.failed.includes(i) ? (
              l("Failed", "失败")
            ) : c.attempts[i] ? (
              <Check size={16} />
            ) : (
              l("Waiting", "等待中")
            )}
          </div>
        );
      })}
      {paused && c.failed.length > 0 && (
        <small>
          {c.problem ??
            l(
              "Interrupted. Only retry after checking provider usage.",
              "已中断，核对用量后再重试。",
            )}
        </small>
      )}
    </section>
  );
}
