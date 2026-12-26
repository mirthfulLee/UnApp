import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Clock, RefreshCw } from "lucide-react";
import { local } from "./i18n";
import {
  fetchAgentsUsage,
  type AgentQuotaWindow,
  type AgentUsageEntry,
  type AgentsUsageSnapshot,
  type UsageRange,
} from "./protocol";
import "./agentUsage.css";

export function formatCompactTokens(count: number): string {
  const n = Math.max(0, Math.round(count || 0));
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatResetCountdown(
  resetsAt: number | null | undefined,
  now = Date.now(),
): string {
  if (!resetsAt || !Number.isFinite(resetsAt)) return "";
  const diffMs = resetsAt - now;
  if (diffMs <= 60_000) {
    return local("Resets soon", "即将重置");
  }
  const totalMinutes = Math.round(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) {
    return hours > 0
      ? local(`Resets in ${days}d ${hours}h`, `${days}天${hours}小时后重置`)
      : local(`Resets in ${days}d`, `${days}天后重置`);
  }
  if (hours > 0) {
    return mins > 0
      ? local(`Resets in ${hours}h ${mins}m`, `${hours}小时${mins}分后重置`)
      : local(`Resets in ${hours}h`, `${hours}小时后重置`);
  }
  return local(`Resets in ${mins}m`, `${mins}分钟后重置`);
}

function humanizePlanLabel(raw?: string): string {
  if (!raw) return "";
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === "prolite" || lower === "pro_lite") return "Pro Lite";
  if (lower === "plus") return "Plus";
  if (lower === "pro") return "Pro";
  if (lower === "max") return "Max";
  if (lower === "team") return "Team";
  if (lower === "enterprise") return "Enterprise";
  if (lower === "free") return "Free";
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatWindowLabel(win: AgentQuotaWindow): string {
  const raw = win.label.trim();
  if (raw === "5h") return local("5-hour window", "5 小时窗口");
  if (raw === "7d") return local("Weekly window", "7 天周期");
  if (raw.endsWith("· 5h")) {
    return `${raw.slice(0, -4).trim()} · ${local("5h", "5 小时")}`;
  }
  if (raw.endsWith("· 7d")) {
    return `${raw.slice(0, -4).trim()} · ${local("7d", "7 天")}`;
  }
  return raw;
}

function usageTone(usedPercent: number): "ok" | "warn" | "danger" {
  if (usedPercent >= 90) return "danger";
  if (usedPercent >= 75) return "warn";
  return "ok";
}

function formatAgentCardName(entry: AgentUsageEntry): string {
  if (entry.agentId === "openai-compatible") {
    return local("OpenAI-Compatible", "OpenAI 兼容接口");
  }
  if (entry.agentId === "ag-ui") {
    return local("Remote Endpoint", "远程端点");
  }
  if (entry.agentId === "acp-custom") {
    return local("Custom Assistant", "自定义助手");
  }
  return entry.label || entry.agentId;
}

export function AgentUsagePanel() {
  const [range, setRange] = useState<UsageRange>("7d");
  const [snapshot, setSnapshot] = useState<AgentsUsageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const warmupRefetchTimerRef = useRef<number | null>(null);
  const didScheduleWarmupRef = useRef(false);

  const loadUsage = useCallback(
    async (
      targetRange: UsageRange,
      opts?: { refresh?: boolean; silent?: boolean },
    ) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      if (opts?.refresh) {
        setRefreshing(true);
      } else if (!opts?.silent) {
        setLoading(true);
      }
      if (!opts?.silent) setError("");

      try {
        const res = await fetchAgentsUsage(ctrl.signal, {
          range: targetRange,
          refresh: opts?.refresh,
        });
        if (ctrl.signal.aborted) return;
        setSnapshot(res);

        // If Antigravity is available and background warm-up just kicked off,
        // silently re-read the warmed cache once after ~9s without spawning extra probes.
        const ag = res.agents.find((a) => a.agentId === "antigravity");
        if (
          !opts?.refresh &&
          !didScheduleWarmupRef.current &&
          ag?.available &&
          ag.quotaStatus === "not-reported" &&
          ag.windows.length === 0
        ) {
          didScheduleWarmupRef.current = true;
          warmupRefetchTimerRef.current = window.setTimeout(() => {
            void loadUsage(targetRange, { silent: true });
          }, 9_000);
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        if (!opts?.silent) {
          setError(
            err instanceof Error
              ? err.message
              : local("Could not load assistant usage.", "无法读取助手用量信息。"),
          );
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadUsage(range);
    return () => {
      abortRef.current?.abort();
      if (warmupRefetchTimerRef.current !== null) {
        window.clearTimeout(warmupRefetchTimerRef.current);
        warmupRefetchTimerRef.current = null;
      }
    };
  }, [range, loadUsage]);

  const agents = snapshot?.agents ?? [];
  const totalRequests = agents.reduce(
    (sum, a) => sum + (a.unappUsage.requests || 0),
    0,
  );
  const totalTokens = agents.reduce(
    (sum, a) => sum + (a.unappUsage.totalTokens || 0),
    0,
  );
  const reportedQuotaCount = agents.filter((a) => a.windows.length > 0).length;

  const ranges: ReadonlyArray<{ id: UsageRange; label: string }> = [
    { id: "today", label: local("Today", "今日") },
    { id: "7d", label: local("7 Days", "近 7 天") },
    { id: "30d", label: local("30 Days", "近 30 天") },
  ];

  return (
    <div className="usagePanel" data-agent-usage-panel="">
      <div className="rtSection">
        <div className="usageHeader">
          <div className="usageHeaderTitle">
            <h3>
              <BarChart3 size={15} />
              {local("Usage & Quotas", "用量与额度")}
            </h3>
            <p className="rtHint">
              {local(
                "Live subscription windows and local UnApp usage across your AI assistants.",
                "查看各 AI 助手的实时订阅额度窗口与 UnApp 本地调用统计。",
              )}
            </p>
          </div>
          <div className="usageHeaderControls">
            <div
              className="usageRangeGroup"
              role="group"
              aria-label={local("Time range", "统计时间范围")}
            >
              {ranges.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="usageRangePill"
                  data-usage-range={r.id}
                  aria-pressed={range === r.id}
                  disabled={refreshing}
                  onClick={() => setRange(r.id)}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary usageRefreshBtn"
              data-usage-refresh=""
              disabled={loading || refreshing}
              onClick={() => void loadUsage(range, { refresh: true })}
            >
              <RefreshCw size={13} className={refreshing ? "spin" : ""} />
              <span>{local("Refresh", "刷新")}</span>
            </button>
          </div>
        </div>

        <div className="usageSummaryStrip">
          <div className="usageSummaryMetric">
            <span>{local("UnApp requests", "UnApp 调用次数")}</span>
            <strong>{totalRequests}</strong>
          </div>
          <div className="usageSummaryMetric">
            <span>{local("UnApp tokens", "UnApp Token 用量")}</span>
            <strong>{formatCompactTokens(totalTokens)}</strong>
          </div>
          <div className="usageSummaryMetric">
            <span>{local("Live quota feeds", "已连实时额度")}</span>
            <strong>
              {reportedQuotaCount}/{agents.filter((a) => a.available).length}
            </strong>
          </div>
        </div>
      </div>

      {error && (
        <p className="rtError" role="alert">
          {error}
        </p>
      )}

      {loading && !snapshot ? (
        <div className="usageEmpty" role="status">
          {local("Checking assistant quotas & usage…", "正在读取助手额度与用量…")}
        </div>
      ) : agents.length === 0 ? (
        <div className="usageEmpty">
          {local(
            "No active AI assistants found yet. Enable an assistant under AI Assistants.",
            "暂未检测到已启用的 AI 助手，请先在「AI 助手」中启用。",
          )}
        </div>
      ) : (
        <div className="usageCards">
          {agents.map((entry) => {
            const plan = humanizePlanLabel(entry.planLabel);
            return (
              <article
                key={entry.agentId}
                className={"usageCard" + (!entry.available ? " muted" : "")}
                data-usage-agent-card={entry.agentId}
                data-quota-status={entry.quotaStatus}
              >
                <div className="usageCardHead">
                  <div className="usageCardIdentity">
                    <span
                      className={
                        "usageStatusDot" + (entry.available ? " ready" : " warn")
                      }
                      aria-hidden="true"
                    />
                    <strong>{formatAgentCardName(entry)}</strong>
                    {plan && <span className="usagePlanPill">{plan}</span>}
                  </div>
                  <span
                    className={"rtBadge" + (entry.available ? " ok" : " warn")}
                  >
                    {entry.available
                      ? local("Ready", "已就绪")
                      : local("Unavailable", "暂不可用")}
                  </span>
                </div>

                {entry.windows.length > 0 ? (
                  <div className="usageWindows">
                    {entry.windows.map((win) => {
                      const pct = Math.min(100, Math.max(0, Math.round(win.usedPercent)));
                      const tone = usageTone(pct);
                      const resetText = formatResetCountdown(win.resetsAt);
                      return (
                        <div
                          key={win.id}
                          className="usageWindowRow"
                          data-usage-window={win.id}
                          data-used-percent={String(pct)}
                        >
                          <div className="usageWindowTop">
                            <span className="usageWindowLabel">
                              {formatWindowLabel(win)}
                            </span>
                            <span className="usageWindowMeta">
                              <span
                                className={
                                  "usageWindowPct" +
                                  (tone !== "ok" ? ` ${tone}` : "")
                                }
                              >
                                {local(`${pct}% used`, `已用 ${pct}%`)}
                              </span>
                              {resetText && (
                                <span className="usageWindowReset">
                                  · {resetText}
                                </span>
                              )}
                            </span>
                          </div>
                          <div
                            className="usageBarTrack"
                            role="progressbar"
                            aria-valuenow={pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`${formatAgentCardName(entry)} ${formatWindowLabel(win)}`}
                          >
                            <div
                              className={
                                "usageBarFill" + (tone !== "ok" ? ` ${tone}` : "")
                              }
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="usageLocalOnlyNote">
                    <Clock size={12} />
                    <span>
                      {local(
                        "Tracked locally in UnApp",
                        "统计 UnApp 内调用用量",
                      )}
                    </span>
                  </p>
                )}

                <div className="usageStatsRow">
                  <div className="usageStatGroup">
                    <span className="usageStatItem">
                      {local("UnApp:", "UnApp 内：")}{" "}
                      <strong>
                        {entry.unappUsage.requests}{" "}
                        {local(
                          entry.unappUsage.requests === 1 ? "request" : "requests",
                          "次调用",
                        )}
                      </strong>
                    </span>
                    <span className="usageStatItem">
                      <strong>
                        {formatCompactTokens(entry.unappUsage.totalTokens)}
                      </strong>{" "}
                      {local("tokens", "tokens")}
                    </span>
                  </div>
                  {entry.hostCliUsage && entry.hostCliUsage.totalTokens > 0 && (
                    <span
                      className="usageHostLine"
                      data-usage-host-total={entry.agentId}
                    >
                      {local("Local CLI total", "本机总用量")}:{" "}
                      {formatCompactTokens(entry.hostCliUsage.totalTokens)}{" "}
                      {local("tokens", "tokens")} ·{" "}
                      {entry.hostCliUsage.sessions}{" "}
                      {local(
                        entry.hostCliUsage.sessions === 1 ? "session" : "sessions",
                        "次会话",
                      )}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
