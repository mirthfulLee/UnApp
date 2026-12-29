import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { maxBytes } from "../src/protocol.ts";
import { viewportClassSchema, type ViewportClass } from "../src/ui/responsive.ts";
import {
  attachmentWireSchema,
  MAX_ATTACHMENTS,
  type WireAttachment,
} from "../src/attachments.ts";
import {
  assertSafeSurfaceContext,
  MAX_SURFACE_CONTEXT_BYTES,
  type ActiveSurfaceContext,
} from "../src/surfaceContext.ts";
import {
  isAllowedRequestHost,
  isAllowedRequestOrigin,
} from "./accessAuth.ts";

export const maxWorkspaceBytes = 4 * 1024 * 1024;
export const maxDocumentIngestBytes = 22 * 1024 * 1024; // covers 15 MiB binary base64 + JSON envelope

const AUTH_PATHS = new Set([
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/vault/clear",
]);

const WORKSPACE_PATHS = new Set([
  "/api/workspace/status",
  "/api/workspace/state",
  "/api/workspace/mode",
]);

const API_POST_PATHS = new Set([
  "/api/status",
  "/api/intent",
  "/api/sessions/evict",
  "/api/coordinate",
  "/api/delegate",
  "/api/reflect",
  "/api/mcp",
  "/api/mock-google",
  "/api/google",
]);

export function isStreamIntentUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url === "/api/intent/stream" ||
    (url.startsWith("/api/intent/stream?") &&
      url.length <= 512 &&
      /^\/api\/intent\/stream\?[a-zA-Z0-9_=&-]+$/.test(url))
  );
}

export const isAuthUrl = (url?: string): boolean =>
  Boolean(url && AUTH_PATHS.has(url));

export const isWorkspaceUrl = (url?: string): boolean =>
  Boolean(url && url.length <= 512 && WORKSPACE_PATHS.has(url.split("?")[0]));

const PLUGIN_PATHS = new Set([
  "/api/plugins",
  "/api/plugins/update",
  "/api/plugins/invoke",
]);

export const isPluginsUrl = (url?: string): boolean =>
  Boolean(url && PLUGIN_PATHS.has(url));

export const isRuntimeSettingsUrl = (url?: string): boolean =>
  url === "/api/runtime/settings";

const TASK_RUN_CONTROL_RE = /^\/api\/tasks\/runs\/([a-zA-Z0-9_.:-]{2,80})\/control$/;
const TASK_APPROVAL_DECIDE_RE =
  /^\/api\/tasks\/approvals\/([a-zA-Z0-9_.:-]{4,96})\/decide$/;

export function isTasksApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (path === "/api/tasks/runs") {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  if (path === "/api/tasks/mutations") return !query;
  if (TASK_RUN_CONTROL_RE.test(path)) return !query;
  if (TASK_APPROVAL_DECIDE_RE.test(path)) return !query;
  return false;
}

export function extractTaskRunControlId(url?: string): string | null {
  if (!url) return null;
  const m = url.split("?")[0].match(TASK_RUN_CONTROL_RE);
  return m ? m[1] : null;
}

export function extractTaskApprovalProposalId(url?: string): string | null {
  if (!url) return null;
  const m = url.split("?")[0].match(TASK_APPROVAL_DECIDE_RE);
  return m ? m[1] : null;
}

const COMPUTER_USE_SESSION_CONTROL_RE =
  /^\/api\/computer-use\/sessions\/([a-zA-Z0-9_.:-]{4,80})\/control$/;
const COMPUTER_USE_SCREENSHOT_RE =
  /^\/api\/computer-use\/screenshots\/(cu_frame_[a-zA-Z0-9_-]{6,64})$/;

const COMPUTER_USE_STATIC_PATHS = new Set([
  "/api/computer-use/permissions",
  "/api/computer-use/permissions/open",
  "/api/computer-use/windows",
  "/api/computer-use/inspect",
  "/api/computer-use/capture",
  "/api/computer-use/act",
  "/api/computer-use/sessions",
  "/api/computer-use/emergency-stop",
]);

const APP_ACCESS_STATIC_PATHS = new Set([
  "/api/app-access/status",
  "/api/app-access/browser/open-login",
  "/api/app-access/browser/tool",
  "/api/app-access/im/tool",
  "/api/app-access/native/tool",
  "/api/app-access/skills/match",
]);

