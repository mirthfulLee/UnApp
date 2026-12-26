import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogue, parseFeed, directions } from "../bridge/discovery.ts";
import { handleMcp } from "../bridge/host.ts";
import {
  empty,
  inputs,
  localDiscovery,
  outputs,
  sorted,
  startDiscovery,
  total,
} from "../src/discover.ts";
import { active } from "../src/model.ts";
import { seed } from "../src/demoFixtures.ts";
import { bookmark, launch, migrate } from "../src/scenes.ts";
import { context } from "../src/intents.ts";
import { products } from "../bridge/exploreMock.ts";

test("Explore typed intent: currency, coordinates, permission and context limits", () => {
  assert.equal(localDiscovery("搜索上海博物馆")?.query, "上海博物馆");
  assert.equal(localDiscovery("从人民广场到外滩怎么走")?.destination, "外滩");
  assert.equal(localDiscovery("买300元以内的键盘")?.usd, null);
  assert.equal(localDiscovery("买300美元以内的键盘")?.usd, 300);
  assert.equal(localDiscovery("查看预算表格"), undefined);
  assert.equal(localDiscovery("新建旅行清单：购买机票"), undefined);
  assert.equal(inputs.planRoute.safeParse({ from: [900, 0], to: [0, 1] }).success, false);
  const s = seed();
  startDiscovery(s, "shop");
  const t = active(s);
  assert.ok(t.kind === "discover");
  t.live.query = "secret";
  const req = context(s, "codex", "搜索上海博物馆", true);
  assert.equal(req.plans.length + req.lists.length, 0);
  assert.doesNotMatch(JSON.stringify(req), /secret/);
  bookmark(s, "选购");
  const scene = s.personal.scenes[0];
  assert.doesNotMatch(JSON.stringify(scene), /secret|basket|token|grant/);
  launch(s, scene.id, false);
  assert.notEqual(active(s).id, t.id);
  assert.deepEqual(migrate(structuredClone(s)), s);
});
test("Explore RSS rejects malicious URI, credentials, duplicate URL and XML entities", () => {
  const row = (url: string) =>
    "<item><title>A &amp; B</title><link>" + url + "</link><description>Body</description></item>";
  const feed = parseFeed(
    "<rss><channel>" +
      [
        "javascript:alert(1)",
        "https://a:b@example.com/",
        "http://localhost/",
        "https://example.org",
        "https://example.org",
      ]
        .map(row)
        .join("") +
      "</channel></rss>",
  );
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].title, "A & B");
  assert.throws(() => parseFeed('<!DOCTYPE rss [<!ENTITY x "y">]><rss/>'));
});
test("Explore no currency guessing; money in cents, sort and budget", () => {
  assert.throws(() => catalogue({}, "CAD", "JLab"));
  const p = empty("shop");
  p.results = outputs.products.parse(products("keyboard", "Keychron"));
  p.sort = "低价优先";
  p.budget = "45";
  assert.deepEqual(
    sorted(p).map((x) => x.cents),
    [2999, 3599],
  );
  p.basket = [{ ...p.results.items[0], qty: 3 }];
  assert.equal(total(p), 8997);
  assert.throws(() => directions({ routes: [] }));
});
test("Explore offline MCP session validates tool, mode and argument allowlist", async () => {
  const run = (patch: object) =>
    handleMcp(
      {
        workspace: crypto.randomUUID(),
        action: { op: "lookup", tool: "webSearch", mode: "mock", args: { q: "示例" }, ...patch },
      },
      AbortSignal.timeout(10000),
    );
  assert.ok((await run({ tool: "insert" })).problem);
  assert.ok((await run({ mode: "other" })).problem);
  assert.ok((await run({ args: { q: "a", endpoint: "https://example.com" } })).problem);
  assert.equal(outputs.webSearch.parse((await run({})).value).items.length, 8);
});
