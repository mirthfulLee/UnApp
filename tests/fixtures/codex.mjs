#!/usr/bin/env node
// A local CLI fixture. It has no network access or real account data.
import { appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [, , ...args] = process.argv;
const mode = basename(process.argv[1], ".mjs");
const log = join(dirname(process.argv[1]), "calls");
const command = args.includes("mcp") ? "mcp" : args[0];
appendFileSync(log, JSON.stringify({ command, args }) + "\n");
if (command === "login") {
  if (mode === "unavailable") process.exit(1);
  console.error(mode === "api" ? "API key configured" : "Logged in using ChatGPT");
} else if (command === "app-server") {
  process.exit(1);
} else if (command === "mcp") {
  console.log(mode === "tools" ? "Name  Command  Status" : "No MCP servers configured yet.");
} else if (command === "exec") {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  if (!prompt.includes("选择第二个")) process.exit(1);
  if (mode === "denied") {
    console.error("401 Unauthorized");
    process.exit(1);
  }
  console.log(
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: JSON.stringify({ intent: { action: "option", option: 2 } }) },
    }),
  );
  console.log(JSON.stringify({ type: "turn.completed" }));
} else process.exit(1);
