import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod/v4";
import {
  WRITE_TOOLS,
  entry,
  service,
  tools,
  type ControlledWritePreview,
  type ControlledWriteTool,
  type Entry,
  type Output,
  type ReadTool,
  type Service,
  type Status,
  type Tool,
} from "../src/services.ts";
import { mins } from "../src/model.ts";
import { requestLanguage, say } from "./locale.ts";
import { inputs, outputs } from "../src/discover.ts";
import { readPrivateJsonFile } from "./http.ts";
import { effectiveLocalFilesRoot } from "./runtimeConfig.ts";
import {
  LocalFilesError,
  previewAppendNote,
  previewCreateDraft,
  resolveWorkspaceRoot,
} from "./localFiles.ts";
import { GitHubMcpError, previewCommentIssue } from "./githubMcp.ts";
import {
  getMcpGrants,
  removeMcpGrant,
  saveMcpGrant,
} from "./sessionVault.ts";

const searchAction = z.strictObject({
  op: z.literal("lookup"),
  mode: z.enum(["mock", "live"]),
  tool: z.enum(["webSearch", "findPlace", "planRoute", "products", "repositories"]),
  args: z.record(z.string(), z.unknown()),
});

const callTools = (Object.keys(tools) as Tool[]).filter(
  (t): t is ReadTool => !WRITE_TOOLS.has(t),
) as [ReadTool, ...ReadTool[]];

const controlledWriteTools = ["append_note", "create_draft", "comment_issue"] as const;

const request = z.strictObject({
  workspace: z.uuid(),
  action: z.discriminatedUnion("op", [
    searchAction,
    z.strictObject({ op: z.literal("status") }),
    z.strictObject({ op: z.enum(["connect", "disconnect", "revoke"]), id: service }),
    z.strictObject({
      op: z.literal("grant"),
      id: service,
      scope: z.enum(["read", "write"]),
    }),
    z.strictObject({
      op: z.literal("call"),
      tool: z.enum(callTools),
      args: z.record(z.string(), z.unknown()),
    }),
    z.strictObject({ op: z.literal("preview"), item: entry }),
    z.strictObject({
      op: z.literal("write_preview"),
      tool: z.enum(controlledWriteTools),
      args: z.record(z.string(), z.unknown()),
    }),
    z.strictObject({ op: z.literal("confirm"), token: z.uuid() }),
    z.strictObject({ op: z.literal("cancel"), token: z.uuid() }),
  ]),
});

const dataDir = () => resolve(process.env.HOME?.trim() || homedir(), ".local/share/unapp");
const settingsPath = () => resolve(process.env.HOME?.trim() || homedir(), ".config/unapp/services.json");
const regEntry = z
  .strictObject({
    url: z.url(),
    bearer: z.string().min(1).max(4096).optional(),
    tool: z
      .string()
      .regex(/^[\w.-]{1,80}$/)
      .optional(),
  })
  .optional();

function registration(id: Service) {
  const raw = readPrivateJsonFile(settingsPath()) as Record<string, unknown> | undefined;
  return raw ? regEntry.parse(raw[id]) : undefined;
}

type Link = {
  client: Client;
  names: Map<Tool, string>;
  grant: Status["grant"];
  external: boolean;
  app: boolean;
};
type PendingWrite = ControlledWritePreview & {
  commitArgs: Record<string, unknown>;
};

type Session = {
  links: Map<Service, Link>;
  pending?: { token: string; item: Entry; until: number };
  pendingWrite?: PendingWrite;
  busy: boolean;
  last: number;
  restored: boolean;
};

const sessions = new Map<string, Session>();
let connecting = 0;
const errors = {
  input: "参数或操作无效",
  offline: "连接失败，请检查部署配置或重新连接",
  denied: "服务未连接或权限不足，请检查服务授权",
  busy: "此空间正在处理其他操作，请稍后再试",
  expired: "预览已失效，请重新检查后确认",
  failed: "服务未返回有效结果，请重试",
  conflict: "会议或出发时间与日历冲突，请调整方案",
  duplicate: "此邀请已在示例日历中",
  limited: "请稍后再查询公共路线",
};
class Fault extends Error {}
function fail(code: keyof typeof errors): never {
  throw new Fault(say(errors[code]));
}

