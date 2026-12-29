import { lazy, Suspense, type ReactNode } from "react";
import { MessagesSquare } from "lucide-react";
import "./transcript.css";
import {
  getTaskSnapshots,
  removeTaskSnapshot,
  renameTaskSnapshot,
  saveTaskSnapshot,
} from "./checkpoints";
import { canDeleteProfile } from "./identity";
import { local, tr } from "./i18n";
import { defaultPin, displayName, openHome } from "./workspace";
import { extensions } from "./extensions/index";
import { storageController, type StorageControllerState } from "./storage/index";
import {
  modeKey,
  saveStreamMode,
  type Mode,
  type StreamMode,
} from "./protocol";
import { clearAgentModelCatalogCache } from "./WindowAgentPicker";
import { Modal, type Update } from "./ui";
import type { Action } from "./Commands";
import type { AuthStatusInfo } from "./authClient";
import type { SavedDesktopLink } from "./desktopLinkClient";
import type {
  PinRefreshInterval,
  Task,
  TaskCheckpoint,
  Workspace,
} from "./model";
import type { TaskRoutine } from "./routines";
import type { Proposal } from "./team";
import type { useTeam } from "./useTeam";
import type { Requests } from "./useRequests";
import type { ReflectionControl } from "./useReflection";
import type {
  RuntimeSettingsSnapshot,
  SettingsTab,
} from "./RuntimeSettingsPanel";
import type { ContextMenuAnchor } from "./SidebarContextMenus";
import type { DeleteConfirmTarget } from "./DeleteConfirmModal";
import type { Scene } from "./scenes";

const Commands = lazy(() =>
  import("./CommandsPalette").then((m) => ({ default: m.Commands })),
);
const Transcript = lazy(() =>
  import("./TranscriptModal").then((m) => ({ default: m.Transcript })),
);
const PersonalCenter = lazy(() =>
  import("./PersonalCenter").then((m) => ({ default: m.PersonalCenter })),
);
const TeamPanel = lazy(() =>
  import("./TeamPanel").then((m) => ({ default: m.TeamPanel })),
);
const Timeline = lazy(() =>
  import("./Schedule").then((m) => ({ default: m.Timeline })),
);
const Connections = lazy(() =>
  import("./FlowBoard").then((m) => ({ default: m.Connections })),
);
const ShowcasePanel = lazy(() =>
  import("./ShowcasePanel").then((m) => ({ default: m.ShowcasePanel })),
);
const HarnessPanel = lazy(() =>
  import("./HarnessPanel").then((m) => ({ default: m.HarnessPanel })),
);
const RuntimeSettingsPanel = lazy(() =>
  import("./RuntimeSettingsPanel").then((m) => ({
    default: m.RuntimeSettingsPanel,
  })),
);
const ServiceStoreModal = lazy(() =>
  import("./ServiceStorePanel").then((m) => ({ default: m.ServiceStoreModal })),
);
const AuthUnlockModal = lazy(() =>
  import("./AuthUnlockModal").then((m) => ({ default: m.AuthUnlockModal })),
);
const MobilePairingGate = lazy(() =>
  import("./MobilePairingGate").then((m) => ({ default: m.MobilePairingGate })),
);
const ModePicker = lazy(() =>
  import("./ModePicker").then((m) => ({ default: m.ModePicker })),
);
const PaProfileModal = lazy(() =>
  import("./PaProfileModal").then((m) => ({ default: m.PaProfileModal })),
);
const SnapshotHistoryModal = lazy(() =>
  import("./BookmarkHistoryModal").then((m) => ({
    default: m.BookmarkHistoryModal,
  })),
);
const PinPAppDialog = lazy(() =>
  import("./AppSecondaryDialogs").then((m) => ({ default: m.PinPAppDialog })),
);
const GoalExamplesDialog = lazy(() =>
  import("./AppSecondaryDialogs").then((m) => ({
    default: m.GoalExamplesDialog,
  })),
);
const ResetWorkspaceDialog = lazy(() =>
  import("./AppSecondaryDialogs").then((m) => ({
    default: m.ResetWorkspaceDialog,
  })),
);
const RenamePAppDialog = lazy(() =>
  import("./AppSecondaryDialogs").then((m) => ({
    default: m.RenamePAppDialog,
  })),
);
const HistoryPAppsDialog = lazy(() =>
  import("./AppSecondaryDialogs").then((m) => ({
    default: m.HistoryPAppsDialog,
  })),
);
const PAppContextMenu = lazy(() =>
  import("./SidebarContextMenus").then((m) => ({
    default: m.PAppContextMenu,
  })),
);
const PaContextMenu = lazy(() =>
  import("./SidebarContextMenus").then((m) => ({
    default: m.PaContextMenu,
  })),
);
const DeleteConfirmModal = lazy(() =>
  import("./DeleteConfirmModal").then((m) => ({
    default: m.DeleteConfirmModal,
  })),
);
const RoutinePopover = lazy(() =>
  import("./RoutinePopover").then((m) => ({
    default: m.RoutinePopover,
  })),
);
const ShareExportModal = lazy(() =>
  import("./ShareExportModal").then((m) => ({
    default: m.ShareExportModal,
  })),
);

