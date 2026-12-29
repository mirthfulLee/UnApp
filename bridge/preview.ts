import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Plugin } from "vite";
import {
  progressUpdateToActivityStep,
  type StructuredProgressInput,
} from "./activityTranslator.ts";
import type {
  ActivityStep,
  ComputerUseLiveSnapshot,
} from "../src/liveActivity.ts";
import { request } from "../src/collaboration.ts";
import { languages } from "./locale.ts";
import {
  command,
  assignment,
  maxBytes,
  streamCommand,
  type BackendSessionRef,
  type Command,
  type Intent,
} from "../src/protocol.ts";
import {
  sanitizeInitialRows,
} from "../src/paQuestions.ts";
import {
  applyProactiveGuidancePolicy,
  validateSubstantivePApp,
} from "./substantiveGate.ts";
import { handleMediaImageRoute } from "./mediaProxy.ts";
import { classifyMultiTurnEvolution } from "../src/pappEvolution.ts";
import { reflectionInput } from "../src/reflection.ts";
import { BridgeError } from "./codex.ts";
import { BridgeConcurrencyScheduler } from "./concurrencyScheduler.ts";
import {
  ALLOWED_DELIVERABLE_WRITE_EXTENSIONS,
  registerExecutionPolicyClassifier,
  resolveScopedLocalPath,
} from "./executionPolicy.ts";
import {
  DocumentIngestError,
  ingestDocumentBuffer,
  ingestLinkedFolderDocument,
} from "./documentIngest.ts";
import {
  buildContentDisposition,
  DeliverableStore,
} from "./deliverables.ts";
import {
  EXPORTABLE_DELIVERABLE_FORMATS,
  type DeliverablePayload,
  type ExportableDeliverableFormat,
} from "../src/deliverables.ts";
import {
  extractRoutineIntent,
  routineConfigInputSchema,
  type RoutineConfigInput,
} from "../src/routines.ts";
import {
  RoutineScheduler,
  RoutineSchedulerError,
} from "./routineScheduler.ts";
import {
  registerHostActionDriver,
  TaskExecutionRegistry,
  TaskRunnerError,
} from "./taskRunner.ts";
import {
  classifyComputerUseAction,
  ComputerUseController,
  type ComputerUseActionType,
  type ComputerUseSessionControlAction,
} from "./computerUse/index.ts";
import { disposeAllCodexSessions, evictCodexSession } from "./codexAppServer.ts";
import { disposeAllAcpSessions, evictAcpSession } from "./acp.ts";
import { ensureStreamCommitContext } from "./contextMeter.ts";
import { smartTruncate } from "../src/smartTruncate.ts";
import { getResultBackendSession } from "./sessionContext.ts";
import {
  activeAgentId,
  allProviderStatuses,
  intentToStreamEvents,
  isTestDemoEnabled,
  listPublicAcpPresets,
  normalizeAgentId,
  readAcpConfig,
  readAgUiConfig,
  readAntigravityConfig,
  resolveAgentProvider,
  resolveFallbackRealProvider,
  resolveProvider,
  resolveRequestAgentId,
  type ModelProviderId,
  type StreamFaultMode,
  type UnifiedAgentId,
} from "./providers/index.ts";
import {
  actuatePAppWithProvider,
  attachCommandResearch,
  executeCrossAppResearch,
  type CrossAppResearchResult,
} from "./crossAppResearch.ts";
import { getAgentModelCatalog } from "./modelCatalog.ts";
import {
  getAgentsUsageSnapshot,
  normalizeUsageRange,
  recordUnappUsage,
} from "./agentUsage.ts";
import {
  allowed,
  allowedAgentModels,
  allowedAgentUsage,
  allowedAppAccessApi,
  allowedAuth,
  allowedCodingSessionsApi,
  allowedCompanion,
  allowedComputerUseApi,
  allowedDeliverablesApi,
  allowedDocumentsApi,
  allowedPaPresetsApi,
  allowedPlugins,
  allowedRoutinesApi,
  allowedRuntimeSettings,
  allowedTasksApi,
  allowedWorkspace,
  applyCompanionCorsHeaders,
  beginSse,
  extractCompanionDeviceIdFromUrl,
  extractCodingSessionRoute,
  extractComputerUseFrameId,
  extractComputerUseSessionId,
  extractDeliverableIdFromUrl,
  extractPaPresetsRoute,
  extractRoutineRouteFromUrl,
  extractTaskApprovalProposalId,
  extractTaskRunControlId,
  isAgentModelsUrl,
  isAgentUsageUrl,
  isAppAccessApiUrl,
  isAuthUrl,
  isCodingSessionsApiUrl,
  isCompanionUrl,
  isComputerUseApiUrl,
  isCrossOriginRequest,
  isDeliverablesApiUrl,
  isDesktopHostOnlyApiUrl,
  isDocumentsApiUrl,
  isMediaImageUrl,
  isPaPresetsApiUrl,
  isPluginsUrl,
  isPublicCompanionHandshakeUrl,
  isRoutinesApiUrl,
  isRuntimeSettingsUrl,
  isStreamIntentUrl,
  isTasksApiUrl,
  isWorkspaceUrl,
  maxDocumentIngestBytes,
  maxWorkspaceBytes,
  parseValidCorsOrigin,
  parseViewportHint,
  readBody,
  send,
  validateIntentPayloadGuards,
  writeSse,
  type HttpGuardOptions,
} from "./http.ts";
import { getWorkspaceDb } from "./workspaceDb.ts";
import {
  buildPaPresetApiPayload,
  compilePaHarnessPromptFragment,
  loadPersistedPaSeedRecord,
  PaSecurityKernelError,
  resetAndPersistPa,
  seedAndPersistPa,
  setActivePaSeedResolver,
} from "./paPresets/index.ts";
import { HarnessKernelError } from "../src/harness/index.ts";
import {
  detectOpenUIEvolutionMode,
  extractOpenUIMeta,
  stripOpenUIModeDirective,
  type OpenUICanvasEvolutionMode,
} from "../src/openui/runtime.ts";
import { closeHosts, handleMcp, resetServiceLinks } from "./host.ts";
import {
  DEFAULT_COMPANION_PORT,
  RuntimeConfigError,
  effectiveAllowedLocalDirs,
  effectiveLocalFilesRoot,
  readComputerUseConfig,
  readExecutionPolicyConfig,
  readMobileCompanionConfig,
  readRuntimeConfig,
  resolveAuthorizedLocalDir,
  summarizeMcpConnectors,
  updateRuntimeSettings,
  writeMobileCompanionConfig,
} from "./runtimeConfig.ts";
import {
  DynamicCompanionServer,
  MobileCompanionManager,
  clearCompanionSessionCookie,
  isCompanionListenerRequest,
  isValidCompanionPort,
  type CompanionAuthResult,
} from "./mobileCompanion.ts";
import {
  invokeServicePlugin,
  listServicePlugins,
  updateServicePlugins,
} from "./servicePlugins.ts";
import { getAppAccessRuntime } from "./appAccessRuntime.ts";
import {
  CodingSessionError,
  CodingSessionHostRuntime,
  type CodingSessionStatus,
} from "./codingSessions/index.ts";
import { HardPaymentBlockerError } from "./browserBridge/index.ts";
import { PluginDriverError } from "./pluginDrivers/httpSafe.ts";
import { resolveWorkspaceRoot } from "./localFiles.ts";
import { callback, google, resetGoogleSessions } from "./google.ts";
import { mockGoogle } from "./googleMock.ts";
import {
  accessAuth,
  assertAccessPolicy,
  configuredWorkspaceScope,
  isAccessAuthRequired,
  isAllowedRequestHost,
  isLoopbackRemoteAddress,
  resolveEffectiveWorkspaceScope,
} from "./accessAuth.ts";
import { clearVault, getVaultSummary } from "./sessionVault.ts";

const PROVIDERS = new Set<ModelProviderId>([
  "codex",
  "antigravity",
  "acp",
  "ag-ui",
  "openai-compatible",
  "demo-stream",
]);
const FAULTS = new Set<StreamFaultMode>([
  "none",
  "out_of_order",
  "duplicate",
  "abort",
  "error",
  "malicious",
]);

function parseStreamQuery(url: string): {
  agentId?: UnifiedAgentId;
  provider?: ModelProviderId | UnifiedAgentId;
  delayMs?: number;
  fault?: StreamFaultMode;
} {
  const idx = url.indexOf("?");
  if (idx === -1) return {};
  const params = new URLSearchParams(url.slice(idx + 1));
  const out: {
    agentId?: UnifiedAgentId;
    provider?: ModelProviderId | UnifiedAgentId;
    delayMs?: number;
    fault?: StreamFaultMode;
  } = {};
  const agentParam = normalizeAgentId(
    params.get("agentId") ?? params.get("agent"),
  );
  const p = params.get("provider");
  if (agentParam) {
    out.agentId = agentParam;
    out.provider = agentParam;
  } else if (p && PROVIDERS.has(p as ModelProviderId)) {
    out.provider = p as ModelProviderId;
  }
  const d = params.get("delayMs");
  if (d !== null && /^\d+$/.test(d)) {
    const n = Number(d);
    if (n >= 0 && n <= 2000) out.delayMs = n;
  }
  const f = params.get("fault");
  if (f && FAULTS.has(f as StreamFaultMode)) out.fault = f as StreamFaultMode;
  return out;
}

const optStr = (v: unknown) => (typeof v === "string" ? v : undefined);

export function shouldActuateActivePApp(cmd: Command): boolean {
  if (!cmd.surfaceContext?.pappState) return false;
  return classifyMultiTurnEvolution(cmd.text, cmd.surfaceContext).mode === "refine";
}

const HEARTBEAT_LABELS_EN = [
  "Analyzing your request and planning the response…",
  "Designing interactive layout and controls…",
  "Polishing details…",
];
const HEARTBEAT_LABELS_ZH = [
  "正在构思结构并编排内容…",
  "正在生成专属互动视图…",
  "正在打磨细节与数据联动…",
];

/**
 * Starts a lightweight SSE progress heartbeat timer (default 2.5s) during long
 * model thinking turns. Respects client disconnect and AbortSignal cleanly with
 * zero timer leaks.
 */
export function startSseProgressHeartbeat(opts: {
  lang: "en" | "zh";
  signal: AbortSignal;
  intervalMs?: number;
  getLastEventAt: () => number;
  isSuppressed?: () => boolean;
  emit: (upd: { stage: string; label: string; labelZh: string }) => void;
}): () => void {
  const intervalMs = Math.max(50, opts.intervalMs ?? 2500);
  let tick = 0;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    opts.signal.removeEventListener("abort", stop);
  };
  const timer = setInterval(() => {
    if (stopped || opts.signal.aborted) {
      stop();
      return;
    }
    if (opts.isSuppressed?.()) return;
    if (Date.now() - opts.getLastEventAt() < intervalMs - 50) return;
    const idx = tick % HEARTBEAT_LABELS_EN.length;
    tick += 1;
    opts.emit({
      stage: "thinking",
      label: HEARTBEAT_LABELS_EN[idx],
      labelZh: HEARTBEAT_LABELS_ZH[idx],
    });
  }, intervalMs);
  timer.unref?.();
  opts.signal.addEventListener("abort", stop, { once: true });
  return stop;
}

function remoteAllowed(req: IncomingMessage, allowCompanion = false): boolean {
  if (allowCompanion) return true;
  if (isAccessAuthRequired()) return true;
  return isLoopbackRemoteAddress(req.socket.remoteAddress);
}

function resolveScopeOverride(
  requested: string | undefined,
  unifiedScope: string | null,
): string | undefined {
  if (!unifiedScope) return requested;
  if (!requested || requested === "default") return unifiedScope;
  return requested;
}

function buildAuthStatusPayload(authenticated: boolean) {
  const required = isAccessAuthRequired();
  const effectiveScope = resolveEffectiveWorkspaceScope(process.env, authenticated);
  const vault = getVaultSummary();
  return {
    required,
    authenticated,
    mode: required ? ("token" as const) : ("loopback" as const),
    workspaceScope: authenticated ? effectiveScope : null,
    unifiedScope: authenticated && Boolean(effectiveScope),
    vault: authenticated
      ? vault
      : {
          enabled: vault.enabled,
        },
  };
}

async function handleAuthRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (!remoteAllowed(req, opts?.isRemoteCompanion) || !allowedAuth(req, process.env, opts?.httpOpts)) {
    return send(res, { error: "input" }, 403);
  }
  res.setHeader("X-Unapp-Usage", "none");
  if (req.url === "/api/auth/status" && req.method === "GET") {
    const authenticated = opts?.isRemoteCompanion
      ? true
      : accessAuth.isAuthenticated(req);
    return send(res, buildAuthStatusPayload(authenticated));
  }
  if (opts?.isRemoteCompanion) {
    return send(res, { error: "desktop_host_only" }, 403);
  }
  if (req.url === "/api/auth/login" && req.method === "POST") {
    try {
      const raw = await readBody(req, maxBytes);
      const body = JSON.parse(raw) as { token?: unknown };
      const result = accessAuth.login(req, body?.token);
      if (!result.ok) {
        if (result.retryAfterSec) {
          res.setHeader("Retry-After", String(result.retryAfterSec));
        }
        return send(
          res,
          {
            ok: false,
            error: result.error,
            ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
          },
          result.status,
        );
      }
      res.setHeader("Set-Cookie", result.cookie);
      return send(res, { ok: true, ...buildAuthStatusPayload(true) }, 200);
    } catch {
      return send(res, { ok: false, error: "invalid_input" }, 400);
    }
  }
  if (req.url === "/api/auth/logout" && req.method === "POST") {
    try {
      await readBody(req, maxBytes);
    } catch {
      return send(res, { error: "input" }, 400);
    }
    const clearCookie = accessAuth.logout(req);
    res.setHeader("Set-Cookie", clearCookie);
    return send(res, {
      ok: true,
      ...buildAuthStatusPayload(!isAccessAuthRequired()),
    });
  }
  if (req.url === "/api/auth/vault/clear" && req.method === "POST") {
    if (isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
      return send(res, { error: "unauthorized", authRequired: true }, 401);
    }
    try {
      await readBody(req, maxBytes);
    } catch {
      return send(res, { error: "input" }, 400);
    }
    clearVault();
    closeHosts();
    resetGoogleSessions();
    return send(res, { ok: true, vault: getVaultSummary() });
  }
  return send(res, { error: "input" }, 404);
}

async function handleWorkspaceRoute(
  req: IncomingMessage,
  res: ServerResponse,
  unifiedScope: string | null,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (
    !remoteAllowed(req, opts?.isRemoteCompanion) ||
    !allowedWorkspace(req, process.env, opts?.httpOpts)
  ) {
    return send(res, { error: "input" }, 403);
  }
  if (!opts?.isRemoteCompanion && isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
    return send(res, { error: "unauthorized", authRequired: true }, 401);
  }
  res.setHeader("X-Unapp-Usage", "none");
  try {
    const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
    const db = getWorkspaceDb();
    const qs = (k: string) => parsedUrl.searchParams.get(k) ?? undefined;
    if (parsedUrl.pathname === "/api/workspace/status" && req.method === "GET") {
      return send(res, db.status(resolveScopeOverride(qs("scope"), unifiedScope)));
    }
    if (parsedUrl.pathname === "/api/workspace/state" && req.method === "GET") {
      return send(res, {
        ok: true,
        ...db.readState({
          scopeId: resolveScopeOverride(qs("scope"), unifiedScope),
          paId: qs("paId"),
          workspaceKey: qs("workspaceKey"),
        }),
      });
    }
    if (parsedUrl.pathname === "/api/workspace/state" && req.method === "DELETE") {
      return send(
        res,
        db.deleteState({
          scopeId: resolveScopeOverride(qs("scope"), unifiedScope),
          paId: qs("paId"),
          workspaceKey: qs("workspaceKey"),
        }),
      );
    }
    const body = JSON.parse(await readBody(req, maxWorkspaceBytes)) as Record<
      string,
      unknown
    >;
    const writeBase = {
      scopeId: resolveScopeOverride(optStr(body.scopeId), unifiedScope),
      paId: optStr(body.paId),
      workspaceKey: optStr(body.workspaceKey),
      workspace: body.workspace,
      uiChoices: body.uiChoices,
      datasets: body.datasets,
      harness: body.harness,
    };
    if (parsedUrl.pathname === "/api/workspace/state" && req.method === "PUT") {
      const w = db.writeState({
        ...writeBase,
        expectedVersion:
          typeof body.expectedVersion === "number" ? body.expectedVersion : undefined,
        activate: body.activate === true,
      });
      return w.ok
        ? send(res, w)
        : send(
            res,
            {
              error: "conflict",
              currentVersion: w.currentVersion,
              updatedAt: w.updatedAt,
              state: w.state,
            },
            409,
          );
    }
    if (parsedUrl.pathname === "/api/workspace/mode" && req.method === "POST") {
      const scopeId = resolveScopeOverride(optStr(body.scopeId), unifiedScope);
      db.setEnabled(scopeId, body.enabled === true);
      return send(res, db.status(scopeId));
    }
    return send(res, { error: "input" }, 404);
  } catch (err) {
    if ((err as { status?: number })?.status === 413)
      return send(res, { error: "input" }, 413);
    return send(
      res,
      {
        error: "input",
        detail: err instanceof Error ? err.message : "invalid workspace request",
      },
      400,
    );
  }
}