export function closeHosts() {
  for (const s of sessions.values())
    for (const link of s.links.values()) void link.client.close();
  sessions.clear();
}

export function resetServiceLinks(id: Service) {
  for (const s of sessions.values()) {
    const link = s.links.get(id);
    if (link) {
      s.links.delete(id);
      void link.client.close().catch(() => {});
    }
    if (s.pendingWrite?.service === id) s.pendingWrite = undefined;
    if (id === "calendar") s.pending = undefined;
  }
}

const status = (s: Session): Status[] =>
  service.options.map((id) => {
    const l = s.links.get(id);
    return {
      id,
      connected: !!l,
      grant: l?.grant ?? "none",
      names: l ? [...l.names.keys()] : [],
      external: l?.external ?? !!registration(id),
    };
  });

async function connect(s: Session, id: Service, workspace: string, signal: AbortSignal) {
  if (s.links.has(id)) return;
  if (connecting + [...sessions.values()].reduce((n, x) => n + x.links.size, 0) >= 18)
    fail("busy");
  const config = registration(id);
  const client = new Client(
    { name: "unapp", version: "1.0.0" },
    {
      capabilities: {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } },
      },
    },
  );
  connecting++;
  try {
    if (config) {
      const url = new URL(config.url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        fail("offline");
      const transport = new StreamableHTTPClientTransport(url, {
        fetch: async (input, init) => {
          if (String(input) !== url.href) throw Error();
          const headers = new Headers(init?.headers);
          if (config.bearer) headers.set("Authorization", "Bearer " + config.bearer);
          const response = await fetch(url, { ...init, headers, redirect: "error" });
          if (response.status === 401 || response.status === 403) throw Error();
          return response;
        },
      });
      await client.connect(transport, { timeout: 9000, signal });
    } else {
      const baseData = dataDir();
      mkdirSync(baseData, { recursive: true, mode: 0o700 });
      const bundleDir = process.env.UNAPP_BUNDLE_DIR?.trim();
      const mcpEntry =
        process.env.UNAPP_MCP_SERVER_ENTRY?.trim() ||
        (bundleDir && existsSync(resolve(bundleDir, "mcp-server.mjs"))
          ? resolve(bundleDir, "mcp-server.mjs")
          : resolve("bridge/server.ts"));
      const meetingCsv =
        bundleDir && existsSync(resolve(bundleDir, "assets", "meeting.csv"))
          ? resolve(bundleDir, "assets", "meeting.csv")
          : resolve("bridge/meeting.csv");
      const sampleWs =
        process.env.UNAPP_SAMPLE_WORKSPACE_DIR?.trim() ||
        (bundleDir && existsSync(resolve(bundleDir, "assets", "sample-workspace"))
          ? resolve(bundleDir, "assets", "sample-workspace")
          : resolve("bridge/sample-workspace"));
      const args = [mcpEntry, id];
      if (id === "calendar") args.push(resolve(baseData, workspace + ".sqlite"));
      else if (id === "files") args.push(meetingCsv);
      else if (id === "local-files") args.push(sampleWs);
      const childEnv: Record<string, string> = { UNAPP_LANGUAGE: requestLanguage() };
      if (process.env.ELECTRON_RUN_AS_NODE === "1") {
        childEnv.ELECTRON_RUN_AS_NODE = "1";
      }
      if (id === "local-files") {
        const effRoot = effectiveLocalFilesRoot().root;
        if (effRoot) childEnv.UNAPP_LOCAL_FILES_ROOT = effRoot;
      }
      if (id === "github") {
        if (process.env.GITHUB_TOKEN) childEnv.GITHUB_TOKEN = process.env.GITHUB_TOKEN;
        if (process.env.UNAPP_GITHUB_API_BASE)
          childEnv.UNAPP_GITHUB_API_BASE = process.env.UNAPP_GITHUB_API_BASE;
        if (process.env.UNAPP_GITHUB_ALLOWED_REPOS)
          childEnv.UNAPP_GITHUB_ALLOWED_REPOS = process.env.UNAPP_GITHUB_ALLOWED_REPOS;
      }
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          env: childEnv,
          args,
          cwd: baseData,
          stderr: "ignore",
          maxBufferSize: 524288,
        }),
        { timeout: 9000, signal },
      );
    }
    const list = await client.listTools(undefined, { timeout: 8000, signal });
    const names = new Map<Tool, string>();
    let app = false;
    for (const name of Object.keys(tools) as Tool[]) {
      if (tools[name].service !== id || (config && WRITE_TOOLS.has(name))) continue;
      const actual = config?.tool ?? name;
      const found = list.tools.find((t) => t.name === actual);
      if (!found || found.annotations?.readOnlyHint !== !WRITE_TOOLS.has(name))
        fail("offline");
      names.set(name, actual);
      if (name === "table" && !config)
        app =
          (found._meta?.ui as { resourceUri?: string })?.resourceUri ===
          "ui://unapp/budget.html";
    }
    s.links.set(id, { client, names, external: !!config, grant: "none", app });
    client.onclose = () => {
      if (s.links.get(id)?.client === client) {
        s.links.delete(id);
        s.pending = undefined;
        if (s.pendingWrite?.service === id) s.pendingWrite = undefined;
      }
    };
  } catch {
    await client.close().catch(() => {});
    fail("offline");
  } finally {
    connecting--;
  }
}

