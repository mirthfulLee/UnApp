import { useState, type ReactNode } from "react";
import {
  CalendarClock,
  ChevronRight,
  CirclePlus,
  GitFork,
  Mail,
  MapPinned,
  PanelsTopLeft,
  Pin,
  RefreshCw,
  Route,
  Search,
  ShoppingBag,
} from "lucide-react";
import { local, tr } from "./i18n";
import {
  active,
  blankWorkspace,
  openTask,
  type PinRefreshInterval,
  type Task,
  type Workspace,
} from "./model";
import { defaultPin, displayName, openHome, readKey } from "./workspace";
import { views, startDiscovery, type View } from "./discover";
import { getPrompts } from "./demoDesign";
import { compose, meeting, stepNames, type Step } from "./services";
import { clearTemplates } from "./templates";
import { extensions } from "./extensions/index";
import { pickHiddenBlocks, recordMiniHarnessTrace } from "./harness/trace";
import { Modal, type Update } from "./ui";
import type { Mini } from "./studio";
import type { MiniTask } from "./pinnedRefresh";

const loadPinnedRefresh = () => import("./pinnedRefresh");

const shortcuts = {
  repos: GitFork,
  web: Search,
  nav: MapPinned,
  shop: ShoppingBag,
  mail: Mail,
};

function recordPinTrace(cur: Mini, kind: "app" | "task" | "view") {
  const h = extensions.getHarness();
  if (!h) return;
  const spec = cur.surface?.[1]?.updateComponents?.components?.[0]?.spec;
  const finalLayout = cur.layout ?? spec?.layout ?? "cards";
  const hidden = pickHiddenBlocks((cur as { hidden?: string[] }).hidden);
  recordMiniHarnessTrace(h, {
    taskId: cur.id,
    fallbackCue: cur.title,
    archetypeId: cur.archetype?.id,
    spec,
    initialLayout: finalLayout,
    initialHidden: hidden,
    correction: {
      kind: "pin",
      pinKind: kind,
      finalLayout,
      finalFieldIds: spec?.fields.map((f) => f.id) ?? [],
      finalHiddenBlocks: hidden,
    },
    outcome: {
      finalLayout,
      ...(hidden.length ? { hiddenBlocks: hidden } : {}),
      pinned: true,
    },
  });
}

export function PinPAppDialog({
  task,
  initialInterval,
  update,
  onResetDraft,
  close,
}: {
  task: Task;
  initialInterval: PinRefreshInterval;
  update: Update;
  onResetDraft: () => void;
  close: () => void;
}) {
  const [pinIntervalDraft, setPinIntervalDraft] =
    useState<PinRefreshInterval>(initialInterval);

  return (
    <Modal
      title={local("Pin PApp", "固定此 PApp") + " · " + displayName(task)}
      close={close}
    >
      <div className="settingsList">
        {task.kind === "mini" && task.mcpConnector && (
          <label className="row between">
            <span>{local("Background auto-refresh", "后台自动刷新")}</span>
            <select
              aria-label={local("Background auto-refresh", "后台自动刷新")}
              data-pin-modal-interval=""
              value={pinIntervalDraft}
              onChange={(e) =>
                setPinIntervalDraft(e.target.value as PinRefreshInterval)
              }
            >
              <option value="off">{local("Off (default)", "关闭（默认）")}</option>
              <option value="1m">1m</option>
              <option value="5m">5m</option>
              <option value="15m">15m</option>
            </select>
          </label>
        )}
        {([defaultPin(task).kind, "task", "view"] as const)
          .filter(
            (k, i, a) => a.indexOf(k) === i && (k !== "view" || !!readKey(task)),
          )
          .map((k) => (
            <button
              key={k}
              onClick={() => {
                const chosenInterval = pinIntervalDraft;
                const taskIdToPin = task.id;
                const isMcpMini = Boolean(
                  task.kind === "mini" && task.mcpConnector,
                );
                update((n) => {
                  const cur =
                    n.tasks.find((x) => x.id === taskIdToPin) ?? active(n);
                  if (!cur) return;
                  cur.pin =
                    k === "view"
                      ? { kind: k, read: readKey(task) }
                      : {
                          kind: k,
                          ...(isMcpMini
                            ? { refresh: { interval: chosenInterval } }
                            : {}),
                        };
                  if (cur.kind === "mini") recordPinTrace(cur, k);
                });
                if (isMcpMini) {
                  void loadPinnedRefresh().then((mod) => {
                    update((n) => {
                      const target = n.tasks.find(
                        (x): x is MiniTask =>
                          x.kind === "mini" && x.id === taskIdToPin,
                      );
                      if (target?.pin) {
                        mod.setPinnedRefreshInterval(target, chosenInterval);
                      }
                    });
                  });
                }
                onResetDraft();
                close();
              }}
            >
              {k === "view" ? (
                <RefreshCw />
              ) : k === "app" ? (
                <PanelsTopLeft />
              ) : (
                <Pin />
              )}
              {
                {
                  view: local("Refresh on open", "打开时刷新"),
                  app: local("App with records", "应用及记录"),
                  task: local("Resume task", "继续当前任务"),
                }[k]
              }
              {k === defaultPin(task).kind && (
                <small>{local("Default", "默认")}</small>
              )}
            </button>
          ))}
      </div>
      {task.kind === "discover" && readKey(task) && (
        <p>
          {task.mode === "mock"
            ? tr("离线模拟")
            : local(
                "Refresh sends this query on each open",
                "刷新会在每次打开时发送此查询",
              )}{" "}
          · {Object.values(JSON.parse(readKey(task)!)[1].args).join(" · ")}
        </p>
      )}
    </Modal>
  );
}

