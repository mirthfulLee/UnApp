import type { AbstractAgent, AgentSubscriber } from "@ag-ui/client";

export type AgentRegistry = Record<string, AbstractAgent>;

export type AgentSnapshot<TState = unknown> = {
  state: TState;
  isRunning: boolean;
  version: number;
};

/**
 * Subscribe to an AG-UI AbstractAgent instance and emit snapshots on
 * state/message/run-lifecycle updates. Zero external telemetry or wrappers.
 */
export function createAgentSubscription<TState = unknown>(
  agent: AbstractAgent,
  onUpdate: (snapshot: AgentSnapshot<TState>) => void,
  throttleMs = 0,
): () => void {
  let version = 0;
  let running = !!agent.isRunning;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const emitNow = () => {
    if (disposed) return;
    version += 1;
    onUpdate({
      state: agent.state as TState,
      isRunning: running,
      version,
    });
  };

  const scheduleEmit = () => {
    if (disposed) return;
    if (throttleMs <= 0) {
      emitNow();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      emitNow();
    }, throttleMs);
  };

  const subscriber: AgentSubscriber = {
    onStateChanged: () => scheduleEmit(),
    onMessagesChanged: () => scheduleEmit(),
    onRunInitialized: () => {
      running = true;
      emitNow();
    },
    onRunStartedEvent: () => {
      running = true;
      emitNow();
    },
    onRunFinishedEvent: () => {
      running = false;
      emitNow();
    },
    onRunFailed: () => {
      running = false;
      emitNow();
    },
    onRunFinalized: () => {
      running = false;
      emitNow();
    },
  };

  const sub = agent.subscribe(subscriber);
  return () => {
    disposed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    sub.unsubscribe();
  };
}