let nextRoad = 0;
let nextPlace = 0;
let searching = 0;

async function lookup(a: z.infer<typeof searchAction>, signal: AbortSignal) {
  const parsed = inputs[a.tool].safeParse(a.args);
  if (!parsed.success) fail("input");
  if (searching >= 4) fail("busy");
  if (a.mode === "live") {
    if (a.tool === "planRoute") {
      if (Date.now() < nextRoad) fail("limited");
      nextRoad = Date.now() + 1100;
    } else if (a.tool === "findPlace") {
      if (Date.now() < nextPlace) throw new Fault(say("地点查询过快，请稍后重试"));
      nextPlace = Date.now() + 1000;
    }
  }
  searching++;
  const client = new Client({ name: "unapp", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        env: { UNAPP_LANGUAGE: requestLanguage() },
        args: [resolve("bridge/exploreServer.ts"), a.mode],
        stderr: "ignore",
        maxBufferSize: 524288,
      }),
      { signal, timeout: 5000 },
    );
    const list = await client.listTools(undefined, { signal, timeout: 3000 });
    if (
      !list.tools.some(
        (t) =>
          t.name === a.tool &&
          t.annotations?.readOnlyHint === true &&
          t.annotations.openWorldHint === (a.mode === "live"),
      )
    )
      fail("denied");
    const result = await client.callTool(
      { name: a.tool, arguments: parsed.data },
      undefined,
      { signal, timeout: 15000 },
    );
    if (result.isError) fail("failed");
    return outputs[a.tool].parse(result.structuredContent);
  } finally {
    await client.close().catch(() => {});
    searching--;
  }
}

function permission(s: Session, id: Service, write = false) {
  const l = s.links.get(id);
  if (!l || l.grant === "none" || (write && l.grant !== "write")) fail("denied");
  return l;
}

