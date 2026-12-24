import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { inputs, outputs, type Tool } from "../src/discover.ts";
import * as data from "./discovery.ts";
import * as fixture from "./exploreMock.ts";

setDefaultAutoSelectFamilyAttemptTimeout(3000);
const sandbox = process.argv[2] === "mock";
const source = sandbox ? fixture : data;
const server = new McpServer({
  name: sandbox ? "unapp-offline" : "unapp-search",
  version: "1.0.0",
});
const annotations = { readOnlyHint: true, openWorldHint: !sandbox };
function answer(tool: Tool, raw: unknown) {
  const structuredContent = outputs[tool].parse(raw);
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(structuredContent) },
    ],
    structuredContent,
  };
}
server.registerTool(
  "webSearch",
  { inputSchema: inputs.webSearch.shape, annotations },
  async ({ q }, { signal }) => answer("webSearch", await source.web(q, signal)),
);
server.registerTool(
  "findPlace",
  { inputSchema: inputs.findPlace.shape, annotations },
  async ({ q }, { signal }) =>
    answer("findPlace", await source.places(q, signal)),
);
server.registerTool(
  "planRoute",
  { inputSchema: inputs.planRoute.shape, annotations },
  async ({ from, to }, { signal }) =>
    answer("planRoute", await source.route(from, to, signal)),
);
server.registerTool(
  "products",
  { inputSchema: inputs.products.shape, annotations },
  async ({ q, store }, { signal }) =>
    answer("products", await source.products(q, store, signal)),
);
server.registerTool(
  "repositories",
  { inputSchema: inputs.repositories.shape, annotations },
  async ({ topic }, { signal }) =>
    answer("repositories", await source.repositories(topic, signal)),
);
await server.connect(new StdioServerTransport());
