import { soloOnly, enabled, type Advice } from "../routing.ts";
import { parseProposal } from "../team.ts";
import { currentId, readDirectory, stale } from "../identity.ts";
import type { Decision } from "../collaboration.ts";
import type { Flight } from "../coordinate.ts";
import type { CoreExtension } from "./types.ts";

function makeSoloDecision(
  goal: string,
  id: string,
  a: Advice,
  routingNote = "",
  calls = 1,
): Decision {
  const me = readDirectory().profiles.find((p) => p.id === currentId);
  if (!me) throw stale();
  return {
    kind: "decision",
    id,
    title: a.title,
    goal,
    lead: me.name,
    plan: { route: "solo", title: a.title, answer: a.answer, steps: [], subjects: [] },
    note: a.answer,
    input: "",
    reports: [],
    limits: [],
    calls,
    routingNote,
  };
}

/**
 * Multi-PA extension: wraps PA directory switching, manual delegation proposals,
 * team coordination, TeamPanel, and DecisionBoard as a pluggable CoreExtension.
 * When omitted, Core runs strictly solo without team UI slots or coordination.
 */
export const multiPaExtension: CoreExtension = {
  id: "multi-pa",
  name: "Multi-PA Team & Coordination",
  description:
    "Multiple PA profiles, direct delegation proposals, team inbox, and optional multi-PA coordination.",
  slots: {
    paSwitch: true,
    teamPanel: true,
    decisionBoard: true,
    coordHint: true,
  },
  routingAdvisor: {
    isSoloOnly: soloOnly,
    isTeamEnabled: enabled,
    parseProposal,
    coordinate: async (goal: string, flight: Flight, a: Advice, signal: AbortSignal) => {
      const { coordinate } = await import("../coordinate.ts");
      return coordinate(goal, flight, a, signal);
    },
    soloDecision: makeSoloDecision,
  },
};