async function invoke<T extends Tool>(
  s: Session,
  name: T,
  raw: unknown,
  signal: AbortSignal,
): Promise<Output<T>> {
  const tool = tools[name];
  const link = permission(s, tool.service, name === "insert");
  const args = tool.input.safeParse(raw);
  const actual = link.names.get(name);
  if (!args.success || !actual) fail("input");
  if (name === "driving" && !link.external) {
    if (Date.now() < nextRoad) fail("limited");
    nextRoad = Date.now() + 1100;
  }
  const result = await link.client.callTool(
    { name: actual, arguments: args.data },
    undefined,
    { timeout: 11000, signal },
  );
  if (link !== s.links.get(tool.service)) fail("failed");
  if (result.isError) {
    if (tool.service === "local-files" || tool.service === "github") {
      const first = Array.isArray(result.content) ? result.content[0] : undefined;
      const text =
        first &&
        typeof first === "object" &&
        "text" in first &&
        typeof first.text === "string"
          ? first.text.trim()
          : "";
      const token = process.env.GITHUB_TOKEN?.trim();
      if (
        text &&
        text.length <= 200 &&
        !/[\p{Cc}\p{Cf}]/u.test(text) &&
        (!token || !text.includes(token))
      )
        throw new Fault(text);
    }
    fail("failed");
  }
  const parsed = tool.output.safeParse(result.structuredContent);
  if (!parsed.success) fail("failed");
  return parsed.data as Output<T>;
}

async function review(s: Session, item: Entry, signal: AbortSignal) {
  const { invite, route, buffer } = item;
  permission(s, "calendar", true);
  if (permission(s, "mail").external) fail("denied");
  const { date } = invite;
  if (
    !(await invoke(s, "invites", { date }, signal)).items.some((x) =>
      isDeepStrictEqual(x, invite),
    )
  )
    fail("input");
  if (route) {
    const tool = item.via === "road" ? "driving" : "compare";
    const options = await invoke(
      s,
      tool,
      { origin: item.origin, place: invite.place },
      signal,
    );
    if (!options.items.some((x) => isDeepStrictEqual(x, route))) fail("expired");
  }
  const agenda = await invoke(s, "events", { date }, signal);
  const start = mins(invite.start) - (route ? route.minutes + buffer : 0);
  if (start < 0 || agenda.items.some((e) => e.start < invite.end && mins(e.end) > start))
    fail("conflict");
}

function writeTokenTtlMs(): number {
  const raw = process.env.UNAPP_WRITE_TOKEN_TTL_MS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const n = Number(raw);
    if (n >= 50 && n <= 120_000) return n;
  }
  return 120_000;
}

function safeConnectorFault(err: unknown): never {
  if (err instanceof LocalFilesError || err instanceof GitHubMcpError) {
    const token = process.env.GITHUB_TOKEN?.trim();
    const text = err.message.trim().slice(0, 200);
    if (
      text &&
      !/[\p{Cc}\p{Cf}]/u.test(text) &&
      (!token || !text.includes(token))
    ) {
      throw new Fault(text);
    }
  }
  fail("failed");
}

const appendNotePreviewArgs = z.strictObject({
  path: z.string().trim().min(1).max(260),
  content: z.string().min(1).max(16000),
});
const createDraftPreviewArgs = z.strictObject({
  path: z.string().trim().min(1).max(260),
  content: z.string().min(1).max(32000),
});
const commentIssuePreviewArgs = z.strictObject({
  repo: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{1,64}\/[a-zA-Z0-9_.-]{1,100}$/),
  issueNumber: z.int().min(1).max(1_000_000),
  body: z.string().trim().min(1).max(4000),
  mode: z.enum(["mock", "live"]).optional(),
});

