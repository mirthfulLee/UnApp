import "./zh.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { product, products, redirect, type Product } from "../src/google.ts";
import { google, callback } from "../bridge/google.ts";
import { endpoint, exchange } from "../bridge/googleTools.ts";
import { fixtures, occupied } from "../bridge/googleMock.ts";

test("Google OAuth: isolated callback, exact scopes, discovery, typed reads, local disconnect", async (t) => {
  const home = process.env.HOME;
  const root = mkdtempSync(tmpdir() + "/google-test-");
  process.env.HOME = root;
  t.after(() => {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  });
  const app = {
    client_id: "test.apps.googleusercontent.com",
    client_secret: crypto.randomUUID(),
    redirect_uris: [redirect],
  };
  const config = root + "/.config/unapp/google.json";
  mkdirSync(root + "/.config/unapp", { recursive: true });
  let cookie = "",
    login: URL,
    exchanges = 0,
    calls = 0,
    broad = false,
    probe = false,
    badTool = false;
  const tokens = new Map<string, string>();
  const args: Record<string, Record<string, unknown>> = {};
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const r = new Request(input, init);
    assert.equal(r.redirect, "error");
    if (probe) {
      assert.equal(r.headers.get("authorization"), null);
      if (!r.url.includes("mcp.googleapis.com")) return new Response(null, { status: 200 });
    }
    if (r.url === exchange) {
      exchanges++;
      const body = new URLSearchParams(await r.text());
      assert.equal(body.get("redirect_uri"), redirect);
      assert.equal(body.get("client_secret"), app.client_secret);
      assert.equal(body.get("code"), "sample-code");
      assert.equal(
        createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
        login.searchParams.get("code_challenge"),
      );
      const token = crypto.randomUUID();
      const scope = login.searchParams.get("scope")!;
      tokens.set(scope, "Bearer " + token);
      return Response.json({
        access_token: token,
        token_type: "Bearer",
        scope: scope + (broad ? " extra" : ""),
        expires_in: 3600,
      });
    }
    if (r.url === "https://www.googleapis.com/calendar/v3/freeBusy") {
      assert.equal(
        r.headers.get("authorization"),
        tokens.get("https://www.googleapis.com/auth/calendar.freebusy"),
      );
      const q = await r.json();
      assert.deepEqual(q.items, [{ id: "primary" }]);
      assert.equal(q.timeMin, "2030-04-06T00:00:00+08:00");
      return Response.json({
        calendars: {
          primary: { busy: [occupied] },
        },
      });
    }
    const p = product.options.find((id) => endpoint(id) === r.url)!;
    assert.ok(p);
    if (!probe)
      assert.equal(
        r.headers.get("authorization"),
        tokens.get("https://www.googleapis.com/auth/" + products[p].scope),
      );
    if (r.method === "GET") return new Response(null, { status: 405 });
    const { method, params, id } = await r.json();
    const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize")
      return reply({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: p, version: "1" },
      });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    const fixture = fixtures[p];
    if (method === "tools/list")
      return reply({
        tools: [
          {
            name: products[p].tool,
            annotations: { readOnlyHint: !badTool },
            inputSchema: {
              type: "object",
              properties: Object.fromEntries(fixture.keys.map((k) => [k, {}])),
            },
          },
        ],
      });
    assert.equal(method, "tools/call");
    assert.equal(params.name, products[p].tool);
    calls++;
    args[p] = params.arguments;
    return reply({ content: [], structuredContent: fixture.data });
  });
  const res = {
    setHeader: (_: string, value: string) => {
      assert.match(value, /HttpOnly; SameSite=Lax/);
      cookie = value.split(";")[0];
    },
    writeHead: (status: number, headers: Record<string, string>) => {
      assert.equal(status, 303);
      assert.equal(headers.Location, "/#google");
    },
    end: () => {},
  } as unknown as ServerResponse;
  async function send(data: object) {
    const reply = await google(
      { headers: { cookie } } as IncomingMessage,
      res,
      data,
      AbortSignal.timeout(5000),
    );
    const serialized = JSON.stringify(reply);
    for (const secret of [
      app.client_secret,
      "discard",
      "sample-code",
      ...Array.from(tokens.values()).map((v) => v.slice(7)),
    ])
      assert.ok(!serialized.includes(secret));
    return reply;
  }
  const finish = (state: string, auth = cookie) =>
    callback(
      {
        url: "/api/google/callback?code=sample-code&state=" + state,
        headers: { cookie: auth },
      } as IncomingMessage,
      res,
    );
  async function sign(service: Product) {
    const reply = await send({ op: "login", service });
    login = new URL(reply.login!);
    assert.equal(login.origin, "https://accounts.google.com");
    assert.equal(
      login.searchParams.get("scope"),
      "https://www.googleapis.com/auth/" + products[service].scope,
    );
    assert.equal(login.searchParams.get("include_granted_scopes"), "false");
    assert.equal(login.searchParams.get("access_type"), "online");
    return login.searchParams.get("state")!;
  }
  const status = async () => (await send({ op: "status" })).list;
  assert.equal((await status())[0].state, "missing");
  writeFileSync(config, JSON.stringify({ web: app }), { mode: 0o600 });
  chmodSync(config, 0o644);
  assert.equal((await status())[0].state, "invalid");
  chmodSync(config, 0o600);
  assert.equal((await status())[0].state, "ready");
  assert.ok((await send({ op: "invites" })).message);
  probe = true;
  assert.ok((await send({ op: "probe", service: "gmail" })).list[0].check?.MCP);
  probe = false;
  broad = true;
  const state = await sign("gmail");
  await finish("invalid");
  await finish(state, "unapp_google=fake");
  assert.equal(exchanges, 0);
  await finish(state);
  await finish(state);
  assert.equal(exchanges, 1);
  assert.equal((await status())[0].state, "blocked");
  broad = false;
  badTool = true;
  await finish(await sign("gmail"));
  assert.equal((await status())[0].state, "incompatible");
  badTool = false;
  for (const s of product.options) await finish(await sign(s));
  assert.deepEqual(
    (await status()).map((l) => l.state),
    Array(4).fill("connected"),
  );
  assert.equal(calls, 0);
  assert.deepEqual((await send({ op: "invites" })).grid?.rows, [
    ["设计评审", "2030-04-06"],
    ["季度预算会", "2030-04-06"],
  ]);
  assert.deepEqual(args.gmail, {
    query: "in:inbox newer_than:30d filename:ics",
    pageSize: 10,
    view: "THREAD_VIEW_SUMMARY",
  });
  assert.equal((await send({ op: "busy", date: "2030-04-06" })).grid?.rows[0][0], "2030-04-06 10:00");
  assert.equal(
    (await send({ op: "slots", date: "2030-04-06", attendee: "tester@example.org" })).grid?.rows[0][1],
    "2030-04-06 14:30",
  );
  assert.equal((await send({ op: "find", title: "预算" })).grid?.rows[0][0], "预算表");
  assert.equal(args.drive.excludeContentSnippets, true);
  assert.equal((await send({ op: "cells", id: "abcdef012345" })).grid?.rows[1][1], "1200");
  assert.equal(args.sheets.range, "A1:C20");
  assert.ok((await send({ op: "cells", id: "abcdef012345", range: "A1:Z9999" })).message);
  assert.ok((await send({ op: "find", title: "a' or 'b" })).message);
  assert.ok((await send({ op: "send_message" })).message);
  await send({ op: "disconnect", service: "gmail" });
  assert.ok((await send({ op: "invites" })).message);
  assert.equal(calls, 4);
});
