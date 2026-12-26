import { currentId, readDirectory, scoped } from "./identity.ts";
import { useEffect, useRef, useState } from "react";
import { key, readOnly, saveWorkspace } from "./agent";
import { reflect } from "./evolution";
import {
  batchFor,
  collectWorkspaceEvolutionActivity,
  dueAt,
  evaluatePaAutoEvolutionEligibility,
  failed,
  period,
  type PaAutoEvolutionEligibility,
} from "./reflection";
import { lang } from "./i18n";
import { savedMode } from "./protocol";
import { messages, post } from "./protocol";
import type { Workspace } from "./model";
import type { Memory } from "./personal";

function currentPaPaused(): boolean {
  try {
    return readDirectory().profiles.find((p) => p.id === currentId)?.paused === true;
  } catch {
    return false;
  }
}

// Keep the dispatch reservation outside workspace snapshots: another tab can save a stale one.
const deadlineKey = scoped("personal-agent.reflect.until.1");
function readDeadline() {
  try {
    const value = Number(localStorage.getItem(deadlineKey));
    if (Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000)
      return value;
  } catch {
    // A blocked store cannot safely coordinate automatic requests.
  }
  return Infinity;
}

const signature = (m: Memory) =>
  JSON.stringify([
    m.evolution.reflection,
    m.soul,
    m.evolution.current,
    m.evolution.paused,
  ]);
type Agent = { state: unknown; setState: (s: Workspace) => void };
export type ReflectionControl = {
  run: () => void;
  running: boolean;
  available: boolean;
  suspended: boolean;
  reservedUntil: number;
  eligibility: PaAutoEvolutionEligibility;
};
export function useReflection(
  agent: Agent,
  available: boolean,
): ReflectionControl {
  const [running, set] = useState(false);
  const [reservedUntil, reserve] = useState(readDeadline);
  const [blocked, suspend] = useState(false);
  const suspended =
    blocked || !navigator.locks || !Number.isFinite(reservedUntil);
  const [tick, refresh] = useState(0);
  const [visible, show] = useState(!document.hidden);
  const flight = useRef<AbortController | null>(null);
  const workspace = () => agent.state as Workspace;
  const memory = () => workspace().personal.personal;
  const computeEligibility = (now = Date.now()) =>
    evaluatePaAutoEvolutionEligibility(
      collectWorkspaceEvolutionActivity(workspace(), {
        paPaused: currentPaPaused(),
        now,
      }),
    );
  const eligibility = computeEligibility();
  const enabled = available && !readOnly && visible && !suspended;
  const revision = enabled
    ? `${signature(memory())}|${eligibility.eligible ? 1 : 0}|${eligibility.recentTurns72h}|${eligibility.unconsolidatedTurns}`
    : "";
  useEffect(() => {
    const visibility = () => show(!document.hidden);
    const sync = (event: StorageEvent) => {
      if (event.key === deadlineKey) reserve(readDeadline());
    };
    window.addEventListener("storage", sync);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("storage", sync);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  function valid() {
    if (
      !enabled ||
      savedMode() !== "codex" ||
      document.hidden
    )
      return false;
    const memSig = signature(memory());
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "null");
      return signature(stored.personal.personal) === memSig;
    } catch {
      return false;
    }
  }
  async function check(immediate = false) {
    const eligNow = immediate ? undefined : computeEligibility();
    if (
      !valid() ||
      flight.current ||
      (!immediate && eligNow && !eligNow.eligible) ||
      Date.now() < dueAt(memory(), immediate, reservedUntil, eligNow)
    )
      return;
    const controller = new AbortController();
    flight.current = controller;
    set(true);
    const perform = async () => {
      if (controller.signal.aborted || !valid()) return;
      const batch = batchFor(memory(), lang);
      const deadline = readDeadline();
      const now = Date.now();
      const eligLock = immediate ? undefined : computeEligibility(now);
      if (
        !Number.isFinite(deadline) ||
        (!immediate && eligLock && !eligLock.eligible) ||
        now < dueAt(memory(), immediate, deadline, eligLock)
      )
        return;
      // Claim before sending, even for manual checks. Reload/abort may lose the response.
      localStorage.setItem(
        deadlineKey,
        String(Math.max(deadline, now + period)),
      );
      let raw: unknown,
        failure = "";
      try {
        raw = await post(
          "reflect",
          batch,
          AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
        );
      } catch (err) {
        failure = err instanceof Error ? err.message : messages.failed;
      }
      if (controller.signal.aborted || !valid()) return;
      // Commit to the most recent workspace, never a stale task snapshot.
      const next = structuredClone(agent.state as Workspace);
      const m = next.personal.personal;
      if (failure) failed(m, failure === messages.invalid);
      else
        try {
          reflect(m, raw);
        } catch {
          failed(m, true);
        }
      // Another tab may have changed tasks without touching the reflection queue.
      if (localStorage.getItem(key) !== JSON.stringify(agent.state)) {
        suspend(true);
        return;
      }
      localStorage.setItem(
        deadlineKey,
        String(Math.max(readDeadline(), m.evolution.reflection.due)),
      );
      saveWorkspace(next);
      agent.setState(next);
    };
    try {
      await navigator.locks.request(
        scoped("personal-agent.reflect"),
        { signal: controller.signal },
        perform,
      );
    } catch {
      // Do not bill for the same due batch repeatedly if storage or locking fails.
      if (!controller.signal.aborted) suspend(true);
    } finally {
      if (flight.current === controller) flight.current = null;
      reserve(readDeadline());
      set(false);
      refresh((x) => x + 1);
    }
  }
  useEffect(() => {
    if (!enabled) return;
    const due = dueAt(memory(), false, reservedUntil, eligibility);
    if (!Number.isFinite(due)) return;
    const timer = setTimeout(
      () => void check(),
      Math.min(2147483647, Math.max(tick ? 1500 : 50, due - Date.now())),
    );
    return () => {
      clearTimeout(timer);
      flight.current?.abort();
    };
  }, [revision, enabled, tick, reservedUntil]);
  return {
    running,
    available: enabled,
    suspended,
    reservedUntil,
    eligibility,
    run: () => void check(true),
  };
}
