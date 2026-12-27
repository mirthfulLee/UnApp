import {
  BridgeError,
  checkCodexAppServerSupport,
  execute,
  extractValidatedIntentEnvelope,
} from "../codex.ts";
import {
  executeCodexAppServer,
  streamCodexAppServer,
  type CodexAppServerRunOptions,
} from "../codexAppServer.ts";
import { resolveAuthorizedLocalDir } from "../runtimeConfig.ts";
import {
  normalizeEffortOverride,
  normalizeModelOverride,
  parsePureIntent,
} from "../../src/protocol.ts";
import {
  intentToStreamEvents,
  type ModelProvider,
  type ProviderStatus,
  type StreamContext,
  type StreamEmit,
} from "./types.ts";

export type CodexTransportMode = "app-server" | "exec";

/**
 * Wraps the local Codex CLI using native `codex app-server` JSON-RPC incremental
 * streaming by default (falling back cleanly to single-shot `codex exec` only when
 * an older Codex CLI lacks `app-server` or `UNAPP_CODEX_TRANSPORT=exec` is forced).
 */
export function createCodexProvider(
  opts: CodexAppServerRunOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): ModelProvider {
  const preferExec = env.UNAPP_CODEX_TRANSPORT?.trim() === "exec";

  return {
    id: "codex",
    capabilities: Object.freeze({ streamingOps: !preferExec }),

    async status(signal: AbortSignal): Promise<ProviderStatus> {
      const res = (await execute(null, signal)) as {
        codex: { available: boolean; detail: string };
      };
      if (!res.codex.available) {
        return {
          id: "codex",
          available: false,
          detail: res.codex.detail,
          streamingOps: !preferExec,
        };
      }
      const hasAppServer =
        !preferExec &&
        (await checkCodexAppServerSupport(
          signal,
          opts.executable,
          opts.environment,
        ));
      return {
        id: "codex",
        available: true,
        detail: hasAppServer
          ? `${res.codex.detail} · app-server`
          : res.codex.detail,
        streamingOps: hasAppServer,
      };
    },

    async infer(data, signal, reportUsage) {
      const reqModel =
        opts.model ??
        ("modelId" in data ? normalizeModelOverride(data.modelId) : undefined);
      const reqEffort =
        opts.effort ??
        ("effort" in data ? normalizeEffortOverride(data.effort) : undefined);
      const reqLocalDir =
        opts.authorizedDir ??
        resolveAuthorizedLocalDir(
          "localDir" in data ? data.localDir : undefined,
          env,
        );
      const runOpts: CodexAppServerRunOptions = {
        ...opts,
        ...(reqModel ? { model: reqModel } : {}),
        ...(reqEffort ? { effort: reqEffort } : {}),
        ...(reqLocalDir ? { authorizedDir: reqLocalDir } : {}),
      };
      if (preferExec) {
        return execute(data, signal, reportUsage);
      }
      const hasAppServer = await checkCodexAppServerSupport(
        signal,
        opts.executable,
        opts.environment,
      );
      if (hasAppServer) {
        return executeCodexAppServer(data, signal, reportUsage, runOpts);
      }
      return execute(data, signal, reportUsage);
    },

    async inferStream(
      data,
      ctx: StreamContext,
      emit: StreamEmit,
      signal: AbortSignal,
      reportUsage?: (header: string) => void,
    ) {
      const reqModel = opts.model ?? normalizeModelOverride(data.modelId);
      const reqEffort = opts.effort ?? normalizeEffortOverride(data.effort);
      const reqLocalDir =
        opts.authorizedDir ?? resolveAuthorizedLocalDir(data.localDir, env);
      const runOpts: CodexAppServerRunOptions = {
        ...opts,
        ...(reqModel ? { model: reqModel } : {}),
        ...(reqEffort ? { effort: reqEffort } : {}),
        ...(reqLocalDir ? { authorizedDir: reqLocalDir } : {}),
      };
      if (!preferExec) {
        const hasAppServer = await checkCodexAppServerSupport(
          signal,
          opts.executable,
          opts.environment,
        );
        if (hasAppServer) {
          return streamCodexAppServer(
            data,
            ctx,
            emit,
            signal,
            reportUsage,
            runOpts,
          );
        }
      }
      let measuredUsage: string | undefined;
      const raw = await execute(data, signal, (h) => {
        measuredUsage = h;
        reportUsage?.(h);
      });
      if (signal.aborted) return;
      if (!raw || typeof raw !== "object" || !("intent" in raw)) {
        throw new BridgeError("invalid");
      }
      const envObj = extractValidatedIntentEnvelope(raw, ctx.lang);
      const events = intentToStreamEvents(
        envObj.intent,
        ctx,
        "codex",
        measuredUsage && measuredUsage !== "none" ? measuredUsage : undefined,
        {
          ...(envObj.initialRows?.length ? { initialRows: envObj.initialRows } : {}),
          ...(envObj.paQuestions?.length ? { paQuestions: envObj.paQuestions } : {}),
          ...(envObj.paNote ? { paNote: envObj.paNote } : {}),
        },
      );
      for (const ev of events) {
        if (signal.aborted) return;
        emit(ev);
      }
    },
  };
}

export const codexProvider: ModelProvider = createCodexProvider();
