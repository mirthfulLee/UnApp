import { BridgeError } from "./codex.ts";

export const DEFAULT_MAX_CONCURRENT_PER_AGENT = 4;
export const MIN_CONCURRENT_PER_AGENT = 1;
export const MAX_CONCURRENT_PER_AGENT_CAP = 16;

export function getMaxConcurrentPerAgent(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.UNAPP_MAX_CONCURRENT_PER_AGENT?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_MAX_CONCURRENT_PER_AGENT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_CONCURRENT_PER_AGENT;
  return Math.max(
    MIN_CONCURRENT_PER_AGENT,
    Math.min(MAX_CONCURRENT_PER_AGENT_CAP, parsed),
  );
}

export type SlotWaitInfo = {
  reason: "session" | "capacity";
  position: number;
  activeForAgent: number;
  maxForAgent: number;
};

export type AcquireSlotOptions = {
  agentKey: string;
  /** Tier-1 serialization keys (e.g. surfaceId, pappId, backendSessionId). */
  sessionKeys?: readonly (string | undefined | null)[];
  maxConcurrent?: number;
  signal?: AbortSignal;
  onWait?: (info: SlotWaitInfo) => void;
};

export type SlotLease = {
  agentKey: string;
  sessionKeys: readonly string[];
  waited: boolean;
  waitReason?: "session" | "capacity";
  release: () => void;
};

type QueueWaiter = {
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: () => void;
  reject: (err: Error) => void;
  settled: boolean;
};

class AbortableKeyMutex {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, QueueWaiter[]>();

  isHeld(key: string): boolean {
    return this.held.has(key);
  }

  activeKeys(): string[] {
    return Array.from(this.held);
  }

  async acquire(
    key: string,
    signal?: AbortSignal,
    onWait?: (position: number) => void,
  ): Promise<{ waited: boolean; release: () => void }> {
    if (signal?.aborted) {
      throw new BridgeError("timeout");
    }
    if (!this.held.has(key)) {
      this.held.add(key);
      return { waited: false, release: this.makeReleaser(key) };
    }
    const queue = this.queues.get(key) ?? [];
    this.queues.set(key, queue);
    onWait?.(queue.length + 1);

    await new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = {
        signal,
        resolve,
        reject,
        settled: false,
      };
      if (signal) {
        const onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          if (queue.length === 0) this.queues.delete(key);
          reject(new BridgeError("timeout"));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      queue.push(waiter);
    });

    return { waited: true, release: this.makeReleaser(key) };
  }

  private makeReleaser(key: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const queue = this.queues.get(key);
      if (queue) {
        while (queue.length > 0) {
          const next = queue.shift()!;
          if (next.onAbort && next.signal) {
            next.signal.removeEventListener("abort", next.onAbort);
          }
          if (next.settled || next.signal?.aborted) {
            continue;
          }
          next.settled = true;
          if (queue.length === 0) this.queues.delete(key);
          // Hand ownership directly to the next FIFO waiter without dropping the lock
          next.resolve();
          return;
        }
        if (queue.length === 0) this.queues.delete(key);
      }
      this.held.delete(key);
    };
  }
}

type SemaphoreBucket = {
  active: number;
  queue: QueueWaiter[];
};

/**
 * Two-Tier Concurrency Scheduler (R72):
 *
 * - Tier 1 (Per-PApp / Per-Session Serialization): requests targeting the exact same
 *   `surfaceId` / `pappId` or `backendSessionId` serialize cleanly in FIFO order so a
 *   single persistent backend thread never races with itself.
 * - Tier 2 (Cross-PApp Parallelism + Graceful Overflow Semaphore): distinct PApps on
 *   the SAME Agent backend execute in parallel up to `maxConcurrent` (default 4,
 *   configurable via `UNAPP_MAX_CONCURRENT_PER_AGENT`). Excess bursts wait gracefully
 *   in an abortable async FIFO queue instead of failing with `"<Agent> is busy"`.
 */
export class BridgeConcurrencyScheduler {
  private readonly sessionMutex = new AbortableKeyMutex();
  private readonly agentBuckets = new Map<string, SemaphoreBucket>();
  private readonly defaultMaxConcurrent: number;

  constructor(opts?: { maxConcurrentPerAgent?: number; env?: NodeJS.ProcessEnv }) {
    this.defaultMaxConcurrent =
      opts?.maxConcurrentPerAgent !== undefined
        ? Math.max(
            MIN_CONCURRENT_PER_AGENT,
            Math.min(MAX_CONCURRENT_PER_AGENT_CAP, Math.floor(opts.maxConcurrentPerAgent)),
          )
        : getMaxConcurrentPerAgent(opts?.env);
  }

  private bucketFor(agentKey: string): SemaphoreBucket {
    let b = this.agentBuckets.get(agentKey);
    if (!b) {
      b = { active: 0, queue: [] };
      this.agentBuckets.set(agentKey, b);
    }
    return b;
  }

  getStats(): {
    activeByAgent: Record<string, number>;
    queuedByAgent: Record<string, number>;
    activeSessionKeys: string[];
  } {
    const activeByAgent: Record<string, number> = {};
    const queuedByAgent: Record<string, number> = {};
    for (const [k, b] of this.agentBuckets.entries()) {
      if (b.active > 0) activeByAgent[k] = b.active;
      if (b.queue.length > 0) queuedByAgent[k] = b.queue.length;
    }
    return {
      activeByAgent,
      queuedByAgent,
      activeSessionKeys: this.sessionMutex.activeKeys(),
    };
  }