export function isAppAccessApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (!APP_ACCESS_STATIC_PATHS.has(path)) return false;
  return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
}

const CODING_SESSION_DETAIL_RE =
  /^\/api\/coding-sessions\/([a-zA-Z0-9_.:-]{4,80})$/;
const CODING_SESSION_SEND_RE =
  /^\/api\/coding-sessions\/([a-zA-Z0-9_.:-]{4,80})\/send$/;
const CODING_SESSION_CONTROL_RE =
  /^\/api\/coding-sessions\/([a-zA-Z0-9_.:-]{4,80})\/control$/;

const PA_DETAIL_RE = /^\/api\/pas\/([a-zA-Z0-9._-]{1,64})$/;
const PA_RESET_PRESET_RE = /^\/api\/pas\/([a-zA-Z0-9._-]{1,64})\/reset-preset$/;

export function isPaPresetsApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (path === "/api/pa-presets" || path === "/api/pas") {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  if (PA_DETAIL_RE.test(path)) {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  if (PA_RESET_PRESET_RE.test(path)) {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  return false;
}

export function extractPaPresetsRoute(url?: string): {
  kind: "presets" | "collection" | "detail" | "reset-preset";
  paId?: string;
} | null {
  if (!url) return null;
  const path = url.split("?")[0];
  if (path === "/api/pa-presets") return { kind: "presets" };
  if (path === "/api/pas") return { kind: "collection" };
  let m = path.match(PA_RESET_PRESET_RE);
  if (m) return { kind: "reset-preset", paId: m[1] };
  m = path.match(PA_DETAIL_RE);
  if (m) return { kind: "detail", paId: m[1] };
  return null;
}

export function isCodingSessionsApiUrl(url?: string): boolean {
  if (!url || url.length > 1024) return false;
  const [path, query] = url.split("?");
  if (path === "/api/coding-sessions") {
    return !query || /^[a-zA-Z0-9_=%&.:/-]+$/.test(query);
  }
  if (CODING_SESSION_DETAIL_RE.test(path)) {
    return !query || /^[a-zA-Z0-9_=%&.:/+~-]+$/.test(query);
  }
  if (CODING_SESSION_SEND_RE.test(path) || CODING_SESSION_CONTROL_RE.test(path)) {
    return !query;
  }
  return false;
}

export function extractCodingSessionRoute(url?: string): {
  kind: "collection" | "detail" | "send" | "control";
  codingSessionId?: string;
} | null {
  if (!url) return null;
  const path = url.split("?")[0];
  if (path === "/api/coding-sessions") return { kind: "collection" };
  let m = path.match(CODING_SESSION_SEND_RE);
  if (m) return { kind: "send", codingSessionId: m[1] };
  m = path.match(CODING_SESSION_CONTROL_RE);
  if (m) return { kind: "control", codingSessionId: m[1] };
  m = path.match(CODING_SESSION_DETAIL_RE);
  if (m) return { kind: "detail", codingSessionId: m[1] };
  return null;
}

export function isComputerUseApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (COMPUTER_USE_STATIC_PATHS.has(path)) {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  if (COMPUTER_USE_SESSION_CONTROL_RE.test(path)) return !query;
  if (COMPUTER_USE_SCREENSHOT_RE.test(path)) return !query;
  return false;
}

export function extractComputerUseSessionId(url?: string): string | null {
  if (!url) return null;
  const m = url.split("?")[0].match(COMPUTER_USE_SESSION_CONTROL_RE);
  return m ? m[1] : null;
}

export function extractComputerUseFrameId(url?: string): string | null {
  if (!url) return null;
  const m = url.split("?")[0].match(COMPUTER_USE_SCREENSHOT_RE);
  return m ? m[1] : null;
}

export const isAgentModelsUrl = (url?: string): boolean => {
  if (!url || url.length > 256) return false;
  const [path, query] = url.split("?");
  if (path !== "/api/agents/models") return false;
  return !query || /^[a-zA-Z0-9_=&.-]+$/.test(query);
};

export const isAgentUsageUrl = (url?: string): boolean => {
  if (!url || url.length > 256) return false;
  const [path, query] = url.split("?");
  if (path !== "/api/agents/usage") return false;
  return !query || /^[a-zA-Z0-9_=&.-]+$/.test(query);
};

export const isMediaImageUrl = (url?: string): boolean => {
  if (!url || url.length > 2400) return false;
  const idx = url.indexOf("?");
  if (idx < 0) return false;
  return url.slice(0, idx) === "/api/media/image";
};

// --- R81 Documents & Deliverables URLs ---

export const isDocumentsApiUrl = (url?: string): boolean => {
  if (!url || url.length > 256) return false;
  return url.split("?")[0] === "/api/documents/ingest";
};

const DELIVERABLE_DOWNLOAD_RE = /^\/api\/deliverables\/(dlv_[a-f0-9]{12,40})\/download$/;
const DELIVERABLE_SAVE_RE = /^\/api\/deliverables\/(dlv_[a-f0-9]{12,40})\/save-to-folder$/;
const DELIVERABLE_REVEAL_RE = /^\/api\/deliverables\/(dlv_[a-f0-9]{12,40})\/reveal$/;

export function isDeliverablesApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (path === "/api/deliverables/export") return !query;
  if (DELIVERABLE_DOWNLOAD_RE.test(path)) return !query;
  if (DELIVERABLE_SAVE_RE.test(path)) return !query;
  if (DELIVERABLE_REVEAL_RE.test(path)) return !query;
  return false;
}

export function extractDeliverableIdFromUrl(
  url?: string,
): { id: string; action: "download" | "save-to-folder" | "reveal" } | null {
  if (!url) return null;
  const path = url.split("?")[0];
  let m = path.match(DELIVERABLE_DOWNLOAD_RE);
  if (m) return { id: m[1], action: "download" };
  m = path.match(DELIVERABLE_SAVE_RE);
  if (m) return { id: m[1], action: "save-to-folder" };
  m = path.match(DELIVERABLE_REVEAL_RE);
  if (m) return { id: m[1], action: "reveal" };
  return null;
}

// --- R80 Routines URLs ---

const ROUTINE_ITEM_RE = /^\/api\/routines\/([a-zA-Z0-9_.:-]{1,80})$/;
const ROUTINE_RUN_RE = /^\/api\/routines\/([a-zA-Z0-9_.:-]{1,80})\/run$/;
const ROUTINE_ACK_RE = /^\/api\/routines\/([a-zA-Z0-9_.:-]{1,80})\/ack$/;

export function isRoutinesApiUrl(url?: string): boolean {
  if (!url || url.length > 512) return false;
  const [path, query] = url.split("?");
  if (path === "/api/routines" || path === "/api/routines/events") {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  if (ROUTINE_ITEM_RE.test(path) || ROUTINE_RUN_RE.test(path) || ROUTINE_ACK_RE.test(path)) {
    return !query || /^[a-zA-Z0-9_=%&.:-]+$/.test(query);
  }
  return false;
}

export function extractRoutineRouteFromUrl(
  url?: string,
): { taskId: string; action: "config" | "run" | "ack" } | null {
  if (!url) return null;
  const path = url.split("?")[0];
  if (path === "/api/routines/events") return null;
  let m = path.match(ROUTINE_RUN_RE);
  if (m) return { taskId: m[1], action: "run" };
  m = path.match(ROUTINE_ACK_RE);
  if (m) return { taskId: m[1], action: "ack" };
  m = path.match(ROUTINE_ITEM_RE);
  if (m) return { taskId: m[1], action: "config" };
  return null;
}

export type HttpGuardOptions = {
  allowPrivateHost?: boolean;
  allowCompanionHost?: boolean;
  allowCrossOriginHandshake?: boolean;
  isBearerAuth?: boolean;
  isInternalBridge?: boolean;
};

const COMPANION_STATIC_PATHS = new Set([
  "/api/companion/info",
  "/api/companion/challenge",
  "/api/companion/pair",
  "/api/companion/match/request",
  "/api/companion/match/poll",
  "/api/companion/match/decide",
  "/api/companion/disconnect",
  "/api/companion/status",
  "/api/companion/settings",
  "/api/companion/pairing",
  "/api/companion/devices",
]);

const COMPANION_PUBLIC_HANDSHAKE_PATHS = new Set([
  "/api/companion/info",
  "/api/companion/challenge",
  "/api/companion/pair",
  "/api/companion/match/request",
  "/api/companion/match/poll",
]);

const COMPANION_DEVICE_DELETE_RE = /^\/api\/companion\/devices\/([a-zA-Z0-9_-]{4,64})$/;

export function isCompanionUrl(url?: string): boolean {
  if (!url || url.length > 256) return false;
  const path = url.split("?")[0];
  return COMPANION_STATIC_PATHS.has(path) || COMPANION_DEVICE_DELETE_RE.test(path);
}

export function isPublicCompanionHandshakeUrl(url?: string): boolean {
  if (!url || url.length > 256) return false;
  const path = url.split("?")[0];
  return COMPANION_PUBLIC_HANDSHAKE_PATHS.has(path);
}

export function isDesktopHostOnlyApiUrl(
  url?: string,
  method?: string,
): boolean {
  if (!url) return false;
  const path = url.split("?")[0];
  const m = (method ?? "").toUpperCase();
  if (
    path === "/api/companion/status" ||
    path === "/api/companion/settings" ||
    path === "/api/companion/pairing" ||
    path === "/api/companion/match/decide" ||
    path === "/api/companion/devices" ||
    COMPANION_DEVICE_DELETE_RE.test(path) ||
    path === "/api/plugins/update" ||
    path === "/api/auth/login" ||
    path === "/api/auth/logout" ||
    path === "/api/auth/vault/clear" ||
    path === "/api/computer-use/permissions/open" ||
    path === "/api/app-access/browser/open-login" ||
    DELIVERABLE_REVEAL_RE.test(path)
  ) {
    return true;
  }
  if (path === "/api/runtime/settings" && m === "POST") {
    return true;
  }
  return false;
}

export function parseValidCorsOrigin(
  rawOrigin: string | undefined,
): string | null {
  if (!rawOrigin) return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.length > 512 || /[\s\r\n\0]/.test(trimmed)) {
    return null;
  }
  try {
    const u = new URL(trimmed);
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.origin === trimmed ? u.origin : null;
    }
    if (
      (u.protocol === "capacitor:" ||
        u.protocol === "ionic:" ||
        u.protocol === "app:") &&
      u.host
    ) {
      const rebuilt = `${u.protocol}//${u.host}`;
      return rebuilt === trimmed ? rebuilt : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function applyCompanionCorsHeaders(
  req: Pick<IncomingMessage, "headers">,
  res: ServerResponse,
): string | null {
  const origin = parseValidCorsOrigin(req.headers.origin);
  if (!origin) return null;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, DELETE, OPTIONS",
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Personal-Agent, X-UnApp-Language",
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "X-Unapp-Usage, Retry-After, Content-Disposition",
  );
  res.setHeader("Access-Control-Max-Age", "600");
  return origin;
}

export function isCrossOriginRequest(
  req: Pick<IncomingMessage, "headers">,
): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  return origin !== `http://${host}` && origin !== `https://${host}`;
}

export function extractCompanionDeviceIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const path = url.split("?")[0];
  const m = path.match(COMPANION_DEVICE_DELETE_RE);
  return m ? m[1] : null;
}

