import { randomBytes } from "node:crypto";
import type { CapturedFrameBinary, WindowCapture } from "./types.ts";

type StoredFrame = {
  frameId: string;
  buffer: Buffer;
  mimeType: "image/png" | "image/svg+xml";
  width: number;
  height: number;
  capturedAt: string;
  createdAtMs: number;
};

const DEFAULT_MAX_FRAMES = 24;
const DEFAULT_MAX_BYTES_PER_FRAME = 4 * 1024 * 1024;
const DEFAULT_FRAME_TTL_MS = 15 * 60 * 1000;

/**
 * Ephemeral in-memory LRU ring buffer for window-scoped screenshots.
 * NEVER persists frames to workspace SQLite, disk, or git.
 */
export class EphemeralScreenshotStore {
  private readonly frames = new Map<string, StoredFrame>();
  private readonly maxFrames: number;
  private readonly maxBytesPerFrame: number;
  private readonly ttlMs: number;

  constructor(opts?: {
    maxFrames?: number;
    maxBytesPerFrame?: number;
    ttlMs?: number;
  }) {
    this.maxFrames = Math.max(1, opts?.maxFrames ?? DEFAULT_MAX_FRAMES);
    this.maxBytesPerFrame = Math.max(
      16 * 1024,
      opts?.maxBytesPerFrame ?? DEFAULT_MAX_BYTES_PER_FRAME,
    );
    this.ttlMs = Math.max(5_000, opts?.ttlMs ?? DEFAULT_FRAME_TTL_MS);
  }

  put(binary: CapturedFrameBinary): WindowCapture {
    this.prune();
    if (binary.buffer.byteLength > this.maxBytesPerFrame) {
      throw new Error(
        `Captured window frame exceeds ${Math.round(this.maxBytesPerFrame / (1024 * 1024))} MiB limit.`,
      );
    }
    const frameId = `cu_frame_${randomBytes(12).toString("base64url")}`;
    const nowMs = Date.now();
    const capturedAt = new Date(nowMs).toISOString();

    // Evict oldest frames if over ring capacity
    while (this.frames.size >= this.maxFrames) {
      const oldestKey = this.frames.keys().next().value;
      if (!oldestKey) break;
      this.frames.delete(oldestKey);
    }

    this.frames.set(frameId, {
      frameId,
      buffer: Buffer.from(binary.buffer),
      mimeType: binary.mimeType,
      width: Math.max(1, Math.round(binary.width)),
      height: Math.max(1, Math.round(binary.height)),
      capturedAt,
      createdAtMs: nowMs,
    });

    return {
      frameId,
      url: `/api/computer-use/screenshots/${frameId}`,
      width: Math.max(1, Math.round(binary.width)),
      height: Math.max(1, Math.round(binary.height)),
      capturedAt,
      mimeType: binary.mimeType,
    };
  }

  get(frameId: string): StoredFrame | undefined {
    this.prune();
    const hit = this.frames.get(frameId);
    if (!hit) return undefined;
    // Refresh LRU order on read
    this.frames.delete(frameId);
    this.frames.set(frameId, hit);
    return hit;
  }

  prune(nowMs = Date.now()): number {
    let removed = 0;
    for (const [id, entry] of this.frames.entries()) {
      if (nowMs - entry.createdAtMs > this.ttlMs) {
        this.frames.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    this.prune();
    return this.frames.size;
  }

  clear(): void {
    this.frames.clear();
  }
}
