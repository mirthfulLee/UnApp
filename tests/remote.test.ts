import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { tools } from "../src/services.ts";

test("Streamable HTTP: operator registration, bearer isolation, read-only calendar", async (t) => {
  const root = mkdtempSync(tmpdir() + "/unapp-remote-");
  const home = process.env.HOME;
  process.env.HOME = root;
  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  const server = new McpServer({ name: "public-events", version: "1" });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
  });
  t.after(async () => {
    closeHosts();
    await server.close();
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  });
  const config = {
    url: "https://calendar.invalid/mcp",
    bearer: crypto.randomUUID(),
    tool: "busy_slots",
  };
  mkdirSync(root + "/.config/unapp", { recursive: true });
  writeFileSync(root + "/.config/unapp/services.json", JSON.stringify({ calendar: config }), {
    mode: 0o600,
  });
  server.registerTool(
    config.tool,
    { inputSchema: tools.events.input.shape, annotations: { readOnlyHint: true } },
    ({ date }) => ({
      content: [],
      structuredContent: { items: [{ date, title: "测试公开活动", start: "11:00", end: "12:00" }] },
    }),
  );
  await server.connect(transport);
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, config.url);
    assert.equal(request.headers.get("authorization"), "Bearer " + config.bearer);
    assert.equal(request.redirect, "error");
    return transport.handleRequest(request);
  });
  const workspace = crypto.randomUUID();
  async function ask(action: object) {
    const result = await handleMcp({ workspace, action }, AbortSignal.timeout(5000));
    assert.ok(!JSON.stringify(result).includes(config.bearer));
    return result;
  }
  const id = "calendar";
  assert.equal((await ask({ op: "connect", id })).problem, undefined);
  const read = { op: "call", tool: "events", args: { date: "2030-01-01" } };
  assert.ok((await ask(read)).problem);
  assert.ok((await ask({ op: "grant", id, scope: "write" })).problem);
  assert.equal((await ask({ op: "grant", id, scope: "read" })).problem, undefined);
  assert.match(JSON.stringify((await ask(read)).value), /测试公开活动/);
  await ask({ op: "revoke", id });
  assert.ok((await ask(read)).problem);
});
