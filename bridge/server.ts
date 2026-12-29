import { say } from "./locale.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { readFileSync } from "node:fs";
import { z } from "zod/v4";
import {
  areas,
  places,
  service,
  tools,
  type Entry,
  type Invite,
  type Route,
  type Tool,
} from "../src/services.ts";
import { mins } from "../src/model.ts";
import {
  LocalFilesError,
  appendNote,
  createDraft,
  listFiles,
  readExcerpt,
  resolveWorkspaceRoot,
  searchText,
  workspaceSummary,
} from "./localFiles.ts";
import {
  GitHubMcpError,
  commentIssue,
  listIssueComments,
  listIssues,
  listPrs,
  searchRepos,
} from "./githubMcp.ts";
import { registerComputerUseMcpTools } from "./computerUse/mcpServer.ts";
import { registerBrowserBridgeMcpTools } from "./browserBridge/mcpServer.ts";
import { registerImConnectorMcpTools } from "./im-connectors/registry.ts";
import { registerNativeAppMcpTools } from "./native-apps/registry.ts";
import { registerUnifiedAppAccessMcpTools } from "./appAccessMcp.ts";
import { registerCodingSessionMcpTools } from "./codingSessions/mcpTools.ts";

const rawServiceArg = process.argv[2];
if (rawServiceArg === "app-access") {
  const unifiedServer = new McpServer({ name: "unapp-app-access", version: "1.0.0" });
  registerUnifiedAppAccessMcpTools(unifiedServer);
  await unifiedServer.connect(new StdioServerTransport());
} else if (rawServiceArg === "computer-use") {
  const cuServer = new McpServer({ name: "unapp-computer-use", version: "1.0.0" });
  registerComputerUseMcpTools(cuServer);
  await cuServer.connect(new StdioServerTransport());
  // Stdio transport keeps process alive; exit early from legacy service setup
} else if (rawServiceArg === "browser-bridge") {
  const bbServer = new McpServer({ name: "unapp-browser-bridge", version: "1.0.0" });
  registerBrowserBridgeMcpTools(bbServer);
  await bbServer.connect(new StdioServerTransport());
} else if (rawServiceArg === "im-connectors") {
  const imServer = new McpServer({ name: "unapp-im-connectors", version: "1.0.0" });
  registerImConnectorMcpTools(imServer);
  await imServer.connect(new StdioServerTransport());
} else if (rawServiceArg === "native-apps") {
  const nativeServer = new McpServer({ name: "unapp-native-apps", version: "1.0.0" });
  registerNativeAppMcpTools(nativeServer);
  await nativeServer.connect(new StdioServerTransport());
} else if (rawServiceArg === "coding-sessions") {
  const codingServer = new McpServer({ name: "unapp-coding-sessions", version: "1.0.0" });
  registerCodingSessionMcpTools(codingServer);
  await codingServer.connect(new StdioServerTransport());
} else {
const id = service.parse(rawServiceArg);
const server = new McpServer({ name: "unapp-" + id, version: "1.0.0" });
const answer = (data: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
  structuredContent: data,
});
const toolError = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message.slice(0, 200) }],
});
const read = { readOnlyHint: true, openWorldHint: false };
const openRead = { readOnlyHint: true, openWorldHint: true };

function regRead<T extends Tool>(
  name: T,
  handler: (args: any, extra: any) => any,
  annotations = read,
) {
  server.registerTool(
    name,
    { inputSchema: tools[name].input.shape, annotations },
    handler,
  );
}

function invitations(date: string): Invite[] {
  const titles = [say("产品评审会"), say("设计开放日"), say("年度预算讨论")];
  const froms = [say("周岚 · 产品组"), say("林晨 · 设计组"), say("夏青 · 财务组")];
  const times = [
    ["10:00", "11:00"],
    ["14:00", "15:00"],
    ["16:30", "17:15"],
  ];
  return places.map((place, i) => {
    const h = createHash("sha256")
      .update(date + place)
      .digest("hex");
    return {
      id: `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`,
      title: titles[i],
      date,
      place,
      from: froms[i],
      start: times[i][0],
      end: times[i][1],
    };
  });
}

