import {
  getCheckpointSnapshotName,
  getCheckpointSnapshotSource,
  getTaskCheckpoints,
  isNamedSnapshot,
} from "./checkpoints.ts";
import type { SnapshotSource, Task, TaskCheckpoint } from "./model.ts";
import { recordedTurns } from "./transcript.ts";

export type TimelineInFlightTurn = {
  id: string;
  prompt: string;
  at?: number;
};

export type TimelineRailNode = {
  key: string;
  index: number;
  turnNumber?: number;
  prompt: string;
  answer: string;
  at: number;
  isLatest: boolean;
  inFlight?: boolean;
  snapshot?: TaskCheckpoint;
  snapshotName?: string;
  snapshotSource?: SnapshotSource;
  checkpoint?: TaskCheckpoint;
};

export type TimelinePointerPoint = {
  x: number;
  y: number;
};

export type TimelineCardBox = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

/**
 * Strips raw Markdown syntax (headings, bold/italic/strikethrough, table pipes &
 * separator lines, links/images, blockquotes, inline & fenced code) so compact
 * 2-3 line scrubber preview snippets read as clean plain text (R69).
 */
export function stripMarkdownForPreview(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n?/g, "\n");

  // Unwrap fenced code blocks while dropping opening/closing fence lines
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, " $1 ");
  text = text.replace(/```[^\n]*/g, " ");

  // Images ![alt](url) -> alt, Links [label](url) -> label
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  const cleanedLines: string[] = [];
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    if (!line) continue;
    // Drop Markdown table alignment/separator rows like | --- | :---: | ---: |
    if (/^\|?[\s:]*-{3,}[\s:]*(?:\|[\s:]*-{3,}[\s:]*)*\|?$/.test(line)) {
      continue;
    }
    // Strip ATX heading hashes, blockquotes, and list bullets at line start
    line = line.replace(/^#{1,6}\s+/, "");
    line = line.replace(/^>\s?/, "");
    line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "");

    // Convert Markdown table rows into clean middot-separated plain text
    if (line.includes("|")) {
      const cells = line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim())
        .filter((c) => c && !/^:?-{3,}:?$/.test(c));
      line = cells.join(" · ");
    }
    if (line) cleanedLines.push(line);
  }

  text = cleanedLines.join(" ");

  // Also strip any inline heading hashes left in pre-flattened text (e.g. "...。 ### 标题")
  text = text.replace(/(^|\s)#{1,6}\s+/g, "$1");

  // Unwrap inline code, bold/italic, strikethrough
  text = text.replace(/`([^`]+)`/g, "$1");
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/\*\*\*([^*]+)\*\*\*/g, "$1");
    text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
    text = text.replace(/__([^_]+)__/g, "$1");
    text = text.replace(/~~([^~]+)~~/g, "$1");
    text = text.replace(/\*([^*\n]+)\*/g, "$1");
    text = text.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2");
  }

  // Remove any remaining stray pipes or orphaned formatting markers
  text = text.replace(/\|+/g, " ");
  text = text.replace(/\s*·\s*(?:·\s*)+/g, " · ");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

/**
 * Safe-triangle pointer-aim check for the right-edge timeline rail (R69).
 * Returns true when the pointer is moving leftward from `prev` through `curr`
 * directly toward the currently open floating preview card `cardBox`, so brushing
 * across an adjacent tick while moving diagonally into the card does not flip turns.
 */
export function shouldHoldTimelineSwitch(
  prev: TimelinePointerPoint | null,
  curr: TimelinePointerPoint,
  cardBox: TimelineCardBox | null,
  pad = 16,
): boolean {
  if (!prev || !cardBox) return false;
  const leftDelta = prev.x - curr.x;
  // Vertical scrubbing or rightward movement should always switch immediately
  if (leftDelta <= 1.5) return false;
  const runToCard = Math.max(1, prev.x - cardBox.right);
  const slopePerLeftPx = (curr.y - prev.y) / leftDelta;
  const projectedY = prev.y + slopePerLeftPx * runToCard;
  return projectedY >= cardBox.top - pad && projectedY <= cardBox.bottom + pad;
}

export function buildTimelineRailNodes(
  task: Task,
  opts?: {
    inFlightTurn?: TimelineInFlightTurn | null;
    includeSnapshots?: boolean;
  },
): TimelineRailNode[] {
  const includeSnapshots = opts?.includeSnapshots !== false;
  const turns = recordedTurns(task)
    .slice()
    .sort((a, b) => a.at - b.at);
  const checkpoints = getTaskCheckpoints(task)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt);

  const rawInFlight = opts?.inFlightTurn;
  const activeInFlight =
    rawInFlight &&
    rawInFlight.prompt.trim() &&
    !turns.some((t) => t.id === rawInFlight.id)
      ? {
          id: rawInFlight.id,
          prompt: rawInFlight.prompt.trim(),
          at: rawInFlight.at ?? 0,
        }
      : null;

  if (turns.length === 0 && checkpoints.length === 0 && !activeInFlight) {
    return [];
  }

  const nodes: Omit<TimelineRailNode, "index" | "isLatest">[] = [];

  if (turns.length === 0) {
    for (const cp of checkpoints) {
      const snapName = includeSnapshots ? getCheckpointSnapshotName(cp) : undefined;
      const isSnap = Boolean(snapName);
      nodes.push({
        key: `cp:${cp.id}`,
        prompt: snapName || cp.summary,
        answer: stripMarkdownForPreview(
          includeSnapshots
            ? cp.snapshotNote || (snapName ? cp.summary : "")
            : "",
        ),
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
      } else if (includeSnapshots && isNamedSnapshot(cp)) {
        overflowNamed.push(cp);
      }
    }

    for (const cp of overflowNamed.filter((c) => c.turnCount <= 0)) {
      const snapName = getCheckpointSnapshotName(cp)!;
      nodes.push({
        key: `cp:${cp.id}`,
        prompt: snapName,
        answer: stripMarkdownForPreview(cp.snapshotNote || cp.summary),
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
      const named = includeSnapshots
        ? matched.filter((cp) => isNamedSnapshot(cp))
        : [];
      const bestSnapshot = named.at(-1);
      const bestCheckpoint = bestSnapshot ?? matched.at(-1);
      const snapName = bestSnapshot
        ? getCheckpointSnapshotName(bestSnapshot)
        : undefined;
      nodes.push({
        key: `turn:${turn.id}`,
        turnNumber,
        prompt: turn.user.replace(/\s+/g, " ").trim(),
        answer: stripMarkdownForPreview(turn.answer),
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
          answer: stripMarkdownForPreview(cp.snapshotNote || cp.summary),
          at: cp.createdAt,
          checkpoint: cp,
          snapshot: cp,
          snapshotName: snapName,
          snapshotSource: getCheckpointSnapshotSource(cp),
        });
      }
    }
  }

  if (activeInFlight) {
    nodes.push({
      key: `inflight:${activeInFlight.id}`,
      turnNumber: turns.length + 1,
      prompt: activeInFlight.prompt.replace(/\s+/g, " ").trim(),
      answer: "",
      at: activeInFlight.at,
      inFlight: true,
    });
  }

  return nodes.map((item, idx) => ({
    ...item,
    index: idx,
    isLatest: idx === nodes.length - 1,
  }));
}