function isJsonContentType(raw: string | undefined): boolean {
  if (!raw) return false;
  const lower = raw.trim().toLowerCase();
  return lower === "application/json" || lower.startsWith("application/json;");
}

function sameOriginJsonPost(
  h: IncomingMessage["headers"],
  limit: number,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  const len = Number(h["content-length"]);
  if (
    !isAllowedRequestHost(h.host, env, opts) ||
    !isJsonContentType(h["content-type"]) ||
    !(len > 0 && len <= limit) ||
    Boolean(h["transfer-encoding"])
  ) {
    return false;
  }
  if (opts?.isBearerAuth || opts?.isInternalBridge) {
    return true;
  }
  return (
    isAllowedRequestOrigin(h.origin, h.host, env, opts) &&
    h["sec-fetch-site"] === "same-origin" &&
    h["x-personal-agent"] === "1"
  );
}

function sameOriginReadGuard(
  h: IncomingMessage["headers"],
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (opts?.isBearerAuth || opts?.isInternalBridge) return true;
  if (h.origin && !isAllowedRequestOrigin(h.origin, h.host, env, opts)) {
    return false;
  }
  return h["sec-fetch-site"] === "same-origin" && h["x-personal-agent"] === "1";
}

function companionPublicJsonPost(
  h: IncomingMessage["headers"],
  env: NodeJS.ProcessEnv,
  opts?: HttpGuardOptions,
): boolean {
  const len = Number(h["content-length"]);
  if (
    !isJsonContentType(h["content-type"]) ||
    !(len > 0 && len <= maxBytes) ||
    Boolean(h["transfer-encoding"])
  ) {
    return false;
  }
  if (h.origin) {
    if (opts?.allowCrossOriginHandshake) {
      return parseValidCorsOrigin(h.origin) !== null;
    }
    return isAllowedRequestOrigin(h.origin, h.host, env, opts);
  }
  return true;
}

