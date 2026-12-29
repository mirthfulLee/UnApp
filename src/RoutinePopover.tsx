import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  LoaderCircle,
  Pause,
  RefreshCw,
} from "lucide-react";
import { getLanguage, local } from "./i18n";
import type { Task, Workspace } from "./model";
import {
  computeNextRoutineRunAt,
  formatRoutineCadence,
  type RoutineCadence,
  type RoutineConfigInput,
  type TaskRoutine,
} from "./routines";
import { configureTaskRoutine, runTaskRoutineNow } from "./routinesClient";
import { storageController } from "./storage/index";
import { Modal } from "./ui";
import { displayName } from "./workspace";
import "./routinePopover.css";

type FrequencyMode = "off" | "interval_hours" | "daily" | "weekdays" | "weekly";

const INTERVAL_PRESETS = [2, 6, 12, 24] as const;

const WEEKDAY_CHIPS_ZH = [
  { dow: 1, label: "周一" },
  { dow: 2, label: "周二" },
  { dow: 3, label: "周三" },
  { dow: 4, label: "周四" },
  { dow: 5, label: "周五" },
  { dow: 6, label: "周六" },
  { dow: 0, label: "周日" },
] as const;

const WEEKDAY_CHIPS_EN = [
  { dow: 1, label: "Mon" },
  { dow: 2, label: "Tue" },
  { dow: 3, label: "Wed" },
  { dow: 4, label: "Thu" },
  { dow: 5, label: "Fri" },
  { dow: 6, label: "Sat" },
  { dow: 0, label: "Sun" },
] as const;

function resolveBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  try {
    return d.toLocaleString(getLanguage() === "zh" ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export type RoutinePopoverProps = {
  task: Task;
  workspace: Workspace;
  onRoutineSaved: (taskId: string, routine: TaskRoutine | null) => void;
  onRoutineTaskUpdated: (updatedTask: Task, routine: TaskRoutine) => void;
  close: () => void;
};

export function RoutinePopover({
  task,
  workspace,
  onRoutineSaved,
  onRoutineTaskUpdated,
  close,
}: RoutinePopoverProps) {
  const lang = getLanguage() === "zh" ? "zh" : "en";
  const existing = task.routine;

  const [mode, setMode] = useState<FrequencyMode>(() =>
    !existing || !existing.enabled ? (existing ? existing.cadence.kind : "daily") : existing.cadence.kind,
  );
  const [enabled, setEnabled] = useState<boolean>(() =>
    existing ? existing.enabled : true,
  );
  const [hours, setHours] = useState<number>(() =>
    existing?.cadence.kind === "interval_hours" ? existing.cadence.hours : 6,
  );
  const [time, setTime] = useState<string>(() =>
    existing?.cadence && "time" in existing.cadence
      ? existing.cadence.time
      : "08:30",
  );
  const [dayOfWeek, setDayOfWeek] = useState<number>(() =>
    existing?.cadence.kind === "weekly" ? existing.cadence.dayOfWeek : 1,
  );
  const [condition, setCondition] = useState<string>(
    () => existing?.condition ?? "",
  );
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "neutral" | "error";
    text: string;
  } | null>(null);

  const buildCadence = (): RoutineCadence => {
    if (mode === "interval_hours") {
      return {
        kind: "interval_hours",
        hours: Math.max(1, Math.min(168, Math.trunc(hours) || 6)),
      };
    }
    const cleanTime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(time) ? time : "08:30";
    if (mode === "weekdays") return { kind: "weekdays", time: cleanTime };
    if (mode === "weekly") {
      return { kind: "weekly", dayOfWeek, time: cleanTime };
    }
    return { kind: "daily", time: cleanTime };
  };

  const ensureWorkspacePersisted = async () => {
    if (storageController.snapshot.mode === "server") {
      await storageController.persistWorkspace(workspace);
    }
  };

  const handleSave = async () => {
    if (saving || checking) return;
    setSaving(true);
    setFeedback(null);
    try {
      await ensureWorkspacePersisted();
      if (mode === "off") {
        await configureTaskRoutine(task.id, null);
        onRoutineSaved(task.id, null);
        close();
        return;
      }
      const cadence = buildCadence();
      const tz = existing?.timezone || resolveBrowserTimezone();
      const cleanCond = condition.trim();
      const payload: RoutineConfigInput = {
        enabled,
        cadence,
        timezone: tz,
        condition: cleanCond || null,
        intentPrompt:
          existing?.intentPrompt ||
          displayName(task).slice(0, 320),
      };
      try {
        const res = await configureTaskRoutine(task.id, payload);
        onRoutineSaved(task.id, res.routine);
      } catch {
        // Fallback optimistic save if offline / browser-only storage
        const optimistic: TaskRoutine = {
          ...(existing ?? {}),
          enabled,
          cadence,
          timezone: tz,
          ...(cleanCond ? { condition: cleanCond } : {}),
          nextRunAt: computeNextRoutineRunAt(cadence, new Date(), tz),
        };
        if (!cleanCond) delete optimistic.condition;
        onRoutineSaved(task.id, optimistic);
      }
      close();
    } catch (err) {
      setFeedback({
        tone: "error",
        text:
          err instanceof Error
            ? err.message
            : local("Could not save auto-update settings.", "保存自动更新设置失败。"),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTurnOff = async () => {
    if (saving || checking) return;
    setSaving(true);
    setFeedback(null);
    try {
      await ensureWorkspacePersisted();
      await configureTaskRoutine(task.id, null).catch(() => null);
      onRoutineSaved(task.id, null);
      close();
    } finally {
      setSaving(false);
    }
  };

  const handleCheckNow = async () => {
    if (saving || checking) return;
    setChecking(true);
    setFeedback(null);
    try {
      await ensureWorkspacePersisted();
      // If routine isn't saved on server yet, configure it first before running
      if (!existing && mode !== "off") {
        const cadence = buildCadence();
        const tz = resolveBrowserTimezone();
        const cleanCond = condition.trim();
        const cfg = await configureTaskRoutine(task.id, {
          enabled: true,
          cadence,
          timezone: tz,
          condition: cleanCond || null,
          intentPrompt: displayName(task).slice(0, 320),
        });
        if (cfg.routine) onRoutineSaved(task.id, cfg.routine);
      }
      const res = await runTaskRoutineNow(task.id);
      if (res.outcome === "updated") {
        onRoutineTaskUpdated(res.task, res.routine);
        setFeedback({
          tone: "ok",
          text: res.digest
            ? local(`Canvas updated · ${res.digest}`, `已更新画布 · ${res.digest}`)
            : local("Canvas updated", "已更新画布"),
        });
      } else if (res.outcome === "no_change") {
        onRoutineSaved(task.id, res.routine);
        setFeedback({
          tone: "neutral",
          text: local(
            "No new changes — skipped update",
            "暂无新变化，已跳过更新",
          ),
        });
      } else if (res.outcome === "waiting_approval") {
        onRoutineSaved(task.id, res.routine);
        setFeedback({
          tone: "neutral",
          text:
            res.digest ||
            local(
              "Needs your confirmation before continuing",
              "需要你的确认后才能继续",
            ),
        });
      } else {
        onRoutineSaved(task.id, res.routine);
        setFeedback({
          tone: "error",
          text:
            res.digest ||
            local("Update check failed.", "本次检查未能完成。"),
        });
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text:
          err instanceof Error
            ? err.message
            : local("Check failed.", "检查更新失败。"),
      });
    } finally {
      setChecking(false);
    }
  };

  const weekdayChips = lang === "zh" ? WEEKDAY_CHIPS_ZH : WEEKDAY_CHIPS_EN;
  const freqOptions: Array<{ id: FrequencyMode; label: string }> = [
    { id: "off", label: local("Off", "关闭") },
    { id: "interval_hours", label: local("Every few hours", "每几小时") },
    { id: "daily", label: local("Daily", "每天") },
    { id: "weekdays", label: local("Weekdays", "工作日") },
    { id: "weekly", label: local("Weekly", "每周") },
  ];

  return (
    <Modal
      title={local("Auto-update", "自动更新")}
      kind="routineModal"
      close={close}
    >
      <div className="routineDialogBody" data-routine-popover="">
        <p className="routineDialogSub">
          {local(
            `Keep "${displayName(task)}" up to date in place — only refreshes when there is something new.`,
            `原地保持「${displayName(task)}」为最新状态，仅在有新变化或满足条件时更新画布。`,
          )}
        </p>

        {existing && (
          <div className="routineStatusBanner" data-routine-status-summary="">
            <div className="routineStatusTop">
              <span className="routineStatusChip">
                {!existing.enabled ? (
                  <Pause size={12} />
                ) : existing.condition ? (
                  <Eye size={12} />
                ) : (
                  <RefreshCw size={12} />
                )}
                <span>
                  {existing.enabled
                    ? formatRoutineCadence(existing.cadence, lang)
                    : local("Paused", "已暂停")}
                </span>
              </span>
              {existing.nextRunAt && existing.enabled && (
                <small>
                  <Clock size={11} />
                  {local("Next:", "下次：")} {formatShortTime(existing.nextRunAt)}
                </small>
              )}
            </div>
            {(existing.lastCheckedAt || existing.lastChangeDigest) && (
              <div className="routineStatusMeta">
                {existing.lastCheckedAt && (
                  <span>
                    {local("Last checked:", "上次检查：")}{" "}
                    {formatShortTime(existing.lastCheckedAt)}
                  </span>
                )}
                {existing.lastChangeDigest && (
                  <span className="routineStatusDigest">
                    {existing.lastChangeDigest}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="routineSection">
          <span className="routineLabel">
            {local("Frequency", "更新频率")}
          </span>
          <div className="routineChipRow" role="radiogroup" aria-label={local("Frequency", "更新频率")}>
            {freqOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={mode === opt.id}
                className={mode === opt.id ? "routineChip on" : "routineChip"}
                data-routine-mode={opt.id}
                onClick={() => {
                  setMode(opt.id);
                  if (opt.id !== "off") setEnabled(true);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {mode === "interval_hours" && (
          <div className="routineSection">
            <span className="routineLabel">
              {local("Interval", "检查间隔")}
            </span>
            <div className="routineChipRow">
              {INTERVAL_PRESETS.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={hours === h ? "routineChip on" : "routineChip"}
                  data-routine-hours={String(h)}
                  onClick={() => setHours(h)}
                >
                  {lang === "zh" ? `每 ${h} 小时` : `Every ${h}h`}
                </button>
              ))}
            </div>
          </div>
        )}

        {(mode === "daily" || mode === "weekdays" || mode === "weekly") && (
          <div className="routineSection routineTimeRow">
            <label className="routineLabel" htmlFor="routine-time-input">
              {local("Time", "更新时间")}
            </label>
            <input
              id="routine-time-input"
              type="time"
              className="routineTimeInput"
              data-routine-time=""
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </div>
        )}

        {mode === "weekly" && (
          <div className="routineSection">
            <span className="routineLabel">
              {local("Day of week", "星期")}
            </span>
            <div className="routineChipRow">
              {weekdayChips.map((d) => (
                <button
                  key={d.dow}
                  type="button"
                  className={dayOfWeek === d.dow ? "routineChip on" : "routineChip"}
                  data-routine-dow={String(d.dow)}
                  onClick={() => setDayOfWeek(d.dow)}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {mode !== "off" && (
          <div className="routineSection">
            <label className="routineLabel" htmlFor="routine-condition-input">
              {local("Condition watcher (optional)", "条件触发与提醒（可选）")}
            </label>
            <input
              id="routine-condition-input"
              type="text"
              className="routineConditionInput"
              data-routine-condition=""
              maxLength={240}
              value={condition}
              placeholder={local(
                "Only update & notify when… (optional)",
                "仅在满足条件或有新变化时更新并提醒（可选）",
              )}
              onChange={(e) => setCondition(e.target.value)}
            />
          </div>
        )}

        {feedback && (
          <div
            className={`routineFeedback tone-${feedback.tone}`}
            role="status"
            data-routine-check-feedback=""
          >
            {feedback.tone === "ok" ? (
              <CheckCircle2 size={14} />
            ) : feedback.tone === "error" ? (
              <AlertCircle size={14} />
            ) : (
              <RefreshCw size={14} />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="routineFooter">
          <div className="routineFooterLeft">
            {(existing || mode !== "off") && (
              <button
                type="button"
                className="secondary routineCheckBtn"
                data-routine-check-now=""
                disabled={checking || saving}
                onClick={() => void handleCheckNow()}
              >
                {checking ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <RefreshCw size={14} />
                )}
                <span>
                  {checking
                    ? local("Checking…", "正在检查…")
                    : local("Check now", "立即检查一次")}
                </span>
              </button>
            )}
            {existing && (
              <button
                type="button"
                className="routineOffLink"
                data-routine-turn-off=""
                disabled={saving || checking}
                onClick={() => void handleTurnOff()}
              >
                {local("Turn off", "关闭")}
              </button>
            )}
          </div>
          <div className="routineFooterRight">
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={close}
            >
              {local("Cancel", "取消")}
            </button>
            <button
              type="button"
              className="primary"
              data-routine-save=""
              disabled={saving || checking}
              onClick={() => void handleSave()}
            >
              {saving ? local("Saving…", "保存中…") : local("Save", "保存")}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
