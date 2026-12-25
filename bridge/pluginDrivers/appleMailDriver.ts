import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  MailMessageDetail,
  MailMessageSummary,
} from "../../src/servicePluginTypes.ts";
import { PluginDriverError, isOfflinePluginsMode } from "./httpSafe.ts";
import type { DriverContext } from "./searchDrivers.ts";

const execFileAsync = promisify(execFile);

const JXA_LIST_MESSAGES = `
function run(argv) {
  var limit = Math.max(1, Math.min(25, parseInt(argv[0] || "10", 10) || 10));
  var mail = Application("Mail");
  var inbox = mail.inbox();
  var msgs = inbox.messages();
  var total = Math.min(msgs.length, limit);
  var out = [];
  for (var i = 0; i < total; i++) {
    var m = msgs[i];
    out.push({
      id: String(m.id()),
      subject: String(m.subject() || "(No Subject)").slice(0, 200),
      from: String(m.sender() || "unknown").slice(0, 140),
      date: m.dateReceived() ? m.dateReceived().toISOString() : "",
      source: "apple-mail-calendar"
    });
  }
  return JSON.stringify({ items: out, total: msgs.length });
}
`;

const JXA_READ_MESSAGE = `
function run(argv) {
  var targetId = String(argv[0] || "");
  var mail = Application("Mail");
  var msgs = mail.inbox().messages.whose({ id: Number(targetId) })();
  if (!msgs || msgs.length === 0) return JSON.stringify({ error: "not_found" });
  var m = msgs[0];
  var raw = String(m.content() || "");
  return JSON.stringify({
    id: String(m.id()),
    subject: String(m.subject() || "(No Subject)").slice(0, 200),
    from: String(m.sender() || "unknown").slice(0, 140),
    date: m.dateReceived() ? m.dateReceived().toISOString() : "",
    bodyText: raw.slice(0, 4000),
    truncated: raw.length > 4000,
    source: "apple-mail-calendar"
  });
}
`;

const JXA_LIST_EVENTS = `
function run(argv) {
  var days = Math.max(1, Math.min(30, parseInt(argv[0] || "7", 10) || 7));
  var cal = Application("Calendar");
  var now = new Date();
  var end = new Date(now.getTime() + days * 86400000);
  var cals = cal.calendars();
  var out = [];
  for (var c = 0; c < cals.length && out.length < 40; c++) {
    var calName = String(cals[c].name() || "Calendar");
    var events = cals[c].events.whose({ _and: [{ startDate: { _greaterThanEquals: now } }, { startDate: { _lessThanEquals: end } }] })();
    for (var i = 0; i < events.length && out.length < 40; i++) {
      var e = events[i];
      out.push({
        id: String(e.uid() || (c + "-" + i)),
        calendar: calName,
        title: String(e.summary() || "(Untitled)").slice(0, 180),
        start: e.startDate() ? e.startDate().toISOString() : "",
        end: e.endDate() ? e.endDate().toISOString() : "",
        location: String(e.location() || "").slice(0, 160)
      });
    }
  }
  return JSON.stringify({ items: out, days: days });
}
`;

async function runControlledJxa(
  script: string,
  scriptArgs: string[],
  signal: AbortSignal,
): Promise<unknown> {
  if (process.platform !== "darwin") {
    throw new PluginDriverError(
      "platform_unsupported",
      "Apple Mail & Calendar integration is only supported on macOS.",
      400,
    );
  }
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script, ...scriptArgs],
      {
        timeout: 8_000,
        maxBuffer: 256 * 1024,
        signal,
      },
    );
    return JSON.parse(stdout.trim() || "{}");
  } catch (err) {
    if (signal.aborted) {
      throw new PluginDriverError("timeout", "AppleScript request timed out.", 504);
    }
    throw new PluginDriverError(
      "upstream_failed",
      err instanceof Error
        ? `macOS Automation unavailable or denied: ${err.message.slice(0, 140)}`
        : "macOS Automation failed.",
      502,
    );
  }
}

export async function invokeAppleMailCalendar(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (isOfflinePluginsMode(ctx.env)) {
    if (method === "list_messages") {
      const items: MailMessageSummary[] = [
        {
          id: "9001",
          subject: "Offline Apple Mail Item",
          from: "alice@icloud.com",
          date: "2026-12-26T00:00:00Z",
          source: "apple-mail-calendar",
        },
      ];
      return { items, total: 1, source: "apple-mail-calendar" };
    }
    if (method === "read_message") {
      const detail: MailMessageDetail = {
        id: String(args.id ?? "9001"),
        subject: "Offline Apple Mail Item",
        from: "alice@icloud.com",
        date: "2026-12-26T00:00:00Z",
        bodyText: "Offline Apple Mail body summary.",
        truncated: false,
        source: "apple-mail-calendar",
      };
      return detail;
    }
    if (method === "list_events") {
      return {
        days: 7,
        items: [
          {
            id: "evt-1",
            calendar: "Work",
            title: "Offline Apple Calendar Sync",
            start: "2026-12-26T09:00:00Z",
            end: "2026-12-26T10:00:00Z",
            location: "Room A",
          },
        ],
        source: "apple-mail-calendar",
      };
    }
  }

  if (method === "list_messages") {
    const limit =
      typeof args.limit === "number"
        ? Math.min(25, Math.max(1, Math.trunc(args.limit)))
        : 10;
    return await runControlledJxa(JXA_LIST_MESSAGES, [String(limit)], ctx.signal);
  }
  if (method === "read_message" || method === "detail") {
    const rawId = args.id;
    const id = typeof rawId === "number" ? String(Math.trunc(rawId)) : String(rawId ?? "").trim();
    if (!/^\d{1,16}$/.test(id)) {
      throw new PluginDriverError(
        "invalid_input",
        "read_message requires a numeric Apple Mail message id.",
        400,
      );
    }
    const res = (await runControlledJxa(JXA_READ_MESSAGE, [id], ctx.signal)) as Record<
      string,
      unknown
    >;
    if (res.error === "not_found") {
      throw new PluginDriverError("upstream_failed", "Mail message not found.", 404);
    }
    return res;
  }
  if (method === "list_events") {
    const days =
      typeof args.days === "number"
        ? Math.min(30, Math.max(1, Math.trunc(args.days)))
        : 7;
    return await runControlledJxa(JXA_LIST_EVENTS, [String(days)], ctx.signal);
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on apple-mail-calendar.`,
    400,
  );
}