function createWritePreview(
  s: Session,
  tool: ControlledWriteTool,
  rawArgs: Record<string, unknown>,
): ControlledWritePreview {
  const targetService = tools[tool].service;
  const link = permission(s, targetService, false);
  if (link.external) fail("denied");

  const token = randomUUID();
  const until = Date.now() + writeTokenTtlMs();

  try {
    if (tool === "append_note") {
      const parsed = appendNotePreviewArgs.safeParse(rawArgs);
      if (!parsed.success) fail("input");
      const bundleDir = process.env.UNAPP_BUNDLE_DIR?.trim();
      const sampleWs =
        process.env.UNAPP_SAMPLE_WORKSPACE_DIR?.trim() ||
        (bundleDir && existsSync(resolve(bundleDir, "assets", "sample-workspace"))
          ? resolve(bundleDir, "assets", "sample-workspace")
          : resolve("bridge/sample-workspace"));
      const ctx = resolveWorkspaceRoot(sampleWs, effectiveLocalFilesRoot().root);
      const preview = previewAppendNote(ctx, parsed.data);
      const pending: PendingWrite = {
        token,
        until,
        tool: "append_note",
        service: "local-files",
        preview,
        commitArgs: {
          path: preview.path,
          content: parsed.data.content,
          expectedSha256: preview.expectedSha256,
          expectedMtimeMs: preview.expectedMtimeMs,
        },
      };
      s.pendingWrite = pending;
      return { token, until, tool: "append_note", service: "local-files", preview };
    }
    if (tool === "create_draft") {
      const parsed = createDraftPreviewArgs.safeParse(rawArgs);
      if (!parsed.success) fail("input");
      const bundleDir = process.env.UNAPP_BUNDLE_DIR?.trim();
      const sampleWs =
        process.env.UNAPP_SAMPLE_WORKSPACE_DIR?.trim() ||
        (bundleDir && existsSync(resolve(bundleDir, "assets", "sample-workspace"))
          ? resolve(bundleDir, "assets", "sample-workspace")
          : resolve("bridge/sample-workspace"));
      const ctx = resolveWorkspaceRoot(sampleWs, effectiveLocalFilesRoot().root);
      const preview = previewCreateDraft(ctx, parsed.data);
      const pending: PendingWrite = {
        token,
        until,
        tool: "create_draft",
        service: "local-files",
        preview,
        commitArgs: {
          path: preview.path,
          content: parsed.data.content,
        },
      };
      s.pendingWrite = pending;
      return { token, until, tool: "create_draft", service: "local-files", preview };
    }
    const parsed = commentIssuePreviewArgs.safeParse(rawArgs);
    if (!parsed.success) fail("input");
    const preview = previewCommentIssue(parsed.data);
    const pending: PendingWrite = {
      token,
      until,
      tool: "comment_issue",
      service: "github",
      preview,
      commitArgs: {
        repo: preview.repo,
        issueNumber: preview.issueNumber,
        body: parsed.data.body,
        mode: preview.mode,
      },
    };
    s.pendingWrite = pending;
    return { token, until, tool: "comment_issue", service: "github", preview };
  } catch (err) {
    if (err instanceof Fault) throw err;
    safeConnectorFault(err);
  }
}

