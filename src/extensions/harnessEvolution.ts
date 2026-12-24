import { scoped } from "../identity.ts";
import { lang } from "../i18n.ts";
import {
  activeHarnessEntryIds,
  composeProposalIntoLedger,
  createInitialHarnessState,
  forgetHarnessEntry,
  matchHarnessForIntent,
  recordCorrectionTrace,
  resetHarnessToBaseline,
  runShadowEvolutionCycle,
  sanitizeHarnessPersistencePayload,
  setHarnessPaused,
  type HarnessEvolutionState,
  type TraceInitialSummary,
} from "../harness/index.ts";
import type { CoreExtension, HarnessHook, TaskOriginSnapshot } from "./types.ts";

export const harnessStorageKey = scoped("personal-agent.harness.1");
const MAX_TASK_ORIGINS = 40;

const safeBrowserStorage = (): Storage | undefined => {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined;
  } catch {
    return undefined;
  }
};

export function createHarnessHook(opts?: {
  storageKey?: string;
  persistToBrowser?: boolean;
}): HarnessHook {
  const storageKey = opts?.storageKey ?? harnessStorageKey;
  const persistToBrowser = opts?.persistToBrowser ?? true;
  let state: HarnessEvolutionState = createInitialHarnessState();
  const listeners = new Set<() => void>();
  const savedListeners = new Set<(next: HarnessEvolutionState) => void>();
  const taskOrigins = new Map<string, TaskOriginSnapshot>();

  const loadFromBrowser = () => {
    if (!persistToBrowser) return;
    const raw = safeBrowserStorage()?.getItem(storageKey);
    try {
      state = raw
        ? sanitizeHarnessPersistencePayload(JSON.parse(raw))
        : createInitialHarnessState();
    } catch {
      state = createInitialHarnessState();
    }
  };

  const emitChange = () => {
    for (const l of listeners) l();
  };

  const commit = (next: HarnessEvolutionState, notifyStorage = true) => {
    state = next;
    if (persistToBrowser) {
      try {
        safeBrowserStorage()?.setItem(storageKey, JSON.stringify(state));
      } catch {
        /* ignore */
      }
    }
    emitChange();
    if (notifyStorage) for (const l of savedListeners) l(state);
  };

  loadFromBrowser();

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onStateSaved: (listener) => {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    activeEntryIds: () => activeHarnessEntryIds(state),
    rememberTaskOrigin(taskId, origin) {
      if (!taskId) return;
      taskOrigins.delete(taskId);
      taskOrigins.set(taskId, structuredClone(origin));
      if (taskOrigins.size > MAX_TASK_ORIGINS) {
        const oldestKey = taskOrigins.keys().next().value;
        if (oldestKey !== undefined) taskOrigins.delete(oldestKey);
      }
    },
    getTaskOrigin: (taskId) => taskOrigins.get(taskId),
    recordTrace(input) {
      try {
        commit({ ...state, traces: recordCorrectionTrace(state.traces, input) }, true);
      } catch {
        /* fail closed */
      }
    },
    matchIntent: (text, detectedArchetype, explicitOpts) =>
      matchHarnessForIntent(state.effectiveSpec, text, detectedArchetype, explicitOpts),
    getNavigationDefault: (archetypeId) =>
      archetypeId ? state.effectiveSpec.l2.navigationDefaults[archetypeId] : undefined,
    getBindingDefault: (archetypeId) =>
      archetypeId
        ? state.effectiveSpec.l2.bindingDefaults.find(
            (b) => b.archetypeId === archetypeId,
          )
        : undefined,
    getToolGuidance: (scope) =>
      state.effectiveSpec.l1.toolGuidance
        .filter((g) => g.scope === "global" || (scope !== undefined && g.scope === scope))
        .map((g) => g.hint),
    getRoutingHints: () => state.effectiveSpec.l1.routingHints,
    runEvolution(runOpts) {
      const res = runShadowEvolutionCycle(state, { ...runOpts, lang });
      if (res.state !== state) commit(res.state, true);
      return res;
    },
    composeProposal(proposal) {
      const res = composeProposalIntoLedger(state, proposal);
      commit(res.state, true);
      return res;
    },
    forget(entryId) {
      const next = forgetHarnessEntry(state, entryId);
      commit(next, true);
      return next;
    },
    setPaused(paused) {
      const next = setHarnessPaused(state, paused);
      commit(next, true);
      return next;
    },
    reset() {
      const next = resetHarnessToBaseline(state);
      commit(next, true);
      return next;
    },
    hydrate(raw) {
      try {
        commit(sanitizeHarnessPersistencePayload(raw), false);
      } catch {
        /* ignore */
      }
    },
    reloadFromBrowser() {
      loadFromBrowser();
      emitChange();
    },
    serialize: () => structuredClone(state),
  };
}

export const defaultHarnessHook = createHarnessHook();

export const harnessEvolutionExtension: CoreExtension = {
  id: "harness-evolution",
  name: "Declarative Harness Self-Evolution",
  description:
    "L1/L2 declarative harness rules, structural correction traces, Shadow Replay probe, and rollbackable ledger.",
  slots: { harnessPanel: true },
  harness: defaultHarnessHook,
  onInit() {
    defaultHarnessHook.reloadFromBrowser();
  },
};

export type { TraceInitialSummary };
