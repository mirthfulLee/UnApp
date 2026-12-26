import { readChoices, resolveDefaults } from "./uiChoices";
import { local, tr } from "./i18n";
import { matches, type Preparation } from "./progressive";
import type { Job } from "./queue";
import type { Requests } from "./useRequests";
import { PencilLine } from "lucide-react";
import "./preparation.css";

export function PreparePanel({
  queue,
  mode,
}: {
  queue: Requests;
  mode: Job["mode"];
}) {
  const { active: d, update, drafts, temporary, drop } = queue.early;
  const pending = queue.running;
  const visible = !queue.streaming && d && pending && matches(d, pending);
  const recoverable = drafts.filter(
    (x) => x.mode === mode && !queue.jobs.some((j) => matches(x, j)),
  );
  if (!visible && !recoverable.length) return null;
  return (
    <div className="preparation" data-density={resolveDefaults(readChoices()).density}>
      {visible && (
        <section key={d.id} data-stage={d.kind}>
          <h2>
            <PencilLine size={17} />
            {d.kind === "mini"
              ? local("Start your draft", "先填写草稿")
              : local("Review search inputs", "核对查询条件")}
          </h2>
          <p role="status">
            {d.kind === "mini"
              ? local(
                  "Building the PApp. You can edit now and review before saving.",
                  "正在生成 PApp。可先编辑，完成后核对再保存。",
                )
              : local(
                  "Waiting for results. Changing inputs discards the pending results without sending another query.",
                  "等待结果中。修改条件会舍弃本次结果，不自动发起新查询。",
                )}
          </p>
          <div className="prepFields">
            {d.kind === "mini" && (
              <>
                <label>
                  {tr("布局")}
                  <select
                    className="field"
                    value={d.layout ?? ""}
                    onChange={(e) =>
                      update({
                        ...d,
                        layout:
                          (e.target.value as Preparation["layout"]) ||
                          undefined,
                      })
                    }
                  >
                    <option value="">
                      {local("Use app default", "使用应用默认值")}
                    </option>
                    <option value="cards">{tr("卡片")}</option>
                    <option value="table">{tr("表格")}</option>
                  </select>
                </label>
                <label>
                  {tr("排序")}
                  <select
                    className="field"
                    value={d.order ?? ""}
                    onChange={(e) =>
                      update({
                        ...d,
                        order:
                          (e.target.value as Preparation["order"]) || undefined,
                      })
                    }
                  >
                    <option value="">
                      {local("Use app default", "使用应用默认值")}
                    </option>
                    {(["最新录入", "最早录入", "首列升序"] as const).map(
                      (x) => (
                        <option key={x} value={x}>
                          {tr(x)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              </>
            )}
            {d.fields.map((f, i) => (
              <label key={i}>
                {f.label}
                <input
                  className="field"
                  value={f.value}
                  type={f.type === "date" ? "date" : "text"}
                  autoComplete="off"
                  maxLength={d.kind === "repos" ? 50 : 160}
                  inputMode={
                    f.type === "integer"
                      ? "numeric"
                      : f.type === "text"
                        ? "text"
                        : "decimal"
                  }
                  onChange={(e) =>
                    update({
                      ...d,
                      fields: d.fields.map((x, j) =>
                        i === j ? { ...f, value: e.target.value } : x,
                      ),
                    })
                  }
                />
              </label>
            ))}
          </div>
        </section>
      )}
      {temporary && (
        <p role="alert">
          {local(
            "Draft storage unavailable. Keep this tab open.",
            "无法存储草稿，请保留此页面。",
          )}
        </p>
      )}
      {recoverable.map((x) => (
        <section key={x.id}>
          <h2>{local("Unapplied draft", "未应用的草稿")}</h2>
          <p>{x.text}</p>
          <p>
            {[
              x.layout && tr(x.layout === "cards" ? "卡片" : "表格"),
              x.order && tr(x.order),
              ...x.fields
                .filter((f) => f.value)
                .map((f) => f.label + " · " + f.value),
            ]
              .filter(Boolean)
              .join(" / ")}
          </p>
          <button
            className="secondary"
            disabled={!!queue.jobs.length}
            onClick={() => queue.retryDraft(x)}
          >
            {local("Retry with draft", "带草稿重试")}
          </button>
          <button className="secondary" onClick={() => drop(x.id)}>
            {local("Discard draft", "丢弃草稿")}
          </button>
        </section>
      ))}
    </div>
  );
}