const Lazy = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={null}>{children}</Suspense>
);

export type AppOverlayId =
  | "team"
  | "paCreate"
  | "paEdit"
  | "library"
  | "transcript"
  | "sidebar"
  | "settings"
  | "serviceStore"
  | "commands"
  | "help"
  | "pin"
  | "bookmarks"
  | "history"
  | "goal"
  | "about"
  | "reset"
  | "rename"
  | "timeline"
  | "services"
  | "personal"
  | "showcase"
  | "harness"
  | "routine"
  | "shareExport"
  | null;

export type AppOverlaysProps = {
  overlay: AppOverlayId;
  show: (next: AppOverlayId) => void;
  close: () => void;
  openSettings: (nextTab?: SettingsTab) => void;
  settingsTab: SettingsTab;
  onSettingsTabChange: (nextTab: SettingsTab) => void;
  s: Workspace;
  task?: Task;
  archived: Task[];
  scenes: Scene[];
  actions: Action[];
  goalLabel: string;
  renameLabel: string;
  historyLabel: string;
  hasMultiPa: boolean;
  hasSoul: boolean;
  hasHarness: boolean;
  testDemoUi: boolean;
  busy: boolean;
  saved: boolean;
  canSwitchPa: boolean;
  mode: Mode;
  setMode: (next: Mode) => void;
  streamMode: StreamMode;
  setStreamMode: (next: StreamMode) => void;
  setSaved: (next: boolean) => void;
  team: ReturnType<typeof useTeam>;
  meIndex: number;
  openTeam: () => void;
  proposal?: Proposal & { source: string; original: string };
  propose: (next?: Proposal & { source: string; original: string }) => void;
  queue: Requests;
  review?: { review?: string };
  reflection: ReflectionControl;
  storageState: StorageControllerState;
  storageNotice: string;
  setStorageNotice: (msg: string) => void;
  onServerHydrated: () => void;
  authLocked: boolean;
  setAuthLocked: (next: boolean) => void;
  onUnlockedAuth: (status: AuthStatusInfo) => void;
  companionMode: boolean;
  companionLocked: boolean;
  companionGatePrefill: string | null;
  companionGateCanCancel: boolean;
  onCompanionCancelGate: () => void;
  onCompanionOpenConnectGate: (prefillUrl?: string) => void;
  onCompanionSwitchLink: (link: SavedDesktopLink) => void;
  onCompanionPaired: (result: {
    device: { id: string; name: string };
    desktopName: string;
  }) => void;
  onCompanionDisconnected: () => void;
  defaultPinRefresh: PinRefreshInterval;
  pinIntervalDraft: PinRefreshInterval;
  setPinIntervalDraft: (next: PinRefreshInterval) => void;
  onSelectDefaultPinRefresh: (next: PinRefreshInterval) => void;
  showContextUsage: boolean;
  onToggleShowContextUsage: (next: boolean) => void;
  enableSnapshots: boolean;
  onToggleEnableSnapshots: (next: boolean) => void;
  enableFork: boolean;
  onToggleEnableFork: (next: boolean) => void;
  viewed?: { id: string; past: boolean };
  viewedTask?: Task;
  modalTaskId: string | null;
  setModalTaskId: (id: string | null) => void;
  editingPaId: string | null;
  setEditingPaId: (id: string | null) => void;
  renameInitial: string;
  setRenameInitial: (val: string) => void;
  activeLeftCheckpoint?: TaskCheckpoint;
  leftPreview: { taskId: string; checkpointId: string } | null;
  setLeftPreview: (next: { taskId: string; checkpointId: string } | null) => void;
  splitRight:
    | { kind: "task"; taskId: string }
    | { kind: "bookmark"; taskId: string; checkpointId: string }
    | null;
  handleCloseSplit: () => void;
  handleOpenBookmark: (taskId: string, checkpointId: string) => void;
  handleForkTask: (
    sourceTaskId: string,
    opts?: { checkpointId?: string; openInSplit?: boolean },
  ) => void;
  handleShareTask: (targetTask: Task, snapshotName?: string) => Promise<void>;
  shareExportTarget: { task: Task; snapshotName?: string } | null;
  openShareExport: (targetTask: Task, snapshotName?: string) => void;
  onExportNotice: (msg: string) => void;
  onRoutineSaved: (taskId: string, routine: TaskRoutine | null) => void;
  onRoutineTaskUpdated: (updatedTask: Task, routine: TaskRoutine) => void;
  handleOpenInSplit: (
    target:
      | { kind: "task"; taskId: string }
      | { kind: "bookmark"; taskId: string; checkpointId: string },
  ) => void;
  onRuntimeUpdated: (snap: RuntimeSettingsSnapshot) => void;
  readConversation: (target: Task, past?: boolean) => void;
  renderSidebar: (inDrawer: boolean) => ReactNode;
  renderRow: (t: Task, isPin?: boolean) => ReactNode;
  pappMenu: { taskId: string; anchor: ContextMenuAnchor } | null;
  setPappMenu: (next: { taskId: string; anchor: ContextMenuAnchor } | null) => void;
  paMenu: { paId: string; anchor: ContextMenuAnchor } | null;
  setPaMenu: (next: { paId: string; anchor: ContextMenuAnchor } | null) => void;
  handleTogglePaPause: (paId: string) => void;
  requestDeletePApp: (target: Task) => void;
  requestDeletePa: (paId: string) => void;
  deleteConfirm: DeleteConfirmTarget | null;
  setDeleteConfirm: (next: DeleteConfirmTarget | null) => void;
  executeDeletePAppConfirmed: (taskId: string) => void;
  executeDeletePaConfirmed: (paId: string) => Promise<void>;
  update: Update;
};