export function GoalExamplesDialog({
  title,
  busy,
  update,
  onRunPrompt,
  close,
}: {
  title: string;
  busy: boolean;
  update: Update;
  onRunPrompt: (prompt: string) => void;
  close: () => void;
}) {
  const [steps, chooseSteps] = useState<Step[]>([]);
  const promptList = getPrompts();
  const examples = [
    ...promptList,
    tr("把项目评审会改到下午三点"),
    tr("新建旅行清单：订机票、收拾行李"),
    tr("明天上午十点半安排牙医复诊"),
    tr("从邮件邀请规划参会，查冲突、比较路线并加入日历"),
    tr("查看预算表格"),
  ];

  return (
    <Modal title={title} close={close}>
      <button
        className="secondary"
        onClick={() => {
          update((n) => {
            const t = n.tasks.find(
              (x) => x.kind === "flow" && !x.saved && x.title === meeting.title,
            );
            if (t) openTask(n, t.id);
            else compose(n, meeting, "手动");
          });
          close();
        }}
      >
        <Route />
        {tr("规划参会")}
      </button>
      <div className="habitBar">
        {(Object.keys(views) as View[]).map((view) => {
          const Icon = shortcuts[view];
          return (
            <button
              key={view}
              disabled={busy}
              className="secondary"
              onClick={() => {
                update((n) => {
                  const last = n.tasks.find(
                    (t) => t.kind === "discover" && t.view === view,
                  );
                  if (last) openTask(n, last.id);
                  else startDiscovery(n, view);
                });
                close();
              }}
            >
              <Icon />
              {tr(views[view])}
            </button>
          );
        })}
      </div>
      <details className="manualFlow">
        <summary>{tr("手动组合服务 · 不调用模型")}</summary>
        <div className="flowActions">
          {(Object.keys(stepNames) as Step[]).map((step) => (
            <label key={step}>
              <input
                type="checkbox"
                checked={steps.includes(step)}
                disabled={
                  busy ||
                  (steps.includes("save") &&
                    (step === "inbox" || step === "agenda"))
                }
                onChange={(e) =>
                  chooseSteps(
                    e.target.checked
                      ? Array.from(
                          new Set<Step>([
                            ...steps,
                            ...(step === "save"
                              ? (["inbox", "agenda"] as const)
                              : []),
                            step,
                          ]),
                        )
                      : steps.filter((x) => x !== step),
                  )
                }
              />
              {stepNames[step]}
            </label>
          ))}
        </div>
        <button
          className="secondary"
          disabled={busy || !steps.length}
          onClick={() => {
            update((n) =>
              compose(
                n,
                {
                  ...meeting,
                  title: steps.map((k) => stepNames[k]).join(" · "),
                  steps,
                },
                "手动",
              ),
            );
            chooseSteps([]);
            close();
          }}
        >
          {tr("创建组合任务")}{" "}
        </button>
      </details>
      <div className="examples">
        {examples.map((eg, i) => (
          <button
            key={eg}
            disabled={busy}
            onClick={() => {
              update(openHome);
              close();
              onRunPrompt(eg);
            }}
          >
            {i < promptList.length ? (
              <PanelsTopLeft />
            ) : i === 3 ? (
              <CirclePlus />
            ) : (
              <CalendarClock />
            )}
            <span>{eg}</span>
            <ChevronRight />
          </button>
        ))}
      </div>
    </Modal>
  );
}

export function ResetWorkspaceDialog({
  onClearEarly,
  update,
  close,
}: {
  onClearEarly: () => void;
  update: Update;
  close: () => void;
}) {
  return (
    <Modal title={local("Reset workspace?", "清空工作区？")} close={close}>
      <p>
        {local(
          "All PApps, scenes, habits, schedules, and drafts in this workspace will be cleared back to a clean empty workspace. Saved service connections stay intact.",
          "当前工作区中的所有 PApp、场景、习惯、日程与草稿都会清空并回到空白工作区，此操作无法撤销。已保存的服务连接不受影响。",
        )}
      </p>
      <div className="actions">
        <button className="secondary" onClick={close}>
          {tr("取消")}
        </button>
        <button
          className="danger"
          onClick={() => {
            try {
              clearTemplates();
            } catch {}
            onClearEarly();
            update((n: Workspace) => Object.assign(n, blankWorkspace()));
            close();
          }}
        >
          {local("Reset workspace", "确认清空")}
        </button>
      </div>
    </Modal>
  );
}

export function RenamePAppDialog({
  title,
  initialValue,
  taskId,
  update,
  close,
}: {
  title: string;
  initialValue: string;
  taskId?: string;
  update: Update;
  close: () => void;
}) {
  const [rename, setRename] = useState(initialValue);
  return (
    <Modal title={title} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (rename.trim()) {
            update((n) => {
              const t =
                (taskId ? n.tasks.find((x) => x.id === taskId) : undefined) ??
                active(n);
              if (!t) return;
              if (t.kind === "list") t.title = rename.trim();
              else t.alias = rename.trim();
            });
            close();
          }
        }}
      >
        <input
          className="field"
          value={rename}
          aria-label={local("Name", "名称")}
          autoFocus
          maxLength={50}
          onChange={(e) => setRename(e.target.value)}
        />
        <div className="actions">
          <button className="primary" disabled={!rename.trim()}>
            {tr("保存")}{" "}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function HistoryPAppsDialog({
  title,
  archived,
  renderItem,
  close,
}: {
  title: string;
  archived: Task[];
  renderItem: (t: Task) => ReactNode;
  close: () => void;
}) {
  return (
    <Modal title={title} close={close}>
      <div className="recents historyList">
        {archived.map((t) => renderItem(t))}
        {!archived.length && (
          <p>{local("No closed PApps", "暂无已归档的 PApp")}</p>
        )}
      </div>
    </Modal>
  );
}
