import type { z } from "zod/v4";
import type { Workspace } from "../model.ts";
import type { Mode, Intent } from "../protocol.ts";
import type { Lane, Memory, personalContext } from "../personal.ts";
import type { Profile } from "../identity.ts";
import type { Proposal } from "../team.ts";
import type { Flight } from "../coordinate.ts";
import type { Decision } from "../collaboration.ts";
import type { ArchetypeId } from "../ui/archetypes.ts";
import type {
  BindingDefaultRule,
  CorrectionTraceInput,
  HarnessEvolutionState,
  HarnessLedgerEntry,
  HarnessMatchResult,
  HarnessProposal,
  NavigationDefaultRule,
  RoutingHints,
  ShadowEvolutionCycleResult,
  TraceInitialSummary,
} from "../harness/index.ts";

export type ExtensionId =
  | "soul"
  | "multi-pa"
  | "harness-evolution"
  | (string & {});

export type PersonalProjection = z.infer<typeof personalContext>;

export type AnswerIntent = Extract<Intent, { action: "answer" }>;

export type ExtensionSlots = {
  personalCenter?: boolean;
  sceneLibrary?: boolean;
  reflection?: boolean;
  paSwitch?: boolean;
  teamPanel?: boolean;
  decisionBoard?: boolean;
  coordHint?: boolean;
  harnessPanel?: boolean;
};

export type TaskOriginSnapshot = {
  intentCue: string;
  initial: TraceInitialSummary;
};

export type HarnessHook = {
  getState(): HarnessEvolutionState;
  subscribe(listener: () => void): () => void;
  onStateSaved(listener: (next: HarnessEvolutionState) => void): () => void;
  activeEntryIds(): string[];
  rememberTaskOrigin(taskId: string, origin: TaskOriginSnapshot): void;
  getTaskOrigin(taskId: string): TaskOriginSnapshot | undefined;
  recordTrace(input: CorrectionTraceInput): void;
  matchIntent(
    text: string,
    detectedArchetype?: ArchetypeId,
    explicitOpts?: {
      explicitLayout?: "cards" | "table";
      explicitChart?: boolean;
      explicitDirty?: boolean;
    },
  ): HarnessMatchResult;
  getNavigationDefault(archetypeId?: ArchetypeId): NavigationDefaultRule | undefined;
  getBindingDefault(archetypeId?: ArchetypeId): BindingDefaultRule | undefined;
  getToolGuidance(scope?: string): string[];
  getRoutingHints(): RoutingHints;
  runEvolution(opts?: {
    manual?: boolean;
    now?: number;
    minSupport?: number;
    externalProposals?: readonly unknown[];
    activity?:
      | import("../evolutionGate.ts").PaAutoEvolutionInput
      | import("../evolutionGate.ts").PaAutoEvolutionEligibility;
  }): ShadowEvolutionCycleResult;
  composeProposal(proposal: HarnessProposal | unknown): {
    state: HarnessEvolutionState;
    entry: HarnessLedgerEntry;
    accepted: boolean;
  };
  forget(entryId: string): HarnessEvolutionState;
  setPaused(paused: boolean): HarnessEvolutionState;
  reset(): HarnessEvolutionState;
  hydrate(raw: unknown): void;
  reloadFromBrowser(): void;
  serialize(): HarnessEvolutionState;
};

export type RoutingAdvisor = {
  isSoloOnly(text: string): boolean;
  isTeamEnabled(profiles: Profile[], meId: string): boolean;
  parseProposal(text: string, profiles: Profile[]): Proposal | undefined;
  coordinate(
    text: string,
    flight: Flight,
    intent: AnswerIntent,
    signal: AbortSignal,
  ): Promise<Decision | "paused">;
  soloDecision(text: string, id: string, intent: AnswerIntent): Decision;
};

export interface CoreExtension {
  readonly id: ExtensionId;
  readonly name: string;
  readonly description: string;
  readonly slots?: ExtensionSlots;
  onInit?(): void;
  onDispose?(): void;
  /** Project personal soul/preferences into outbound model request context. */
  projectContext?(state: Workspace, scope: string): PersonalProjection | undefined;
  /** Resolve lane memory for UI preference/choice integration. */
  resolveMemory?(state: Workspace, lane: Lane): Memory | undefined;
  /** Resolve an effective preference value for a given lane/scope/key. */
  resolvePreference?(
    state: Workspace,
    lane: Lane,
    scope: string,
    key: string,
  ): string | undefined;
  /** Intercept user-authored feedback utterances before Core intent routing. */
  handleFeedback?(
    state: Workspace,
    text: string,
    mode: Mode,
    fresh: boolean,
  ): Workspace | null;
  /** Multi-PA routing & delegation advisor. */
  readonly routingAdvisor?: RoutingAdvisor;
  /** Declarative Harness self-evolution hook (L1 + L2). */
  readonly harness?: HarnessHook;
}
