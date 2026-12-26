import "./zh.ts";
import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { allowed } from "../bridge/http.ts";
import { args, parseEvents, client, execute } from "../bridge/codex.ts";
import { command, maxBytes, result } from "../src/protocol.ts";
import { preview, context } from "../src/intents.ts";
import { active, iso, slot, type List, type Plan } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";

test("Local preview checks origin, content and size before dispatch", () => {
  const headers = {
    host: "127.0.0.1:4217",
    origin: "http://127.0.0.1:4217",
    "content-type": "application/json",
    "x-personal-agent": "1",
    "content-length": "2",
    "sec-fetch-site": "same-origin",
  };
  const check = (overrides = {}, method = "POST", url = "/api/intent") =>
    allowed({ url, method, headers: { ...headers, ...overrides } });
  assert.equal(check(), true);
  for (const h of [
    { origin: "https://invalid.test" },
    { host: "localhost:4217" },
    { "sec-fetch-site": "same-site" },
    { "x-personal-agent": "" },
    { "content-type": "text/plain" },
    { "content-length": String(maxBytes + 1) },
    { "transfer-encoding": "chunked" },
  ])
    assert.equal(check(h), false);
  assert.equal(check({}, "GET"), false);
  assert.equal(check({}, "POST", "/api/exec"), false);
});

test("WSL uses the CLI's own provider, model, and authentication without passing keys", () => {
  assert.deepEqual(Object.keys(client.environment).sort(), ["HOME", "LANG", "PATH"]);
  assert.ok(client.executable.endsWith("/bin/codex"));
  assert.ok(
    !args.some((x) =>
      /^(--ignore-user-config|--model|-m|--profile|--oss|--remote|model_provider|model=|model_reasoning_effort|forced_login_method)/.test(
        x,
      ),
    ),
  );
});

test("CLI launch policy isolates file, command, web, extension, and subagent tools", () => {
  for (const tool of [
    "shell_tool",
    "unified_exec",
    "view_image",
    "hooks",
    "apps",
    "plugins",
    "computer_use",
    "browser_use",
    "multi_agent",
    "memories",
  ]) {
    assert.equal(args[args.indexOf(tool) - 1], "--disable");
  }
  for (const setting of [
    'approval_policy="never"',
    'web_search="disabled"',
    "project_doc_max_bytes=0",
    "notify=[]",
    "skip_host_skill_discovery",
  ])
    assert.ok(args.includes(setting));
});

test("API, subscription and unavailable login probes all use the same exec path", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "pa-cli-test-"));
  const executable = client.executable;
  t.after(async () => {
    client.executable = executable;
    await rm(temp, { recursive: true, force: true });
  });
  const data = context(seed(), "codex", "选择第二个", false);
  for (const mode of ["api", "subscription", "unavailable", "tools", "denied"]) {
    client.executable = join(temp, mode + ".mjs");
    await copyFile(new URL("./fixtures/codex.mjs", import.meta.url), client.executable);
    await chmod(client.executable, 0o700);
    const run = execute(data, AbortSignal.timeout(5000));
    if (mode === "tools") await assert.rejects(run, { code: "unavailable" });
    else if (mode === "denied") await assert.rejects(run, { code: "login" });
    else assert.deepEqual(await run, { intent: { action: "option", option: 2 } });
  }
  const calls = (await readFile(join(temp, "calls"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    calls.map((c) => c.command),
    ["mcp", "exec", "mcp", "exec", "mcp", "exec", "mcp", "mcp", "exec"],
  );
  for (const call of calls.filter((c) => c.command === "exec")) assert.deepEqual(call.args, args);
});

test("CLI input carries visible context only and never command line arguments", () => {
  const s = seed();
  const p = active(s) as Plan;
  p.input = "do not send drafts";
  p.choice = slot(iso(), "17:00");
  const l = s.tasks[1] as List;
  l.entry = "do not send pending items";
  l.edit = { id: "1", value: "do not send edits" };
  const text = "--profile example";
  const input = context(s, "codex", text, false);
  assert.equal(input.plans[input.activePlan! - 1].draft?.start, "17:00");
  assert.equal(context(s, "codex", "新任务", true).activePlan, null);
  assert.doesNotMatch(JSON.stringify(input), /do not send/);
  assert.equal(command.safeParse({ ...input, provider: "api" }).success, false);
  assert.equal(command.safeParse({ ...input, args: [] }).success, false);
  assert.equal(args.includes(text), false);
  assert.equal(args.at(-1), "-");
  for (const flag of ["read-only", "--ignore-rules", "--ephemeral", "--output-schema"])
    assert.ok(args.includes(flag));
});

test("No confirmation, corrupt model output, tool events or partial runs", () => {
  const intent = { action: "move", plan: 2, date: iso(), start: "16:30", minutes: 60 };
  for (const i of [
    { action: "confirm" },
    { ...intent, date: "2025-02-30" },
    { ...intent, start: "16:99" },
    { ...intent, minutes: 0 },
    { ...intent, plan: -1 },
    { ...intent, events: [] },
  ]) {
    assert.equal(result.safeParse({ intent: i }).success, false);
  }
  const answer = JSON.stringify({
    type: "item.completed",
    item: { type: "agent_message", text: JSON.stringify({ intent }) },
  });
  const good = answer + "\n" + JSON.stringify({ type: "turn.completed" });
  assert.deepEqual(parseEvents(good), { intent });
  const tool = JSON.stringify({ type: "item.completed", item: { type: "command_execution" } });
  for (const bad of ["not json", answer, tool + "\n" + good]) assert.throws(() => parseEvents(bad));
});

test("A semantic proposal cannot commit events, mutate lists or reference unknown records", () => {
  const s = seed();
  const m = { action: "move" as const, plan: 2, date: iso(), start: "15:00", minutes: 60 };
  const draft = preview(s, m, false);
  assert.deepEqual(draft.next.events, s.events);
  assert.equal((active(draft.next) as Plan).choice.start, "16:00");
  assert.throws(() => preview(s, { ...m, start: "23:45" }, false));
  assert.throws(() => preview(s, { ...m, plan: 32 }, false));
  assert.throws(() => preview(s, { action: "done", list: 2, item: 99 }, false));
  const pending = preview(s, { action: "done", list: 1, item: 2 }, false);
  assert.match(pending.review, /回复客户邮件/);
  assert.equal((s.tasks[1] as List).items[1].done, false);
  assert.equal((active(pending.next) as List).items[1].done, true);
});
