import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Socket } from "node:net";
import { fixtureWire, mockGoogle } from "../bridge/googleMock.ts";
import { example, type Scenario, type Query } from "../src/google.ts";
import { endpoint } from "../bridge/googleTools.ts";

test("Google Mock: SDK and freeBusy requests run offline in every scenario", async (t) => {
  const block = () => {
    throw Error("network forbidden");
  };
  const network = t.mock.method(globalThis, "fetch", block);
  const tcp = t.mock.method(Socket.prototype, "connect", block);
  const queries: Query[] = [
    { op: "invites" },
    { op: "busy", date: example.date },
    { op: "slots", date: example.date, attendee: example.attendee },
    { op: "find", title: example.title },
    { op: "cells", id: example.sheet },
  ];
  const ask = (action: object, scenario: Scenario = "normal") =>
    mockGoogle({ action, scenario }, AbortSignal.timeout(5000));
  for (const q of queries) {
    const ok = await ask(q);
    assert.ok(ok.mock && ok.grid?.rows.length, JSON.stringify(ok));
    assert.ok(!JSON.stringify(ok).includes("discard"));
    assert.deepEqual((await ask(q, "empty")).grid?.rows, []);
    assert.match((await ask(q, "expired")).message!, /401/);
    assert.match((await ask(q, "failure")).message!, /503/);
    assert.deepEqual(await ask(q), ok);
  }
  assert.deepEqual((await ask(queries[1])).grid?.rows, [["2030-04-06 10:00", "2030-04-06 11:00"]]);
  assert.deepEqual((await ask({ op: "busy", date: "2030-04-07" })).grid?.rows, []);
  const drive = await ask({ op: "find", title: "交通" });
  const picked = drive.grid?.rows[0][1];
  assert.equal((await ask({ op: "cells", id: picked })).grid?.rows[1][0], "地铁");
  assert.deepEqual((await ask({ op: "find", title: "不存在" })).grid?.rows, []);
  for (const action of [
    { op: "login", service: "gmail" },
    { op: "probe", service: "sheets" },
    { op: "invites", token: "forbidden" },
    { op: "cells", id: picked, range: "D2" },
  ]) {
    assert.match((await ask(action)).message!, /参数无效/);
  }
  await assert.rejects(
    fixtureWire("normal")(endpoint("gmail"), { headers: { Authorization: "forbidden" } }),
  );
  assert.equal(network.mock.callCount(), 0);
  assert.equal(tcp.mock.callCount(), 0);
});