export function AppOverlays({
  overlay,
  show,
  close,
  openSettings,
  settingsTab,
  onSettingsTabChange,
  s,
  task,
  archived,
  scenes,
  actions,
  goalLabel,
  renameLabel,
  historyLabel,
  hasMultiPa,
  hasSoul,
  hasHarness,
  testDemoUi,
  busy,
  saved,
  canSwitchPa,
  mode,
  setMode,
  streamMode,
  setStreamMode,
  setSaved,
  team,
  meIndex,
  openTeam,
  proposal,
  propose,
  queue,
  review,
  reflection,
  storageState,
  storageNotice,
  setStorageNotice,
  onServerHydrated,
  authLocked,
  setAuthLocked,
  onUnlockedAuth,
  companionMode,
  companionLocked,
  companionGatePrefill,
  companionGateCanCancel,
  onCompanionCancelGate,
  onCompanionOpenConnectGate,
  onCompanionSwitchLink,
  onCompanionPaired,
  onCompanionDisconnected,
  defaultPinRefresh,
  pinIntervalDraft,
  setPinIntervalDraft,
  onSelectDefaultPinRefresh,
  showContextUsage,
  onToggleShowContextUsage,
  enableSnapshots,
  onToggleEnableSnapshots,
  enableFork,
  onToggleEnableFork,
  viewed,
  viewedTask,
  modalTaskId,
  setModalTaskId,
  editingPaId,
  setEditingPaId,
  renameInitial,
  setRenameInitial,
  activeLeftCheckpoint,
  leftPreview,
  setLeftPreview,
  splitRight,
  handleCloseSplit,
  handleOpenBookmark,
  handleForkTask,
  handleShareTask,
  shareExportTarget,
  openShareExport,
  onExportNotice,
  onRoutineSaved,
  onRoutineTaskUpdated,
  handleOpenInSplit,
  onRuntimeUpdated,
  readConversation,
  renderSidebar,
  renderRow,
  pappMenu,
  setPappMenu,
  paMenu,
  setPaMenu,
  handleTogglePaPause,
  requestDeletePApp,
  requestDeletePa,
  deleteConfirm,
  setDeleteConfirm,
  executeDeletePAppConfirmed,
  executeDeletePaConfirmed,
  update,
}: AppOverlaysProps) {
  return (
    <>
      {hasMultiPa && overlay === "team" && (
        <Lazy>
          <TeamPanel
            team={team}
            close={close}
            mode={mode}
            s={s}
            proposal={proposal}
            canSwitch={saved && !review && !queue.revision}
            busy={busy}
            soul={() => show("personal")}
            clear={() => {
              if (proposal)
                update((n) => {
                  const t = n.tasks.find((x) => x.id === proposal.source);
                  if (t?.input === proposal.original) t.input = "";
                  if (!proposal.source && n.goal === proposal.original)
                    n.goal = "";
                });
              propose(undefined);
            }}
          />
        </Lazy>
      )}
      {(overlay === "paCreate" || overlay === "paEdit") && (
        <Lazy>
          <PaProfileModal
            mode={overlay === "paCreate" ? "create" : "edit"}
            profiles={team.directory.profiles}
            currentProfile={
              (editingPaId
                ? team.directory.profiles.find((p) => p.id === editingPaId)
                : undefined) ?? team.me
            }
            canSwitch={canSwitchPa}
            hasMultiPa={hasMultiPa}
            onOpenTeam={openTeam}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "sidebar" && (
        <Modal title={tr("任务导航")} kind="drawer" close={close}>
          {renderSidebar(true)}
        </Modal>
      )}
      {overlay === "services" && (
        <Lazy>
          <Connections close={close} update={update} />
        </Lazy>
      )}
      {overlay === "showcase" && (
        <Lazy>
          <ShowcasePanel
            close={close}
            task={task}
            busy={busy}
            extensionsIds={extensions.ids()}
            storageState={storageState}
            onEnableSqlite={async () => {
              const ok = await storageController.setServerMode(true, s);
              if (ok)
                setStorageNotice(
                  local("Local auto-save enabled", "已启用本地自动保存"),
                );
              return ok;
            }}
            onRunPrompt={(prompt) => queue.submit(prompt, "", "queue", true)}
            onRunDemoStream={(prompt) => {
              const targetStream: StreamMode = testDemoUi
                ? "demo-stream"
                : "stream";
              saveStreamMode(targetStream);
              setStreamMode(targetStream);
              update(openHome);
              setTimeout(() => queue.submit(prompt, "", "queue", true), 30);
            }}
            onOpenServices={() => openSettings("connections")}
            onOpenPin={() => {
              setPinIntervalDraft(defaultPinRefresh);
              if (task) show("pin");
            }}
            update={update}
          />
        </Lazy>
      )}
      {(overlay === "commands" || overlay === "help") && (
        <Lazy>
          <Commands
            key={overlay}
            actions={
              overlay === "help"
                ? actions
                : actions.filter((a) => a.id !== "palette")
            }
            help={overlay === "help"}
            enableSnapshots={enableSnapshots}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "transcript" && viewedTask && (
        <Lazy>
          <Transcript
            task={viewedTask}
            enableSnapshots={enableSnapshots}
            close={() => show(viewed?.past ? "history" : null)}
          />
        </Lazy>
      )}
      {overlay === "bookmarks" &&
        (() => {
          const snapTask =
            (modalTaskId
              ? s.tasks.find((x) => x.id === modalTaskId)
              : undefined) ?? task;
          if (!snapTask) return null;
          return (
            <Lazy>
              <SnapshotHistoryModal
                task={snapTask}
                activePreviewId={
                  activeLeftCheckpoint && leftPreview?.taskId === snapTask.id
                    ? activeLeftCheckpoint.id
                    : undefined
                }
                enableSnapshots={enableSnapshots}
                enableFork={enableFork}
                onSaveSnapshot={(name) => {
                  update((n) => {
                    const cur = n.tasks.find((x) => x.id === snapTask.id);
                    if (cur) saveTaskSnapshot(cur, name, { source: "user" });
                  });
                }}
                onSnapshotStep={(checkpointId, name) => {
                  update((n) => {
                    const cur = n.tasks.find((x) => x.id === snapTask.id);
                    if (cur)
                      saveTaskSnapshot(cur, name, {
                        checkpointId,
                        source: "user",
                      });
                  });
                }}
                onRenameSnapshot={(checkpointId, nextName) => {
                  update((n) => {
                    const cur = n.tasks.find((x) => x.id === snapTask.id);
                    if (cur) renameTaskSnapshot(cur, checkpointId, nextName);
                  });
                }}
                onRemoveSnapshot={(checkpointId) => {
                  if (
                    leftPreview?.taskId === snapTask.id &&
                    leftPreview.checkpointId === checkpointId
                  ) {
                    setLeftPreview(null);
                  }
                  if (
                    splitRight?.kind === "bookmark" &&
                    splitRight.taskId === snapTask.id &&
                    splitRight.checkpointId === checkpointId
                  ) {
                    handleCloseSplit();
                  }
                  update((n) => {
                    const cur = n.tasks.find((x) => x.id === snapTask.id);
                    if (cur) removeTaskSnapshot(cur, checkpointId);
                  });
                }}
                onPreviewCheckpoint={(checkpointId) => {
                  handleOpenBookmark(snapTask.id, checkpointId);
                }}
                onForkCheckpoint={(checkpointId) => {
                  handleForkTask(snapTask.id, { checkpointId });
                }}
                onCompareCheckpoint={(checkpointId) => {
                  handleOpenInSplit({
                    kind: "bookmark",
                    taskId: snapTask.id,
                    checkpointId,
                  });
                }}
                close={close}
              />
            </Lazy>
          );
        })()}
      {overlay === "history" && (
        <Lazy>
          <HistoryPAppsDialog
            title={historyLabel}
            archived={archived}
            renderItem={(t) => (
              <div className="past" key={t.id}>
                {renderRow(t)}
                <button
                  className="conversationLink"
                  type="button"
                  onClick={() => readConversation(t, true)}
                  title={local("Conversation", "对话记录") + " · " + displayName(t)}
                  aria-label={local("Conversation", "对话记录") + " · " + displayName(t)}
                  aria-haspopup="dialog"
                >
                  <MessagesSquare size={14} aria-hidden />
                  <span>{local("Conversation", "对话记录")}</span>
                </button>
              </div>
            )}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "serviceStore" && (
        <Lazy>
          <ServiceStoreModal close={close} />
        </Lazy>
      )}
      {overlay === "settings" && (
        <Lazy>
          <RuntimeSettingsPanel
            initialTab={settingsTab}
            onTabChange={onSettingsTabChange}
            close={close}
            onSignedOut={() => setAuthLocked(true)}
            onCompanionDisconnected={onCompanionDisconnected}
            onCompanionOpenConnectGate={(prefillUrl?: string) => {
              close();
              onCompanionOpenConnectGate(prefillUrl);
            }}
            onCompanionSwitchLink={(link: SavedDesktopLink) => {
              clearAgentModelCatalogCache();
              close();
              onCompanionSwitchLink(link);
            }}
            isRemoteCompanion={companionMode}
            onRuntimeUpdated={(snap: RuntimeSettingsSnapshot) => {
              clearAgentModelCatalogCache();
              onRuntimeUpdated(snap);
            }}
            currentProfile={team.me}
            currentProfileIndex={meIndex}
            workspace={s}
            onEditProfile={() => show("paEdit")}
            policy={queue.policy}
            onSelectPolicy={queue.select}
            defaultPinRefresh={defaultPinRefresh}
            onSelectDefaultPinRefresh={onSelectDefaultPinRefresh}
            showContextUsage={showContextUsage}
            onToggleShowContextUsage={onToggleShowContextUsage}
            enableSnapshots={enableSnapshots}
            onToggleEnableSnapshots={onToggleEnableSnapshots}
            enableFork={enableFork}
            onToggleEnableFork={onToggleEnableFork}
            busy={busy}
            saved={saved}
            hasReview={!!review}
            hasSoul={hasSoul}
            hasHarness={hasHarness}
            testDemoUi={testDemoUi}
            storageState={storageState}
            storageNotice={storageNotice}
            onToggleStorage={async () => {
              const nextEnabled = storageState.mode !== "server";
              const ok = await storageController.setServerMode(nextEnabled, s);
              if (ok) {
                onServerHydrated();
                setStorageNotice(
                  nextEnabled
                    ? local("Automatic local save enabled", "已启用本地自动保存")
                    : local("Browser-only storage", "仅浏览器存储"),
                );
              }
            }}
            onOpenOverlay={(next) => show(next)}
            update={update}
          />
        </Lazy>
      )}
      {overlay === "pin" &&
        (() => {
          const pinTask =
            (modalTaskId
              ? s.tasks.find((x) => x.id === modalTaskId)
              : undefined) ?? task;
          if (!pinTask) return null;
          return (
            <Lazy>
              <PinPAppDialog
                task={pinTask}
                initialInterval={pinIntervalDraft}
                update={update}
                onResetDraft={() => setPinIntervalDraft("off")}
                close={close}
              />
            </Lazy>
          );
        })()}
      {hasSoul && (overlay === "personal" || overlay === "library") && (
        <Lazy>
          <PersonalCenter
            library={overlay === "library"}
            s={s}
            update={update}
            close={close}
            control={reflection}
            onOpenHarness={hasHarness ? () => show("harness") : undefined}
          />
        </Lazy>
      )}
      {authLocked && !companionLocked && (
        <Lazy>
          <AuthUnlockModal onUnlocked={onUnlockedAuth} />
        </Lazy>
      )}
      {companionLocked && (
        <Lazy>
          <MobilePairingGate
            initialLink={companionGatePrefill}
            allowCancel={companionGateCanCancel}
            onCancel={onCompanionCancelGate}
            onPaired={(result) => {
              clearAgentModelCatalogCache();
              onCompanionPaired(result);
            }}
            onSelectSavedLink={(link) => {
              clearAgentModelCatalogCache();
              onCompanionSwitchLink(link);
            }}
          />
        </Lazy>
      )}
      {hasHarness && overlay === "harness" && (
        <Lazy>
          <HarnessPanel close={close} />
        </Lazy>
      )}
      {overlay === "timeline" && task?.kind === "plan" && (
        <Modal title={tr("日程预览")} kind="agendaModal" close={close}>
          <Lazy>
            <Timeline s={s} p={task} update={update} close={close} />
          </Lazy>
        </Modal>
      )}
      {overlay === "goal" && (
        <Lazy>
          <GoalExamplesDialog
            title={goalLabel}
            busy={busy}
            update={update}
            onRunPrompt={(eg) => queue.submit(eg, "", "queue", true)}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "about" && (
        <Lazy>
          <ModePicker
            mode={mode}
            streamMode={streamMode}
            chooseStream={(nextStream) => {
              setStreamMode(nextStream);
              saveStreamMode(nextStream);
            }}
            onOpenRuntimeSettings={() => openSettings("agents")}
            close={close}
            choose={(value) => {
              setMode(value);
              try {
                localStorage.setItem(modeKey, value);
              } catch {
                setSaved(false);
              }
              close();
            }}
          />
        </Lazy>
      )}
      {review && !overlay && (
        <Modal title={tr("确认待办改动")} close={() => queue.resolve(false)}>
          <p className="changes">{review.review}</p>
          <div className="actions">
            <button className="secondary" onClick={() => queue.resolve(false)}>
              {tr("取消")}{" "}
            </button>
            <button className="primary" onClick={() => queue.resolve(true)}>
              {tr("确认改动")}{" "}
            </button>
          </div>
        </Modal>
      )}
      {overlay === "reset" && (
        <Lazy>
          <ResetWorkspaceDialog
            onClearEarly={() => queue.early.clear()}
            update={update}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "rename" && (
        <Lazy>
          <RenamePAppDialog
            title={renameLabel}
            initialValue={renameInitial}
            taskId={modalTaskId ?? task?.id}
            update={update}
            close={close}
          />
        </Lazy>
      )}
      {overlay === "routine" &&
        (() => {
          const routineTask =
            (modalTaskId
              ? s.tasks.find((x) => x.id === modalTaskId)
              : undefined) ?? task;
          if (!routineTask) return null;
          return (
            <Lazy>
              <RoutinePopover
                task={routineTask}
                workspace={s}
                onRoutineSaved={onRoutineSaved}
                onRoutineTaskUpdated={onRoutineTaskUpdated}
                close={close}
              />
            </Lazy>
          );
        })()}
      {overlay === "shareExport" &&
        (() => {
          const target = shareExportTarget ?? (task ? { task } : null);
          if (!target) return null;
          return (
            <Lazy>
              <ShareExportModal
                task={target.task}
                snapshotName={target.snapshotName}
                onExportHtml={handleShareTask}
                onExportNotice={onExportNotice}
                close={close}
              />
            </Lazy>
          );
        })()}
      {pappMenu &&
        (() => {
          const menuTask = s.tasks.find((x) => x.id === pappMenu.taskId);
          if (!menuTask) return null;
          const menuPinnedScene = scenes.find(
            (x) => x.original === menuTask.id,
          );
          const isMenuPinned = Boolean(menuTask.pin || menuPinnedScene);
          return (
            <Lazy>
              <PAppContextMenu
                taskId={menuTask.id}
                taskTitle={displayName(menuTask)}
                isPinned={isMenuPinned}
                hasRoutine={Boolean(menuTask.routine?.enabled)}
                snapshotCount={getTaskSnapshots(menuTask).length}
                canOpenInSplit={Boolean(
                  !menuTask.archived && task && menuTask.id !== task.id,
                )}
                enableSnapshots={enableSnapshots}
                enableFork={enableFork}
                anchor={pappMenu.anchor}
                onPin={() => {
                  if (isMenuPinned) {
                    update((n) => {
                      const cur = n.tasks.find((x) => x.id === menuTask.id);
                      if (cur?.pin) delete cur.pin;
                      else if (menuPinnedScene) {
                        const sc = n.personal.scenes.find(
                          (x) => x.id === menuPinnedScene.id,
                        );
                        if (sc) sc.pinned = false;
                      }
                    });
                  } else if (menuTask.kind === "mini" && menuTask.mcpConnector) {
                    setModalTaskId(menuTask.id);
                    show("pin");
                  } else {
                    update((n) => {
                      const cur = n.tasks.find((x) => x.id === menuTask.id);
                      if (cur)
                        cur.pin = { ...defaultPin(cur), pinnedAt: Date.now() };
                    });
                  }
                }}
                onRoutine={() => {
                  setModalTaskId(menuTask.id);
                  show("routine");
                }}
                onRename={() => {
                  setModalTaskId(menuTask.id);
                  setRenameInitial(displayName(menuTask));
                  show("rename");
                }}
                onSnapshots={() => {
                  setModalTaskId(menuTask.id);
                  show("bookmarks");
                }}
                onTranscript={() => readConversation(menuTask)}
                onFork={() => handleForkTask(menuTask.id)}
                onShare={() => openShareExport(menuTask)}
                onOpenInSplit={() =>
                  handleOpenInSplit({ kind: "task", taskId: menuTask.id })
                }
                onDelete={() => requestDeletePApp(menuTask)}
                onClose={() => setPappMenu(null)}
              />
            </Lazy>
          );
        })()}
      {paMenu &&
        (() => {
          const targetPa = team.directory.profiles.find(
            (p) => p.id === paMenu.paId,
          );
          if (!targetPa) return null;
          return (
            <Lazy>
              <PaContextMenu
                paId={targetPa.id}
                paName={targetPa.name}
                paused={Boolean(targetPa.paused)}
                canDelete={canDeleteProfile(team.directory.profiles)}
                anchor={paMenu.anchor}
                onEdit={() => {
                  setEditingPaId(targetPa.id);
                  show("paEdit");
                }}
                onTogglePause={() => handleTogglePaPause(targetPa.id)}
                onDelete={() => requestDeletePa(targetPa.id)}
                onClose={() => setPaMenu(null)}
              />
            </Lazy>
          );
        })()}
      {deleteConfirm && (
        <Lazy>
          <DeleteConfirmModal
            target={deleteConfirm}
            onConfirm={async () => {
              if (deleteConfirm.kind === "papp") {
                executeDeletePAppConfirmed(deleteConfirm.taskId);
              } else {
                await executeDeletePaConfirmed(deleteConfirm.paId);
              }
            }}
            close={() => setDeleteConfirm(null)}
          />
        </Lazy>
      )}
    </>
  );
}
