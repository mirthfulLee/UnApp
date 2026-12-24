import { useEffect, useState } from "react";
import { Pause, Play, RotateCcw, ShieldCheck, Sparkles, Undo2 } from "lucide-react";
import { extensions } from "./extensions/index";
import { clearTemplates } from "./templates";
import { local, locale } from "./i18n";
import { Modal } from "./ui";
import {
  MAX_CORRECTION_TRACES,
  summarizeHarnessSurface,
  type HarnessEvolutionState,
  type HarnessLedgerEntry,
} from "./harness/index";
import "./harnessPanel.css";

const formatTimestamp = (iso: string) => {
  try {
    return new Date(iso).toLocaleString(locale, { hour12: false });
  } catch {
    return iso;
  }
};
const safeClearTemplates = () => {
  try {
    clearTemplates();
  } catch {
    /* ignore */
  }
};

export function HarnessPanel({ close }: { close: () => void }) {
  const harness = extensions.getHarness();
  const [state, setState] = useState<HarnessEvolutionState | null>(
    () => harness?.getState() ?? null,
  );
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!harness) return;
    setState(harness.getState());
    return harness.subscribe(() => setState(harness.getState()));
  }, [harness]);

  if (!harness || !state) {
    return (
      <Modal
        title={local("Harness evolution", "Harness 自演化")}
        kind="harnessModal"
        close={close}
      >
        <p>
          {local(
            "Harness evolution extension is disabled.",
            "Harness 自演化扩展未启用。",
          )}
        </p>
      </Modal>
    );
  }

  const summary = summarizeHarnessSurface(state.effectiveSpec);
  const activeCount = state.ledger.filter((e) => e.status === "active").length;
  const orderedLedger = [...state.ledger].reverse();
  const isBaseline =
    summary.archetypeCueRules +
      summary.toolGuidance +
      summary.userRecipes +
      summary.navigationDefaults +
      summary.bindingDefaults ===
    0;

  const handleRunReplay = () => {
    const res = harness.runEvolution({ manual: true });
    if (res.accepted.length > 0) {
      safeClearTemplates();
      setNotice(
        local(
          `Shadow Replay verified and applied ${res.accepted.length} proposal(s) (${res.rejected.length} rejected).`,
          `Shadow Replay 已验证并生效 ${res.accepted.length} 条演化提案（拒绝 ${res.rejected.length} 条）。`,
        ),
      );
    } else if (res.rejected.length > 0) {
      setNotice(
        local(
          `Shadow Replay rejected ${res.rejected.length} proposal(s); live harness unchanged.`,
          `Shadow Replay 拒绝了 ${res.rejected.length} 条提案，当前运行态未受影响。`,
        ),
      );
    } else {
      setNotice(
        local(
          "No new repeated correction patterns ready for promotion yet (requires >= 2 consistent traces).",
          "暂无达到提炼阈值的新重复修正模式（需至少 2 条一致修正轨迹）。",
        ),
      );
    }
  };

  const handleForget = (entry: HarnessLedgerEntry) => {
    harness.forget(entry.entryId);
    safeClearTemplates();
    setNotice(
      local(
        `Forgotten "${entry.cue}" and rebuilt harness deterministically from baseline.`,
        `已撤回「${entry.cue}」并从基线确定性重建生效规则。`,
      ),
    );
  };

  const handleTogglePause = () => {
    const nextPaused = !state.paused;
    harness.setPaused(nextPaused);
    setNotice(
      nextPaused
        ? local(
            "Automatic evolution paused. Active rules remain effective.",
            "已暂停自动演化，当前已生效规则仍继续工作。",
          )
        : local("Automatic evolution resumed.", "已恢复自动演化。"),
    );
  };

  const handleReset = () => {
    harness.reset();
    safeClearTemplates();
    setNotice(
      local(
        "Restored factory baseline Harness (L1/L2 cleared).",
        "已恢复出厂基线 Harness（L1/L2 演化规则已清空）。",
      ),
    );
  };

  const stats: Array<[string, string | number, Record<string, string>?]> = [
    [
      local("Status", "运行状态"),
      state.paused ? local("Paused", "已暂停") : local("Active", "运行中"),
      { "data-harness-paused": String(state.paused) },
    ],
    [
      local("Active evolutions", "生效演化条目"),
      activeCount,
      { "data-harness-active-count": String(activeCount) },
    ],
    [
      local("L1 rules / guidance", "L1 规则 / 引导"),
      `${summary.archetypeCueRules} / ${summary.toolGuidance}`,
    ],
    [
      local("L2 recipes / nav", "L2 配方 / 流转"),
      `${summary.userRecipes} / ${summary.navigationDefaults}`,
    ],
    [
      local("Structural traces", "结构修正轨迹"),
      `${state.traces.length} / ${MAX_CORRECTION_TRACES}`,
      { "data-harness-trace-count": String(state.traces.length) },
    ],
  ];
  const statusLabels = {
    active: local("Active", "生效中"),
    forgotten: local("Forgotten", "已撤回"),
    rejected: local("Rejected", "已拒绝"),
  };

  return (
    <Modal
      title={local(
        "Harness evolution · Shadow Replay",
        "Harness 自演化 · Shadow Replay 账本",
      )}
      kind="harnessModal"
      close={close}
    >
      <div className="harnessWrap" data-harness-panel="true">
        <div className="harnessSummary">
          {stats.map(([label, value, attrs]) => (
            <div className="harnessStat" key={label}>
              <small>{label}</small>
              <strong {...attrs}>{value}</strong>
            </div>
          ))}
        </div>

        <div className="harnessActions">
          <button
            type="button"
            className="primary"
            data-harness-run="true"
            onClick={handleRunReplay}
          >
            <Sparkles size={15} />
            {local("Run Shadow Replay", "运行 Shadow Replay 演化评估")}
          </button>
          <button
            type="button"
            className="secondary"
            data-harness-pause="true"
            onClick={handleTogglePause}
          >
            {state.paused ? <Play size={15} /> : <Pause size={15} />}
            {state.paused
              ? local("Resume evolution", "恢复演化")
              : local("Pause evolution", "暂停演化")}
          </button>
          <button
            type="button"
            className="secondary"
            data-harness-reset="true"
            onClick={handleReset}
          >
            <RotateCcw size={15} />
            {local("Restore factory baseline", "恢复出厂基线")}
          </button>
        </div>

        {notice && (
          <div className="harnessNotice" role="status" data-harness-notice="true">
            {notice}
          </div>
        )}

        <div className="harnessKernelNote">
          <ShieldCheck size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
          {local(
            "Declarative L1 + L2 surface only (omitted-is-inherited). Immutable Security Kernel locks MCP two-phase write confirmation, local-files whitelist, ViewSpec/Navigation validators, SQLite token filters, user dirty state, and blocks all L3 code execution.",
            "仅开放声明式 L1 + L2 受控表面（未提及即继承）。不可变安全内核硬锁定 MCP 两阶段写确认、local-files 白名单、视图/导航校验器、SQLite 令牌过滤与用户 dirty 状态，禁止任何 L3 可执行代码。",
          )}
        </div>

        <section className="harnessSection" data-harness-surface="true">
          <h3>{local("Active L1 / L2 Surface", "当前生效的 L1 / L2 表面规则")}</h3>
          {isBaseline ? (
            <small>
              {local(
                "Factory baseline active. Repeat a layout, field, or navigation adjustment across tasks, then run Shadow Replay.",
                "当前为出厂基线。在连续任务中重复调整布局、字段或详情打开方式后，可运行 Shadow Replay 自动提炼规则。",
              )}
            </small>
          ) : (
            <div className="harnessRuleList">
              {state.effectiveSpec.l1.archetypeCueRules.map((rule) => (
                <div
                  key={rule.id}
                  className="harnessRuleItem"
                  data-harness-rule={rule.id}
                >
                  <strong>
                    L1 · {rule.cue} ({rule.targetArchetype})
                  </strong>
                  <div className="harnessMeta">
                    {rule.defaultLayout && (
                      <span>
                        {local("Layout:", "默认布局：")} {rule.defaultLayout}
                      </span>
                    )}
                    {rule.defaultDelta?.length ? (
                      <span>
                        {local("Delta ops:", "默认增量：")} {rule.defaultDelta.length}
                      </span>
                    ) : null}
                    <span>
                      {local("Keywords:", "触发词：")} {rule.keywords.join(", ")}
                    </span>
                  </div>
                </div>
              ))}
              {Object.entries(state.effectiveSpec.l2.navigationDefaults).map(
                ([archId, navRule]) =>
                  navRule && (
                    <div
                      key={"nav-" + archId}
                      className="harnessRuleItem"
                      data-harness-nav-default={archId}
                    >
                      <strong>
                        L2 Navigation · {archId} → {navRule.openItemMode}
                      </strong>
                    </div>
                  ),
              )}
              {state.effectiveSpec.l2.userRecipes.map((rec) => (
                <div key={rec.id} className="harnessRuleItem">
                  <strong>
                    L2 Recipe · {rec.cue} ({rec.selection.id})
                  </strong>
                </div>
              ))}
              {state.effectiveSpec.l1.toolGuidance.map((g) => (
                <div key={g.id} className="harnessRuleItem">
                  <strong>L1 Guidance ({g.scope})</strong>
                  <span>{g.hint}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="harnessSection" data-harness-ledger="true">
          <h3>
            {local("Harness Ledger", "演化账本")} ({state.ledger.length})
          </h3>
          {!orderedLedger.length ? (
            <small>{local("No ledger entries yet.", "暂无演化账本记录。")}</small>
          ) : (
            <div className="harnessLedger">
              {orderedLedger.map((entry) => (
                <article
                  key={entry.entryId}
                  className="harnessEntry"
                  data-harness-entry={entry.entryId}
                  data-harness-status={entry.status}
                >
                  <div className="harnessEntryHead">
                    <div>
                      <span className={"harnessPill " + entry.status}>
                        {statusLabels[entry.status]}
                      </span>{" "}
                      <strong data-harness-cue="">{entry.cue}</strong>
                    </div>
                    {entry.status === "active" && (
                      <button
                        type="button"
                        className="secondary"
                        data-harness-forget={entry.entryId}
                        onClick={() => handleForget(entry)}
                      >
                        <Undo2 size={14} />
                        {local("Forget", "撤回")}
                      </button>
                    )}
                  </div>
                  <div data-harness-lesson="">{entry.lesson}</div>
                  <div className="harnessMeta" data-harness-evidence="">
                    <span>{entry.evidence.summary}</span>
                    <span>
                      {local("Probe:", "沙箱验证：")}{" "}
                      {entry.probeSummary.passed
                        ? local(
                            `PASS (-${entry.probeSummary.stepReduction} steps, ${entry.probeSummary.improvedSamples}/${entry.probeSummary.testedSamples} improved, 0 regressed)`,
                            `通过（减少 ${entry.probeSummary.stepReduction} 步修正，${entry.probeSummary.improvedSamples}/${entry.probeSummary.testedSamples} 改善，0 退化）`,
                          )
                        : `${entry.probeSummary.reason}: ${entry.probeSummary.detail}`}
                    </span>
                    <span>{formatTimestamp(entry.createdAt)}</span>
                  </div>
                  <details>
                    <summary>
                      {local(
                        "Structured Diff (omitted-is-inherited)",
                        "结构化 Diff（未提及即继承）",
                      )}
                    </summary>
                    <pre className="harnessDiffPre">
                      {JSON.stringify(entry.diff, null, 2)}
                    </pre>
                  </details>
                </article>
              ))}
            </div>
          )}
        </section>

        <details data-harness-traces="true">
          <summary>
            {local(
              `Recent structural traces (${state.traces.length}) · zero business row data`,
              `最近结构修正轨迹（${state.traces.length} 条）· 零业务记录行内容`,
            )}
          </summary>
          {!state.traces.length ? (
            <small>{local("No traces recorded yet.", "暂无轨迹记录。")}</small>
          ) : (
            <div className="harnessRuleList" style={{ marginTop: 8 }}>
              {[...state.traces]
                .reverse()
                .slice(0, 10)
                .map((trItem) => (
                  <div key={trItem.id} className="harnessRuleItem">
                    <div className="harnessMeta">
                      <strong>{trItem.archetypeId}</strong>
                      <span>{trItem.correction.kind}</span>
                      <span>
                        {trItem.initial.layout} → {trItem.outcome.finalLayout}
                      </span>
                      {trItem.outcome.addedFields?.length ? (
                        <span>
                          +{trItem.outcome.addedFields.map((f) => f.label).join(", ")}
                        </span>
                      ) : null}
                      <span>{trItem.intentCue}</span>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </details>
      </div>
    </Modal>
  );
}