  async acquireSlot(opts: AcquireSlotOptions): Promise<SlotLease> {
    const agentKey = opts.agentKey.trim() || "default";
    const maxForAgent = Math.max(
      MIN_CONCURRENT_PER_AGENT,
      Math.min(
        MAX_CONCURRENT_PER_AGENT_CAP,
        opts.maxConcurrent ?? this.defaultMaxConcurrent,
      ),
    );
    // Deduplicate and sort Tier-1 keys lexicographically to guarantee deadlock-free locking
    const sessionKeys = Array.from(
      new Set(
        (opts.sessionKeys ?? [])
          .map((k) => (typeof k === "string" ? k.trim() : ""))
          .filter(Boolean),
      ),
    ).sort();

    if (opts.signal?.aborted) {
      throw new BridgeError("timeout");
    }

    const acquiredTier1: Array<() => void> = [];
    let waited = false;
    let waitReason: "session" | "capacity" | undefined;

    const releaseTier1 = () => {
      for (let i = acquiredTier1.length - 1; i >= 0; i -= 1) {
        acquiredTier1[i]();
      }
      acquiredTier1.length = 0;
    };

    try {
      // Tier 1: Acquire per-surface / per-session locks in canonical order
      for (const key of sessionKeys) {
        const res = await this.sessionMutex.acquire(key, opts.signal, (pos) => {
          waited = true;
          waitReason = "session";
          const b = this.agentBuckets.get(agentKey);
          opts.onWait?.({
            reason: "session",
            position: pos,
            activeForAgent: b?.active ?? 0,
            maxForAgent,
          });
        });
        if (res.waited) {
          waited = true;
          waitReason = waitReason ?? "session";
        }
        acquiredTier1.push(res.release);
      }

      // Re-check abort right after Tier-1 await before entering Tier-2 queue
      if (opts.signal?.aborted) {
        throw new BridgeError("timeout");
      }

      // Tier 2: Acquire per-agent concurrency semaphore slot
      const bucket = this.bucketFor(agentKey);
      if (bucket.active < maxForAgent) {
        bucket.active += 1;
      } else {
        waited = true;
        waitReason = "capacity";
        const position = bucket.queue.length + 1;
        opts.onWait?.({
          reason: "capacity",
          position,
          activeForAgent: bucket.active,
          maxForAgent,
        });

        await new Promise<void>((resolve, reject) => {
          if (opts.signal?.aborted) {
            reject(new BridgeError("timeout"));
            return;
          }
          const waiter: QueueWaiter = {
            signal: opts.signal,
            resolve,
            reject,
            settled: false,
          };
          if (opts.signal) {
            const onAbort = () => {
              if (waiter.settled) return;
              waiter.settled = true;
              const idx = bucket.queue.indexOf(waiter);
              if (idx >= 0) bucket.queue.splice(idx, 1);
              if (bucket.active === 0 && bucket.queue.length === 0) {
                this.agentBuckets.delete(agentKey);
              }
              reject(new BridgeError("timeout"));
            };
            waiter.onAbort = onAbort;
            opts.signal.addEventListener("abort", onAbort, { once: true });
          }
          bucket.queue.push(waiter);
        });
      }
    } catch (err) {
      releaseTier1();
      throw err;
    }

    let released = false;
    const release = () => {
      if (released) return;
      released = true;

      // Release Tier 2 first (handing directly to next non-aborted FIFO waiter if any)
      const bucket = this.agentBuckets.get(agentKey);
      if (bucket) {
        let handedOff = false;
        while (bucket.queue.length > 0) {
          const next = bucket.queue.shift()!;
          if (next.onAbort && next.signal) {
            next.signal.removeEventListener("abort", next.onAbort);
          }
          if (next.settled || next.signal?.aborted) {
            continue;
          }
          next.settled = true;
          handedOff = true;
          next.resolve();
          break;
        }
        if (!handedOff) {
          bucket.active = Math.max(0, bucket.active - 1);
        }
        if (bucket.active === 0 && bucket.queue.length === 0) {
          this.agentBuckets.delete(agentKey);
        }
      }

      // Release Tier 1 session locks
      releaseTier1();
    };

    return {
      agentKey,
      sessionKeys,
      waited,
      ...(waitReason ? { waitReason } : {}),
      release,
    };
  }
}

const providerSessionMutex = new AbortableKeyMutex();

/**
 * Serializes direct provider calls sharing the exact same backend `sessionId`/`threadId`
 * (e.g. `codex:<threadId>`, `acp:<agentId>:<sessionId>`, `claude:<sessionId>`) while
 * allowing all distinct sessions/PApps to execute in parallel without contention.
 */
export async function runWithSessionMutex<T>(
  sessionKey: string | undefined | null,
  signal: AbortSignal | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const key = sessionKey?.trim();
  if (!key) return fn();
  const lease = await providerSessionMutex.acquire(key, signal);
  try {
    return await fn();
  } finally {
    lease.release();
  }
}
