import {say} from "./locale.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod/v4";
import { ProxyAgent } from "undici";
import { existsSync, readFileSync } from "node:fs";
import {
  products,
  targets,
  sheetId,
  type Product,
  type State,
  type Query,
  type Grid,
} from "../src/google.ts";

export const endpoint = (service: Product) => "https://" + service + "mcp.googleapis.com/mcp/v1self";
export const exchange = "https://oauth2.googleapis.com/token";
export const freeBusy = "https://www.googleapis.com/calendar/v3/freeBusy";
type Wire =
  | { token: string; send?: never }
  | { token?: never; send: (url: string, init: RequestInit) => Promise<Response> };
const timezone = "Asia/Shanghai";
export class ServiceError extends Error {
  state: State;
  constructor(state: State) {
    super(state);
    this.state = state;
  }
}

// Only this adapter uses the deployment's WSL host proxy. CONNECT keeps TLS
// verification end-to-end, and the browser cannot supply a host or port.
let dispatcher: ProxyAgent | undefined;
function network() {
  const file = "deploy/google-proxy.json";
  const routeFile = "/proc/net/route";
  if (!existsSync(file) || !existsSync(routeFile)) return {};
  if (!dispatcher) {
    const { wslGatewayProxyPort: port } = z
      .strictObject({ wslGatewayProxyPort: z.int().min(1).max(65535) })
      .parse(JSON.parse(readFileSync(file, "utf8")));
    const route = readFileSync(routeFile, "utf8")
      .split("\n")
      .map((r) => r.split(/\s+/))
      .find((r) => r[1] === "00000000" && r[2] !== "00000000");
    if (!route || !/^[\da-f]{8}$/i.test(route[2])) throw Error();
    const address = Array.from(Buffer.from(route[2], "hex")).reverse().join(".");
    dispatcher = new ProxyAgent("http://" + address + ":" + port);
  }
  return { dispatcher };
}
async function request(url: string, init: RequestInit) {
  try {
    return await fetch(url, {
      ...init,
      ...network(),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.any([AbortSignal.timeout(9000), ...(init.signal ? [init.signal] : [])]),
    });
  } catch {
    throw new ServiceError("unreachable");
  }
}
export async function googleJson(url: string, init: RequestInit, send = request) {
  const res = await send(url, init);
  if (res.status >= 500) throw new ServiceError("failure");
  if (!res.ok) throw new ServiceError(res.status === 401 ? "expired" : "blocked");
  return await res.json();
}
const keys = {
  gmail: ["query", "pageSize", "view"],
  calendar: ["attendeeEmails", "startTime", "endTime", "timeZone"],
  sheets: ["spreadsheetId", "range"],
  drive: ["query", "pageSize", "excludeContentSnippets"],
};
function matches(service: Product, list: unknown) {
  return z
    .array(
      z.object({
        name: z.string(),
        annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
        inputSchema: z.object({ properties: z.record(z.string(), z.unknown()).optional() }),
      }),
    )
    .parse(list)
    .some(
      (t) =>
        t.name === products[service].tool &&
        t.annotations?.readOnlyHint === true &&
        keys[service].every((k) => Object.hasOwn(t.inputSchema.properties ?? {}, k)),
    );
}

// Public metadata only. No session cookie, token, user input or business tool is sent.
export async function probe(service: Product) {
  const checks: Record<string, () => Promise<boolean>> = {
    登录: async () =>
      (await request("https://accounts.google.com/.well-known/openid-configuration", {})).ok,
    令牌: async () =>
      [200, 400, 404, 405].includes((await request(exchange, { method: "HEAD" })).status),
    MCP: async () => {
      await remote(service, { token: "" }, AbortSignal.timeout(22000));
      return true;
    },
  };
  if (service === "calendar")
    checks["忙闲"] = async () =>
      [200, 401, 403, 404, 405].includes((await request(freeBusy, { method: "HEAD" })).status);
  const results: Record<string, boolean> = {};
  for (const [k, test] of Object.entries(checks)) {
    results[k] = await test().catch(() => false);
  }
  return results;
}

// A fresh stateless connection for each explicit read. Never forward a token to
// OAuth discovery, a redirect, or any server other than the registered product.
export async function remote(
  service: Product,
  wire: Wire,
  signal: AbortSignal,
  args?: Record<string, unknown>,
) {
  if (args && !wire.token && !wire.send) throw new ServiceError("denied");
  const send = wire.send ?? request;
  const url = endpoint(service);
  let failure: ServiceError | undefined;
  const http = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (input, init) => {
      if (String(input) !== url) throw new ServiceError("blocked");
      const headers = new Headers(init?.headers);
      if (wire.token) headers.set("Authorization", "Bearer " + wire.token);
      try {
        const res = await send(url, { ...init, headers });
        if (res.status >= 500) throw new ServiceError("failure");
        if (res.status === 401 || res.status === 403)
          throw new ServiceError(res.status === 401 ? "expired" : "blocked");
        return res;
      } catch (e) {
        failure = e as ServiceError;
        throw e;
      }
    },
  });
  const client = new Client({ name: "unapp", version: "1.0.0" });
  const options = { timeout: 10000, signal };
  try {
    await client.connect(http, options);
    const list = await client.listTools(undefined, options);
    if (!matches(service, list.tools)) throw new ServiceError("incompatible");
    if (!args) return;
    const result = await client.callTool(
      { name: products[service].tool, arguments: args },
      undefined,
      options,
    );
    if (result.isError) throw new ServiceError("blocked");
    if (result.structuredContent) return result.structuredContent;
    const parts = z
      .tuple([z.object({ type: z.literal("text"), text: z.string().max(128000) })])
      .parse(result.content);
    return JSON.parse(parts[0].text);
  } catch (e) {
    throw failure ?? (e instanceof ServiceError ? e : new ServiceError("failure"));
  } finally {
    await client.close().catch(() => {});
  }
}