async function buildRuntimeSettingsResponse(
  signal: AbortSignal,
  opts?: { isRemoteCompanion?: boolean },
) {
  const statusInfo = await allProviderStatuses(signal);
  const cfg = readRuntimeConfig();
  const env = process.env;
  const effRoot = effectiveLocalFilesRoot(env);
  let effectiveLabel = "sample-workspace";
  let mode: "custom" | "sample" = "sample";
  try {
    const bundleDir = env.UNAPP_BUNDLE_DIR?.trim();
    const defaultSampleDir =
      env.UNAPP_SAMPLE_WORKSPACE_DIR?.trim() ||
      (bundleDir && existsSync(resolve(bundleDir, "assets", "sample-workspace"))
        ? resolve(bundleDir, "assets", "sample-workspace")
        : resolve("bridge/sample-workspace"));
    const resolved = resolveWorkspaceRoot(defaultSampleDir, effRoot.root);
    effectiveLabel = resolved.rootLabel;
    mode = resolved.mode;
  } catch {
    effectiveLabel = "sample-workspace";
    mode = "sample";
  }
  const hasEnvKey = Boolean(env.UNAPP_API_KEY?.trim());
  const hasCfgKey = Boolean(cfg.openaiCompatible?.apiKey?.trim());
  const agCfg = readAntigravityConfig(env);
  const agUiCfg = readAgUiConfig(env);
  const acpCfg = readAcpConfig(env);
  const acpPresets = listPublicAcpPresets(env);
  const hasEnvAgToken = Boolean(
    env.UNAPP_AGUI_TOKEN?.trim() || env.UNAPP_ANTIGRAVITY_TOKEN?.trim(),
  );
  const hasCfgAgToken = Boolean(
    cfg.agUi?.authToken?.trim() || cfg.antigravity?.authToken?.trim(),
  );
  const effectiveScope = resolveEffectiveWorkspaceScope(process.env, true);
  const demoEnabled = isTestDemoEnabled(env);
  const visibleActiveAgentId =
    !demoEnabled &&
    (cfg.defaultAgentId === "demo-stream" || cfg.activeAgentId === "demo-stream")
      ? statusInfo.defaultAgentId
      : (cfg.defaultAgentId ?? cfg.activeAgentId ?? statusInfo.defaultAgentId);
  const visibleActiveProvider =
    !demoEnabled && cfg.activeProvider === "demo-stream"
      ? statusInfo.provider.id
      : (cfg.activeProvider ?? statusInfo.provider.id);
  return {
    activeAgentId: visibleActiveAgentId,
    defaultAgentId: statusInfo.defaultAgentId,
    effectiveAgentId: statusInfo.activeAgentId,
    enabledAgentIds: statusInfo.enabledAgentIds,
    activeProvider: visibleActiveProvider,
    effectiveProvider: statusInfo.provider.id,
    envOverrides: {
      agent: Boolean(env.UNAPP_AGENT?.trim()),
      provider: Boolean(env.UNAPP_PROVIDER?.trim()),
      antigravityMode: Boolean(env.UNAPP_ANTIGRAVITY_MODE?.trim()),
      antigravityModel: Boolean(env.UNAPP_ANTIGRAVITY_MODEL?.trim()),
      antigravityEffort: Boolean(env.UNAPP_ANTIGRAVITY_EFFORT?.trim()),
      antigravityUrl: Boolean(env.UNAPP_ANTIGRAVITY_URL?.trim()),
      antigravityToken: Boolean(env.UNAPP_ANTIGRAVITY_TOKEN?.trim()),
      agUiUrl: Boolean(
        env.UNAPP_AGUI_URL?.trim() || env.UNAPP_ANTIGRAVITY_URL?.trim(),
      ),
      agUiToken: hasEnvAgToken,
      acpAgent: Boolean(env.UNAPP_ACP_AGENT?.trim()),
      acpBin: Boolean(env.UNAPP_ACP_BIN?.trim()),
      acpModel: Boolean(env.UNAPP_ACP_MODEL?.trim()),
      openaiBase: Boolean(env.UNAPP_API_BASE?.trim()),
      openaiModel: Boolean(env.UNAPP_MODEL?.trim()),
      openaiKey: hasEnvKey,
      localFilesRoot: Boolean(env.UNAPP_LOCAL_FILES_ROOT?.trim()),
    },
    antigravity: {
      mode: agCfg.mode,
      model: agCfg.model ?? "",
      effort: agCfg.effort ?? "",
      endpointUrl: agCfg.endpointUrl ?? "",
      hasAuthToken: hasEnvAgToken || hasCfgAgToken,
      tokenSource: hasEnvAgToken ? "env" : hasCfgAgToken ? "config" : "none",
    },
    agUi: {
      endpointUrl: agUiCfg.endpointUrl ?? "",
      model: agUiCfg.model ?? "",
      hasAuthToken: hasEnvAgToken || hasCfgAgToken,
      tokenSource: hasEnvAgToken ? "env" : hasCfgAgToken ? "config" : "none",
    },
    customAcp: {
      command: cfg.customAcp?.command ?? acpCfg.customCommand ?? "",
      args: cfg.customAcp?.args ?? acpCfg.customArgs ?? [],
      model: cfg.customAcp?.model ?? acpCfg.model ?? "",
    },
    acp: {
      agentId: acpCfg.agentId,
      customCommand: acpCfg.customCommand ?? "",
      customArgs: acpCfg.customArgs ?? [],
      model: acpCfg.model ?? "",
      installedCount: statusInfo.acp.installedCount,
      installedAgents: statusInfo.acp.installedAgents,
      presets: acpPresets,
    },
    openaiCompatible: {
      apiBase: env.UNAPP_API_BASE?.trim() || cfg.openaiCompatible?.apiBase || "",
      model: env.UNAPP_MODEL?.trim() || cfg.openaiCompatible?.model || "",
      hasApiKey: hasEnvKey || hasCfgKey,
      keySource: hasEnvKey ? "env" : hasCfgKey ? "config" : "none",
    },
    localFiles: {
      configuredRoot: opts?.isRemoteCompanion ? null : (cfg.localFilesRoot ?? null),
      allowedDirs: opts?.isRemoteCompanion ? [] : effectiveAllowedLocalDirs(env),
      effectiveLabel,
      mode,
      source: effRoot.source,
    },
    executionPolicy: readExecutionPolicyConfig(env),
    computerUse: readComputerUseConfig(env),
    isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
    accessSecurity: {
      mode: isAccessAuthRequired(env) ? ("token" as const) : ("loopback" as const),
      required: isAccessAuthRequired(env),
      authenticated: true,
      workspaceScope: effectiveScope ?? "default",
      unifiedScope: Boolean(effectiveScope),
    },
    vault: getVaultSummary(env),
    agents: statusInfo.agents,
    providers: statusInfo.providers,
    provider: statusInfo.provider,
    codex: statusInfo.codex,
    mcpConnectors: summarizeMcpConnectors(),
  };
}

async function handleAgentModelsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (
    !remoteAllowed(req, opts?.isRemoteCompanion) ||
    !allowedAgentModels(req, process.env, opts?.httpOpts)
  ) {
    return send(res, { error: "input" }, 403);
  }
  if (!opts?.isRemoteCompanion && isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
    return send(res, { error: "unauthorized", authRequired: true }, 401);
  }
  res.setHeader("X-Unapp-Usage", "none");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  res.once("close", () => controller.abort());
  try {
    const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
    const rawAgent = parsedUrl.searchParams.get("agentId")?.trim();
    const refresh = parsedUrl.searchParams.get("refresh") === "1";
    const resolvedId = rawAgent
      ? normalizeAgentId(rawAgent)
      : activeAgentId(process.env);
    if (!resolvedId) {
      return send(res, { error: "input" }, 400);
    }
    if (resolvedId === "demo-stream" && !isTestDemoEnabled(process.env)) {
      return send(res, { error: "input" }, 400);
    }
    const catalog = await getAgentModelCatalog(resolvedId, controller.signal, {
      refresh,
    });
    return send(res, catalog);
  } catch {
    return send(res, { error: "failed" }, 500);
  } finally {
    clearTimeout(timeout);
  }
}

async function handleAgentUsageRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (
    !remoteAllowed(req, opts?.isRemoteCompanion) ||
    !allowedAgentUsage(req, process.env, opts?.httpOpts)
  ) {
    return send(res, { error: "input" }, 403);
  }
  if (!opts?.isRemoteCompanion && isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
    return send(res, { error: "unauthorized", authRequired: true }, 401);
  }
  res.setHeader("X-Unapp-Usage", "none");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  res.once("close", () => controller.abort());
  try {
    const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
    const rawRange = parsedUrl.searchParams.get("range");
    if (rawRange !== null && !["today", "7d", "30d"].includes(rawRange)) {
      return send(res, { error: "input" }, 400);
    }
    const range = normalizeUsageRange(rawRange);
    const refresh = parsedUrl.searchParams.get("refresh") === "1";
    const snapshot = await getAgentsUsageSnapshot({
      range,
      refresh,
      signal: controller.signal,
    });
    return send(res, snapshot);
  } catch {
    return send(res, { error: "failed" }, 500);
  } finally {
    clearTimeout(timeout);
  }
}

