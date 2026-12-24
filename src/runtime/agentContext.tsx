import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { AbstractAgent } from "@ag-ui/client";
import {
  createAgentSubscription,
  type AgentRegistry,
  type AgentSnapshot,
} from "./agentSubscription";

export { createAgentSubscription, type AgentRegistry, type AgentSnapshot };

type AgentContextValue = {
  agents: AgentRegistry;
  defaultAgentId?: string;
};

const AgentContext = createContext<AgentContextValue | null>(null);

export type AgentProviderProps = {
  agents: AgentRegistry;
  agentId?: string;
  children: ReactNode;
};

export function AgentProvider({
  agents,
  agentId,
  children,
}: AgentProviderProps) {
  return (
    <AgentContext.Provider value={{ agents, defaultAgentId: agentId }}>
      {children}
    </AgentContext.Provider>
  );
}

export type UseAgentOptions = {
  agentId?: string;
  throttleMs?: number;
};

export type UseAgentResult<
  TAgent extends AbstractAgent = AbstractAgent,
  TState = unknown,
> = {
  agent: TAgent;
  state: TState;
  isRunning: boolean;
  isReady: boolean;
};

export function useAgent<
  TAgent extends AbstractAgent = AbstractAgent,
  TState = unknown,
>(options: UseAgentOptions = {}): UseAgentResult<TAgent, TState> {
  const ctx = useContext(AgentContext);
  if (!ctx) {
    throw new Error("useAgent must be called inside <AgentProvider>");
  }
  const id =
    options.agentId ?? ctx.defaultAgentId ?? Object.keys(ctx.agents)[0];
  const agent = id ? ctx.agents[id] : undefined;
  if (!agent) {
    throw new Error(`Agent "${id ?? ""}" not found in AgentProvider`);
  }
  const throttleMs = options.throttleMs ?? 0;

  const [snapshot, setSnapshot] = useState<AgentSnapshot<TState>>(() => ({
    state: agent.state as TState,
    isRunning: !!agent.isRunning,
    version: 0,
  }));

  useEffect(() => {
    setSnapshot((prev) => ({
      state: agent.state as TState,
      isRunning: !!agent.isRunning,
      version: prev.version + 1,
    }));
    return createAgentSubscription<TState>(agent, setSnapshot, throttleMs);
  }, [agent, throttleMs]);

  return {
    agent: agent as TAgent,
    state: snapshot.state,
    isRunning: snapshot.isRunning,
    isReady: true,
  };
}
