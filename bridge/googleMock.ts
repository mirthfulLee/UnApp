import {say} from "./locale.ts";
import {
  products,
  product,
  example,
  mockRequest,
  targets,
  type Product,
  type Scenario,
  type Reply,
} from "../src/google.ts";
import { endpoint, freeBusy, read, ServiceError } from "./googleTools.ts";

const files = [
  { title: "预算表", id: example.sheet, owner: "discard" },
  { title: "交通预算", id: "travel_2030_mock", owner: "discard" },
];
const columns = ["项目", "金额（元）", "已核对"];
const tables = new Map([
  [files[0].id, [columns, ["会场", 1200, true], ["物料", 350, false], ["交通", null, false]]],
  [files[1].id, [columns, ["地铁", 48, true], ["出租车", 96, false]]],
]);

// The same Google-shaped records also exercise the OAuth contract tests.
export const fixtures = {
  gmail: {
    keys: ["query", "pageSize", "view"],
    data: {
      threads: example.meetings.map(({ title }) => ({
        messages: [{ subject: title, date: example.date, sender: "discard", snippet: "discard" }],
      })),
    },
  },
  calendar: {
    keys: ["startTime", "endTime", "attendeeEmails", "timeZone"],
    data: {
      timeSlots: [
        {
          start: { dateTime: example.date + "T06:00:00Z" },
          end: { dateTime: example.date + "T06:30:00Z" },
        },
      ],
    },
  },
  sheets: { keys: ["spreadsheetId", "range"], data: { values: tables.get(example.sheet) } },
  drive: { keys: ["query", "pageSize", "excludeContentSnippets"], data: { files } },
};
export const occupied = { start: example.date + "T02:00:00Z", end: example.date + "T03:00:00Z" };

function payload(service: Product, args: Record<string, unknown>, empty: boolean) {
  switch (service) {
    case "gmail":
      return empty ? { threads: [] } : fixtures.gmail.data;
    case "calendar":
      return empty || !String(args.startTime).startsWith(example.date)
        ? { timeSlots: [] }
        : fixtures.calendar.data;
    case "sheets": {
      if (args.range !== "A1:C20") throw new ServiceError("blocked");
      return { values: empty ? [] : (tables.get(String(args.spreadsheetId)) ?? []) };
    }
    case "drive": {
      const keyword = String(args.query).match(/title contains '([^']+)'$/)?.[1];
      return { files: empty || !keyword ? [] : files.filter((f) => f.title.includes(keyword)||say(f.title).toLowerCase().includes(keyword.toLowerCase())) };
    }
  }
}

// No fallback fetch: even invalid destinations and unsupported RPC methods terminate here.
export function fixtureWire(scenario: Scenario) {
  return async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    if (req.headers.has("authorization") || req.headers.has("cookie")) throw new ServiceError("denied");
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const data = await req.json();
    const fail = scenario === "expired" ? 401 : scenario === "failure" ? 503 : 0;
    const empty = scenario === "empty";
    if (url === freeBusy) {
      if (fail) return new Response(null, { status: fail });
      if (data.items?.[0]?.id !== "primary" || data.timeZone !== "Asia/Shanghai")
        throw new ServiceError("blocked");
      const busy = !empty && data.timeMin === example.date + "T00:00:00+08:00" ? [occupied] : [];
      return Response.json({ calendars: { primary: { busy } } });
    }
    const service = product.options.find((p) => url === endpoint(p));
    if (!service || data.jsonrpc !== "2.0") throw new ServiceError("blocked");
    const { id, params, method } = data;
    const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result });
    const name = products[service].tool;
    if (method === "initialize")
      return reply({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "unapp-mock-" + service, version: "1" },
      });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list")
      return reply({
        tools: [
          {
            name,
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: Object.fromEntries(fixtures[service].keys.map((k) => [k, {}])),
            },
          },
        ],
      });
    if (method !== "tools/call" || params.name !== name) throw new ServiceError("blocked");
    if (fail) return new Response(null, { status: fail });
    return reply({ content: [], structuredContent: payload(service, params.arguments, empty) });
  };
}

export async function mockGoogle(raw: unknown, signal: AbortSignal): Promise<Reply & { mock: true }> {
  const parsed = mockRequest.safeParse(raw);
  if (!parsed.success) return { mock: true, list: [], message: say("Mock 参数无效") };
  const { action, scenario } = parsed.data;
  const list = product.options.map((service) => ({
    service,
    state: "connected" as const,
    configured: false,
    authorized: false,
  }));
  try {
    const grid = await read(action, { send: fixtureWire(scenario) }, signal);
    return {mock:true,list,grid:{...grid,columns:grid.columns.map(say),rows:grid.rows.map(row=>row.map(say))}};
  } catch (error) {
    const state = error instanceof ServiceError && error.state === "expired" ? "expired" : "failure";
    return {
      mock: true,
      list: list.map((row) => (row.service === targets[action.op] ? { ...row, state } : row)),
      message: state === "expired" ? say("Mock · 授权失效（401）") : say("Mock · 服务错误（503）"),
    };
  }
}
