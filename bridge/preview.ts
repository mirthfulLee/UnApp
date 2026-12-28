import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Plugin } from "vite";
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
import { disposeAllCodexSessions, evictCodexSession } from "./codexAppServer.ts";
import { disposeAllAcpSessions, evictAcpSession } from "./acp.ts";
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
  buildCrossAppRecommendationSpec,
  createEmptyCurationContext,
  curatePAppWithProvider,
  executeCrossAppResearch,
  isSubstantiveAppWorthyIntent,
  shouldUpgradeIntentWithResearch,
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
  allowedAuth,
  allowedCompanion,
  allowedPlugins,
  allowedRuntimeSettings,
  allowedWorkspace,
  applyCompanionCorsHeaders,
  beginSse,
  extractCompanionDeviceIdFromUrl,
  isAgentModelsUrl,
  isAgentUsageUrl,
  isAuthUrl,
  isCompanionUrl,
  isCrossOriginRequest,
  isDesktopHostOnlyApiUrl,
  isMediaImageUrl,
  isPluginsUrl,
  isPublicCompanionHandshakeUrl,
  isRuntimeSettingsUrl,
  isStreamIntentUrl,
  isWorkspaceUrl,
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
import { closeHosts, handleMcp, resetServiceLinks } from "./host.ts";
import {
  DEFAULT_COMPANION_PORT,
  RuntimeConfigError,
  effectiveAllowedLocalDirs,
  effectiveLocalFilesRoot,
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
import { PluginDriverError } from "./pluginDrivers/httpSafe.ts";
import { resolveWorkspaceRoot } from "./localFiles.ts";
import { resolve } from "node:path";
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
  "Analyzing your request and structuring the PApp…",
  "Designing interactive layout and controls…",
  "Polishing details for your PApp…",
];
const HEARTBEAT_LABELS_ZH = [
  "正在构思交互结构并编排模块…",
  "正在生成专属互动轻应用视图…",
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
    const scheduler = new BridgeConcurrencyScheduler();
    const distIndexPath = resolve(
      server.config.root,
      server.config.build.outDir,
      "index.html",
    );

    server.httpServer?.once("close", () => {
      for (const c of activeControllers) c.abort();
      activeControllers.clear();
      void disposeAllCodexSessions();
      void disposeAllAcpSessions();
    });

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
            // Immediately flush HTTP 200 SSE headers at T=0ms before slot wait/provider/plugin work
            beginSse(res);
            const emitResearchProgress = (upd: {
              stage: string;
              label: string;
              labelZh: string;
            }) => {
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
                    providerEmittedOps > 0 || res.destroyed || res.writableEnded,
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
                            label: "Waiting for previous turn on this PApp…",
                            labelZh: "等待当前轻应用上一轮完成…",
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
                  label: "Updating interactive PApp with PA…",
                  labelZh: "PA 正在协同更新当前轻应用…",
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

                const wantsStructuredPApp = Boolean(
                  research?.plan.isRecommendationOrSynthesis ||
                    ((!cmd.surfaceContext || isMorphTurn) &&
                      isSubstantiveAppWorthyIntent(cmd.text)),
                );

                if (wantsStructuredPApp) {
                  let curateUsage: string | undefined;
                  const curationInput = research ?? createEmptyCurationContext(cmd);
                  const curated = await curatePAppWithProvider(
                    provider,
                    cmd,
                    curationInput,
                    {
                      signal: controller.signal,
                      onProgress: emitResearchProgress,
                      allowEvidenceFree: true,
                      reportUsage: (h) => {
                        curateUsage = h;
                        streamReportedUsage = h;
                        if (!res.headersSent) res.setHeader("X-Unapp-Usage", h);
                      },
                    },
                  ).catch(() => null);
                  if (curated) {
                    stopHeartbeat();
                    const spec = buildCrossAppRecommendationSpec(
                      curated,
                      parsed.data.lang,
                    );
                    const curatedGuidance = applyProactiveGuidancePolicy({
                      paQuestions: curated.paQuestions,
                      paNote: curated.paNote,
                      surfaceContext: cmd.surfaceContext,
                      evolutionMode: isMorphTurn ? "morph" : "refine",
                      lang: parsed.data.lang,
                    });
                    const synthEvents = intentToStreamEvents(
                      { action: "design", spec },
                      {
                        runId,
                        surfaceId,
                        baseRevision,
                        lang: parsed.data.lang,
                      },
                      provider.id,
                      curateUsage,
                      {
                        ...(curatedGuidance.paQuestions.length > 0
                          ? { paQuestions: curatedGuidance.paQuestions }
                          : {}),
                        ...(curatedGuidance.paNote
                          ? { paNote: curatedGuidance.paNote }
                          : {}),
                      },
                    );
                    for (const sev of synthEvents) {
                      const nextSeq = ++lastSeq;
                      lastEventAt = Date.now();
                      const outEv =
                        sev.type === "commit"
                          ? {
                              ...sev,
                              seq: nextSeq,
                              research: curated,
                              ...(curatedGuidance.paQuestions.length > 0
                                ? { paQuestions: curatedGuidance.paQuestions }
                                : {}),
                              ...(curatedGuidance.paNote
                                ? { paNote: curatedGuidance.paNote }
                                : {}),
                            }
                          : { ...sev, seq: nextSeq };
                      writeSse(res, outEv.type, outEv, nextSeq);
                    }
                    recordStreamTurn(true, spec, curateUsage);
                    return;
                  }
                }
                attachCommandResearch(cmd, research);
              }
              if (provider.id !== "demo-stream" && !hasFaultInjection) {
                emitResearchProgress(
                  isMorphTurn
                    ? {
                        stage: "morph",
                        label: "Designing next-stage interactive interface…",
                        labelZh: "正在为你重新设计下一阶段交互界面…",
                      }
                    : {
                        stage: "synthesize",
                        label: "Building interactive PApp…",
                        labelZh: "正在生成互动轻应用界面…",
                      },
                );
              }
              const seqOffset = lastSeq;
              let providerEmittedStart = false;
              let streamFinalCommit: unknown;
              let streamHadError = false;
              let capturedBackendSession: BackendSessionRef | undefined;
              let streamedInitialRowCount = 0;
              let streamedTitle = "";
              let deferredEssayCommit: {
                ev: Record<string, unknown>;
                seq: number;
                answerText: string;
              } | null = null;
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
                },
                (ev) => {
                  if (res.destroyed || res.writableEnded || controller.signal.aborted)
                    return;
                  lastEventAt = Date.now();
                  if (ev.type === "start") {
                    providerEmittedStart = true;
                    if (ev.title) streamedTitle = ev.title;
                  }
                  if (ev.type === "op") {
                    providerEmittedOps += 1;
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

                  if (
                    ev.type === "commit" &&
                    research &&
                    providerEmittedOps === 0 &&
                    shouldUpgradeIntentWithResearch(ev.intent, research)
                  ) {
                    const spec = buildCrossAppRecommendationSpec(
                      research.prefetched,
                      parsed.data.lang,
                    );
                    const commitGuidance = applyProactiveGuidancePolicy({
                      paQuestions: ev.paQuestions ?? research.prefetched.paQuestions,
                      paNote: ev.paNote ?? research.prefetched.paNote,
                      surfaceContext: cmd.surfaceContext,
                      evolutionMode: isMorphTurn ? "morph" : "refine",
                      lang: parsed.data.lang,
                    });
                    const synthEvents = intentToStreamEvents(
                      { action: "design", spec },
                      {
                        runId,
                        surfaceId,
                        baseRevision,
                        lang: parsed.data.lang,
                      },
                      provider.id,
                      ev.usage,
                      {
                        ...(commitGuidance.paQuestions.length > 0
                          ? { paQuestions: commitGuidance.paQuestions }
                          : {}),
                        ...(commitGuidance.paNote
                          ? { paNote: commitGuidance.paNote }
                          : {}),
                      },
                    );
                    for (const sev of synthEvents) {
                      if (sev.type === "start" && providerEmittedStart) continue;
                      const nextSeq = ++lastSeq;
                      const outEv =
                        sev.type === "commit"
                          ? {
                              ...sev,
                              seq: nextSeq,
                              research: research.prefetched,
                              ...(commitGuidance.paQuestions.length > 0
                                ? { paQuestions: commitGuidance.paQuestions }
                                : {}),
                              ...(commitGuidance.paNote
                                ? { paNote: commitGuidance.paNote }
                                : {}),
                              ...(capturedBackendSession
                                ? { backendSession: capturedBackendSession }
                                : {}),
                              ...(isMorphTurn
                                ? {
                                    evolutionMode: "morph" as const,
                                    ...(proactiveSnapshotTitle
                                      ? { proactiveSnapshotTitle }
                                      : {}),
                                  }
                                : {}),
                            }
                          : { ...sev, seq: nextSeq };
                      writeSse(res, outEv.type, outEv, nextSeq);
                    }
                    return;
                  }

                  const nextSeq = hasFaultInjection
                    ? ev.seq
                    : Math.max(lastSeq + 1, ev.seq + seqOffset);
                  lastSeq = Math.max(lastSeq, nextSeq);
                  let commitOverrides: Record<string, unknown> = {};
                  if (ev.type === "commit") {
                    const commitRows = sanitizeInitialRows(ev.initialRows);
                    const commitGuidance = applyProactiveGuidancePolicy({
                      paQuestions: ev.paQuestions ?? research?.prefetched.paQuestions,
                      paNote: ev.paNote ?? research?.prefetched.paNote,
                      surfaceContext: cmd.surfaceContext,
                      evolutionMode: isMorphTurn ? "morph" : "refine",
                      lang: parsed.data.lang,
                    });
                    const commitQuestions = commitGuidance.paQuestions;
                    const commitNote = commitGuidance.paNote;
                    const isRealProvider = provider.id !== "demo-stream";
                    if (isRealProvider && !cmd.app) {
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
                        // Streamed pure UI ops without any rows -> run zero-empty-shell gate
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
                  const finalCommitIntent =
                    ev.type === "commit"
                      ? ((commitOverrides.intent ?? ev.intent) as
                          | { action?: string }
                          | undefined)
                      : undefined;
                  const canAttachResearch =
                    Boolean(research) &&
                    finalCommitIntent?.action !== "answer" &&
                    (research!.prefetched.recommendations.length > 0 ||
                      Boolean(research!.prefetched.weather) ||
                      Boolean(research!.prefetched.anchor));
                  const commitExtras =
                    ev.type === "commit"
                      ? {
                          ...(canAttachResearch
                            ? { research: research!.prefetched }
                            : {}),
                          ...(capturedBackendSession
                            ? { backendSession: capturedBackendSession }
                            : {}),
                          ...(isMorphTurn
                            ? {
                                evolutionMode: "morph" as const,
                                ...(proactiveSnapshotTitle
                                  ? { proactiveSnapshotTitle }
                                  : {}),
                              }
                            : {}),
                          ...commitOverrides,
                        }
                      : {};
                  if (
                    ev.type === "commit" &&
                    finalCommitIntent?.action === "answer" &&
                    "research" in commitExtras
                  ) {
                    delete (commitExtras as Record<string, unknown>).research;
                  }
                  const outEv = { ...ev, seq: nextSeq, ...commitExtras };
                  const maybeAnswerText =
                    ev.type === "commit" &&
                    finalCommitIntent?.action === "answer" &&
                    typeof (finalCommitIntent as { answer?: unknown }).answer === "string"
                      ? (finalCommitIntent as { answer: string }).answer
                      : "";
                  if (
                    ev.type === "commit" &&
                    provider.id !== "demo-stream" &&
                    !cmd.app &&
                    providerEmittedOps === 0 &&
                    (!cmd.surfaceContext || isMorphTurn) &&
                    isSubstantiveAppWorthyIntent(cmd.text) &&
                    maybeAnswerText.length >= 120
                  ) {
                    deferredEssayCommit = {
                      ev: outEv as Record<string, unknown>,
                      seq: nextSeq,
                      answerText: maybeAnswerText,
                    };
                    return;
                  }
                  writeSse(res, outEv.type, outEv, nextSeq);
                },
                controller.signal,
                (h) => {
                  streamReportedUsage = h;
                  if (!res.headersSent) res.setHeader("X-Unapp-Usage", h);
                },
              );
              if (deferredEssayCommit && !res.destroyed && !res.writableEnded && !controller.signal.aborted) {
                const { ev: fallbackEv, seq: fallbackSeq, answerText } = deferredEssayCommit;
                const repaired = await curatePAppWithProvider(
                  provider,
                  cmd,
                  research ?? createEmptyCurationContext(cmd),
                  {
                    signal: controller.signal,
                    onProgress: emitResearchProgress,
                    allowEvidenceFree: true,
                    draftToStructure: answerText,
                  },
                ).catch(() => null);
                if (repaired && !res.destroyed && !res.writableEnded && !controller.signal.aborted) {
                  const repairedSpec = buildCrossAppRecommendationSpec(
                    repaired,
                    parsed.data.lang,
                  );
                  const repairedGuidance = applyProactiveGuidancePolicy({
                    paQuestions: repaired.paQuestions,
                    paNote: repaired.paNote,
                    surfaceContext: cmd.surfaceContext,
                    evolutionMode: isMorphTurn ? "morph" : "refine",
                    lang: parsed.data.lang,
                  });
                  const synthEvents = intentToStreamEvents(
                    { action: "design", spec: repairedSpec },
                    {
                      runId,
                      surfaceId,
                      baseRevision,
                      lang: parsed.data.lang,
                    },
                    provider.id,
                    streamReportedUsage,
                    {
                      ...(repairedGuidance.paQuestions.length > 0
                        ? { paQuestions: repairedGuidance.paQuestions }
                        : {}),
                      ...(repairedGuidance.paNote
                        ? { paNote: repairedGuidance.paNote }
                        : {}),
                    },
                  );
                  for (const sev of synthEvents) {
                    if (sev.type === "start" && providerEmittedStart) continue;
                    const nextSeq = ++lastSeq;
                    const outRepaired =
                      sev.type === "commit"
                        ? {
                            ...sev,
                            seq: nextSeq,
                            research: repaired,
                            ...(repairedGuidance.paQuestions.length > 0
                              ? { paQuestions: repairedGuidance.paQuestions }
                              : {}),
                            ...(repairedGuidance.paNote
                              ? { paNote: repairedGuidance.paNote }
                              : {}),
                            ...(capturedBackendSession
                              ? { backendSession: capturedBackendSession }
                              : {}),
                            ...(isMorphTurn
                              ? {
                                  evolutionMode: "morph" as const,
                                  ...(proactiveSnapshotTitle
                                    ? { proactiveSnapshotTitle }
                                    : {}),
                                }
                              : {}),
                          }
                        : { ...sev, seq: nextSeq };
                    writeSse(res, outRepaired.type, outRepaired, nextSeq);
                  }
                } else if (!res.destroyed && !res.writableEnded) {
                  writeSse(res, "commit", fallbackEv, fallbackSeq);
                }
              }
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
              const intentMorph = cmdData.surfaceContext
                ? classifyMultiTurnEvolution(cmdData.text, cmdData.surfaceContext).mode ===
                  "morph"
                : false;
              research = await executeCrossAppResearch(cmdData, {
                signal: controller.signal,
              }).catch(() => null);
              const wantsStructuredIntentPApp = Boolean(
                research?.plan.isRecommendationOrSynthesis ||
                  ((!cmdData.surfaceContext || intentMorph) &&
                    isSubstantiveAppWorthyIntent(cmdData.text)),
              );
              if (wantsStructuredIntentPApp) {
                const curationInput = research ?? createEmptyCurationContext(cmdData);
                const curated = await curatePAppWithProvider(
                  intentProvider,
                  cmdData,
                  curationInput,
                  {
                    signal: controller.signal,
                    allowEvidenceFree: true,
                    reportUsage: (h) => {
                      intentReportedUsage = h;
                      res.setHeader("X-Unapp-Usage", h);
                    },
                  },
                ).catch(() => null);
                if (curated) {
                  const spec = buildCrossAppRecommendationSpec(
                    curated,
                    cmdData.lang,
                  );
                  recordUnappUsage({
                    agentId: intentTelemetryAgentId,
                    modelId: intentModelId,
                    ok: !controller.signal.aborted,
                    reportedUsageHeader: intentReportedUsage,
                    promptText: raw,
                    responseText: JSON.stringify(spec),
                    durationMs: Date.now() - intentStartedAt,
                  });
                  const curatedGuidance = applyProactiveGuidancePolicy({
                    paQuestions: curated.paQuestions,
                    paNote: curated.paNote,
                    surfaceContext: cmdData.surfaceContext,
                    lang: cmdData.lang,
                  });
                  return send(
                    res,
                    controller.signal.aborted
                      ? { error: "timeout" }
                      : {
                          intent: { action: "design" as const, spec },
                          research: curated,
                          ...(curatedGuidance.paQuestions.length > 0
                            ? { paQuestions: curatedGuidance.paQuestions }
                            : {}),
                          ...(curatedGuidance.paNote
                            ? { paNote: curatedGuidance.paNote }
                            : {}),
                        },
                  );
                }
              }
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
              // R73: If a substantive app-worthy intent unexpectedly emitted a Markdown
              // essay (`action: "answer"`), run one fast structured JSON conversion pass!
              if (
                intentProvider.id !== "demo-stream" &&
                !cmdData.app &&
                rec.intent.action === "answer" &&
                (!cmdData.surfaceContext || morphCheck?.mode === "morph") &&
                isSubstantiveAppWorthyIntent(cmdData.text) &&
                rec.intent.answer.length >= 120
              ) {
                const repaired = await curatePAppWithProvider(
                  intentProvider,
                  cmdData,
                  research ?? createEmptyCurationContext(cmdData),
                  {
                    signal: controller.signal,
                    allowEvidenceFree: true,
                    draftToStructure: rec.intent.answer,
                  },
                ).catch(() => null);
                if (repaired) {
                  const repairedSpec = buildCrossAppRecommendationSpec(
                    repaired,
                    cmdData.lang,
                  );
                  const repairedGuidance = applyProactiveGuidancePolicy({
                    paQuestions: repaired.paQuestions,
                    paNote: repaired.paNote,
                    surfaceContext: cmdData.surfaceContext,
                    evolutionMode: morphCheck?.mode,
                    lang: cmdData.lang,
                  });
                  answer = {
                    intent: { action: "design" as const, spec: repairedSpec },
                    research: repaired,
                    ...(repairedGuidance.paQuestions.length > 0
                      ? { paQuestions: repairedGuidance.paQuestions }
                      : {}),
                    ...(repairedGuidance.paNote
                      ? { paNote: repairedGuidance.paNote }
                      : {}),
                    ...morphExtras,
                    ...sessionExtra,
                  };
                  recordUnappUsage({
                    agentId: intentTelemetryAgentId,
                    modelId: intentModelId,
                    ok: !controller.signal.aborted,
                    reportedUsageHeader: intentReportedUsage,
                    promptText: raw,
                    responseText: JSON.stringify(answer),
                    durationMs: Date.now() - intentStartedAt,
                  });
                  return send(
                    res,
                    controller.signal.aborted ? { error: "timeout" } : answer,
                  );
                }
              }
              const upgradedIntent: Intent =
                research && shouldUpgradeIntentWithResearch(rec.intent, research)
                  ? {
                      action: "design" as const,
                      spec: buildCrossAppRecommendationSpec(
                        research.prefetched,
                        cmdData.lang,
                      ),
                    }
                  : rec.intent;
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
