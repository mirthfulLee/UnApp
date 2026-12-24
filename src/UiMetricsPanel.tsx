import { useEffect, useState } from "react";
import { local, locale } from "./i18n";
import {
  clearUi,
  readUi,
  subscribeUi,
  sumUi,
  uiPaths,
  uiStages,
} from "./uiMetrics";

const paths = {
  get reopen() {
    return local("Reopen", "重开");
  },
  get semantic() {
    return local("Semantic match", "语义匹配");
  },
  get cache() {
    return local("Cache hit", "命中缓存");
  },
  get compose() {
    return local("Compose", "本地组合");
  },
  get edit() {
    return local("Edit", "本地修改");
  },
  get model() {
    return local("Model", "模型生成");
  },
  get demo() {
    return local("Demo", "演示");
  },
  get error() {
    return local("Incomplete", "未完成");
  },
};
const stages = {
  get queue() {
    return local("Queue", "排队");
  },
  get route() {
    return local("Route", "路由");
  },
  get model() {
    return local("Model", "模型");
  },
  get apply() {
    return local("Apply", "应用");
  },
  get render() {
    return local("Render", "渲染");
  },
};
const getUnknown = () => local("Unknown", "未知");
const fmt = {
  format: (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n),
};
type Totals = ReturnType<typeof sumUi>;
export function tokenLabel(row: Totals) {
  return row.unknown ? getUnknown() : fmt.format(row.input + row.output);
}
function Breakdown({ row }: { row: Totals }) {
  const {
    operations,
    requests,
    unknown: missing,
    input,
    output,
    cached,
    missingCached,
    time,
    firstOpMs,
    firstOpCount,
    firstBindMs,
    firstBindCount,
    commitMs,
    commitCount,
    opCount,
  } = row;
  const hasStreamMetrics =
    (firstOpCount ?? 0) > 0 ||
    (firstBindCount ?? 0) > 0 ||
    (commitCount ?? 0) > 0 ||
    (opCount ?? 0) > 0;
  return (
    <>
      <p>
        {local("Operations", "操作")} {operations} ·{" "}
        {local("Model requests", "模型请求")} {requests} ·{" "}
        {local("Tokens", "Token")} {tokenLabel(row)}
      </p>
      {requests > 0 && (
        <>
          {missing > 0 && (
            <p>
              {local("Requests with unknown usage", "用量未知的请求")} {missing}
            </p>
          )}
          {requests > missing && (
            <p>
              {local("Measured requests", "有实测数据的请求")}{" "}
              {requests - missing} · {local("Input", "输入")}{" "}
              {fmt.format(input)} ({local("of which cached", "其中缓存")}{" "}
              {missingCached ? getUnknown() : fmt.format(cached)}) ·{" "}
              {local("Output", "输出")} {fmt.format(output)}
            </p>
          )}
        </>
      )}
      <p>
        {local("Mean per operation", "单次平均")}{" "}
        {fmt.format(
          Object.values(time).reduce((a, b) => a + b, 0) / operations,
        )}{" "}
        ms
        <br />
        {uiStages
          .map(
            (stage) =>
              stages[stage] +
              " " +
              fmt.format(time[stage] / operations) +
              " ms",
          )
          .join(" · ")}
      </p>
      {hasStreamMetrics && (
        <p data-stream-metrics="1">
          {local("Streaming", "流式分段")}:{" "}
          {[
            (firstOpCount ?? 0) > 0 &&
              `${local("First Op", "首帧 Op")} ${fmt.format((firstOpMs ?? 0) / firstOpCount!)} ms`,
            (firstBindCount ?? 0) > 0 &&
              `${local("First Bind", "首数据绑定")} ${fmt.format((firstBindMs ?? 0) / firstBindCount!)} ms`,
            (commitCount ?? 0) > 0 &&
              `${local("Commit", "定型 Commit")} ${fmt.format((commitMs ?? 0) / commitCount!)} ms`,
            (opCount ?? 0) > 0 &&
              `${local("Ops", "流式帧")} ${fmt.format(opCount!)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </>
  );
}

export function UiMetricsPanel() {
  const [summary, setSummary] = useState(readUi);
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      subscribeUi(() => {
        setSummary(readUi());
        setFailed(false);
      }),
    [],
  );
  const total = sumUi(summary ?? {});
  return (
    <section style={{ overflowWrap: "anywhere" }}>
      <h3>{local("UI speed & tokens", "界面速度与 Token")}</h3>
      <p>
        {local(
          "Only totals for this PA in this browser are saved. Token counts come from Codex, without estimates. Local actions without a model request use zero tokens.",
          "仅在此浏览器保存当前 PA 的汇总。Token 取自 Codex 实测，不估算。未请求模型计为零。",
        )}
      </p>
      {!summary ? (
        <p role="status">
          {local("Local storage unavailable.", "本地存储不可用。")}
        </p>
      ) : total.operations ? (
        <>
          <Breakdown row={total} />
          {uiPaths.map((path) => {
            const row = summary[path];
            return row?.operations ? (
              <details key={path}>
                <summary style={{ cursor: "pointer" }}>
                  {paths[path]} · {row.operations} · {tokenLabel(row)}{" "}
                  {local("tokens", "Token")}
                </summary>
                <Breakdown row={row} />
              </details>
            ) : null;
          })}
        </>
      ) : (
        <p role="status">{local("No measurements yet.", "暂无统计。")}</p>
      )}
      <button
        type="button"
        className="secondary"
        onClick={() => setFailed(!clearUi())}
      >
        {local("Clear UI statistics", "清除界面统计")}
      </button>
      {failed && (
        <p role="alert">
          {local("Could not clear statistics.", "无法清除统计。")}
        </p>
      )}
    </section>
  );
}
