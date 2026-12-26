import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  LoaderCircle,
  RotateCw,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { local } from "./i18n";
import type { PAppBuildingStageEntry, PAppBuildingState, Task } from "./model";
import { displayName } from "./workspace";
import "./pappBuilding.css";

function formatElapsed(ms: number): string {
  const clamped = Math.max(0, ms);
  return `${(clamped / 1000).toFixed(1)}s`;
}

export function PAppBuildingStage({
  task,
  building,
  liveStages,
  isActivelyRunning,
  isQueued,
  onStop,
  onRetry,
  onDelete,
}: {
  task: Task;
  building: PAppBuildingState;
  liveStages?: readonly PAppBuildingStageEntry[];
  isActivelyRunning: boolean;
  isQueued: boolean;
  onStop?: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const isError =
    building.status === "error" || (!isActivelyRunning && !isQueued);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (isError) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 200);
    return () => window.clearInterval(timer);
  }, [isError, building.startedAt]);

  const elapsedMs = Math.max(0, now - building.startedAt);
  const stages =
    liveStages && liveStages.length > 0
      ? liveStages
      : building.stages && building.stages.length > 0
        ? building.stages
        : [
            {
              stage: "understand",
              label: local(
                "Understanding request and planning services…",
                "正在理解需求并规划服务…",
              ),
              at: building.startedAt,
            },
          ];

  const errorMessage =
    building.error ||
    local(
      "Build was interrupted before completion. Retry to continue.",
      "生成在完成前已中断，点击重试即可继续。",
    );

  return (
    <section
      className="pappBuildStage"
      data-papp-building-stage={task.id}
      data-building-status={isError ? "error" : "building"}
      aria-live="polite"
      aria-busy={!isError}
    >
      <header className="pappBuildHeader">
        <div className="pappBuildTitleRow">
          <span className={"pappBuildBadge" + (isError ? " error" : "")}>
            {isError ? (
              <AlertCircle size={14} />
            ) : (
              <LoaderCircle size={14} className="spin" />
            )}
            <span>
              {isError
                ? local("Build failed", "生成未完成")
                : isQueued && !isActivelyRunning
                  ? local("Queued", "排队中")
                  : local("Building PApp", "正在构建 PApp")}
            </span>
          </span>
          {!isError && (
            <span className="pappBuildElapsed" data-building-elapsed="">
              {formatElapsed(elapsedMs)}
            </span>
          )}
          {!isError && isActivelyRunning && onStop && (
            <button
              type="button"
              className="secondary pappBuildStopBtn"
              data-building-stop=""
              onClick={onStop}
            >
              <Square size={12} fill="currentColor" />
              {local("Stop", "停止")}
            </button>
          )}
        </div>
        <h1 className="pappBuildTitle">{displayName(task)}</h1>
        <div className="pappBuildPromptPill" data-building-prompt="">
          <Sparkles size={13} />
          <span>{building.prompt}</span>
        </div>
      </header>

      {isError ? (
        <div className="pappBuildErrorCard" role="alert" data-building-error="">
          <div className="pappBuildErrorBody">
            <AlertCircle size={18} />
            <div>
              <strong>
                {local("Could not build this PApp", "暂时无法完成此次 PApp 构建")}
              </strong>
              <p>{errorMessage}</p>
            </div>
          </div>
          <div className="pappBuildErrorActions">
            <button
              type="button"
              className="primary"
              data-building-retry=""
              onClick={onRetry}
            >
              <RotateCw size={14} />
              {local("Retry", "重试")}
            </button>
            <button
              type="button"
              className="secondary"
              data-building-dismiss=""
              onClick={onDelete}
            >
              <Trash2 size={14} />
              {local("Delete PApp", "删除此 PApp")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <ol className="pappBuildSteps" data-building-steps="">
            {stages.map((entry, idx) => {
              const isLast = idx === stages.length - 1;
              const stepStatus = isLast ? "active" : "done";
              return (
                <li
                  key={`${entry.stage}:${idx}`}
                  className={"pappBuildStep " + stepStatus}
                  data-building-step={entry.stage}
                  data-step-status={stepStatus}
                >
                  <span className="pappBuildStepIcon" aria-hidden="true">
                    {isLast ? (
                      <LoaderCircle size={13} className="spin" />
                    ) : (
                      <Check size={13} />
                    )}
                  </span>
                  <span className="pappBuildStepLabel">{entry.label}</span>
                </li>
              );
            })}
          </ol>

          <div className="pappBuildSkeleton" aria-hidden="true">
            <div className="pappSkHero">
              <div className="pappSkLine w40" />
              <div className="pappSkLine w80" />
              <div className="pappSkPills">
                <span className="pappSkPill" />
                <span className="pappSkPill" />
                <span className="pappSkPill" />
              </div>
            </div>
            <div className="pappSkGrid">
              <div className="pappSkCard">
                <div className="pappSkLine w60" />
                <div className="pappSkLine w90" />
                <div className="pappSkLine w50" />
              </div>
              <div className="pappSkCard">
                <div className="pappSkLine w55" />
                <div className="pappSkLine w85" />
                <div className="pappSkLine w45" />
              </div>
              <div className="pappSkCard">
                <div className="pappSkLine w65" />
                <div className="pappSkLine w80" />
                <div className="pappSkLine w50" />
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
