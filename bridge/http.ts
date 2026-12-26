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

const AUTH_PATHS = new Set([
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/vault/clear",
]);

const WORKSPACE_PATHS = new Set([
  "/api/workspace/status",
  "/api/workspace/state",
  "/api/workspace/migrate",
  "/api/workspace/mode",
]);

const API_POST_PATHS = new Set([
  "/api/status",
  "/api/intent",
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

function sameOriginJsonPost(
  h: IncomingMessage["headers"],
  limit: number,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const len = Number(h["content-length"]);
  return (
    isAllowedRequestHost(h.host, env) &&
    isAllowedRequestOrigin(h.origin, h.host, env) &&
    h["sec-fetch-site"] === "same-origin" &&
    h["x-personal-agent"] === "1" &&
    h["content-type"] === "application/json" &&
    len > 0 &&
    len <= limit &&
    !h["transfer-encoding"]
  );
}

export function allowedAuth(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isAuthUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) {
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
    return sameOriginJsonPost(req.headers, maxBytes, env);
  }
  return false;
}

export function allowedAgentModels(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isAgentModelsUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) {
    return false;
  }
  return (
    req.method === "GET" &&
    req.headers["sec-fetch-site"] === "same-origin" &&
    req.headers["x-personal-agent"] === "1"
  );
}

export function allowedAgentUsage(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isAgentUsageUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) {
    return false;
  }
  return (
    req.method === "GET" &&
    req.headers["sec-fetch-site"] === "same-origin" &&
    req.headers["x-personal-agent"] === "1"
  );
}

export function allowedPlugins(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isPluginsUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) {
    return false;
  }
  if (req.url === "/api/plugins" && req.method === "GET") {
    return (
      req.headers["sec-fetch-site"] === "same-origin" &&
      req.headers["x-personal-agent"] === "1"
    );
  }
  if (
    (req.url === "/api/plugins/update" || req.url === "/api/plugins/invoke") &&
    req.method === "POST"
  ) {
    return sameOriginJsonPost(req.headers, maxBytes, env);
  }
  return false;
}

export function allowedRuntimeSettings(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isRuntimeSettingsUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) {
    return false;
  }
  if (req.method === "GET") {
    return (
      req.headers["sec-fetch-site"] === "same-origin" &&
      req.headers["x-personal-agent"] === "1"
    );
  }
  if (req.method === "POST") {
    return sameOriginJsonPost(req.headers, maxBytes, env);
  }
  return false;
}

export function allowedWorkspace(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!isWorkspaceUrl(req.url) || !isAllowedRequestHost(req.headers.host, env)) return false;
  const h = req.headers;
  const path = req.url!.split("?")[0];
  if (path === "/api/workspace/status" && req.method === "GET") return true;
  if (
    path === "/api/workspace/state" &&
    (req.method === "GET" || req.method === "DELETE")
  )
    return h["sec-fetch-site"] === "same-origin" && h["x-personal-agent"] === "1";
  const writeRoute =
    (path === "/api/workspace/state" && req.method === "PUT") ||
    (path === "/api/workspace/migrate" && req.method === "POST") ||
    (path === "/api/workspace/mode" && req.method === "POST");
  return writeRoute && sameOriginJsonPost(h, maxWorkspaceBytes, env);
}

export function allowed(
  req: Pick<IncomingMessage, "url" | "method" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    req.method === "POST" &&
    Boolean(req.url && (API_POST_PATHS.has(req.url) || isStreamIntentUrl(req.url))) &&
    sameOriginJsonPost(req.headers, maxBytes, env)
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
    (st.mode & 0o077) !== 0 ||
    st.uid !== process.getuid?.() ||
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