if (id === "mail") {
  regRead("invites", ({ date }) => answer({ items: invitations(date) }));
}
if (id === "calendar") {
  const db = new DatabaseSync(process.argv[3]);
  db.exec(
    "CREATE TABLE IF NOT EXISTS calendar (id TEXT PRIMARY KEY, day TEXT, data TEXT)",
  );
  const events = (date: string) => [
    { date, title: say("团队周会"), start: "10:00", end: "11:00" },
    { date, title: say("客户沟通"), start: "15:30", end: "16:00" },
    ...db
      .prepare("SELECT data FROM calendar WHERE day=?")
      .all(date)
      .map((row) => {
        const { title, start, end } = tools.insert.input.parse(
          JSON.parse(String(row.data)),
        ).invite;
        return { title, start, end, date };
      }),
  ];
  function commit(item: Entry) {
    const e = item.invite;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (db.prepare("SELECT 1 FROM calendar WHERE id=?").get(e.id)) return "duplicate";
      const dep = item.route
        ? mins(e.start) - item.buffer - item.route.minutes
        : mins(e.start);
      if (
        dep < 0 ||
        events(e.date).some((x) => mins(x.start) < mins(e.end) && mins(x.end) > dep)
      )
        return "conflict";
      db.prepare("INSERT INTO calendar VALUES(?,?,?)").run(
        e.id,
        e.date,
        JSON.stringify(item),
      );
      return "saved";
    } finally {
      db.exec("COMMIT");
    }
  }
  regRead("events", ({ date }) => answer({ items: events(date) }));
  server.registerTool(
    "insert",
    {
      inputSchema: tools.insert.input.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (item) => answer({ status: commit(tools.insert.input.parse(item)) }),
  );
}
if (id === "map") {
  regRead("compare", ({ origin, place }) => {
    const extra = areas.indexOf(origin) * 6 + places.indexOf(place) * 4;
    const items: Route[] = [
      {
        mode: say("地铁"),
        minutes: 24 + extra,
        detail: say("轨道交通 · 换乘 ") + areas.indexOf(origin) + say(" 次"),
      },
      {
        mode: say("打车"),
        minutes: 18 + extra,
        detail: say("门到门 · 约 ") + (26 + extra) + say(" 元"),
      },
      {
        mode: say("公交"),
        minutes: 40 + extra,
        detail: say("含步行 8 分钟 · 2 元"),
      },
    ];
    return answer({ items });
  });
}
if (id === "road") {
  setDefaultAutoSelectFamilyAttemptTimeout(3000);
  const points: Record<string, string> = {
    人民广场: "121.4737,31.2304",
    静安寺: "121.4453,31.2232",
    上海站: "121.4555,31.2496",
    陆家嘴: "121.4998,31.2397",
    外滩: "121.4907,31.2418",
    徐家汇: "121.4368,31.1952",
  };
  regRead(
    "driving",
    async ({ origin, place }) => {
      const url = `https://router.project-osrm.org/route/v1/driving/${points[origin]};${points[place]}?overview=false&alternatives=true`;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(8500),
        redirect: "error",
        headers: {
          "User-Agent": "UnApp-Personal-Agent/1.0 (local route preview)",
        },
      });
      const { routes } = z
        .object({
          routes: z
            .array(
              z.object({
                distance: z.number().positive(),
                duration: z.number().positive(),
              }),
            )
            .min(1)
            .max(8),
        })
        .parse(await response.json());
      return answer({
        items: routes.map((r, i) => ({
          mode: say("驾车 ") + (i + 1),
          minutes: Math.ceil(r.duration / 60),
          detail: (r.distance / 1000).toFixed(1) + say(" 公里 · OSRM"),
        })),
      });
    },
    openRead,
  );
}
if (id === "files") {
  const uri = "ui://unapp/budget.html";
  function rows() {
    const data = readFileSync(process.argv[3], "utf8");
    if (data.length > 12000 || /["<>]/.test(data)) throw Error("csv");
    return tools.table.output.parse({
      rows: data
        .trim()
        .split(/\r?\n/)
        .map((s) => s.split(",").map(say)),
    }).rows;
  }
  registerAppTool(
    server,
    "table",
    { inputSchema: {}, annotations: read, _meta: { ui: { resourceUri: uri } } },
    () => answer({ rows: rows() }),
  );
  registerAppResource(server, "budget", uri, {}, () => {
    const total = rows()
      .slice(1)
      .reduce((n, r) => n + Number(r[2]), 0);
    const text =
      '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><style>body{font:14px system-ui;color:#31665d;margin:8px}summary{cursor:pointer}</style><details open><summary>' +
      say("预算合计 · MCP App") +
      "</summary><strong>" +
      total.toLocaleString("zh-CN") +
      say(" 元") +
      "</strong></details>";
    return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text }] };
  });
}
if (id === "local-files") {
  const ctx = resolveWorkspaceRoot(process.argv[3]);
  const runLocal = (fn: () => Record<string, unknown>) => {
    try {
      return answer(fn());
    } catch (err) {
      return toolError(
        err instanceof LocalFilesError ? err.message : "Workspace operation failed.",
      );
    }
  };
  regRead("list_files", (args) => runLocal(() => listFiles(ctx, args)));
  regRead("search_text", (args) => runLocal(() => searchText(ctx, args)));
  regRead("read_excerpt", (args) => runLocal(() => readExcerpt(ctx, args)));
  regRead("workspace_summary", () => runLocal(() => workspaceSummary(ctx)));
  server.registerTool(
    "append_note",
    {
      inputSchema: tools.append_note.input.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => runLocal(() => appendNote(ctx, tools.append_note.input.parse(args))),
  );
  server.registerTool(
    "create_draft",
    {
      inputSchema: tools.create_draft.input.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => runLocal(() => createDraft(ctx, tools.create_draft.input.parse(args))),
  );
}
if (id === "github") {
  setDefaultAutoSelectFamilyAttemptTimeout(3000);
  const runGitHub = async (fn: () => Promise<Record<string, unknown>>) => {
    try {
      return answer(await fn());
    } catch (err) {
      return toolError(
        err instanceof GitHubMcpError ? err.message : "GitHub operation failed.",
      );
    }
  };
  regRead(
    "list_issues",
    (args, extra) => runGitHub(() => listIssues(args, { signal: extra.signal })),
    openRead,
  );
  regRead(
    "list_issue_comments",
    (args, extra) => runGitHub(() => listIssueComments(args, { signal: extra.signal })),
    openRead,
  );
  regRead(
    "list_prs",
    (args, extra) => runGitHub(() => listPrs(args, { signal: extra.signal })),
    openRead,
  );
  regRead(
    "search_repos",
    (args, extra) => runGitHub(() => searchRepos(args, { signal: extra.signal })),
    openRead,
  );
  server.registerTool(
    "comment_issue",
    {
      inputSchema: tools.comment_issue.input.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args, extra) =>
      runGitHub(() =>
        commentIssue(tools.comment_issue.input.parse(args), { signal: extra.signal }),
      ),
  );
}
await server.connect(new StdioServerTransport());
}
