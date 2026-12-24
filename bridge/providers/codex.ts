import { BridgeError, execute } from "../codex.ts";
import { parsePureIntent } from "../../src/protocol.ts";
import {
  intentToStreamEvents,
  type ModelProvider,
  type ProviderStatus,
  type StreamContext,
  type StreamEmit,
} from "./types.ts";

// Wraps the local Codex CLI (`bridge/codex.ts`, supporting macOS, WSL, and Linux).
// Honestly declares `streamingOps: false` because `codex exec --json` emits
// process lifecycle events rather than incremental token-level UI ops.
// After the single-shot agent_message passes full validation, it is wrapped
// into a valid `start -> op... -> commit` sequence for the unified stream engine.
export const codexProvider: ModelProvider = {
  id: "codex",
  capabilities: Object.freeze({ streamingOps: false }),

  async status(signal: AbortSignal): Promise<ProviderStatus> {
    const res = (await execute(null, signal)) as {
      codex: { available: boolean; detail: string };
    };
    return {
      id: "codex",
      available: res.codex.available,
      detail: res.codex.detail,
      streamingOps: false,
    };
  },

  async infer(data, signal, reportUsage) {
    return execute(data, signal, reportUsage);
  },

  async inferStream(
    data,
    ctx: StreamContext,
    emit: StreamEmit,
    signal: AbortSignal,
    reportUsage?: (header: string) => void,
  ) {
    let measuredUsage: string | undefined;
    const raw = await execute(data, signal, (h) => {
      measuredUsage = h;
      reportUsage?.(h);
    });
    if (signal.aborted) return;
    if (!raw || typeof raw !== "object" || !("intent" in raw)) {
      throw new BridgeError("invalid");
    }
    const intent = parsePureIntent(raw);
    const events = intentToStreamEvents(
      intent,
      ctx,
      "codex",
      measuredUsage && measuredUsage !== "none" ? measuredUsage : undefined,
    );
    for (const ev of events) {
      if (signal.aborted) return;
      emit(ev);
    }
  },
};