async function dispatch(
  s: Session,
  workspace: string,
  a: Exclude<z.infer<typeof request>["action"], { op: "lookup" }>,
  signal: AbortSignal,
) {
  if (a.op === "status") return status(s);
  if (a.op === "call") {
    const result = await invoke(s, a.tool, a.args, signal);
    const files = s.links.get("files");
    if (a.tool === "table" && files?.app) {
      const uri = "ui://unapp/budget.html";
      const [resource] = (
        await files.client.readResource({ uri }, { signal, timeout: 5000 })
      ).contents;
      if (
        resource?.uri === uri &&
        resource.mimeType === RESOURCE_MIME_TYPE &&
        "text" in resource &&
        typeof resource.text === "string" &&
        resource.text.length < 2048
      )
        return { ...result, html: resource.text };
    }
    return result;
  }
  if (a.op === "cancel") {
    if (s.pending?.token === a.token) s.pending = undefined;
    if (s.pendingWrite?.token === a.token) s.pendingWrite = undefined;
    return true;
  }
  if (a.op === "confirm") {
    if (s.pendingWrite?.token === a.token) {
      const pendingWrite = s.pendingWrite;
      s.pendingWrite = undefined;
      if (pendingWrite.until < Date.now()) fail("expired");
      const link = permission(s, pendingWrite.service, false);
      if (link.external) fail("denied");
      return await invoke(s, pendingWrite.tool, pendingWrite.commitArgs, signal);
    }
    const pending = s.pending;
    s.pending = undefined;
    s.pendingWrite = undefined;
    if (!pending || pending.until < Date.now() || pending.token !== a.token)
      fail("expired");
    const result = await invoke(s, "insert", pending.item, signal);
    if (result.status !== "saved") fail(result.status);
    return pending.item;
  }
  s.pending = undefined;
  s.pendingWrite = undefined;
  if (a.op === "preview") {
    await review(s, a.item, signal);
    s.pending = {
      token: randomUUID(),
      item: a.item,
      until: Date.now() + writeTokenTtlMs(),
    };
    return s.pending;
  }
  if (a.op === "write_preview") {
    return createWritePreview(s, a.tool, a.args);
  }
  if (a.op === "connect") await connect(s, a.id, workspace, signal);
  else {
    const link = s.links.get(a.id);
    if (!link) fail("denied");
    if (a.op === "disconnect") {
      s.links.delete(a.id);
      try {
        removeMcpGrant(workspace, a.id);
      } catch {
        /* ignore vault IO error */
      }
      await link.client.close();
    } else if (a.op === "grant") {
      if (a.scope === "write" && (a.id !== "calendar" || link.external)) fail("denied");
      link.grant = a.scope;
      try {
        saveMcpGrant(workspace, a.id, a.scope, link.external);
      } catch {
        /* ignore vault IO error */
      }
    } else {
      link.grant = "none";
      try {
        removeMcpGrant(workspace, a.id);
      } catch {
        /* ignore vault IO error */
      }
    }
  }
  return status(s);
}

async function restoreSessionFromVault(
  s: Session,
  sessionKey: string,
  signal: AbortSignal,
) {
  const persisted = getMcpGrants(sessionKey);
  const entries = Object.entries(persisted);
  if (!entries.length) return;
  for (const [id, entry] of entries) {
    if (!entry || s.links.has(id as Service)) continue;
    const svc = id as Service;
    try {
      await connect(s, svc, sessionKey, signal);
      const link = s.links.get(svc);
      if (!link) continue;
      if (entry.grant === "write" && (svc !== "calendar" || link.external)) {
        link.grant = "read";
      } else {
        link.grant = entry.grant;
      }
    } catch {
      /* fail-closed per connector: keep other connectors operational */
    }
  }
}

const idle = 10 * 60 * 1000;
setInterval(() => {
  for (const [id, s] of sessions)
    if (!s.busy && Date.now() - s.last > idle) {
      sessions.delete(id);
      for (const l of s.links.values()) void l.client.close();
    }
}, 60000).unref();

export async function handleMcp(
  raw: unknown,
  signal: AbortSignal,
  opts?: { scopeKey?: string },
) {
  try {
    const parsed = request.safeParse(raw);
    if (!parsed.success) fail("input");
    const { workspace, action } = parsed.data;
    if (action.op === "lookup") return { value: await lookup(action, signal) };
    const sessionKey = opts?.scopeKey?.trim() || workspace;
    let s = sessions.get(sessionKey);
    if (!s) {
      if (sessions.size >= 24) fail("busy");
      s = { links: new Map(), busy: false, last: Date.now(), restored: false };
      sessions.set(sessionKey, s);
    }
    if (s.busy) fail("busy");
    s.busy = true;
    try {
      if (!s.restored) {
        s.restored = true;
        await restoreSessionFromVault(s, sessionKey, signal);
      }
      return { value: await dispatch(s, sessionKey, action, signal) };
    } finally {
      s.busy = false;
      s.last = Date.now();
    }
  } catch (e) {
    return { problem: e instanceof Fault ? e.message : say(errors.failed) };
  }
}