export function allowedCompanion(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (!isCompanionUrl(req.url) || !isAllowedRequestHost(req.headers.host, env, opts)) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if ((path === "/api/companion/info" || path === "/api/companion/challenge") && req.method === "GET") {
    return true;
  }
  if (
    (path === "/api/companion/pair" ||
      path === "/api/companion/match/request" ||
      path === "/api/companion/match/poll") &&
    req.method === "POST"
  ) {
    return companionPublicJsonPost(req.headers, env, opts);
  }
  if (path === "/api/companion/disconnect" && req.method === "POST") {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  if (path === "/api/companion/status" && req.method === "GET") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (path === "/api/companion/settings" && req.method === "PUT") {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  if (
    (path === "/api/companion/pairing" || path === "/api/companion/match/decide") &&
    req.method === "POST"
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  if (
    (path === "/api/companion/devices" || COMPANION_DEVICE_DELETE_RE.test(path)) &&
    req.method === "DELETE"
  ) {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  return false;
}

export function allowedAuth(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (!isAuthUrl(req.url) || !isAllowedRequestHost(req.headers.host, env, opts)) {
    return false;
  }
  if (req.url === "/api/auth/status" && req.method === "GET") {
    return true;
  }
  if (
    (req.url === "/api/auth/login" ||
      req.url === "/api/auth/logout" ||
      req.url === "/api/auth/vault/clear") &&
    req.method === "POST"
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedAgentModels(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isAgentModelsUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  return req.method === "GET" && sameOriginReadGuard(req.headers, env, opts);
}

export function allowedAgentUsage(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isAgentUsageUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  return req.method === "GET" && sameOriginReadGuard(req.headers, env, opts);
}

export function allowedPlugins(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isPluginsUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  if (req.url === "/api/plugins" && req.method === "GET") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    (req.url === "/api/plugins/update" || req.url === "/api/plugins/invoke") &&
    req.method === "POST"
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedRuntimeSettings(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isRuntimeSettingsUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  if (req.method === "GET") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (req.method === "POST") {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedTasksApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isTasksApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if (path === "/api/tasks/runs" && req.method === "GET") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    req.method === "POST" &&
    (path === "/api/tasks/mutations" ||
      TASK_RUN_CONTROL_RE.test(path) ||
      TASK_APPROVAL_DECIDE_RE.test(path))
  ) {
    return sameOriginJsonPost(req.headers, maxWorkspaceBytes, env, opts);
  }
  return false;
}

export function allowedComputerUseApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isComputerUseApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if (COMPUTER_USE_SCREENSHOT_RE.test(path) && req.method === "GET") {
    if (opts?.isBearerAuth || opts?.isInternalBridge) return true;
    if (
      req.headers.origin &&
      !isAllowedRequestOrigin(req.headers.origin, req.headers.host, env, opts)
    ) {
      return false;
    }
    return (
      req.headers["sec-fetch-site"] === "same-origin" ||
      req.headers["x-personal-agent"] === "1"
    );
  }
  if (
    req.method === "GET" &&
    (path === "/api/computer-use/permissions" ||
      path === "/api/computer-use/windows" ||
      path === "/api/computer-use/sessions")
  ) {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    req.method === "POST" &&
    (path === "/api/computer-use/permissions/open" ||
      path === "/api/computer-use/inspect" ||
      path === "/api/computer-use/capture" ||
      path === "/api/computer-use/act" ||
      path === "/api/computer-use/emergency-stop" ||
      COMPUTER_USE_SESSION_CONTROL_RE.test(path))
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedAppAccessApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isAppAccessApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if (req.method === "GET" && path === "/api/app-access/status") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    req.method === "POST" &&
    (path === "/api/app-access/browser/open-login" ||
      path === "/api/app-access/browser/tool" ||
      path === "/api/app-access/im/tool" ||
      path === "/api/app-access/native/tool" ||
      path === "/api/app-access/skills/match")
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedCodingSessionsApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isCodingSessionsApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const route = extractCodingSessionRoute(req.url);
  if (!route) return false;
  if (
    req.method === "GET" &&
    (route.kind === "collection" || route.kind === "detail")
  ) {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    req.method === "POST" &&
    (route.kind === "collection" ||
      route.kind === "send" ||
      route.kind === "control")
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedPaPresetsApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isPaPresetsApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const route = extractPaPresetsRoute(req.url);
  if (!route) return false;
  if (
    req.method === "GET" &&
    (route.kind === "presets" ||
      route.kind === "collection" ||
      route.kind === "detail")
  ) {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (req.method === "DELETE" && route.kind === "detail") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (
    req.method === "POST" &&
    (route.kind === "collection" || route.kind === "reset-preset")
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedDocumentsApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isDocumentsApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  return (
    req.method === "POST" &&
    sameOriginJsonPost(req.headers, maxDocumentIngestBytes, env, opts)
  );
}

export function allowedDeliverablesApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isDeliverablesApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if (DELIVERABLE_DOWNLOAD_RE.test(path) && req.method === "GET") {
    if (opts?.isBearerAuth || opts?.isInternalBridge) return true;
    if (
      req.headers.origin &&
      !isAllowedRequestOrigin(req.headers.origin, req.headers.host, env, opts)
    ) {
      return false;
    }
    // Allow same-origin fetch, explicit X-Personal-Agent, or browser <a download> navigation
    const fetchSite = req.headers["sec-fetch-site"];
    return (
      fetchSite === "same-origin" ||
      fetchSite === "none" ||
      req.headers["x-personal-agent"] === "1"
    );
  }
  if (
    req.method === "POST" &&
    (path === "/api/deliverables/export" ||
      DELIVERABLE_SAVE_RE.test(path) ||
      DELIVERABLE_REVEAL_RE.test(path))
  ) {
    return sameOriginJsonPost(req.headers, maxWorkspaceBytes, env, opts);
  }
  return false;
}

export function allowedRoutinesApi(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isRoutinesApiUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const path = req.url!.split("?")[0];
  if (path === "/api/routines" && req.method === "GET") {
    return sameOriginReadGuard(req.headers, env, opts);
  }
  if (path === "/api/routines/events" && req.method === "GET") {
    if (opts?.isBearerAuth || opts?.isInternalBridge) return true;
    if (
      req.headers.origin &&
      !isAllowedRequestOrigin(req.headers.origin, req.headers.host, env, opts)
    ) {
      return false;
    }
    return (
      req.headers["sec-fetch-site"] === "same-origin" ||
      req.headers["x-personal-agent"] === "1"
    );
  }
  if (ROUTINE_ITEM_RE.test(path) && path !== "/api/routines/events" && req.method === "PUT") {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  if ((ROUTINE_RUN_RE.test(path) || ROUTINE_ACK_RE.test(path)) && req.method === "POST") {
    return sameOriginJsonPost(req.headers, maxBytes, env, opts);
  }
  return false;
}

export function allowedWorkspace(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  if (
    !isWorkspaceUrl(req.url) ||
    !isAllowedRequestHost(req.headers.host, env, opts)
  ) {
    return false;
  }
  const h = req.headers;
  const path = req.url!.split("?")[0];
  if (path === "/api/workspace/status" && req.method === "GET") return true;
  if (
    path === "/api/workspace/state" &&
    (req.method === "GET" || req.method === "DELETE")
  )
    return sameOriginReadGuard(h, env, opts);
  const writeRoute =
    (path === "/api/workspace/state" && req.method === "PUT") ||
    (path === "/api/workspace/mode" && req.method === "POST");
  return writeRoute && sameOriginJsonPost(h, maxWorkspaceBytes, env, opts);
}

export function allowed(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
  opts?: HttpGuardOptions,
): boolean {
  return (
    req.method === "POST" &&
    Boolean(req.url && (API_POST_PATHS.has(req.url) || isStreamIntentUrl(req.url))) &&
    sameOriginJsonPost(req.headers, maxBytes, env, opts)
  );
}

export async function readBody(
  req: IncomingMessage,
  limit?: number,
  timeoutMs = 6000,
): Promise<string> {
  let raw = "";
  let total = 0;
  req.setTimeout(timeoutMs, () => req.destroy());
  req.setEncoding("utf8");
  try {
    for await (const piece of req) {
      if (limit !== undefined && (total += Buffer.byteLength(piece, "utf8")) > limit)
        throw Object.assign(new Error("payload_too_large"), { status: 413 });
      raw += piece;
    }
    return raw;
  } finally {
    req.setTimeout(0);
  }
}

export async function readResponseText(
  res: Response,
  maxLimit = 2_000_000,
  limitErr = "limit",
): Promise<string> {
  if (!res.body) return await res.text();
  const parts: Uint8Array[] = [];
  let n = 0;
  const reader = res.body.getReader();
  while (true) {
    const { value: part, done } = await reader.read();
    if (done) break;
    if ((n += part.length) > maxLimit) {
      await reader.cancel();
      throw Error(limitErr);
    }
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export function readPrivateJsonFile(
  filePath: string,
  opts?: { maxSize?: number; lstat?: boolean },
): unknown | undefined {
  if (!existsSync(filePath)) return undefined;
  const st = opts?.lstat ? lstatSync(filePath) : statSync(filePath);
  if (
    (opts?.lstat && !st.isFile()) ||
    (process.platform !== "win32" &&
      ((st.mode & 0o077) !== 0 || st.uid !== process.getuid?.())) ||
    (opts?.maxSize !== undefined && st.size > opts.maxSize)
  )
    throw Error();
  return JSON.parse(readFileSync(filePath, "utf8"));
}

export function send(res: ServerResponse, value: unknown, code = 200) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(value));
}

export function beginSse(res: ServerResponse) {
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Content-Type-Options": "nosniff",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
}

export function writeSse(
  res: ServerResponse,
  event: string,
  payload: unknown,
  id?: number | string,
) {
  if (res.destroyed || res.writableEnded) return;
  res.write(
    `event: ${event}\n${id !== undefined ? `id: ${id}\n` : ""}data: ${JSON.stringify(payload)}\n\n`,
  );
}

export const parseViewportHint = (raw: unknown): ViewportClass | undefined => {
  const parsed = viewportClassSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

const DATA_URL_RE = /\bdata:image\/[a-z0-9.+-]+;base64,/i;

export function parseAttachmentsHint(raw: unknown): WireAttachment[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS) return undefined;
  const out: WireAttachment[] = [];
  for (const item of raw) {
    const parsed = attachmentWireSchema.safeParse(item);
    if (!parsed.success) return undefined;
    if (parsed.data.excerpt && DATA_URL_RE.test(parsed.data.excerpt)) return undefined;
    if (parsed.data.promptDigest && DATA_URL_RE.test(parsed.data.promptDigest)) {
      return undefined;
    }
    if (parsed.data.kind === "image" && parsed.data.excerpt !== undefined) return undefined;
    out.push(parsed.data);
  }
  return out;
}

export function parseSurfaceContextHint(raw: unknown): ActiveSurfaceContext | undefined {
  if (raw === undefined) return undefined;
  try {
    const checked = assertSafeSurfaceContext(raw);
    if (Buffer.byteLength(JSON.stringify(checked), "utf8") > MAX_SURFACE_CONTEXT_BYTES) {
      return undefined;
    }
    return checked;
  } catch {
    return undefined;
  }
}

export function validateIntentPayloadGuards(payload: {
  attachments?: unknown;
  surfaceContext?: unknown;
}): boolean {
  if (
    payload.attachments !== undefined &&
    parseAttachmentsHint(payload.attachments) === undefined
  ) {
    return false;
  }
  if (
    payload.surfaceContext !== undefined &&
    parseSurfaceContextHint(payload.surfaceContext) === undefined
  ) {
    return false;
  }
  return true;
}
