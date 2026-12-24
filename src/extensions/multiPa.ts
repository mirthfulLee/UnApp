import { soloOnly, enabled } from "../routing.ts";
import { parseProposal } from "../team.ts";
import { coordinate, soloDecision } from "../coordinate.ts";
import type { CoreExtension } from "./types.ts";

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
    coordinate,
    soloDecision,
  },
};
