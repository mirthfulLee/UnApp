import {
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  isNamedSnapshot,
} from "./checkpoints.ts";
import type { SnapshotSource, Task, TaskCheckpoint } from "./model.ts";
import { recordedTurns } from "./transcript.ts";

export type TimelineRailNode = {
  key: string;
  index: number;
  turnNumber?: number;
  prompt: string;
  answer: string;
  at: number;
  isLatest: boolean;
  snapshot?: TaskCheckpoint;
  snapshotName?: string;
  snapshotSource?: SnapshotSource;
  checkpoint?: TaskCheckpoint;
};

export function buildTimelineRailNodes(task: Task): TimelineRailNode[] {
  const turns = recordedTurns(task)
    .slice()
    .sort((a, b) => a.at - b.at);
  const checkpoints = getTaskCheckpoints(task)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);

  if (turns.length === 0 && checkpoints.length === 0) return [];

  const nodes: Omit<TimelineRailNode, "index" | "isLatest">[] = [];

  if (turns.length === 0) {
    for (const cp of checkpoints) {
      const snapName = getCheckpointSnapshotName(cp);
      const isSnap = Boolean(snapName);
      nodes.push({
        key: `cp:${cp.id}`,
        prompt: snapName || cp.summary,
        answer: cp.snapshotNote || (snapName ? cp.summary : ""),
        at: cp.createdAt,
        checkpoint: cp,
        ...(isSnap
          ? {
              snapshot: cp,
              snapshotName: snapName,
              snapshotSource: getCheckpointSnapshotSource(cp),
            }
          : {}),
      });
    }
  } else {
    const byTurn = new Map<number, TaskCheckpoint[]>();
    const overflowNamed: TaskCheckpoint[] = [];
    for (const cp of checkpoints) {
      const tc = cp.turnCount;
      if (tc >= 1 && tc <= turns.length) {
        const bucket = byTurn.get(tc);
        if (bucket) bucket.push(cp);
        else byTurn.set(tc, [cp]);
      } else if (isNamedSnapshot(cp)) {
        overflowNamed.push(cp);
      }
    }

    for (const cp of overflowNamed.filter((c) => c.turnCount <= 0)) {
      const snapName = getCheckpointSnapshotName(cp)!;
      nodes.push({
        key: `cp:${cp.id}`,
        prompt: snapName,
        answer: cp.snapshotNote || cp.summary,
        at: cp.createdAt,
        checkpoint: cp,
        snapshot: cp,
        snapshotName: snapName,
        snapshotSource: getCheckpointSnapshotSource(cp),
      });
    }

    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i];
      const turnNumber = i + 1;
      const matched = byTurn.get(turnNumber) ?? [];
      const named = matched.filter((cp) => isNamedSnapshot(cp));
      const bestSnapshot = named.at(-1);
      const bestCheckpoint = bestSnapshot ?? matched.at(-1);
      const snapName = bestSnapshot
        ? getCheckpointSnapshotName(bestSnapshot)
        : undefined;
      nodes.push({
        key: `turn:${turn.id}`,
        turnNumber,
        prompt: turn.user,
        answer: turn.answer,
        at: turn.at,
        ...(bestCheckpoint ? { checkpoint: bestCheckpoint } : {}),
        ...(bestSnapshot && snapName
          ? {
              snapshot: bestSnapshot,
              snapshotName: snapName,
              snapshotSource: getCheckpointSnapshotSource(bestSnapshot),
            }
          : {}),
      });
    }

    for (const cp of overflowNamed.filter((c) => c.turnCount > turns.length)) {
      const snapName = getCheckpointSnapshotName(cp)!;
      const last = nodes.at(-1);
      if (last && !last.snapshot) {
        last.snapshot = cp;
        last.snapshotName = snapName;
        last.snapshotSource = getCheckpointSnapshotSource(cp);
        last.checkpoint = cp;
      } else {
        nodes.push({
          key: `cp:${cp.id}`,
          prompt: snapName,
          answer: cp.snapshotNote || cp.summary,
          at: cp.createdAt,
          checkpoint: cp,
          snapshot: cp,
          snapshotName: snapName,
          snapshotSource: getCheckpointSnapshotSource(cp),
        });
      }
    }
  }

  return nodes.map((item, idx) => ({
    ...item,
    index: idx,
    isLatest: idx === nodes.length - 1,
  }));
}