const word = z.string().max(2048);
const cell = z.union([word, z.number(), z.boolean(), z.null()]);
const interval = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
});
const dayTime = z.object({ dateTime: z.string(), timeZone: z.string().optional() });
const localTime = (value: string) => {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) throw new ServiceError("failure");
  return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
};
function slotTime(value?: z.infer<typeof dayTime>, legacy?: string) {
  const raw = value?.dateTime ?? legacy;
  if (!raw || !/^20\d\d-\d\d-\d\dT\d\d:\d\d/.test(raw)) throw new ServiceError("failure");
  if (/[Z+-]\d{0,2}:?\d{0,2}$/.test(raw.slice(11))) return localTime(raw);
  if (value?.timeZone && value.timeZone !== timezone) throw new ServiceError("failure");
  return localTime(raw + "+08:00");
}
export async function read(q: Query, wire: Wire, signal: AbortSignal): Promise<Grid> {
  if (!wire.token && !wire.send) throw new ServiceError("denied");
  const call = (args: Record<string, unknown>) => remote(targets[q.op], wire, signal, args);
  switch (q.op) {
    case "invites": {
      const body = await call({
        query: "in:inbox newer_than:30d filename:ics",
        pageSize: 10,
        view: "THREAD_VIEW_SUMMARY",
      });
      const data = z
        .object({
          threads: z
            .array(
              z.object({
                messages: z
                  .array(z.object({ subject: word.optional(), date: word.optional() }))
                  .min(1)
                  .max(5),
              }),
            )
            .max(10)
            .default([]),
          nextPageToken: z.string().optional(),
          omittedContent: z.unknown().optional(),
        })
        .parse(body);
      return {
        columns: [say("含 ICS 的会话主题"), say("邮件日期")],
        rows: data.threads.map(({ messages: [m] }) => [m.subject || say("（无主题）"), m.date ?? ""]),
        limited: !!(data.nextPageToken || data.omittedContent),
      };
    }
    case "busy": {
      // suggest_time is a recommendation, never a complete free/busy feed.
      const timeMin = q.date + "T00:00:00+08:00";
      const timeMax = new Date(Date.parse(timeMin) + 86400000).toISOString();
      const response = await googleJson(
        freeBusy,
        {
          method: "POST",
          signal,
          headers: {
            ...(wire.token ? { Authorization: "Bearer " + wire.token } : {}),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ timeMin, timeMax, timeZone: timezone, items: [{ id: "primary" }] }),
        },
        wire.send,
      );
      const { calendars } = z
        .object({
          calendars: z.object({
            primary: z.object({
              busy: z.array(interval).max(300),
              errors: z.array(z.unknown()).max(0).optional(),
            }),
          }),
        })
        .parse(response);
      return {
        columns: [say("忙碌开始"), say("结束")],
        rows: calendars.primary.busy.map((x) => [localTime(x.start), localTime(x.end)]),
      };
    }
    case "slots": {
      const body = await call({
        startTime: q.date + "T09:00:00",
        endTime: q.date + "T18:00:00",
        timeZone: timezone,
        attendeeEmails: [q.attendee],
        durationMinutes: 30,
      });
      const data = z
        .object({
          omittedAttendees: z.array(z.string()).optional(),
          timeSlots: z
            .array(
              z.object({
                start: dayTime.optional(),
                end: dayTime.optional(),
                startTime: word.optional(),
                endTime: word.optional(),
              }),
            )
            .max(100)
            .default([]),
        })
        .parse(body);
      if (data.omittedAttendees?.length) throw new ServiceError("blocked");
      return {
        columns: [say("建议开始"), say("结束")],
        rows: data.timeSlots.map((x) => [slotTime(x.start, x.startTime), slotTime(x.end, x.endTime)]),
      };
    }
    case "find": {
      const body = await call({
        query:
          "mimeType = 'application/vnd.google-apps.spreadsheet' and title contains '" + q.title + "'",
        pageSize: 10,
        excludeContentSnippets: true,
      });
      const data = z
        .object({
          files: z
            .array(z.object({ title: word, id: sheetId }))
            .max(10)
            .default([]),
          nextPageToken: z.string().optional(),
        })
        .parse(body);
      return {
        columns: [say("表格标题"), "ID"],
        rows: data.files.map((f) => [f.title, f.id]),
        limited: !!data.nextPageToken,
      };
    }
    case "cells": {
      const body = await call({ spreadsheetId: q.id, range: "A1:C20" });
      const data = z.object({ values: z.array(z.array(cell).max(3)).max(20).default([]) }).parse(body);
      return {
        columns: ["A", "B", "C"],
        rows: data.values.map((r) => [0, 1, 2].map((i) => String(r[i] ?? ""))),
      };
    }
  }
}