async function handlePluginsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (
    !remoteAllowed(req, opts?.isRemoteCompanion) ||
    !allowedPlugins(req, process.env, opts?.httpOpts)
  ) {
    return send(res, { error: "input" }, 403);
  }
  if (!opts?.isRemoteCompanion && isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
    return send(res, { error: "unauthorized", authRequired: true }, 401);
  }
  if (opts?.isRemoteCompanion && req.url === "/api/plugins/update") {
    return send(res, { error: "desktop_host_only" }, 403);
  }
  res.setHeader("X-Unapp-Usage", "none");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  res.once("close", () => controller.abort());
  try {
    if (req.url === "/api/plugins" && req.method === "GET") {
      return send(res, listServicePlugins());
    }
    const raw = await readBody(req, maxBytes);
    const body = JSON.parse(raw);
    if (req.url === "/api/plugins/update" && req.method === "POST") {
      return send(res, await updateServicePlugins(body));
    }
    if (req.url === "/api/plugins/invoke" && req.method === "POST") {
      const result = await invokeServicePlugin(body, controller.signal);
      return send(res, { ok: true, data: result });
    }
    return send(res, { error: "input" }, 404);
  } catch (err) {
    if ((err as { status?: number })?.status === 413) {
      return send(res, { error: "payload_too_large" }, 413);
    }
    if (err instanceof PluginDriverError) {
      return send(res, { ok: false, error: err.code, detail: err.message }, err.status);
    }
    return send(
      res,
      {
        ok: false,
        error: "invalid_input",
        detail: err instanceof SyntaxError ? "Invalid JSON body." : "Invalid plugin request.",
      },
      400,
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function handleRuntimeSettingsRoute(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
) {
  if (
    !remoteAllowed(req, opts?.isRemoteCompanion) ||
    !allowedRuntimeSettings(req, process.env, opts?.httpOpts)
  ) {
    return send(res, { error: "input" }, 403);
  }
  if (!opts?.isRemoteCompanion && isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
    return send(res, { error: "unauthorized", authRequired: true }, 401);
  }
  if (opts?.isRemoteCompanion && req.method === "POST") {
    return send(res, { error: "desktop_host_only" }, 403);
  }
  res.setHeader("X-Unapp-Usage", "none");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  res.once("close", () => controller.abort());
  try {
    if (req.method === "GET") {
      return send(
        res,
        await buildRuntimeSettingsResponse(controller.signal, {
          isRemoteCompanion: opts?.isRemoteCompanion,
        }),
      );
    }
    const raw = await readBody(req, maxBytes);
    const body = JSON.parse(raw);
    const { localFilesRootChanged } = updateRuntimeSettings(body);
    if (localFilesRootChanged) resetServiceLinks("local-files");
    return send(res, await buildRuntimeSettingsResponse(controller.signal));
  } catch (err) {
    if ((err as { status?: number })?.status === 413) {
      return send(res, { error: "input" }, 413);
    }
    if (err instanceof RuntimeConfigError) {
      return send(res, { error: "input", detail: err.message }, 400);
    }
    return send(
      res,
      {
        error: "input",
        detail: err instanceof SyntaxError ? "Invalid JSON body." : "Invalid runtime settings request.",
      },
      400,
    );
  } finally {
    clearTimeout(timeout);
  }
}

export const privateBridge: Plugin = {
  name: "personal-agent-local-codex",
  configurePreviewServer(server) {
    assertAccessPolicy(process.env, server.config.preview.host);
    const activeControllers = new Set<AbortController>();
    const internalBridgeToken = randomBytes(24).toString("base64url");
    const isInternalBridgeRequest = (req: IncomingMessage): boolean => {
      const addr = req.socket?.remoteAddress || "";
      const isLoopback =
        addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
      if (!isLoopback) return false;
      const raw = req.headers["x-unapp-internal-token"];
      const hdr = Array.isArray(raw) ? raw[0] : raw;
      if (!hdr || hdr.length !== internalBridgeToken.length) return false;
      try {
        return timingSafeEqual(
          Buffer.from(hdr, "utf8"),
          Buffer.from(internalBridgeToken, "utf8"),
        );
      } catch {
        return false;
      }
    };
    const resolveLocalBridgeUrl = (): string | null => {
      try {
        const addr = server.httpServer?.address();
        if (addr && typeof addr === "object" && "port" in addr && addr.port) {
          return `http://127.0.0.1:${addr.port}`;
        }
      } catch {
        /* ignore */
      }
      const fallbackPort = server.config.preview.port;
      return fallbackPort ? `http://127.0.0.1:${fallbackPort}` : null;
    };
    const scheduler = new BridgeConcurrencyScheduler();
    const taskRegistry = new TaskExecutionRegistry({ scheduler });
    const deliverableStore = new DeliverableStore();
    const routineScheduler = new RoutineScheduler({
      concurrencyScheduler: scheduler,
      env: process.env,
    });
    const activeRoutineSseClients = new Set<ServerResponse>();
    const computerUseController = new ComputerUseController({
      getConfig: () => readComputerUseConfig(process.env),
      taskRegistry,
    });
    const appAccessRuntime = getAppAccessRuntime();
    appAccessRuntime.attachTaskRegistry(taskRegistry);
    const codingSessionRuntime = new CodingSessionHostRuntime({
      env: process.env,
      taskRegistry,
    });
    const unregisterCuPolicy = registerExecutionPolicyClassifier((req) =>
      classifyComputerUseAction(req, readComputerUseConfig(process.env)),
    );
    const unregisterAppAccessPolicy = registerExecutionPolicyClassifier((req) =>
      appAccessRuntime.classifyAction(req),
    );
    const unregisterCodingPolicy = registerExecutionPolicyClassifier((req) =>
      codingSessionRuntime.classifyAction(req),
    );
    const unregisterCuDriver = registerHostActionDriver(
      "computer_use.",
      computerUseController.createHostActionDriver(),
    );
    const unregisterAppAccessDrivers = appAccessRuntime
      .createHostActionDrivers()
      .map(({ prefix, driver }) => registerHostActionDriver(prefix, driver));
    const unregisterCodingDrivers = codingSessionRuntime
      .createHostActionDrivers()
      .map(({ prefix, driver }) => registerHostActionDriver(prefix, driver));
    const unregisterDeliverableDriver = registerHostActionDriver(
      "deliverables.save_to_folder",
      async (_toolName, args, ctx) => {
        const artifactId =
          typeof args.artifactId === "string" ? args.artifactId.trim() : "";
        const stored = deliverableStore.get(artifactId);
        if (!stored) {
          throw new TaskRunnerError(
            "not_found",
            404,
            "Deliverable artifact expired or not found.",
          );
        }
        const rawPath =
          typeof args.path === "string" && args.path.trim()
            ? args.path.trim()
            : stored.meta.filename;
        const checked = resolveScopedLocalPath({
          rawPath,
          rootDir: typeof args.rootDir === "string" ? args.rootDir : undefined,
          allowedLocalDirs: ctx.allowedLocalDirs,
          allowedExtensions: ALLOWED_DELIVERABLE_WRITE_EXTENSIONS,
        });
        if (!checked.ok) {
          throw new TaskRunnerError("policy_denied", 403, checked.reason);
        }
        if (checked.isDirectory) {
          throw new TaskRunnerError(
            "policy_denied",
            403,
            "Blocked: target path is a directory.",
          );
        }
        const overwrite = args.overwrite === true;
        if (checked.exists && !overwrite) {
          throw new TaskRunnerError(
            "policy_denied",
            409,
            "Target file already exists inside linked folder.",
          );
        }
        mkdirSync(dirname(checked.targetPath), { recursive: true, mode: 0o700 });
        writeFileSync(checked.targetPath, stored.buffer, {
          flag: overwrite ? "w" : "wx",
          mode: 0o600,
        });
        deliverableStore.markSavedPath(artifactId, checked.targetPath);
        return {
          status: "saved",
          artifactId,
          path: checked.relPath,
          targetPath: checked.targetPath,
          bytes: stored.buffer.byteLength,
        };
      },
    );
    const distIndexPath = resolve(
      server.config.root,
      server.config.build.outDir,
      "index.html",
    );

    server.httpServer?.once("close", () => {
      for (const c of activeControllers) c.abort();
      activeControllers.clear();
      for (const clientRes of activeRoutineSseClients) {
        try {
          if (!clientRes.destroyed && !clientRes.writableEnded) clientRes.end();
        } catch {
          /* ignore */
        }
      }
      activeRoutineSseClients.clear();
      unregisterCuPolicy();
      unregisterAppAccessPolicy();
      unregisterCodingPolicy();
      unregisterCuDriver();
      for (const unreg of unregisterAppAccessDrivers) unreg();
      for (const unreg of unregisterCodingDrivers) unreg();
      appAccessRuntime.attachTaskRegistry(undefined);
      void codingSessionRuntime.dispose();
      unregisterDeliverableDriver();
      deliverableStore.dispose();
      routineScheduler.dispose();
      computerUseController.dispose();
      taskRegistry.dispose();
      void disposeAllCodexSessions();
      void disposeAllAcpSessions();
    });

    async function handleDocumentsRoute(
      req: IncomingMessage,
      res: ServerResponse,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedDocumentsApi(req, process.env, opts?.httpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");
      try {
        const raw = await readBody(req, maxDocumentIngestBytes, 20_000);
        const body = JSON.parse(raw) as Record<string, unknown>;
        if (typeof body.relativePath === "string" && body.relativePath.trim()) {
          if (opts?.isRemoteCompanion) {
            return send(res, { ok: false, error: "desktop_host_only" }, 403);
          }
          const doc = ingestLinkedFolderDocument({
            rawPath: body.relativePath,
            rootDir:
              typeof body.localDir === "string" ? body.localDir : undefined,
            allowedLocalDirs: effectiveAllowedLocalDirs(process.env),
          });
          return send(res, { ok: true, document: doc }, 200);
        }
        const filename =
          typeof body.filename === "string" ? body.filename.trim() : "";
        const mimeType =
          typeof body.mimeType === "string" ? body.mimeType.trim() : undefined;
        if (!filename) {
          return send(
            res,
            { ok: false, error: "invalid_input", detail: "filename is required." },
            400,
          );
        }
        let buffer: Buffer;
        if (typeof body.base64 === "string" && body.base64.length > 0) {
          const cleaned = body.base64.replace(/^data:[^;]+;base64,/i, "").trim();
          buffer = Buffer.from(cleaned, "base64");
        } else if (typeof body.text === "string" && body.text.length > 0) {
          buffer = Buffer.from(body.text, "utf8");
        } else {
          return send(
            res,
            {
              ok: false,
              error: "invalid_input",
              detail: "Either base64, text, or relativePath is required.",
            },
            400,
          );
        }
        const doc = ingestDocumentBuffer({ filename, mimeType, buffer });
        return send(res, { ok: true, document: doc }, 200);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "too_large" }, 413);
        }
        if (err instanceof DocumentIngestError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "invalid_input",
            detail:
              err instanceof Error ? err.message : "Failed to ingest document.",
          },
          400,
        );
      }
    }

    async function handleDeliverablesRoute(
      req: IncomingMessage,
      res: ServerResponse,
      unifiedScope: string | null,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedDeliverablesApi(req, process.env, opts?.httpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");
      const pathname = (req.url || "").split("?")[0];

      // 1. GET /api/deliverables/:id/download
      const extracted = extractDeliverableIdFromUrl(req.url);
      if (extracted?.action === "download" && req.method === "GET") {
        const found = deliverableStore.get(extracted.id);
        if (!found) {
          return send(res, { ok: false, error: "not_found" }, 404);
        }
        res.writeHead(200, {
          "Content-Type": found.meta.mimeType,
          "Content-Disposition": buildContentDisposition(found.meta.filename),
          "Content-Length": String(found.buffer.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(found.buffer);
        return;
      }

      try {
        const raw = await readBody(req, maxWorkspaceBytes, 15_000);
        const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};

        // 2. POST /api/deliverables/export
        if (pathname === "/api/deliverables/export" && req.method === "POST") {
          const formatRaw =
            typeof body.format === "string" ? body.format.trim().toLowerCase() : "";
          if (
            !(EXPORTABLE_DELIVERABLE_FORMATS as readonly string[]).includes(formatRaw)
          ) {
            return send(
              res,
              {
                ok: false,
                error: "invalid_input",
                detail: "format must be one of: xlsx, pptx, pdf, md, csv.",
              },
              400,
            );
          }
          const format = formatRaw as ExportableDeliverableFormat;
          let title = typeof body.title === "string" ? body.title.trim() : "";
          let openuiLang =
            typeof body.openuiLang === "string"
              ? body.openuiLang
              : typeof body.openuiProgram === "string"
                ? body.openuiProgram
                : undefined;
          let markdown =
            typeof body.markdown === "string" ? body.markdown : undefined;
          const taskId =
            typeof body.taskId === "string" && body.taskId.trim()
              ? body.taskId.trim()
              : undefined;

          if (taskId && !openuiLang && !markdown) {
            const db = getWorkspaceDb();
            const snap = db.readState({
              scopeId: resolveScopeOverride(optStr(body.scopeId), unifiedScope),
              paId: optStr(body.paId),
              workspaceKey: optStr(body.workspaceKey),
            });
            const ws = snap.workspace as { tasks?: Array<Record<string, unknown>> } | null;
            const foundTask = ws?.tasks?.find((t) => t?.id === taskId);
            if (foundTask) {
              if (!title && typeof foundTask.title === "string") {
                title = foundTask.title;
              }
              if (typeof foundTask.openuiProgram === "string") {
                openuiLang = foundTask.openuiProgram;
              }
              if (typeof foundTask.markdown === "string") {
                markdown = foundTask.markdown;
              }
            }
          }

          const payload: DeliverablePayload = {
            ...(taskId ? { taskId } : {}),
            title: title || "UnApp Report",
            ...(typeof body.subtitle === "string" ? { subtitle: body.subtitle } : {}),
            format,
            ...(openuiLang ? { openuiLang } : {}),
            ...(markdown ? { markdown } : {}),
            ...(Array.isArray(body.metrics)
              ? { metrics: body.metrics as DeliverablePayload["metrics"] }
              : {}),
            ...(Array.isArray(body.tables)
              ? { tables: body.tables as DeliverablePayload["tables"] }
              : {}),
            ...(Array.isArray(body.sections)
              ? { sections: body.sections as DeliverablePayload["sections"] }
              : {}),
            ...(Array.isArray(body.slides)
              ? { slides: body.slides as DeliverablePayload["slides"] }
              : {}),
          };

          const artifact = deliverableStore.create(payload);
          return send(res, { ok: true, artifact }, 200);
        }

        // 3. POST /api/deliverables/:id/save-to-folder
        if (extracted?.action === "save-to-folder" && req.method === "POST") {
          const found = deliverableStore.get(extracted.id);
          if (!found) {
            return send(res, { ok: false, error: "not_found" }, 404);
          }
          const taskId =
            typeof body.taskId === "string" && body.taskId.trim()
              ? body.taskId.trim()
              : "default";
          const targetPath =
            typeof body.path === "string" && body.path.trim()
              ? body.path.trim()
              : found.meta.filename;
          const mut = await taskRegistry.submitMutation({
            taskId,
            toolName: "deliverables.save_to_folder",
            args: {
              artifactId: extracted.id,
              path: targetPath,
              ...(typeof body.rootDir === "string" ? { rootDir: body.rootDir } : {}),
              ...(body.overwrite === true ? { overwrite: true } : {}),
            },
            title: `Save ${found.meta.filename}`,
            summary: `Save ${found.meta.filename} (${found.meta.metaLabel}) to linked folder as ${targetPath}`,
            originContext: {
              authenticated: true,
              isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
            },
            env: process.env,
          });
          return send(res, { ok: true, artifact: found.meta, ...mut }, 200);
        }

        // 4. POST /api/deliverables/:id/reveal (desktop host loopback only)
        if (extracted?.action === "reveal" && req.method === "POST") {
          if (
            opts?.isRemoteCompanion ||
            !isLoopbackRemoteAddress(req.socket.remoteAddress)
          ) {
            return send(res, { ok: false, error: "desktop_host_only" }, 403);
          }
          const found = deliverableStore.get(extracted.id);
          if (!found) {
            return send(res, { ok: false, error: "not_found" }, 404);
          }
          const savedPath = found.meta.savedPath;
          if (!savedPath) {
            return send(
              res,
              {
                ok: false,
                error: "not_saved",
                detail: "Deliverable has not been saved to a linked folder yet.",
              },
              400,
            );
          }
          const verified = resolveScopedLocalPath({
            rawPath: savedPath,
            allowedLocalDirs: effectiveAllowedLocalDirs(process.env),
            allowedExtensions: ALLOWED_DELIVERABLE_WRITE_EXTENSIONS,
          });
          if (!verified.ok || !verified.exists) {
            return send(
              res,
              { ok: false, error: "policy_denied", detail: "Saved path is no longer accessible." },
              403,
            );
          }
          if (
            process.env.UNAPP_COMPUTER_USE_MOCK === "1" ||
            process.env.NODE_ENV === "test"
          ) {
            return send(
              res,
              { ok: true, revealed: true, mock: true, path: verified.relPath },
              200,
            );
          }
          try {
            const cmd =
              process.platform === "darwin"
                ? { bin: "open", args: ["-R", verified.targetPath] }
                : process.platform === "win32"
                  ? { bin: "explorer.exe", args: [`/select,${verified.targetPath}`] }
                  : { bin: "xdg-open", args: [dirname(verified.targetPath)] };
            const child = spawn(cmd.bin, cmd.args, {
              detached: true,
              stdio: "ignore",
            });
            child.unref();
          } catch {
            /* best effort */
          }
          return send(res, { ok: true, revealed: true, path: verified.relPath }, 200);
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "payload_too_large" }, 413);
        }
        if (err instanceof TaskRunnerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "invalid_input",
            detail:
              err instanceof Error ? err.message : "Invalid deliverable request.",
          },
          400,
        );
      }
    }

    async function handleRoutinesRoute(
      req: IncomingMessage,
      res: ServerResponse,
      unifiedScope: string | null,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedRoutinesApi(req, process.env, opts?.httpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");
      const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
      const pathname = parsedUrl.pathname;
      const qs = (k: string) => parsedUrl.searchParams.get(k) ?? undefined;
      const partition =
        qs("scope") || qs("paId") || qs("workspaceKey") || unifiedScope
          ? {
              scopeId: resolveScopeOverride(qs("scope"), unifiedScope),
              paId: qs("paId"),
              workspaceKey: qs("workspaceKey"),
            }
          : undefined;

      // 1. GET /api/routines
      if (pathname === "/api/routines" && req.method === "GET") {
        const routines = routineScheduler.listRoutines(partition);
        return send(res, { ok: true, routines }, 200);
      }

      // 2. GET /api/routines/events (Live SSE stream)
      if (pathname === "/api/routines/events" && req.method === "GET") {
        beginSse(res);
        activeRoutineSseClients.add(res);
        writeSse(res, "ready", { ok: true, ts: new Date().toISOString() });
        const unsub = routineScheduler.subscribe((ev) => {
          writeSse(res, "routine_event", ev);
        });
        const keepalive = setInterval(() => {
          if (res.destroyed || res.writableEnded) return;
          res.write(": keepalive\n\n");
        }, 25_000);
        keepalive.unref?.();
        const cleanup = () => {
          clearInterval(keepalive);
          unsub();
          activeRoutineSseClients.delete(res);
        };
        req.once("close", cleanup);
        res.once("close", cleanup);
        return;
      }

      const route = extractRoutineRouteFromUrl(req.url);
      if (!route) {
        return send(res, { ok: false, error: "not_found" }, 404);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 95_000);
      timeout.unref?.();
      res.once("close", () => controller.abort());

      try {
        const raw = await readBody(req, maxBytes);
        const parsedBody: unknown = raw.trim() ? JSON.parse(raw) : {};

        // 3. PUT /api/routines/:taskId
        if (route.action === "config" && req.method === "PUT") {
          let input: RoutineConfigInput | null;
          if (parsedBody === null) {
            input = null;
          } else if (
            typeof parsedBody === "object" &&
            !Array.isArray(parsedBody) &&
            "routine" in (parsedBody as Record<string, unknown>)
          ) {
            const inner = (parsedBody as Record<string, unknown>).routine;
            if (inner === null) {
              input = null;
            } else {
              const checked = routineConfigInputSchema.safeParse(inner);
              if (!checked.success) {
                return send(
                  res,
                  { ok: false, error: "invalid_input", detail: "Invalid routine configuration." },
                  400,
                );
              }
              input = checked.data;
            }
          } else {
            const checked = routineConfigInputSchema.safeParse(parsedBody);
            if (!checked.success) {
              return send(
                res,
                { ok: false, error: "invalid_input", detail: "Invalid routine configuration." },
                400,
              );
            }
            input = checked.data;
          }
          const result = routineScheduler.configureRoutine(route.taskId, input, {
            partition,
          });
          return send(res, { ok: true, ...result }, 200);
        }

        // 4. POST /api/routines/:taskId/run
        if (route.action === "run" && req.method === "POST") {
          const bodyObj =
            parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
              ? (parsedBody as Record<string, unknown>)
              : {};
          const result = await routineScheduler.runRoutineOnce(route.taskId, {
            partition,
            signal: controller.signal,
            ignoreFingerprint: bodyObj.force === true,
          });
          return send(res, result, 200);
        }

        // 5. POST /api/routines/:taskId/ack
        if (route.action === "ack" && req.method === "POST") {
          const result = routineScheduler.acknowledgeRoutineUpdate(
            route.taskId,
            partition,
          );
          return send(res, { ok: true, ...result }, 200);
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if (err instanceof RoutineSchedulerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "invalid_input",
            detail:
              err instanceof Error ? err.message : "Invalid routine request.",
          },
          400,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    async function handleTasksApiRoute(
      req: IncomingMessage,
      res: ServerResponse,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      const isInternal = isInternalBridgeRequest(req);
      const mergedHttpOpts: HttpGuardOptions | undefined = isInternal
        ? { ...(opts?.httpOpts ?? {}), isInternalBridge: true }
        : opts?.httpOpts;
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedTasksApi(req, process.env, mergedHttpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !isInternal &&
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      timeout.unref?.();
      res.once("close", () => controller.abort());
      try {
        const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
        const pathname = parsedUrl.pathname;

        if (pathname === "/api/tasks/runs" && req.method === "GET") {
          const taskId = parsedUrl.searchParams.get("taskId")?.trim() || undefined;
          const runs = taskRegistry.listRuns(taskId ? { taskId } : undefined);
          return send(res, {
            ok: true,
            runs,
            pendingApprovalsByTask: taskRegistry.listPendingApprovalsByTask(),
          });
        }

        const raw = await readBody(req, maxWorkspaceBytes);
        const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};

        const controlRunId = extractTaskRunControlId(req.url);
        if (controlRunId && req.method === "POST") {
          const action = body.action;
          if (action !== "pause" && action !== "resume" && action !== "cancel") {
            return send(
              res,
              { ok: false, error: "invalid_input", detail: "Action must be pause, resume, or cancel." },
              400,
            );
          }
          const run = await taskRegistry.controlRun(controlRunId, action);
          return send(res, { ok: true, run });
        }

        const proposalId = extractTaskApprovalProposalId(req.url);
        if (proposalId && req.method === "POST") {
          const decision = body.decision;
          if (decision !== "approve" && decision !== "reject") {
            return send(
              res,
              { ok: false, error: "invalid_input", detail: "Decision must be approve or reject." },
              400,
            );
          }
          let editedFields: Record<string, string> | undefined;
          if (
            body.editedFields &&
            typeof body.editedFields === "object" &&
            !Array.isArray(body.editedFields)
          ) {
            editedFields = {};
            for (const [k, v] of Object.entries(
              body.editedFields as Record<string, unknown>,
            )) {
              if (typeof v === "string") editedFields[k] = v;
            }
          }
          const outcome = await taskRegistry.decideApproval(proposalId, {
            decision,
            editedFields,
            env: process.env,
            signal: controller.signal,
          });
          if (
            outcome.proposal.family === "computer_use" &&
            outcome.proposal.sessionId
          ) {
            const curSess = computerUseController.getSession(
              outcome.proposal.sessionId,
            );
            if (curSess) {
              computerUseController.ensureSession({
                sessionId: curSess.sessionId,
                taskId: curSess.taskId,
                runId: outcome.run.runId,
                appName: curSess.appName,
                status:
                  decision === "reject"
                    ? "paused"
                    : outcome.run.status === "completed"
                      ? "completed"
                      : "active",
                pendingProposalId: null,
                note: outcome.proposal.decisionSummary,
                emitUpdate: true,
              });
            }
          }
          return send(res, {
            ok: true,
            proposal: outcome.proposal,
            run: outcome.run,
            ...(outcome.result ? { result: outcome.result } : {}),
          });
        }

        if (pathname === "/api/tasks/mutations" && req.method === "POST") {
          const toolName =
            typeof body.toolName === "string" ? body.toolName.trim() : "";
          const taskId =
            typeof body.taskId === "string" && body.taskId.trim()
              ? body.taskId.trim()
              : "default";
          const runId =
            typeof body.runId === "string" && body.runId.trim()
              ? body.runId.trim()
              : undefined;
          const args =
            body.args && typeof body.args === "object" && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};
          const title =
            typeof body.title === "string" ? body.title.trim() : undefined;
          const summary =
            typeof body.summary === "string" ? body.summary.trim() : undefined;

          // Enrich computer_use.* proposals with latest window preview thumbnail if available
          if (toolName.startsWith("computer_use.")) {
            const sid =
              typeof args.sessionId === "string" ? args.sessionId.trim() : "";
            const appArg =
              typeof args.app === "string"
                ? args.app
                : typeof args.appName === "string"
                  ? args.appName
                  : "";
            const matchedSess =
              (sid ? computerUseController.getSession(sid) : undefined) ??
              (appArg
                ? computerUseController
                    .listSessions({ taskId })
                    .find((s) => s.appName.toLowerCase() === appArg.toLowerCase())
                : undefined);
            if (matchedSess?.frameUrl && !args.previewFrameUrl) {
              args.previewFrameUrl = matchedSess.frameUrl;
            }
            if (matchedSess?.sessionId && !args.sessionId) {
              args.sessionId = matchedSess.sessionId;
            }
          }

          const mutationResult = await taskRegistry.submitMutation({
            taskId,
            runId,
            toolName,
            args,
            title,
            summary,
            originContext: {
              authenticated: true,
              isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
            },
            env: process.env,
            signal: controller.signal,
          });
          if (
            mutationResult.status === "requires_approval" &&
            toolName.startsWith("computer_use.") &&
            typeof args.sessionId === "string" &&
            args.sessionId.trim()
          ) {
            computerUseController.ensureSession({
              sessionId: args.sessionId.trim(),
              taskId,
              runId: mutationResult.run.runId,
              appName: String(args.app ?? args.appName ?? "Desktop"),
              status: "waiting_approval",
              pendingProposalId: mutationResult.proposal.proposalId,
              note: mutationResult.proposal.summary,
              emitUpdate: true,
            });
          }
          return send(res, { ok: true, ...mutationResult });
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "payload_too_large" }, 413);
        }
        if (err instanceof TaskRunnerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "invalid_input",
            detail:
              err instanceof SyntaxError
                ? "Invalid JSON body."
                : "Invalid task runner request.",
          },
          400,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    async function handleComputerUseRoute(
      req: IncomingMessage,
      res: ServerResponse,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      const isInternal = isInternalBridgeRequest(req);
      const mergedHttpOpts: HttpGuardOptions | undefined = isInternal
        ? { ...(opts?.httpOpts ?? {}), isInternalBridge: true }
        : opts?.httpOpts;
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedComputerUseApi(req, process.env, mergedHttpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !isInternal &&
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");

      const frameId = extractComputerUseFrameId(req.url);
      if (frameId && req.method === "GET") {
        const frame = computerUseController.getScreenshotStore().get(frameId);
        if (!frame) {
          return send(res, { ok: false, error: "not_found" }, 404);
        }
        res.writeHead(200, {
          "Content-Type": frame.mimeType,
          "Content-Length": String(frame.buffer.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(frame.buffer);
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      timeout.unref?.();
      res.once("close", () => controller.abort());

      try {
        const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
        const pathname = parsedUrl.pathname;

        if (pathname === "/api/computer-use/permissions" && req.method === "GET") {
          const permissions = await computerUseController.checkPermissions();
          return send(res, {
            ok: true,
            permissions,
            config: readComputerUseConfig(process.env),
          });
        }

        if (pathname === "/api/computer-use/windows" && req.method === "GET") {
          const app = parsedUrl.searchParams.get("app")?.trim() || undefined;
          const windows = await computerUseController.listWindows({
            app,
            signal: controller.signal,
          });
          return send(res, { ok: true, windows });
        }

        if (pathname === "/api/computer-use/sessions" && req.method === "GET") {
          const taskId = parsedUrl.searchParams.get("taskId")?.trim() || undefined;
          const activeOnly = parsedUrl.searchParams.get("activeOnly") === "1";
          const sessions = computerUseController.listSessions({
            taskId,
            activeOnly,
          });
          return send(res, { ok: true, sessions });
        }

        const raw = await readBody(req, maxBytes);
        const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};

        if (
          pathname === "/api/computer-use/permissions/open" &&
          req.method === "POST"
        ) {
          const target =
            body.target === "screenRecording"
              ? "screenRecording"
              : "accessibility";
          const result = await computerUseController.openPermissionSettings(target);
          return send(res, { ok: true, ...result });
        }

        if (pathname === "/api/computer-use/inspect" && req.method === "POST") {
          const ocrMode =
            body.ocrMode === "auto" ||
            body.ocrMode === "always" ||
            body.ocrMode === "never"
              ? body.ocrMode
              : undefined;
          const inspected = await computerUseController.inspectWindow({
            app: typeof body.app === "string" ? body.app : undefined,
            windowId: typeof body.windowId === "string" ? body.windowId : undefined,
            windowIndex:
              typeof body.windowIndex === "number" ? body.windowIndex : undefined,
            maxElements:
              typeof body.maxElements === "number" ? body.maxElements : undefined,
            ...(ocrMode ? { ocrMode } : {}),
            sessionId:
              typeof body.sessionId === "string" ? body.sessionId : undefined,
            taskId: typeof body.taskId === "string" ? body.taskId : undefined,
            runId: typeof body.runId === "string" ? body.runId : undefined,
            capturePreview: body.capturePreview !== false,
            signal: controller.signal,
          });
          return send(res, { ok: true, ...inspected });
        }

        if (pathname === "/api/computer-use/capture" && req.method === "POST") {
          const captured = await computerUseController.captureWindow({
            app: typeof body.app === "string" ? body.app : undefined,
            windowId: typeof body.windowId === "string" ? body.windowId : undefined,
            windowIndex:
              typeof body.windowIndex === "number" ? body.windowIndex : undefined,
            sessionId:
              typeof body.sessionId === "string" ? body.sessionId : undefined,
            taskId: typeof body.taskId === "string" ? body.taskId : undefined,
            runId: typeof body.runId === "string" ? body.runId : undefined,
            signal: controller.signal,
          });
          return send(res, { ok: true, ...captured });
        }

        if (pathname === "/api/computer-use/act" && req.method === "POST") {
          const action = (
            typeof body.action === "string" ? body.action.trim() : ""
          ) as ComputerUseActionType;
          const validActions = new Set([
            "click_element",
            "set_value",
            "scroll",
            "press_key",
            "hotkey",
            "type_text",
            "click_xy",
            "activate_window",
          ]);
          if (!validActions.has(action)) {
            return send(
              res,
              { ok: false, error: "invalid_input", detail: "Invalid Computer Use action." },
              400,
            );
          }
          const taskId =
            typeof body.taskId === "string" && body.taskId.trim()
              ? body.taskId.trim()
              : "default";
          const toolName = `computer_use.${action}`;
          const args = { ...body, action, taskId };
          // Route through unified TaskExecutionRegistry 3-tier execution policy!
          const mut = await taskRegistry.submitMutation({
            taskId,
            runId: typeof body.runId === "string" ? body.runId : undefined,
            toolName,
            args,
            title: typeof body.title === "string" ? body.title : undefined,
            summary: typeof body.summary === "string" ? body.summary : undefined,
            originContext: {
              authenticated: true,
              isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
            },
            env: process.env,
            signal: controller.signal,
          });
          if (mut.status === "requires_approval") {
            const sid =
              typeof body.sessionId === "string" && body.sessionId.trim()
                ? body.sessionId.trim()
                : undefined;
            const sess = computerUseController.ensureSession({
              sessionId: sid,
              taskId,
              runId: mut.run.runId,
              appName: String(body.app ?? body.appName ?? "Desktop"),
              windowId:
                typeof body.windowId === "string" ? body.windowId : undefined,
              status: "waiting_approval",
              pendingProposalId: mut.proposal.proposalId,
              note: mut.proposal.summary,
              emitUpdate: true,
            });
            return send(res, {
              ok: true,
              status: "requires_approval",
              tier: 2,
              proposal: {
                ...mut.proposal,
                ...(sess.frameUrl && !mut.proposal.previewFrameUrl
                  ? { previewFrameUrl: sess.frameUrl }
                  : {}),
                sessionId: sess.sessionId,
              },
              run: mut.run,
              session: sess,
            });
          }
          return send(res, { ok: true, ...mut });
        }

        if (
          pathname === "/api/computer-use/emergency-stop" &&
          req.method === "POST"
        ) {
          const stopped = await computerUseController.emergencyStopAll();
          return send(res, { ok: true, ...stopped });
        }

        const sessionId = extractComputerUseSessionId(req.url);
        if (sessionId && req.method === "POST") {
          const action = body.action as ComputerUseSessionControlAction;
          if (
            action !== "pause" &&
            action !== "takeover" &&
            action !== "resume" &&
            action !== "emergency_stop"
          ) {
            return send(
              res,
              {
                ok: false,
                error: "invalid_input",
                detail: "Action must be pause, takeover, resume, or emergency_stop.",
              },
              400,
            );
          }
          const result = await computerUseController.controlSession(
            sessionId,
            action,
            {
              focusWindow: body.focusWindow !== false,
              signal: controller.signal,
            },
          );
          return send(res, { ok: true, ...result });
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "payload_too_large" }, 413);
        }
        if (err instanceof TaskRunnerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "execution_failed",
            detail:
              err instanceof Error ? err.message : "Computer Use request failed.",
          },
          400,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    async function handleAppAccessRoute(
      req: IncomingMessage,
      res: ServerResponse,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      const internalBridge = isInternalBridgeRequest(req);
      const effectiveHttpOpts: HttpGuardOptions | undefined = internalBridge
        ? { ...(opts?.httpOpts ?? {}), isInternalBridge: true }
        : opts?.httpOpts;
      if (
        !internalBridge &&
        (!remoteAllowed(req, opts?.isRemoteCompanion) ||
          !allowedAppAccessApi(req, process.env, effectiveHttpOpts))
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !internalBridge &&
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      timeout.unref?.();
      res.once("close", () => controller.abort());

      try {
        const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
        const pathname = parsedUrl.pathname;

        if (pathname === "/api/app-access/status" && req.method === "GET") {
          const snapshot = await appAccessRuntime.getStatusSnapshot({
            env: process.env,
            includeDoctor: parsedUrl.searchParams.get("doctor") === "1",
            forceRefreshDoctor: parsedUrl.searchParams.get("refresh") === "1",
            signal: controller.signal,
          });
          return send(res, snapshot);
        }

        const raw = await readBody(req, maxBytes);
        const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const taskId =
          typeof body.taskId === "string" && body.taskId.trim()
            ? body.taskId.trim()
            : "default";
        const runId =
          typeof body.runId === "string" && body.runId.trim()
            ? body.runId.trim()
            : undefined;

        if (pathname === "/api/app-access/browser/open-login" && req.method === "POST") {
          if (opts?.isRemoteCompanion) {
            return send(res, { ok: false, error: "desktop_host_only" }, 403);
          }
          const opened = await appAccessRuntime.dispatchBrowserTool(
            "app_browser_open_login",
            body,
            { env: process.env, signal: controller.signal, taskId, runId },
          );
          return send(res, opened);
        }

        if (pathname === "/api/app-access/skills/match" && req.method === "POST") {
          const matched = appAccessRuntime.matchAppSkill({
            appName: typeof body.appName === "string" ? body.appName : undefined,
            bundleId: typeof body.bundleId === "string" ? body.bundleId : undefined,
            processName: typeof body.processName === "string" ? body.processName : undefined,
            windowTitle: typeof body.windowTitle === "string" ? body.windowTitle : undefined,
            url: typeof body.url === "string" ? body.url : undefined,
            domain: typeof body.domain === "string" ? body.domain : undefined,
            query: typeof body.query === "string" ? body.query : undefined,
            includeBody: body.includeBody === true,
          });
          return send(res, matched);
        }

        if (pathname === "/api/app-access/browser/tool" && req.method === "POST") {
          const tool = typeof body.tool === "string" ? body.tool.trim() : "";
          const args =
            body.args && typeof body.args === "object" && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};
          if (!tool) {
            return send(res, { ok: false, error: "invalid_input", detail: "Missing tool name." }, 400);
          }

          if (
            tool === "app_xiaohongshu_note" &&
            args.mode === "publish" &&
            !(args.confirmed === true && typeof args.confirmationToken === "string" && args.confirmationToken.trim())
          ) {
            const mut = await taskRegistry.submitMutation({
              taskId,
              runId,
              toolName: "app_xiaohongshu_note",
              args: { ...args, mode: "publish" },
              originContext: {
                authenticated: true,
                isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
              },
              env: process.env,
              signal: controller.signal,
            });
            if (mut.status === "requires_approval") {
              return send(res, {
                ok: true,
                status: "requires_approval",
                requiresConfirmation: true,
                tier: 2,
                proposal: mut.proposal,
                run: mut.run,
              });
            }
            return send(res, { ok: true, ...mut });
          }

          const out = await appAccessRuntime.dispatchBrowserTool(tool, args, {
            env: process.env,
            signal: controller.signal,
            taskId,
            runId,
          });
          return send(res, out);
        }

        if (pathname === "/api/app-access/im/tool" && req.method === "POST") {
          const tool = typeof body.tool === "string" ? body.tool.trim() : "";
          const args =
            body.args && typeof body.args === "object" && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};
          if (!tool) {
            return send(res, { ok: false, error: "invalid_input", detail: "Missing tool name." }, 400);
          }
          if (tool.endsWith(".send_message") && args.confirmed !== true) {
            const mut = await taskRegistry.submitMutation({
              taskId,
              runId,
              toolName: tool,
              args,
              originContext: {
                authenticated: true,
                isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
              },
              env: process.env,
              signal: controller.signal,
            });
            if (mut.status === "requires_approval") {
              return send(res, {
                ok: true,
                status: "requires_approval",
                requiresConfirmation: true,
                tier: 2,
                proposal: mut.proposal,
                run: mut.run,
              });
            }
            return send(res, { ok: true, ...mut });
          }
          const out = await appAccessRuntime.dispatchImTool(tool, args, {
            env: process.env,
            signal: controller.signal,
            taskId,
            runId,
          });
          return send(res, out);
        }

        if (pathname === "/api/app-access/native/tool" && req.method === "POST") {
          const tool = typeof body.tool === "string" ? body.tool.trim() : "";
          const args =
            body.args && typeof body.args === "object" && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};
          if (!tool) {
            return send(res, { ok: false, error: "invalid_input", detail: "Missing tool name." }, 400);
          }
          const isOutboundNative =
            tool === "apple_imessage.send_message" ||
            tool === "apple_mail.send_mail" ||
            tool === "apple_shortcuts.run_shortcut";
          if (isOutboundNative && args.confirmed !== true) {
            const mut = await taskRegistry.submitMutation({
              taskId,
              runId,
              toolName: tool,
              args,
              originContext: {
                authenticated: true,
                isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
              },
              env: process.env,
              signal: controller.signal,
            });
            if (mut.status === "requires_approval") {
              return send(res, {
                ok: true,
                status: "requires_approval",
                requiresConfirmation: true,
                tier: 2,
                proposal: mut.proposal,
                run: mut.run,
              });
            }
            return send(res, { ok: true, ...mut });
          }
          const out = await appAccessRuntime.dispatchNativeTool(tool, args, {
            signal: controller.signal,
            taskId,
            runId,
          });
          return send(res, out);
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "payload_too_large" }, 413);
        }
        if (err instanceof HardPaymentBlockerError) {
          return send(
            res,
            {
              ok: false,
              blocked: true,
              code: err.code,
              matchedRule: err.matchedRule,
              reason: err.message,
              reasonZh: err.reasonZh,
            },
            403,
          );
        }
        if (err instanceof TaskRunnerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        if (err instanceof PluginDriverError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "execution_failed",
            detail:
              err instanceof Error ? err.message : "App access request failed.",
          },
          400,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    async function handleCodingSessionsRoute(
      req: IncomingMessage,
      res: ServerResponse,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      const internalBridge = isInternalBridgeRequest(req);
      const effectiveHttpOpts: HttpGuardOptions | undefined = internalBridge
        ? { ...(opts?.httpOpts ?? {}), isInternalBridge: true }
        : opts?.httpOpts;
      if (
        !internalBridge &&
        (!remoteAllowed(req, opts?.isRemoteCompanion) ||
          !allowedCodingSessionsApi(req, process.env, effectiveHttpOpts))
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !internalBridge &&
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 180_000);
      timeout.unref?.();
      res.once("close", () => controller.abort());

      try {
        const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
        const route = extractCodingSessionRoute(req.url);
        if (!route) {
          return send(res, { ok: false, error: "not_found" }, 404);
        }

        if (route.kind === "collection" && req.method === "GET") {
          const taskId = parsedUrl.searchParams.get("taskId")?.trim() || undefined;
          const statusRaw = parsedUrl.searchParams.get("status")?.trim() || undefined;
          const limitRaw = parsedUrl.searchParams.get("limit");
          const limit = limitRaw ? Number(limitRaw) : undefined;
          const sessions = codingSessionRuntime.listSessions({
            ...(taskId ? { taskId } : {}),
            ...(statusRaw
              ? { status: statusRaw as CodingSessionStatus }
              : {}),
            ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
          });
          return send(res, {
            ok: true,
            count: sessions.length,
            sessions: sessions.map((s) => ({
              codingSessionId: s.codingSessionId,
              ...(s.taskId ? { taskId: s.taskId } : {}),
              title: s.title,
              agentId: s.agentId,
              ...(s.model ? { model: s.model } : {}),
              ...(s.effort ? { effort: s.effort } : {}),
              repoRoot: s.repoRoot,
              cwd: s.cwd,
              worktreeMode: s.worktreeMode,
              worktreePath: s.worktreePath,
              branchName: s.branchName,
              status: s.status,
              turnCount: s.turns.length,
              hasPendingAction: Boolean(s.pendingAction),
              backendSessionId: s.backendSessionRef?.sessionId ?? null,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
            })),
          });
        }

        if (route.kind === "detail" && req.method === "GET") {
          const codingSessionId = decodeURIComponent(route.codingSessionId!);
          const filePath = parsedUrl.searchParams.get("filePath")?.trim() || undefined;
          const includeFullDiff =
            parsedUrl.searchParams.get("includeFullDiff") === "1" ||
            parsedUrl.searchParams.get("includeFullDiff") === "true";
          const maxDiffRaw = parsedUrl.searchParams.get("maxDiffChars");
          const maxDiffChars = maxDiffRaw ? Number(maxDiffRaw) : undefined;
          const inspected = await codingSessionRuntime.inspectSession(
            codingSessionId,
            {
              ...(filePath ? { filePath } : {}),
              includeFullDiff,
              ...(maxDiffChars !== undefined && Number.isFinite(maxDiffChars)
                ? { maxDiffChars }
                : {}),
            },
          );
          return send(res, { ok: true, ...inspected });
        }

        const raw = await readBody(req, maxBytes);
        const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const taskId =
          typeof body.taskId === "string" && body.taskId.trim()
            ? body.taskId.trim()
            : undefined;
        const runId =
          typeof body.runId === "string" && body.runId.trim()
            ? body.runId.trim()
            : undefined;

        const formatTurnResponse = (
          result: Awaited<ReturnType<typeof codingSessionRuntime.startSession>>,
        ) => {
          if (
            result.status === "waiting_confirmation" &&
            result.pendingAction &&
            result.confirmCardPayload
          ) {
            return {
              ...result,
              ok: false,
              status: "requires_confirmation",
              sessionStatus: result.status,
              requiresConfirmation: true,
              tier: 3,
            };
          }
          return {
            ok: result.status !== "failed",
            ...result,
          };
        };

        if (route.kind === "collection" && req.method === "POST") {
          const targetDir =
            typeof body.targetDir === "string" ? body.targetDir.trim() : "";
          const instruction =
            typeof body.instruction === "string" ? body.instruction.trim() : "";
          if (!targetDir || !instruction) {
            return send(
              res,
              {
                ok: false,
                code: "invalid_input",
                error: "targetDir and instruction are required.",
              },
              400,
            );
          }
          const result = await codingSessionRuntime.startSession(
            {
              targetDir,
              instruction,
              title: typeof body.title === "string" ? body.title : undefined,
              taskId,
              agentId: typeof body.agentId === "string" ? body.agentId : undefined,
              model: typeof body.model === "string" ? body.model : undefined,
              effort:
                typeof body.effort === "string"
                  ? (body.effort as Parameters<typeof codingSessionRuntime.startSession>[0]["effort"])
                  : undefined,
              worktreeMode:
                body.worktreeMode === "git-worktree" ? "git-worktree" : "in-place",
              branchPrefix:
                typeof body.branchPrefix === "string" ? body.branchPrefix : undefined,
              command: typeof body.command === "string" ? body.command : undefined,
              targetPaths: Array.isArray(body.targetPaths)
                ? body.targetPaths.filter((p): p is string => typeof p === "string")
                : undefined,
              confirmed: body.confirmed === true,
              confirmationToken:
                typeof body.confirmationToken === "string"
                  ? body.confirmationToken
                  : undefined,
              signal: controller.signal,
            },
            {
              taskId,
              runId,
              isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
            },
          );
          return send(res, formatTurnResponse(result));
        }

        if (route.kind === "send" && req.method === "POST") {
          const codingSessionId = decodeURIComponent(route.codingSessionId!);
          const instruction =
            typeof body.instruction === "string" ? body.instruction.trim() : "";
          if (!instruction) {
            return send(
              res,
              {
                ok: false,
                code: "invalid_input",
                error: "instruction is required.",
              },
              400,
            );
          }
          const result = await codingSessionRuntime.sendInstruction(
            codingSessionId,
            instruction,
            {
              command: typeof body.command === "string" ? body.command : undefined,
              targetPaths: Array.isArray(body.targetPaths)
                ? body.targetPaths.filter((p): p is string => typeof p === "string")
                : undefined,
              confirmed: body.confirmed === true,
              confirmationToken:
                typeof body.confirmationToken === "string"
                  ? body.confirmationToken
                  : undefined,
              interruptRunning: body.interruptRunning === true,
              signal: controller.signal,
            },
            {
              taskId,
              runId,
              isRemoteCompanion: Boolean(opts?.isRemoteCompanion),
            },
          );
          return send(res, formatTurnResponse(result));
        }

        if (route.kind === "control" && req.method === "POST") {
          const codingSessionId = decodeURIComponent(route.codingSessionId!);
          const action =
            body.action === "stop" ||
            body.action === "confirm" ||
            body.action === "cleanup_worktree"
              ? body.action
              : null;
          if (!action) {
            return send(
              res,
              {
                ok: false,
                code: "invalid_input",
                error: "action must be stop, confirm, or cleanup_worktree.",
              },
              400,
            );
          }
          const out = await codingSessionRuntime.controlSession(
            codingSessionId,
            {
              action,
              confirmed: body.confirmed === true,
              confirmationToken:
                typeof body.confirmationToken === "string"
                  ? body.confirmationToken
                  : undefined,
              execute: body.execute !== false,
              force: body.force === true,
              deleteBranch: body.deleteBranch === true,
            },
            {
              signal: controller.signal,
              taskId,
              runId,
            },
          );
          return send(res, out);
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "payload_too_large" }, 413);
        }
        if (err instanceof CodingSessionError) {
          const statusCode =
            err.code === "not_found"
              ? 404
              : err.code === "unauthorized_path" || err.code === "sensitive_path"
                ? 403
                : err.code === "session_running" || err.code === "worktree_dirty"
                  ? 409
                  : 400;
          return send(
            res,
            {
              ok: false,
              code: err.code,
              error: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
            statusCode,
          );
        }
        if (err instanceof TaskRunnerError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            err.status,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "execution_failed",
            detail:
              err instanceof Error
                ? err.message
                : "Coding session request failed.",
          },
          400,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    setActivePaSeedResolver((paId, scopeId) => {
      try {
        return loadPersistedPaSeedRecord(getWorkspaceDb(), paId, scopeId);
      } catch {
        return undefined;
      }
    });

    async function handlePaPresetsRoute(
      req: IncomingMessage,
      res: ServerResponse,
      unifiedScope: string | null,
      opts?: { isRemoteCompanion?: boolean; httpOpts?: HttpGuardOptions },
    ) {
      if (
        !remoteAllowed(req, opts?.isRemoteCompanion) ||
        !allowedPaPresetsApi(req, process.env, opts?.httpOpts)
      ) {
        return send(res, { error: "input" }, 403);
      }
      if (
        !opts?.isRemoteCompanion &&
        isAccessAuthRequired() &&
        !accessAuth.isAuthenticated(req)
      ) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }
      res.setHeader("X-Unapp-Usage", "none");

      try {
        const parsedUrl = new URL(req.url!, "http://127.0.0.1:4217");
        const route = extractPaPresetsRoute(req.url);
        if (!route) {
          return send(res, { ok: false, error: "not_found" }, 404);
        }
        const qs = (k: string) => parsedUrl.searchParams.get(k)?.trim() || undefined;
        const reqLang =
          qs("lang") ||
          (typeof req.headers["x-unapp-language"] === "string"
            ? req.headers["x-unapp-language"]
            : undefined);

        if (route.kind === "presets" && req.method === "GET") {
          return send(res, buildPaPresetApiPayload(reqLang));
        }

        const db = getWorkspaceDb();
        const scopeId = resolveScopeOverride(qs("scope"), unifiedScope);

        if (route.kind === "collection" && req.method === "GET") {
          const items = db.listPaSeedRecords(scopeId);
          return send(res, {
            ok: true,
            count: items.length,
            pas: items.map((item) => ({
              paId: item.paId,
              presetId: item.presetId,
              updatedAt: item.updatedAt,
              record: item.record,
            })),
          });
        }

        if (route.kind === "detail" && req.method === "GET") {
          const paId = decodeURIComponent(route.paId!);
          const record = loadPersistedPaSeedRecord(db, paId, scopeId);
          if (!record) {
            return send(res, {
              ok: true,
              paId,
              seeded: false,
              record: null,
              compiled: null,
            });
          }
          const compiled = compilePaHarnessPromptFragment(
            record,
            reqLang ?? record.locale,
          );
          return send(res, {
            ok: true,
            paId,
            seeded: true,
            record,
            compiled,
          });
        }

        if (route.kind === "detail" && req.method === "DELETE") {
          const paId = decodeURIComponent(route.paId!);
          const deleted = db.deletePaSeedRecord({ scopeId, paId });
          return send(res, deleted);
        }

        const body = JSON.parse(await readBody(req, maxBytes)) as Record<
          string,
          unknown
        >;
        const bodyScopeId = resolveScopeOverride(
          optStr(body.scopeId) ?? qs("scope"),
          unifiedScope,
        );

        if (route.kind === "collection" && req.method === "POST") {
          const paId = optStr(body.paId) ?? optStr(body.id);
          if (!paId) {
            return send(
              res,
              { ok: false, error: "validation_error", detail: "Missing paId" },
              400,
            );
          }
          const presetId =
            typeof body.presetId === "string" && body.presetId.trim()
              ? body.presetId.trim()
              : undefined;
          const overrides: Record<string, unknown> =
            body.overrides && typeof body.overrides === "object"
              ? { ...(body.overrides as Record<string, unknown>) }
              : {};
          if (typeof body.locale === "string" && body.locale.trim()) {
            overrides.locale = body.locale.trim();
          } else if (reqLang && !overrides.locale) {
            overrides.locale = reqLang;
          }
          if (typeof body.name === "string" && body.name.trim()) {
            overrides.name = body.name.trim();
          }
          if (typeof body.role === "string" && body.role.trim()) {
            overrides.role = body.role.trim();
          }
          if (typeof body.avatar === "string" && body.avatar.trim()) {
            overrides.avatar = body.avatar.trim();
          }
          if (body.soul && typeof body.soul === "object") {
            overrides.soul = body.soul;
          }
          if (body.codingSessionPolicy && typeof body.codingSessionPolicy === "object") {
            overrides.codingSessionPolicy = body.codingSessionPolicy;
          }

          const seeded = seedAndPersistPa(db, {
            scopeId: bodyScopeId,
            paId,
            presetId,
            overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
          });
          return send(res, {
            ok: true,
            paId: seeded.record.paId,
            presetId: seeded.record.presetId,
            record: seeded.record,
            compiled: seeded.compiled,
          });
        }

        if (route.kind === "reset-preset" && req.method === "POST") {
          const paId = decodeURIComponent(route.paId!);
          const presetId =
            typeof body.presetId === "string" && body.presetId.trim()
              ? body.presetId.trim()
              : undefined;
          const resetProfile = body.resetProfile === true;
          const locale =
            typeof body.locale === "string" && body.locale.trim()
              ? body.locale.trim()
              : reqLang;

          const resetRes = resetAndPersistPa(db, {
            scopeId: bodyScopeId,
            paId,
            presetId,
            resetProfile,
            locale,
          });
          return send(res, {
            ok: true,
            paId: resetRes.record.paId,
            presetId: resetRes.record.presetId,
            record: resetRes.record,
            compiled: resetRes.compiled,
          });
        }

        return send(res, { ok: false, error: "not_found" }, 404);
      } catch (err) {
        if ((err as { status?: number })?.status === 413) {
          return send(res, { ok: false, error: "input" }, 413);
        }
        if (err instanceof PaSecurityKernelError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            403,
          );
        }
        if (err instanceof HarnessKernelError) {
          return send(
            res,
            { ok: false, error: err.code, detail: err.message },
            400,
          );
        }
        return send(
          res,
          {
            ok: false,
            error: "input",
            detail:
              err instanceof Error ? err.message : "Invalid PA preset request.",
          },
          400,
        );
      }
    }

    const companionManager = new MobileCompanionManager({ env: process.env });
    const initialCompanionCfg = readMobileCompanionConfig(process.env);
    let companionEnabled = initialCompanionCfg.enabled;
    let companionPort = initialCompanionCfg.port;
    let companionExternalUrl = initialCompanionCfg.externalUrl ?? "";

    const resolvePrimaryPort = (): number | null => {
      const addr = server.httpServer?.address() as AddressInfo | null | undefined;
      if (addr && typeof addr === "object" && typeof addr.port === "number") {
        return addr.port;
      }
      if (typeof server.config.preview.port === "number") {
        return server.config.preview.port;
      }
      const envPort = Number(process.env.UNAPP_PORT);
      return Number.isInteger(envPort) && envPort > 0 ? envPort : 4217;
    };

    const companionServer = new DynamicCompanionServer({
      initialPort: companionPort,
      handler: (cReq, cRes) => {
        server.middlewares(cReq, cRes);
      },
    });

    const buildCompanionStatusPayload = () => {
      const listener = companionServer.getStatus();
      const effectivePort = listener.actualPort ?? companionPort;
      const addresses = companionManager.discoverAddresses(
        effectivePort,
        companionExternalUrl || undefined,
      );
      const identity = companionManager.getHostIdentity();
      return {
        ok: true,
        enabled: companionEnabled,
        listening: listener.listening,
        port: companionPort,
        actualPort: listener.actualPort,
        externalUrl: companionExternalUrl,
        error: listener.error,
        desktopName: identity.desktopName,
        hostId: identity.hostId,
        hostTag: identity.hostTag,
        hasAccessKey: identity.hasAccessKey,
        addresses,
        activePairing: listener.listening
          ? companionManager.getActivePairing()
          : null,
        pendingMatches: companionManager.listPendingMatchRequests(),
        devices: companionManager.listDevices(),
      };
    };

    if (companionEnabled) {
      const startPersisted = () => {
        const primaryPort = resolvePrimaryPort();
        if (primaryPort && companionPort === primaryPort) {
          companionEnabled = false;
          return;
        }
        void companionServer.start(companionPort).catch(() => {
          companionEnabled = false;
        });
      };
      if (server.httpServer?.listening) {
        startPersisted();
      } else {
        server.httpServer?.once("listening", startPersisted);
      }
    }

    const stopCompanionOnExit = () => {
      void companionServer.stop();
    };
    server.httpServer?.once("close", stopCompanionOnExit);

    async function handleCompanionRoute(
      req: IncomingMessage,
      res: ServerResponse,
      ctx: {
        isCompanionReq: boolean;
        isDesktopHost: boolean;
        companionAuth: CompanionAuthResult;
        httpOpts: HttpGuardOptions;
      },
    ) {
      if (!allowedCompanion(req, process.env, ctx.httpOpts)) {
        return send(res, { error: "input" }, 403);
      }
      res.setHeader("X-Unapp-Usage", "none");
      const pathname = (req.url || "").split("?")[0];

      // 1. Lightweight handshake & session probe (public on companion port & desktop)
      if (pathname === "/api/companion/info" && req.method === "GET") {
        const identity = companionManager.getHostIdentity();
        if (!ctx.isCompanionReq && ctx.isDesktopHost) {
          return send(res, {
            ok: true,
            mode: "desktop",
            isDesktopHost: true,
            paired: true,
            requiresPairing: false,
            appName: "UnApp",
            desktopName: identity.desktopName,
            hostId: identity.hostId,
            hostTag: identity.hostTag,
            hasAccessKey: identity.hasAccessKey,
          });
        }
        if (ctx.companionAuth.authenticated) {
          companionManager.authenticateRequest(req, { touch: true });
          return send(res, {
            ok: true,
            mode: "companion",
            isDesktopHost: false,
            paired: true,
            requiresPairing: false,
            appName: "UnApp",
            desktopName: identity.desktopName,
            hostId: identity.hostId,
            hostTag: identity.hostTag,
            hasAccessKey: identity.hasAccessKey,
            device: ctx.companionAuth.device,
          });
        }
        return send(res, {
          ok: true,
          mode: "companion",
          isDesktopHost: false,
          paired: false,
          requiresPairing: true,
          appName: "UnApp",
          desktopName: identity.desktopName,
          hostId: identity.hostId,
          hostTag: identity.hostTag,
          hasAccessKey: identity.hasAccessKey,
        });
      }

      // 1b. Host identity probe & one-time verification challenge
      if (pathname === "/api/companion/challenge" && req.method === "GET") {
        return send(res, companionManager.createChallenge());
      }

      // 2. Complete pairing handshake (public unauthenticated POST: code / ticket / access_key proof)
      if (pathname === "/api/companion/pair" && req.method === "POST") {
        try {
          const raw = await readBody(req, maxBytes);
          const body = JSON.parse(raw) as {
            ticket?: unknown;
            code?: unknown;
            challengeId?: unknown;
            proof?: unknown;
            deviceName?: unknown;
          };
          const result = companionManager.completePairing({
            ticket: body?.ticket,
            code: body?.code,
            challengeId: body?.challengeId,
            proof: body?.proof,
            deviceName: body?.deviceName,
            userAgent:
              typeof req.headers["user-agent"] === "string"
                ? req.headers["user-agent"]
                : undefined,
            clientKey: req.socket.remoteAddress || "companion",
          });
          if (!result.ok) {
            if (result.retryAfterSec) {
              res.setHeader("Retry-After", String(result.retryAfterSec));
            }
            return send(
              res,
              {
                ok: false,
                error: result.error,
                ...(result.remainingAttempts !== undefined
                  ? { remainingAttempts: result.remainingAttempts }
                  : {}),
                ...(result.invalidated ? { invalidated: true } : {}),
                ...(result.retryAfterSec
                  ? { retryAfterSec: result.retryAfterSec }
                  : {}),
              },
              result.status,
            );
          }
          if (!isCrossOriginRequest(req)) {
            res.setHeader("Set-Cookie", result.cookie);
          }
          return send(
            res,
            {
              ok: true,
              device: result.device,
              deviceToken: result.deviceToken,
              desktopName: result.desktopName,
              hostId: result.hostId,
              hostTag: result.hostTag,
            },
            200,
          );
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      // 2b. Request 4-digit bidirectional session match approval on desktop
      if (pathname === "/api/companion/match/request" && req.method === "POST") {
        try {
          const raw = await readBody(req, maxBytes);
          const body = JSON.parse(raw) as {
            challengeId?: unknown;
            deviceName?: unknown;
          };
          const result = companionManager.requestMatchApproval({
            challengeId: body?.challengeId,
            deviceName: body?.deviceName,
            userAgent:
              typeof req.headers["user-agent"] === "string"
                ? req.headers["user-agent"]
                : undefined,
            clientKey: req.socket.remoteAddress || "companion",
            sourceAddress: req.socket.remoteAddress || undefined,
          });
          if (!result.ok) {
            if (result.retryAfterSec) {
              res.setHeader("Retry-After", String(result.retryAfterSec));
            }
            return send(
              res,
              {
                ok: false,
                error: result.error,
                ...(result.retryAfterSec
                  ? { retryAfterSec: result.retryAfterSec }
                  : {}),
              },
              result.status,
            );
          }
          return send(res, result, 200);
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      // 2c. Poll 4-digit match approval status (bound to requester's private pollToken)
      if (pathname === "/api/companion/match/poll" && req.method === "POST") {
        try {
          const raw = await readBody(req, maxBytes);
          const body = JSON.parse(raw) as {
            requestId?: unknown;
            pollToken?: unknown;
          };
          const result = companionManager.pollMatchRequest({
            requestId: body?.requestId,
            pollToken: body?.pollToken,
          });
          if (!result.ok) {
            return send(
              res,
              { ok: false, state: result.state, error: result.error },
              result.status,
            );
          }
          if (result.state === "approved") {
            if (!isCrossOriginRequest(req)) {
              res.setHeader("Set-Cookie", result.cookie);
            }
            return send(
              res,
              {
                ok: true,
                state: "approved",
                device: result.device,
                deviceToken: result.deviceToken,
                desktopName: result.desktopName,
                hostId: result.hostId,
                hostTag: result.hostTag,
              },
              200,
            );
          }
          return send(
            res,
            {
              ok: true,
              state: "pending",
              expiresAtMs: result.expiresAtMs,
            },
            200,
          );
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      // 3. Self-disconnect for an authenticated mobile device
      if (pathname === "/api/companion/disconnect" && req.method === "POST") {
        if (!ctx.companionAuth.authenticated) {
          return send(res, { error: "unauthorized", companionAuthRequired: true }, 401);
        }
        try {
          await readBody(req, maxBytes);
        } catch {
          return send(res, { error: "input" }, 400);
        }
        companionManager.revokeDevice(ctx.companionAuth.device.id);
        if (!isCrossOriginRequest(req)) {
          res.setHeader("Set-Cookie", clearCompanionSessionCookie());
        }
        return send(res, { ok: true, disconnected: true });
      }

      // 4. All management routes below are strictly Desktop Host Owner ONLY (never cross-origin!)
      if (!ctx.isDesktopHost || isCrossOriginRequest(req)) {
        return send(res, { error: "desktop_host_only" }, 403);
      }
      if (isAccessAuthRequired() && !accessAuth.isAuthenticated(req)) {
        return send(res, { error: "unauthorized", authRequired: true }, 401);
      }

      if (pathname === "/api/companion/status" && req.method === "GET") {
        return send(res, buildCompanionStatusPayload());
      }

      if (pathname === "/api/companion/match/decide" && req.method === "POST") {
        try {
          const raw = await readBody(req, maxBytes);
          const body = JSON.parse(raw) as {
            requestId?: unknown;
            decision?: unknown;
          };
          const result = companionManager.decideMatchRequest({
            requestId: body?.requestId,
            decision: body?.decision,
          });
          if (!result.ok) {
            return send(res, { ok: false, error: result.error }, result.status);
          }
          return send(res, result, 200);
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      if (pathname === "/api/companion/settings" && req.method === "PUT") {
        try {
          const raw = await readBody(req, maxBytes);
          const body = JSON.parse(raw) as {
            enabled?: unknown;
            port?: unknown;
            externalUrl?: unknown;
            accessKey?: unknown;
            clearAccessKey?: unknown;
          };

          // Handle remote connection key update / clear
          if (body.clearAccessKey === true) {
            companionManager.setAccessKey(null);
          } else if (body.accessKey !== undefined) {
            if (typeof body.accessKey !== "string") {
              return send(
                res,
                {
                  ok: false,
                  error: "invalid_input",
                  detail: "Connection key must be text.",
                },
                400,
              );
            }
            const keyRes = companionManager.setAccessKey(
              body.accessKey.trim() === "" ? null : body.accessKey,
            );
            if (!keyRes.ok) {
              return send(
                res,
                {
                  ok: false,
                  error: keyRes.error,
                  detail:
                    keyRes.error === "invalid_key_length"
                      ? "Connection key must be 8 to 128 characters."
                      : "Invalid connection key.",
                },
                400,
              );
            }
          }

          let nextExternalUrl = companionExternalUrl;
          let externalUrlChanged = false;
          if (body.externalUrl !== undefined) {
            if (
              body.externalUrl !== null &&
              typeof body.externalUrl !== "string"
            ) {
              return send(
                res,
                {
                  ok: false,
                  error: "invalid_url",
                  detail: "External connection link must be a valid http:// or https:// URL.",
                },
                400,
              );
            }
            const trimmedExt =
              typeof body.externalUrl === "string"
                ? body.externalUrl.trim()
                : "";
            if (trimmedExt !== companionExternalUrl) {
              try {
                const savedExt = writeMobileCompanionConfig(
                  {
                    enabled: companionEnabled,
                    port: companionPort,
                    externalUrl: trimmedExt || null,
                  },
                  process.env,
                );
                nextExternalUrl = savedExt.externalUrl ?? "";
                companionExternalUrl = nextExternalUrl;
                externalUrlChanged = true;
              } catch (err) {
                return send(
                  res,
                  {
                    ok: false,
                    error: "invalid_url",
                    detail:
                      err instanceof Error
                        ? err.message
                        : "External connection link must use http:// or https://.",
                  },
                  400,
                );
              }
            }
          }

          const nextEnabled =
            typeof body.enabled === "boolean" ? body.enabled : companionEnabled;
          const allowZero =
            process.env.UNAPP_ALLOW_EPHEMERAL_COMPANION_PORT === "1";
          const primaryPort = resolvePrimaryPort();
          let nextPort = companionPort;
          if (body.port !== undefined) {
            if (
              !isValidCompanionPort(body.port, {
                allowZero,
                primaryPort,
              })
            ) {
              return send(
                res,
                {
                  ok: false,
                  error: "invalid_port",
                  detail:
                    primaryPort && body.port === primaryPort
                      ? `Port ${primaryPort} is already used by the desktop app. Choose a different port (1024–65535).`
                      : "Port must be an integer between 1024 and 65535.",
                },
                400,
              );
            }
            nextPort = body.port;
          } else if (primaryPort && nextPort === primaryPort) {
            nextPort =
              primaryPort === DEFAULT_COMPANION_PORT
                ? DEFAULT_COMPANION_PORT + 1
                : DEFAULT_COMPANION_PORT;
          }

          const portChanged = nextPort !== companionPort;
          if (nextEnabled) {
            try {
              const status = await companionServer.start(nextPort);
              companionEnabled = true;
              companionPort = status.actualPort ?? nextPort;
              writeMobileCompanionConfig(
                {
                  enabled: true,
                  port: companionPort,
                  externalUrl: nextExternalUrl || null,
                },
                process.env,
              );
              if (
                portChanged ||
                externalUrlChanged ||
                !companionManager.getActivePairing()
              ) {
                companionManager.createPairing({
                  port: companionPort,
                  externalUrl: nextExternalUrl || undefined,
                });
              }
            } catch (err) {
              const code = (err as { code?: string })?.code;
              return send(
                res,
                {
                  ok: false,
                  error: code === "port_in_use" ? "port_in_use" : "bind_failed",
                  detail:
                    err instanceof Error
                      ? err.message
                      : "Unable to open mobile connection port.",
                },
                code === "port_in_use" ? 409 : 400,
              );
            }
          } else {
            await companionServer.stop();
            companionEnabled = false;
            companionPort = nextPort || DEFAULT_COMPANION_PORT;
            companionManager.clearActivePairing();
            writeMobileCompanionConfig(
              {
                enabled: false,
                port: companionPort,
                externalUrl: nextExternalUrl || null,
              },
              process.env,
            );
          }
          return send(res, buildCompanionStatusPayload());
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      if (pathname === "/api/companion/pairing" && req.method === "POST") {
        const listener = companionServer.getStatus();
        if (!companionEnabled || !listener.listening) {
          return send(
            res,
            {
              ok: false,
              error: "companion_disabled",
              detail: "Enable mobile connection first before generating a pairing code.",
            },
            409,
          );
        }
        try {
          const raw = await readBody(req, maxBytes);
          const body = raw.trim()
            ? (JSON.parse(raw) as { addressId?: unknown })
            : {};
          const addressId =
            typeof body.addressId === "string" && body.addressId.trim()
              ? body.addressId.trim()
              : undefined;
          const activePort = listener.actualPort ?? companionPort;
          const generated = companionManager.createPairing({
            port: activePort,
            addressId,
            externalUrl: companionExternalUrl || undefined,
          });
          return send(res, {
            ok: true,
            pairing: generated.pairing,
            addresses: generated.addresses,
          });
        } catch {
          return send(res, { ok: false, error: "invalid_input" }, 400);
        }
      }

      if (pathname === "/api/companion/devices" && req.method === "DELETE") {
        const devices = companionManager.revokeAllDevices();
        return send(res, { ok: true, devices });
      }

      const targetDeviceId = extractCompanionDeviceIdFromUrl(req.url);
      if (targetDeviceId && req.method === "DELETE") {
        const { removed, devices } = companionManager.revokeDevice(targetDeviceId);
        return send(res, { ok: true, removed, devices });
      }

      return send(res, { error: "input" }, 404);
    }

    server.middlewares.use((req, res, next) =>
      languages.run(req.headers["x-unapp-language"] === "zh" ? "zh" : "en", async () => {
        const isCompanionReq = isCompanionListenerRequest(req);
        const isDesktopHost =
          !isCompanionReq && isLoopbackRemoteAddress(req.socket.remoteAddress);
        const companionRequired =
          isCompanionReq ||
          (!isLoopbackRemoteAddress(req.socket.remoteAddress) &&
            !isAccessAuthRequired());

        if (!req.url?.startsWith("/api/")) {
          const authRequired = isAccessAuthRequired();
          const hasConfiguredScope = Boolean(configuredWorkspaceScope());
          const testDemoEnabled = isTestDemoEnabled();
          const pathname = (req.url || "/").split("?")[0];
          if (
            (isCompanionReq || authRequired || hasConfiguredScope || testDemoEnabled) &&
            req.method === "GET" &&
            (pathname === "/" || pathname === "/index.html") &&
            existsSync(distIndexPath)
          ) {
            const rawHtml = readFileSync(distIndexPath, "utf8");
            const metaTags: string[] = [];
            if (isCompanionReq) {
              metaTags.push(`<meta name="unapp-companion" content="1" />`);
            }
            if (authRequired || hasConfiguredScope) {
              metaTags.push(
                `<meta name="unapp-auth" content="${authRequired ? "required" : "scope"}" />`,
              );
            }
            if (testDemoEnabled) {
              metaTags.push(`<meta name="unapp-test-demo" content="1" />`);
            }
            const injection = metaTags.map((tag) => `  ${tag}`).join("\n");
            const html = rawHtml.includes("</head>")
              ? rawHtml.replace("</head>", `${injection}\n  </head>`)
              : rawHtml;
            const previewHeaders = server.config.preview.headers ?? {};
            for (const [hk, hv] of Object.entries(previewHeaders)) {
              if (hv !== undefined) res.setHeader(hk, hv as string);
            }
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            });
            res.end(html);
            return;
          }
          return next();
        }

        // Handle CORS preflight (OPTIONS) for companion listener / cross-origin mobile clients
        if (req.method === "OPTIONS") {
          const reqMethod =
            typeof req.headers["access-control-request-method"] === "string"
              ? req.headers["access-control-request-method"]
              : "";
          if (
            !companionRequired ||
            isDesktopHostOnlyApiUrl(req.url, reqMethod) ||
            !parseValidCorsOrigin(req.headers.origin)
          ) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "desktop_host_only" }));
            return;
          }
          applyCompanionCorsHeaders(req, res);
          res.writeHead(204);
          res.end();
          return;
        }

        // Strict CSRF defense: reject cross-origin requests to desktop-host-only management routes
        if (
          isCrossOriginRequest(req) &&
          isDesktopHostOnlyApiUrl(req.url, req.method)
        ) {
          return send(res, { error: "desktop_host_only" }, 403);
        }

        const companionAuth: CompanionAuthResult = companionRequired
          ? companionManager.authenticateRequest(req)
          : { authenticated: false, via: null, device: null };

        const isCrossOriginCompanion =
          companionRequired && isCrossOriginRequest(req);
        if (
          isCrossOriginCompanion &&
          !isDesktopHostOnlyApiUrl(req.url, req.method)
        ) {
          // Cross-origin companion responses get CORS headers for public handshake routes,
          // verified Bearer requests, or 401 auth challenges so the client can prompt re-auth.
          if (
            isPublicCompanionHandshakeUrl(req.url) ||
            (companionAuth.authenticated && companionAuth.via === "bearer") ||
            !companionAuth.authenticated
          ) {
            applyCompanionCorsHeaders(req, res);
          }
        }

        // Cross-origin companion requests MUST authenticate via Authorization: Bearer (never third-party cookies)
        const effectiveCompanionAuth: CompanionAuthResult =
          isCrossOriginCompanion &&
          companionAuth.authenticated &&
          companionAuth.via !== "bearer"
            ? { authenticated: false, via: null, device: null }
            : companionAuth;

        const httpOpts: HttpGuardOptions = {
          allowPrivateHost: companionRequired,
          allowCompanionHost: isCompanionReq,
          allowCrossOriginHandshake: companionRequired,
          isBearerAuth:
            effectiveCompanionAuth.authenticated &&
            effectiveCompanionAuth.via === "bearer",
        };

        if (isCompanionUrl(req.url)) {
          return handleCompanionRoute(req, res, {
            isCompanionReq,
            isDesktopHost,
            companionAuth: effectiveCompanionAuth,
            httpOpts,
          });
        }

        // HMAC-signed image proxy: cryptographically gated by `sig`, works for both desktop and mobile `<img>`
        if (isMediaImageUrl(req.url)) {
          if (!isAllowedRequestHost(req.headers.host, process.env, httpOpts)) {
            return send(res, { error: "input" }, 403);
          }
          return handleMediaImageRoute(req, res, process.env);
        }

        // Fail-closed companion auth gate for ALL protected API routes on companion listener or non-loopback
        if (companionRequired && !effectiveCompanionAuth.authenticated) {
          res.setHeader("X-Unapp-Usage", "none");
          return send(
            res,
            { error: "unauthorized", companionAuthRequired: true },
            401,
          );
        }

        const routeCtx = {
          isRemoteCompanion: companionRequired,
          httpOpts,
        };

        if (isAuthUrl(req.url)) return handleAuthRoute(req, res, routeCtx);
        const authenticated = companionRequired
          ? true
          : accessAuth.isAuthenticated(req);
        const unifiedScope = resolveEffectiveWorkspaceScope(
          process.env,
          authenticated,
        );
        if (
          req.url.startsWith("/api/google/callback?") &&
          req.method === "GET" &&
          remoteAllowed(req, companionRequired) &&
          isAllowedRequestHost(req.headers.host, process.env, httpOpts) &&
          req.url.length <= 8192
        ) {
          if (!companionRequired && isAccessAuthRequired() && !authenticated) {
            return send(res, { error: "unauthorized", authRequired: true }, 401);
          }
          return callback(req, res, { scopeKey: unifiedScope ?? undefined });
        }
        if (isWorkspaceUrl(req.url))
          return handleWorkspaceRoute(req, res, unifiedScope, routeCtx);
        if (isAgentModelsUrl(req.url))
          return handleAgentModelsRoute(req, res, routeCtx);
        if (isAgentUsageUrl(req.url))
          return handleAgentUsageRoute(req, res, routeCtx);
        if (isPluginsUrl(req.url))
          return handlePluginsRoute(req, res, routeCtx);
        if (isRuntimeSettingsUrl(req.url))
          return handleRuntimeSettingsRoute(req, res, routeCtx);
        if (isTasksApiUrl(req.url))
          return handleTasksApiRoute(req, res, routeCtx);
        if (isComputerUseApiUrl(req.url))
          return handleComputerUseRoute(req, res, routeCtx);
        if (isAppAccessApiUrl(req.url))
          return handleAppAccessRoute(req, res, routeCtx);
        if (isCodingSessionsApiUrl(req.url))
          return handleCodingSessionsRoute(req, res, routeCtx);
        if (isPaPresetsApiUrl(req.url))
          return handlePaPresetsRoute(req, res, unifiedScope, routeCtx);
        if (isDocumentsApiUrl(req.url))
          return handleDocumentsRoute(req, res, routeCtx);
        if (isDeliverablesApiUrl(req.url))
          return handleDeliverablesRoute(req, res, unifiedScope, routeCtx);
        if (isRoutinesApiUrl(req.url))
          return handleRoutinesRoute(req, res, unifiedScope, routeCtx);
        if (
          !remoteAllowed(req, companionRequired) ||
          !allowed(req, process.env, httpOpts)
        ) {
          return send(res, { error: "input" }, 403);
        }
        if (!companionRequired && isAccessAuthRequired() && !authenticated) {
          return send(res, { error: "unauthorized", authRequired: true }, 401);
        }
        res.setHeader("X-Unapp-Usage", "none");
        const streamingIntent = isStreamIntentUrl(req.url);
        const isSessionEvict = req.url === "/api/sessions/evict";
        const mcp =
          req.url === "/api/mcp" ||
          req.url === "/api/google" ||
          req.url === "/api/mock-google";
        const coordinating = req.url === "/api/coordinate";
        const reflecting = req.url === "/api/reflect";

        const controller = new AbortController();
        activeControllers.add(controller);
        let timeout: ReturnType<typeof setTimeout> | null = setTimeout(
          () => controller.abort(),
          300_000,
        );
        timeout.unref?.();
        const armExecutionTimeout = (ms = 90_000) => {
          if (timeout) clearTimeout(timeout);
          timeout = setTimeout(() => controller.abort(), ms);
          timeout.unref?.();
        };
        if (mcp || isSessionEvict || req.url === "/api/status") {
          armExecutionTimeout(90_000);
        }
        res.once("close", () => controller.abort());

        try {
          const raw = await readBody(req);
          if (req.url === "/api/mock-google")
            return send(res, await mockGoogle(JSON.parse(raw), controller.signal));
          if (req.url === "/api/google")
            return send(
              res,
              await google(req, res, JSON.parse(raw), controller.signal, {
                scopeKey: unifiedScope ?? undefined,
              }),
            );
          if (mcp)
            return send(
              res,
              await handleMcp(JSON.parse(raw), controller.signal, {
                scopeKey: unifiedScope ?? undefined,
              }),
            );
          if (isSessionEvict) {
            try {
              const body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
              const filter = {
                sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() || undefined : undefined,
                pappId: typeof body.pappId === "string" ? body.pappId.trim() || undefined : undefined,
                agentId: typeof body.agentId === "string" ? body.agentId.trim() || undefined : undefined,
                clearAll: body.clearAll === true,
              };
              const [codexEvicted, acpEvicted] = await Promise.all([
                evictCodexSession(filter),
                evictAcpSession(filter),
              ]);
              return send(res, { ok: true, evicted: codexEvicted + acpEvicted });
            } catch {
              return send(res, { error: "input" }, 400);
            }
          }
          if (req.url === "/api/status") {
            if (raw !== "{}") return send(res, { error: "input" });
            const info = await allProviderStatuses(controller.signal);
            return send(
              res,
              controller.signal.aborted
                ? { error: "timeout" }
                : {
                    ...info,
                    allowedLocalDirs: companionRequired
                      ? []
                      : effectiveAllowedLocalDirs(),
                  },
            );
          }
          if (streamingIntent) {
            const parsed = streamCommand.safeParse(JSON.parse(raw));
            if (!parsed.success || !validateIntentPayloadGuards(parsed.data))
              return send(res, { error: "input" });
            if (parsed.data.localDir) {
              try {
                resolveAuthorizedLocalDir(parsed.data.localDir);
              } catch {
                return send(res, { error: "input" }, 403);
              }
            }
            const query = parseStreamQuery(req.url);
            const rawWindowAgent = query.agentId ?? parsed.data.agentId;
            const requestedProvider = query.provider ?? parsed.data.provider;
            const demoAllowedNow = isTestDemoEnabled();
            const isExplicitDemoStream =
              rawWindowAgent === "demo-stream" ||
              requestedProvider === "demo-stream";
            const streamMeta = parsed.data.stream;
            const effectiveFault = query.fault ?? streamMeta?.fault;
            const hasFaultInjection = Boolean(effectiveFault && effectiveFault !== "none");
            const runId = streamMeta?.runId ?? randomUUID();
            const surfaceId = streamMeta?.surfaceId ?? randomUUID();
            const baseRevision = streamMeta?.baseRevision ?? 0;
            const cmd: Command = { ...parsed.data, provider: "codex" };
            delete (cmd as Record<string, unknown>).stream;
            const evolution = cmd.surfaceContext
              ? classifyMultiTurnEvolution(cmd.text, cmd.surfaceContext)
              : { mode: "refine" as const, reason: "fresh" };
            const isMorphTurn = Boolean(cmd.surfaceContext && evolution.mode === "morph");
            const proactiveSnapshotTitle = isMorphTurn
              ? smartTruncate((cmd.surfaceContext?.title || "").trim(), 28) || undefined
              : undefined;
            let lastSeq = 0;
            let lastEventAt = Date.now();
            let providerEmittedOps = 0;
            let providerEmittedTextDeltas = 0;
            const activeTaskId = cmd.pappId || surfaceId;
            // Immediately flush HTTP 200 SSE headers at T=0ms before slot wait/provider/plugin work
            beginSse(res);
            const emitActivityStep = (step: ActivityStep, mirrorToRegistry = true) => {
              if (res.destroyed || res.writableEnded || controller.signal.aborted) {
                return;
              }
              if (hasFaultInjection) return;
              const seq = ++lastSeq;
              lastEventAt = Date.now();
              writeSse(
                res,
                "activity_step",
                {
                  type: "activity_step",
                  runId,
                  surfaceId,
                  baseRevision,
                  seq,
                  step,
                },
                seq,
              );
              if (mirrorToRegistry) {
                taskRegistry.recordActivityStep(activeTaskId, step, {
                  runId,
                  title: smartTruncate(cmd.text, 40) || "Task",
                });
              }
            };
            const emitComputerUseLive = (snapshot: ComputerUseLiveSnapshot) => {
              if (res.destroyed || res.writableEnded || controller.signal.aborted) {
                return;
              }
              if (hasFaultInjection) return;
              const seq = ++lastSeq;
              lastEventAt = Date.now();
              writeSse(
                res,
                "computer_use_live",
                {
                  type: "computer_use_live",
                  runId,
                  surfaceId,
                  baseRevision,
                  seq,
                  snapshot,
                },
                seq,
              );
            };
            const unsubscribeCuLive = computerUseController.subscribe((snap) => {
              if (snap.taskId && snap.taskId !== activeTaskId) return;
              emitComputerUseLive(snap);
            });
            const unsubscribeTaskEvents = taskRegistry.subscribe((tev) => {
              if (tev.taskId !== activeTaskId) return;
              if (tev.type === "activity_step" && tev.runId !== runId) {
                emitActivityStep(tev.step, false);
              } else if (tev.type === "task_approval_required") {
                if (res.destroyed || res.writableEnded || controller.signal.aborted) {
                  return;
                }
                const seq = ++lastSeq;
                lastEventAt = Date.now();
                writeSse(
                  res,
                  "task_approval_required",
                  {
                    type: "task_approval_required",
                    runId,
                    surfaceId,
                    baseRevision,
                    seq,
                    taskId: tev.taskId,
                    proposal: tev.proposal,
                  },
                  seq,
                );
              }
            });
            const emitResearchProgress = (upd: StructuredProgressInput) => {
              if (res.destroyed || res.writableEnded || controller.signal.aborted) {
                return;
              }
              const seq = ++lastSeq;
              lastEventAt = Date.now();
              writeSse(
                res,
                "progress",
                {
                  type: "progress",
                  runId,
                  surfaceId,
                  baseRevision,
                  seq,
                  stage: upd.stage,
                  label: cmd.lang === "zh" ? upd.labelZh : upd.label,
                },
                seq,
              );
              const actStep = progressUpdateToActivityStep(upd, cmd.lang);
              emitActivityStep(actStep, true);
            };
            if (!hasFaultInjection) {
              emitResearchProgress({
                stage: "understand",
                label: "Understanding request and planning services…",
                labelZh: "正在理解需求并规划服务…",
              });
            }
            const stopHeartbeat = hasFaultInjection
              ? () => {}
              : startSseProgressHeartbeat({
                  lang: cmd.lang,
                  signal: controller.signal,
                  getLastEventAt: () => lastEventAt,
                  isSuppressed: () =>
                    providerEmittedOps > 0 ||
                    providerEmittedTextDeltas > 0 ||
                    res.destroyed ||
                    res.writableEnded,
                  emit: emitResearchProgress,
                });
            const streamStartedAt = Date.now();
            let streamRecorded = false;
            let streamReportedUsage: string | undefined;
            let streamTelemetryAgentId: string =
              normalizeAgentId(rawWindowAgent) ?? activeAgentId(process.env);
            const recordStreamTurn = (
              ok: boolean,
              responsePayload?: unknown,
              usageHeader?: string,
            ) => {
              if (streamRecorded) return;
              streamRecorded = true;
              recordUnappUsage({
                agentId: streamTelemetryAgentId,
                modelId: cmd.modelId,
                ok,
                reportedUsageHeader: usageHeader ?? streamReportedUsage,
                promptText: raw,
                responseText:
                  responsePayload !== undefined
                    ? JSON.stringify(responsePayload)
                    : undefined,
                durationMs: Date.now() - streamStartedAt,
              });
            };
            let slotRelease: (() => void) | null = null;
            try {
              const provider = isExplicitDemoStream
                ? demoAllowedNow
                  ? resolveProvider("demo-stream")
                  : await resolveFallbackRealProvider(controller.signal)
                : rawWindowAgent
                  ? (() => {
                      const resolved = resolveRequestAgentId(rawWindowAgent);
                      return resolved
                        ? resolveAgentProvider(resolved)
                        : resolveProvider();
                    })()
                  : query.provider
                    ? resolveProvider(query.provider)
                    : parsed.data.provider !== "codex"
                      ? resolveProvider(parsed.data.provider)
                      : resolveProvider();
              streamTelemetryAgentId =
                provider.id === "demo-stream"
                  ? "demo-stream"
                  : normalizeAgentId(rawWindowAgent) ??
                    (query.provider ? normalizeAgentId(query.provider) : null) ??
                    activeAgentId(process.env);

              // R72 Two-Tier Concurrency Scheduler:
              // - Tier 1 serializes same-PApp / same-backendSession turns
              // - Tier 2 runs distinct PApps on the same Agent backend in parallel
              //   (overflow bursts wait gracefully in FIFO queue, never failing with "busy")
              const streamSessionKeys = [
                cmd.pappId ? `papp:${cmd.pappId}` : `surface:${surfaceId}`,
                cmd.backendSession?.sessionId
                  ? `session:${cmd.backendSession.agentId}:${cmd.backendSession.sessionId}`
                  : undefined,
              ];
              const lease = await scheduler.acquireSlot({
                agentKey: streamTelemetryAgentId,
                sessionKeys: streamSessionKeys,
                signal: controller.signal,
                onWait: (info) => {
                  if (!hasFaultInjection) {
                    emitResearchProgress(
                      info.reason === "session"
                        ? {
                            stage: "queue",
                            label: "Waiting for previous turn to finish…",
                            labelZh: "等待上一轮完成…",
                          }
                        : {
                            stage: "queue",
                            label: "Waiting for an execution slot…",
                            labelZh: "等待空闲执行通道…",
                          },
                    );
                  }
                },
              });
              slotRelease = lease.release;
              armExecutionTimeout(150_000);

              // Dual-Actor Follow-Up Actuation on Active PApp (same-phase refine only)
              if (provider.id !== "demo-stream" && shouldActuateActivePApp(cmd)) {
                emitResearchProgress({
                  stage: "synthesize",
                  label: "Updating view with PA…",
                  labelZh: "PA 正在协同更新当前视图…",
                });
                let actuateUsage: string | undefined;
                const actuated = await actuatePAppWithProvider(provider, cmd, {
                  signal: controller.signal,
                  reportUsage: (h) => {
                    actuateUsage = h;
                    streamReportedUsage = h;
                    if (!res.headersSent) res.setHeader("X-Unapp-Usage", h);
                  },
                }).catch(() => null);
                if (actuated && actuated.pappActions.length > 0) {
                  stopHeartbeat();
                  const startSeq = ++lastSeq;
                  writeSse(
                    res,
                    "start",
                    {
                      type: "start",
                      runId,
                      surfaceId,
                      baseRevision,
                      seq: startSeq,
                      mode: "patch",
                      provider: provider.id,
                    },
                    startSeq,
                  );
                  const actGuidance = applyProactiveGuidancePolicy({
                    paQuestions: actuated.paQuestions,
                    paNote: actuated.paNote,
                    surfaceContext: cmd.surfaceContext,
                    evolutionMode: "refine",
                    lang: cmd.lang,
                  });
                  const actContext = ensureStreamCommitContext({
                    cmd,
                    agentId: streamTelemetryAgentId,
                    modelId: cmd.modelId,
                    surfaceId,
                    reportedUsageHeader: actuateUsage,
                    commitEvent: {
                      pappActions: actuated.pappActions,
                      ...(actGuidance.paQuestions.length > 0
                        ? { paQuestions: actGuidance.paQuestions }
                        : {}),
                      ...(actGuidance.paNote ? { paNote: actGuidance.paNote } : {}),
                    },
                  });
                  const commitSeq = ++lastSeq;
                  writeSse(
                    res,
                    "commit",
                    {
                      type: "commit",
                      runId,
                      surfaceId,
                      baseRevision,
                      seq: commitSeq,
                      ...(actuateUsage ? { usage: actuateUsage } : {}),
                      pappActions: actuated.pappActions,
                      ...(actGuidance.paQuestions.length > 0
                        ? { paQuestions: actGuidance.paQuestions }
                        : {}),
                      ...(actGuidance.paNote ? { paNote: actGuidance.paNote } : {}),
                      backendSession: actContext.backendSession,
                      contextUsage: actContext.contextUsage,
                      evolutionMode: "refine",
                    },
                    commitSeq,
                  );
                  recordStreamTurn(true, actuated, actuateUsage);
                  return;
                }
              }

              let research: CrossAppResearchResult | null = null;
              if (provider.id !== "demo-stream" && !cmd.app) {
                research = await executeCrossAppResearch(cmd, {
                  signal: controller.signal,
                  onProgress: emitResearchProgress,
                }).catch(() => null);
                attachCommandResearch(cmd, research);
              }
              if (provider.id !== "demo-stream" && !hasFaultInjection) {
                emitResearchProgress(
                  isMorphTurn
                    ? {
                        stage: "morph",
                        label: "Designing next-stage canvas…",
                        labelZh: "正在为你重新设计下一阶段画布…",
                      }
                    : {
                        stage: "synthesize",
                        label: "Generating response…",
                        labelZh: "正在生成回复…",
                      },
                );
              }
              const seqOffset = lastSeq;
              let streamFinalCommit: unknown;
              let streamHadError = false;
              let capturedBackendSession: BackendSessionRef | undefined;
              let streamedInitialRowCount = 0;
              let streamedTitle = "";
              let emittedCanvasMode: OpenUICanvasEvolutionMode | undefined;
              const hasExistingCanvas = Boolean(
                cmd.openuiContext?.program?.trim() ||
                  cmd.openuiContext?.markdown?.trim(),
              );
              const existingCanvasTitle =
                smartTruncate(
                  (
                    cmd.surfaceContext?.title ||
                    (cmd.openuiContext?.program
                      ? extractOpenUIMeta(cmd.openuiContext.program).title
                      : undefined) ||
                    ""
                  ).trim(),
                  28,
                ) || undefined;
              const accumulatedResponseParts: string[] = [];
              let accumulatedResponseChars = 0;
              const appendAccumulatedResponse = (chunk: string) => {
                if (!chunk || accumulatedResponseChars >= 200_000) return;
                accumulatedResponseParts.push(chunk);
                accumulatedResponseChars += chunk.length;
              };
              const localBridgeUrl = resolveLocalBridgeUrl();
              await provider.inferStream(
                cmd,
                {
                  runId,
                  surfaceId,
                  baseRevision,
                  lang: parsed.data.lang,
                  viewport: parseViewportHint(parsed.data.viewport),
                  delayMs: query.delayMs ?? streamMeta?.delayMs,
                  fault: effectiveFault,
                  onBackendSession: (sess) => {
                    capturedBackendSession = sess;
                  },
                  onActivityStep: (step) => {
                    emitActivityStep(step, true);
                  },
                  onComputerUseLive: (snapshot) => {
                    emitComputerUseLive(snapshot);
                  },
                  ...(localBridgeUrl
                    ? {
                        internalBridge: {
                          url: localBridgeUrl,
                          token: internalBridgeToken,
                          taskId: activeTaskId,
                          runId,
                        },
                      }
                    : {}),
                },
                (ev) => {
                  if (res.destroyed || res.writableEnded || controller.signal.aborted)
                    return;
                  lastEventAt = Date.now();
                  if (ev.type === "start") {
                    if (ev.title) streamedTitle = ev.title;
                  }
                  if (ev.type === "canvas_mode") {
                    emittedCanvasMode = ev.mode;
                  }
                  if (ev.type === "text_delta") {
                    providerEmittedTextDeltas += 1;
                    appendAccumulatedResponse(ev.delta);
                    if (
                      hasExistingCanvas &&
                      !emittedCanvasMode &&
                      !hasFaultInjection
                    ) {
                      const detected = detectOpenUIEvolutionMode(
                        accumulatedResponseParts.join(""),
                      );
                      if (detected === "patch" || detected === "redraw") {
                        emittedCanvasMode = detected;
                        const modeSeq = ++lastSeq;
                        writeSse(
                          res,
                          "canvas_mode",
                          {
                            type: "canvas_mode",
                            runId,
                            surfaceId,
                            baseRevision,
                            seq: modeSeq,
                            mode: detected,
                          },
                          modeSeq,
                        );
                      }
                    }
                  }
                  if (ev.type === "op") {
                    providerEmittedOps += 1;
                    try {
                      appendAccumulatedResponse(JSON.stringify(ev.op));
                    } catch {
                      /* ignore */
                    }
                    if (ev.op.op === "seedInitialRows") {
                      streamedInitialRowCount += ev.op.entries.length;
                    } else if (ev.op.op === "initSkeleton" || ev.op.op === "setTitle") {
                      streamedTitle =
                        ev.op.op === "initSkeleton" ? ev.op.title : ev.op.value;
                    }
                  }
                  if (ev.type === "commit") {
                    streamFinalCommit = ev;
                    if (typeof ev.usage === "string") streamReportedUsage = ev.usage;
                  }
                  if (ev.type === "error" || ev.type === "abort") {
                    streamHadError = true;
                  }
                  if (ev.type === "commit" || ev.type === "error" || ev.type === "abort") {
                    stopHeartbeat();
                  }

                  const nextSeq = hasFaultInjection
                    ? ev.seq
                    : Math.max(lastSeq + 1, ev.seq + seqOffset);
                  lastSeq = Math.max(lastSeq, nextSeq);
                  let commitOverrides: Record<string, unknown> = {};
                  if (ev.type === "commit") {
                    const isOpenUIOrMarkdownCommit =
                      typeof ev.openuiProgram === "string" ||
                      typeof ev.markdown === "string";
                    const commitRows = sanitizeInitialRows(ev.initialRows);
                    const commitGuidance = applyProactiveGuidancePolicy({
                      paQuestions: ev.paQuestions,
                      paNote: ev.paNote,
                      surfaceContext: cmd.surfaceContext,
                      evolutionMode: isMorphTurn ? "morph" : "refine",
                      lang: parsed.data.lang,
                    });
                    const commitQuestions = commitGuidance.paQuestions;
                    const commitNote = commitGuidance.paNote;
                    const isRealProvider = provider.id !== "demo-stream";
                    if (isOpenUIOrMarkdownCommit) {
                      commitOverrides = {
                        ...(commitQuestions.length > 0
                          ? { paQuestions: commitQuestions }
                          : {}),
                        ...(commitNote ? { paNote: commitNote } : {}),
                      };
                    } else if (isRealProvider && !cmd.app) {
                      if (ev.intent && typeof ev.intent === "object") {
                        const gated = validateSubstantivePApp({
                          text: cmd.text,
                          lang: parsed.data.lang,
                          intent: ev.intent as Intent,
                          initialRows: commitRows,
                          research: research?.prefetched,
                          paQuestions: commitQuestions,
                          paNote: commitNote,
                          surfaceContext: cmd.surfaceContext,
                          evolutionMode: isMorphTurn ? "morph" : "refine",
                        });
                        commitOverrides = {
                          intent: gated.intent,
                          ...(gated.initialRows?.length
                            ? { initialRows: gated.initialRows }
                            : {}),
                          ...(gated.research ? { research: gated.research } : {}),
                          ...(gated.paQuestions?.length
                            ? { paQuestions: gated.paQuestions }
                            : {}),
                          ...(gated.paNote ? { paNote: gated.paNote } : {}),
                        };
                      } else if (
                        providerEmittedOps > 0 &&
                        commitRows.length === 0 &&
                        streamedInitialRowCount === 0
                      ) {
                        const probeIntent: Intent = {
                          action: "design",
                          spec: {
                            title: smartTruncate(streamedTitle || cmd.text, 24) || "Guide",
                            layout: "cards",
                            fields: [
                              {
                                id: "name",
                                label: parsed.data.lang === "zh" ? "名称" : "Name",
                                type: "text",
                                required: true,
                                options: [],
                              },
                            ],
                            month: null,
                            filters: [],
                            metrics: [
                              {
                                id: "total",
                                label: parsed.data.lang === "zh" ? "总数" : "Total",
                                op: "count",
                                field: null,
                                where: null,
                                equals: null,
                                minus: null,
                              },
                            ],
                            chart: null,
                            limit: null,
                            progress: null,
                          },
                        };
                        const gated = validateSubstantivePApp({
                          text: cmd.text,
                          lang: parsed.data.lang,
                          intent: probeIntent,
                          research: research?.prefetched,
                          paQuestions: commitQuestions,
                          paNote: commitNote,
                          surfaceContext: cmd.surfaceContext,
                          evolutionMode: isMorphTurn ? "morph" : "refine",
                        });
                        if (gated.repairedEmptyShell) {
                          commitOverrides = {
                            ...(gated.intent.action === "answer"
                              ? { intent: gated.intent }
                              : {}),
                            ...(gated.research ? { research: gated.research } : {}),
                            ...(gated.paQuestions?.length
                              ? { paQuestions: gated.paQuestions }
                              : {}),
                            ...(gated.paNote ? { paNote: gated.paNote } : {}),
                          };
                        } else if (commitQuestions.length > 0 || commitNote) {
                          commitOverrides = {
                            ...(commitQuestions.length > 0
                              ? { paQuestions: commitQuestions }
                              : {}),
                            ...(commitNote ? { paNote: commitNote } : {}),
                          };
                        }
                      } else {
                        commitOverrides = {
                          ...(commitRows.length > 0 ? { initialRows: commitRows } : {}),
                          ...(commitQuestions.length > 0
                            ? { paQuestions: commitQuestions }
                            : {}),
                          ...(commitNote ? { paNote: commitNote } : {}),
                        };
                      }
                    } else if (commitQuestions.length > 0 || commitRows.length > 0 || commitNote) {
                      commitOverrides = {
                        ...(commitRows.length > 0 ? { initialRows: commitRows } : {}),
                        ...(commitQuestions.length > 0
                          ? { paQuestions: commitQuestions }
                          : {}),
                        ...(commitNote ? { paNote: commitNote } : {}),
                      };
                    }
                  }
                  const isOpenUIOrMarkdown =
                    ev.type === "commit" &&
                    (typeof ev.openuiProgram === "string" ||
                      typeof ev.markdown === "string");
                  const resolvedCanvasMode: OpenUICanvasEvolutionMode | undefined =
                    isOpenUIOrMarkdown
                      ? (ev.canvasMode ??
                        emittedCanvasMode ??
                        (detectOpenUIEvolutionMode(
                          accumulatedResponseParts.join(""),
                        ) === "redraw"
                          ? "redraw"
                          : "patch"))
                      : undefined;
                  const cleanCommitOpenUIProgram =
                    ev.type === "commit" && typeof ev.openuiProgram === "string"
                      ? stripOpenUIModeDirective(ev.openuiProgram).trim()
                      : undefined;
                  const cleanCommitMarkdown =
                    ev.type === "commit" && typeof ev.markdown === "string"
                      ? stripOpenUIModeDirective(ev.markdown).trim()
                      : undefined;
                  let boundOpenUIProgram: string | undefined;
                  if (
                    ev.type === "commit" &&
                    cleanCommitOpenUIProgram !== undefined &&
                    (cleanCommitOpenUIProgram.includes("ActionConfirmCard") ||
                      cleanCommitOpenUIProgram.includes("TaskProgress"))
                  ) {
                    const bound = taskRegistry.bindOpenUIProgramProposals({
                      taskId: cmd.pappId || surfaceId,
                      runId,
                      title: ev.title || streamedTitle || smartTruncate(cmd.text, 40) || "Task",
                      openuiProgram: cleanCommitOpenUIProgram,
                      env: process.env,
                    });
                    boundOpenUIProgram = bound.openuiProgram;
                    if (bound.run) {
                      for (const st of bound.run.steps) {
                        const stSeq = ++lastSeq;
                        writeSse(
                          res,
                          "task_step",
                          {
                            type: "task_step",
                            runId,
                            surfaceId,
                            baseRevision,
                            seq: stSeq,
                            taskId: bound.run.taskId,
                            status: bound.run.status,
                            step: st,
                          },
                          stSeq,
                        );
                      }
                      for (const prop of bound.proposals) {
                        const propSeq = ++lastSeq;
                        writeSse(
                          res,
                          "task_approval_required",
                          {
                            type: "task_approval_required",
                            runId,
                            surfaceId,
                            baseRevision,
                            seq: propSeq,
                            taskId: prop.taskId,
                            proposal: prop,
                          },
                          propSeq,
                        );
                      }
                      const statusSeq = ++lastSeq;
                      writeSse(
                        res,
                        "task_status",
                        {
                          type: "task_status",
                          runId,
                          surfaceId,
                          baseRevision,
                          seq: statusSeq,
                          taskId: bound.run.taskId,
                          status: bound.run.status,
                          ...(bound.run.summary ? { summary: bound.run.summary } : {}),
                        },
                        statusSeq,
                      );
                    }
                  }
                  const finalCommitIntent =
                    ev.type === "commit" && !isOpenUIOrMarkdown
                      ? ((commitOverrides.intent ?? ev.intent) as
                          | { action?: string }
                          | undefined)
                      : undefined;
                  const canAttachResearch =
                    !isOpenUIOrMarkdown &&
                    Boolean(research) &&
                    finalCommitIntent?.action !== "answer" &&
                    (research!.prefetched.recommendations.length > 0 ||
                      Boolean(research!.prefetched.weather) ||
                      Boolean(research!.prefetched.anchor));
                  const detectedRoutine =
                    ev.type === "commit" ? extractRoutineIntent(cmd.text) : null;
                  const meteredCommit =
                    ev.type === "commit"
                      ? ensureStreamCommitContext({
                          cmd,
                          agentId: streamTelemetryAgentId,
                          modelId: cmd.modelId,
                          surfaceId,
                          capturedBackendSession,
                          reportedUsageHeader:
                            typeof ev.usage === "string"
                              ? ev.usage
                              : streamReportedUsage,
                          commitEvent: {
                            ...ev,
                            ...commitOverrides,
                            ...(boundOpenUIProgram !== undefined
                              ? { openuiProgram: boundOpenUIProgram }
                              : cleanCommitOpenUIProgram !== undefined
                                ? { openuiProgram: cleanCommitOpenUIProgram }
                                : {}),
                            ...(cleanCommitMarkdown !== undefined
                              ? { markdown: cleanCommitMarkdown }
                              : {}),
                          },
                          accumulatedResponseText:
                            accumulatedResponseParts.join(""),
                        })
                      : null;
                  const effectiveCanvasRedraw = Boolean(
                    isOpenUIOrMarkdown &&
                      hasExistingCanvas &&
                      resolvedCanvasMode === "redraw",
                  );
                  const effectiveEvolutionExtras =
                    ev.type === "commit"
                      ? isOpenUIOrMarkdown && hasExistingCanvas
                        ? effectiveCanvasRedraw
                          ? {
                              evolutionMode: "morph" as const,
                              ...(cmd.enableSnapshots === true &&
                              (proactiveSnapshotTitle || existingCanvasTitle)
                                ? {
                                    proactiveSnapshotTitle:
                                      proactiveSnapshotTitle ||
                                      existingCanvasTitle,
                                  }
                                : {}),
                            }
                          : { evolutionMode: "refine" as const }
                        : isMorphTurn
                          ? {
                              evolutionMode: "morph" as const,
                              ...(proactiveSnapshotTitle
                                ? { proactiveSnapshotTitle }
                                : {}),
                            }
                          : {}
                      : {};
                  const commitExtras =
                    ev.type === "commit"
                      ? {
                          ...(boundOpenUIProgram !== undefined
                            ? { openuiProgram: boundOpenUIProgram }
                            : cleanCommitOpenUIProgram !== undefined
                              ? { openuiProgram: cleanCommitOpenUIProgram }
                              : {}),
                          ...(cleanCommitMarkdown !== undefined
                            ? { markdown: cleanCommitMarkdown }
                            : {}),
                          ...(resolvedCanvasMode !== undefined
                            ? { canvasMode: resolvedCanvasMode }
                            : {}),
                          ...(canAttachResearch
                            ? { research: research!.prefetched }
                            : {}),
                          ...(meteredCommit
                            ? {
                                backendSession: meteredCommit.backendSession,
                                contextUsage: meteredCommit.contextUsage,
                              }
                            : {}),
                          ...(detectedRoutine
                            ? { detectedRoutine }
                            : {}),
                          ...effectiveEvolutionExtras,
                          ...commitOverrides,
                        }
                      : {};
                  if (
                    ev.type === "commit" &&
                    (finalCommitIntent?.action === "answer" || isOpenUIOrMarkdown) &&
                    "research" in commitExtras
                  ) {
                    delete (commitExtras as Record<string, unknown>).research;
                  }
                  const outSeq =
                    boundOpenUIProgram !== undefined ? ++lastSeq : nextSeq;
                  const outEv = { ...ev, seq: outSeq, ...commitExtras };
                  writeSse(res, outEv.type, outEv, outSeq);
                },
                controller.signal,
                (h) => {
                  streamReportedUsage = h;
                  if (!res.headersSent) res.setHeader("X-Unapp-Usage", h);
                },
              );
              recordStreamTurn(!streamHadError, streamFinalCommit);
            } catch (err) {
              stopHeartbeat();
              recordStreamTurn(false);
              if (!res.destroyed && !res.writableEnded) {
                const code = controller.signal.aborted
                  ? "timeout"
                  : err instanceof BridgeError
                    ? err.code
                    : "failed";
                writeSse(
                  res,
                  "error",
                  {
                    type: "error",
                    runId,
                    surfaceId,
                    baseRevision,
                    seq: lastSeq + 1,
                    code,
                  },
                  lastSeq + 1,
                );
              }
            } finally {
              unsubscribeCuLive();
              unsubscribeTaskEvents();
              slotRelease?.();
              stopHeartbeat();
              if (!res.destroyed && !res.writableEnded) res.end();
            }
            return;
          }
          const schema = coordinating
            ? request
            : reflecting
              ? reflectionInput
              : req.url === "/api/delegate"
                ? assignment
                : req.url === "/api/intent"
                  ? command
                  : null;
          const data = schema ? schema.safeParse(JSON.parse(raw)) : null;
          if (
            (data && !data.success) ||
            (!data && raw !== "{}") ||
            (req.url === "/api/intent" &&
              data?.success &&
              !validateIntentPayloadGuards(data.data as { attachments?: unknown; surfaceContext?: unknown }))
          )
            return send(res, { error: "input" });
          if (req.url === "/api/intent" && data?.success) {
            const reqLocalDir = (data.data as { localDir?: string }).localDir;
            if (reqLocalDir) {
              try {
                resolveAuthorizedLocalDir(reqLocalDir);
              } catch {
                return send(res, { error: "input" }, 403);
              }
            }
          }
          const requestedWindowAgent =
            req.url === "/api/intent" && data?.success
              ? (data.data as { agentId?: string }).agentId
              : undefined;
          const intentProvider = requestedWindowAgent
            ? requestedWindowAgent === "demo-stream" && !isTestDemoEnabled()
              ? await resolveFallbackRealProvider(controller.signal)
              : (() => {
                  const resolved = resolveRequestAgentId(requestedWindowAgent);
                  return resolved
                    ? resolveAgentProvider(resolved)
                    : resolveProvider();
                })()
            : resolveProvider();
          const intentStartedAt = Date.now();
          let intentReportedUsage: string | undefined;
          const intentTelemetryAgentId =
            intentProvider.id === "demo-stream"
              ? "demo-stream"
              : normalizeAgentId(requestedWindowAgent) ?? activeAgentId(process.env);
          const intentModelId =
            req.url === "/api/intent" && data?.success
              ? (data.data as { modelId?: string }).modelId
              : undefined;
          const intentCmdForSlot =
            req.url === "/api/intent" && data?.success
              ? (data.data as Command)
              : undefined;
          const nonStreamSessionKeys: Array<string | undefined> = [];
          if (reflecting) {
            nonStreamSessionKeys.push("reflect:background");
          } else if (intentCmdForSlot) {
            if (intentCmdForSlot.pappId) {
              nonStreamSessionKeys.push(`papp:${intentCmdForSlot.pappId}`);
            }
            if (intentCmdForSlot.backendSession?.sessionId) {
              nonStreamSessionKeys.push(
                `session:${intentCmdForSlot.backendSession.agentId}:${intentCmdForSlot.backendSession.sessionId}`,
              );
            }
          }
          const nonStreamLease = await scheduler.acquireSlot({
            agentKey: reflecting ? "reflect" : intentTelemetryAgentId,
            sessionKeys: nonStreamSessionKeys,
            ...(reflecting ? { maxConcurrent: 1 } : {}),
            signal: controller.signal,
          });
          armExecutionTimeout(150_000);
          try {
          let research: CrossAppResearchResult | null = null;
          if (
            req.url === "/api/intent" &&
            data?.success &&
            intentProvider.id !== "demo-stream"
          ) {
            const cmdData = data.data as Command;
            if (shouldActuateActivePApp(cmdData)) {
              const actuated = await actuatePAppWithProvider(
                intentProvider,
                cmdData,
                {
                  signal: controller.signal,
                  reportUsage: (h) => {
                    intentReportedUsage = h;
                    res.setHeader("X-Unapp-Usage", h);
                  },
                },
              ).catch(() => null);
              if (actuated && actuated.pappActions.length > 0) {
                recordUnappUsage({
                  agentId: intentTelemetryAgentId,
                  modelId: intentModelId,
                  ok: !controller.signal.aborted,
                  reportedUsageHeader: intentReportedUsage,
                  promptText: raw,
                  responseText: JSON.stringify(actuated),
                  durationMs: Date.now() - intentStartedAt,
                });
                const actGuidance = applyProactiveGuidancePolicy({
                  paQuestions: actuated.paQuestions,
                  paNote: actuated.paNote,
                  surfaceContext: cmdData.surfaceContext,
                  evolutionMode: "refine",
                  lang: cmdData.lang,
                });
                return send(
                  res,
                  controller.signal.aborted
                    ? { error: "timeout" }
                    : {
                        pappActions: actuated.pappActions,
                        assistantActionSummary: actuated.assistantActionSummary,
                        ...(actGuidance.paQuestions.length > 0
                          ? { paQuestions: actGuidance.paQuestions }
                          : {}),
                        ...(actGuidance.paNote ? { paNote: actGuidance.paNote } : {}),
                      },
                );
              }
            }
            if (!cmdData.app) {
              research = await executeCrossAppResearch(cmdData, {
                signal: controller.signal,
              }).catch(() => null);
              attachCommandResearch(cmdData, research);
            }
          }
          const rawAnswer = await intentProvider.infer(
            data!.data,
            controller.signal,
            (h) => {
              intentReportedUsage = h;
              res.setHeader("X-Unapp-Usage", h);
            },
          );
          let answer = rawAnswer;
          const inferBackendSession = getResultBackendSession(rawAnswer);
          if (req.url === "/api/intent" && rawAnswer && typeof rawAnswer === "object") {
            const cmdData = data!.data as Command;
            const morphCheck = cmdData.surfaceContext
              ? classifyMultiTurnEvolution(cmdData.text, cmdData.surfaceContext)
              : null;
            const morphExtras =
              morphCheck?.mode === "morph"
                ? {
                    evolutionMode: "morph" as const,
                    ...(cmdData.surfaceContext?.title
                      ? {
                          proactiveSnapshotTitle: smartTruncate(
                            cmdData.surfaceContext.title.trim(),
                            28,
                          ),
                        }
                      : {}),
                  }
                : {};
            const sessionExtra = inferBackendSession
              ? { backendSession: inferBackendSession }
              : {};
            if ("intent" in rawAnswer) {
              const rec = rawAnswer as {
                intent: Intent;
                initialRows?: unknown;
                paQuestions?: unknown;
                paNote?: unknown;
              };
              const upgradedIntent: Intent = rec.intent;
              const fallbackGuidance = applyProactiveGuidancePolicy({
                paQuestions: rec.paQuestions ?? research?.prefetched.paQuestions,
                paNote: rec.paNote ?? research?.prefetched.paNote,
                surfaceContext: cmdData.surfaceContext,
                evolutionMode: morphCheck?.mode,
                lang: cmdData.lang,
              });
              const gated =
                intentProvider.id !== "demo-stream" && !cmdData.app
                  ? validateSubstantivePApp({
                      text: cmdData.text,
                      lang: cmdData.lang,
                      intent: upgradedIntent,
                      initialRows: sanitizeInitialRows(rec.initialRows),
                      research:
                        upgradedIntent.action === "answer"
                          ? undefined
                          : research?.prefetched,
                      paQuestions: fallbackGuidance.paQuestions,
                      paNote: fallbackGuidance.paNote,
                      surfaceContext: cmdData.surfaceContext,
                      evolutionMode: morphCheck?.mode,
                    })
                  : {
                      intent: upgradedIntent,
                      initialRows: sanitizeInitialRows(rec.initialRows),
                      research:
                        upgradedIntent.action === "answer"
                          ? undefined
                          : research?.prefetched,
                      paQuestions: fallbackGuidance.paQuestions,
                      paNote: fallbackGuidance.paNote,
                    };
              answer = {
                intent: gated.intent,
                ...(gated.initialRows?.length ? { initialRows: gated.initialRows } : {}),
                ...(gated.research && gated.intent.action !== "answer"
                  ? { research: gated.research }
                  : {}),
                ...(gated.paQuestions?.length ? { paQuestions: gated.paQuestions } : {}),
                ...(gated.paNote ? { paNote: gated.paNote } : {}),
                ...morphExtras,
                ...sessionExtra,
              };
            } else if (
              Object.keys(morphExtras).length > 0 ||
              inferBackendSession
            ) {
              answer = {
                ...(rawAnswer as Record<string, unknown>),
                ...morphExtras,
                ...sessionExtra,
              };
            }
          }
          if (req.url === "/api/intent" || reflecting || coordinating || req.url === "/api/delegate") {
            recordUnappUsage({
              agentId: intentTelemetryAgentId,
              modelId: intentModelId,
              ok: !controller.signal.aborted,
              reportedUsageHeader: intentReportedUsage,
              promptText: raw,
              responseText: JSON.stringify(answer),
              durationMs: Date.now() - intentStartedAt,
            });
          }
          send(res, controller.signal.aborted ? { error: "timeout" } : answer);
          } finally {
            nonStreamLease.release();
          }
        } catch (error) {
          if (req.url === "/api/intent" || reflecting || coordinating || req.url === "/api/delegate") {
            recordUnappUsage({
              agentId: activeAgentId(process.env),
              ok: false,
              durationMs: 0,
            });
          }
          if (!res.headersSent) {
            const code = controller.signal.aborted
              ? "timeout"
              : error instanceof BridgeError
                ? error.code
                : error instanceof SyntaxError
                  ? "input"
                  : "failed";
            send(res, { error: code });
          } else if (!res.destroyed && !res.writableEnded) {
            res.end();
          }
        } finally {
          if (timeout) clearTimeout(timeout);
          activeControllers.delete(controller);
        }
      }),
    );
  },
};
