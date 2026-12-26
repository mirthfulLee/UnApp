import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { components, compose, meeting, type Flow } from "../src/services.ts";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";

test("A2UI surfaces reject foreign components and missing dependencies", () => {
  const s = seed();
  compose(s, meeting, "测试");
  const flow = active(s) as Flow;
  assert.deepEqual(components(flow), meeting.steps);
  flow.surface[1].updateComponents.components[0].children.reverse();
  assert.throws(() => components(flow));
  assert.throws(() => compose(s, { ...meeting, steps: ["save"] }, "测试"));
});
test("MCP isolated stdio, permissions, app resources, replay and revocation", async (t) => {
  const dir = mkdtempSync(tmpdir() + "/unapp-");
  const home = process.env.HOME;
  process.env.HOME = dir;
  const { handleMcp, closeHosts } = await import("../bridge/host.ts");
  t.after(() => {
    closeHosts();
    process.env.HOME = home;
    rmSync(dir, { recursive: true, force: true });
  });
  const workspace = randomUUID();
  const ask = async (action: object, ref = workspace) =>
    handleMcp({ workspace: ref, action }, AbortSignal.timeout(14000));
  async function good(action: object) {
    const reply = await ask(action);
    assert.equal(reply.problem, undefined, JSON.stringify({ action, reply }));
    return reply.value as any;
  }
  const date = "2030-01-01";
  const mail = { op: "call", tool: "invites", args: { date } };
  const calendar = { op: "call", tool: "events", args: { date } };
  assert.ok((await ask({ ...mail, command: "echo" })).problem);
  assert.ok((await ask({ op: "connect", id: "https://example.com" })).problem);
  for (const id of ["mail", "calendar", "map", "files"]) {
    await good({ op: "connect", id });
    if (id === "mail") assert.ok((await ask(mail)).problem);
    await good({ op: "grant", id, scope: "read" });
  }
  assert.ok((await ask(mail, randomUUID())).problem);
  assert.ok((await ask({ ...mail, args: { date, path: "/" } })).problem);
  assert.ok((await ask({ op: "grant", id: "map", scope: "write" })).problem);
  const table = await good({ op: "call", tool: "table", args: {} });
  assert.ok(table.rows.length > 1 && table.html.includes("预算合计"));
  const [bad, invite] = (await good(mail)).items;
  const origin = "人民广场";
  const route = (await good({ op: "call", tool: "compare", args: { origin, place: invite.place } }))
    .items[0];
  const item = { invite, origin, route, buffer: 10 };
  const preview = { op: "preview", item };
  assert.ok((await ask(preview)).problem);
  assert.ok((await ask({ op: "call", tool: "insert", args: item })).problem);
  await good({ op: "grant", id: "calendar", scope: "write" });
  assert.ok((await ask({ ...preview, item: { ...item, invite: bad, route: null } })).problem);
  assert.ok(
    (await ask({ ...preview, item: { ...item, invite: { ...invite, title: "篡改" } } })).problem,
  );
  const first = await good(preview);
  await good({ op: "cancel", token: first.token });
  assert.ok((await ask({ op: "confirm", token: first.token })).problem);
  const revoked = await good(preview);
  await good({ op: "revoke", id: "mail" });
  assert.ok((await ask(mail)).problem);
  assert.ok((await ask({ op: "confirm", token: revoked.token })).problem);
  assert.equal((await good(calendar)).items.length, 2);
  await good({ op: "grant", id: "mail", scope: "read" });
  const { token } = await good(preview);
  const confirm = { op: "confirm", token };
  assert.ok((await ask(confirm, randomUUID())).problem);
  await good(confirm);
  assert.ok((await ask(confirm)).problem);
  assert.ok((await ask(preview)).problem);
  await good({ op: "disconnect", id: "calendar" });
  assert.ok((await ask(calendar)).problem);
  await good({ op: "connect", id: "calendar" });
  await good({ op: "grant", id: "calendar", scope: "read" });
  assert.equal((await good(calendar)).items.length, 3);
});
