import {
  defaultOutboundConfirmationGate,
  type OutboundConfirmationGate,
} from "../im-connectors/outboundGuard.ts";
import type { RecipientCandidate } from "../im-connectors/types.ts";
import {
  JXA_READ_STDIN_HELPER,
  defaultNativeCommandRunner,
  isMacOsPlatform,
  makePlatformNotSupported,
  runJxaJson,
} from "./platform.ts";
import type {
  AppleCalendarEventRecord,
  AppleMailDraftCreatedResult,
  AppleMailSummaryRecord,
  AppleNoteRecord,
  AppleReminderRecord,
  NativeBridgeFailure,
  NativeCommandRunner,
  NativeOutboundResult,
} from "./types.ts";

// ==================== JXA Script Builders (all stdin-JSON fed, zero shell interpolation) ====================

export function buildSearchNotesJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var query = String(req.query || "").trim().toLowerCase();
  var folderFilter = String(req.folder || "").trim().toLowerCase();
  var limit = Math.max(1, Math.min(50, Number(req.limit) || 20));
  var Notes = Application("Notes");
  var folders = Notes.folders();
  var items = [];
  for (var f = 0; f < folders.length && items.length < limit; f++) {
    var folderName = String(folders[f].name() || "Notes");
    if (folderFilter && folderName.toLowerCase().indexOf(folderFilter) === -1) continue;
    var notes = folders[f].notes();
    for (var i = 0; i < notes.length && items.length < limit; i++) {
      var n = notes[i];
      var title = String(n.name() || "(Untitled)");
      var plain = String(n.plaintext() || "");
      if (query && title.toLowerCase().indexOf(query) === -1 && plain.toLowerCase().indexOf(query) === -1) {
        continue;
      }
      items.push({
        id: String(n.id()),
        title: title.slice(0, 200),
        folder: folderName,
        snippet: plain.replace(/\\s+/g, " ").trim().slice(0, 280),
        createdAt: n.creationDate() ? n.creationDate().toISOString() : "",
        modifiedAt: n.modificationDate() ? n.modificationDate().toISOString() : ""
      });
    }
  }
  return JSON.stringify({ items: items });
})();
`.trim();
}

export function buildCreateNoteJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var title = String(req.title || "").trim();
  var bodyText = String(req.body || "");
  var folderName = String(req.folder || "").trim();
  var Notes = Application("Notes");
  var targetFolder = Notes.defaultAccount().defaultFolder();
  if (folderName) {
    var folders = Notes.folders();
    for (var i = 0; i < folders.length; i++) {
      if (String(folders[i].name() || "").toLowerCase() === folderName.toLowerCase()) {
        targetFolder = folders[i];
        break;
      }
    }
  }
  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  var htmlBody = "<div><h1>" + escapeHtml(title) + "</h1><p>" + escapeHtml(bodyText).replace(/\\n/g, "<br/>") + "</p></div>";
  var note = Notes.Note({ body: htmlBody });
  targetFolder.notes.push(note);
  return JSON.stringify({
    id: String(note.id()),
    title: title,
    folder: String(targetFolder.name() || "Notes"),
    snippet: bodyText.slice(0, 280),
    createdAt: new Date().toISOString()
  });
})();
`.trim();
}

export function buildListRemindersJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var listFilter = String(req.listName || "").trim().toLowerCase();
  var query = String(req.query || "").trim().toLowerCase();
  var includeCompleted = Boolean(req.includeCompleted);
  var limit = Math.max(1, Math.min(60, Number(req.limit) || 25));
  var Reminders = Application("Reminders");
  var lists = Reminders.lists();
  var items = [];
  for (var l = 0; l < lists.length && items.length < limit; l++) {
    var lName = String(lists[l].name() || "Reminders");
    if (listFilter && lName.toLowerCase().indexOf(listFilter) === -1) continue;
    var rems = includeCompleted
      ? lists[l].reminders()
      : lists[l].reminders.whose({ completed: false })();
    for (var i = 0; i < rems.length && items.length < limit; i++) {
      var r = rems[i];
      var title = String(r.name() || "");
      var notes = String(r.body() || "");
      if (query && title.toLowerCase().indexOf(query) === -1 && notes.toLowerCase().indexOf(query) === -1) {
        continue;
      }
      var due = r.dueDate();
      items.push({
        id: String(r.id()),
        listName: lName,
        title: title.slice(0, 200),
        notes: notes.slice(0, 400),
        completed: Boolean(r.completed()),
        dueDate: due ? due.toISOString() : "",
        priority: Number(r.priority() || 0)
      });
    }
  }
  return JSON.stringify({ items: items });
})();
`.trim();
}

export function buildCreateReminderJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var title = String(req.title || "").trim();
  var notes = String(req.notes || "");
  var listName = String(req.listName || "").trim();
  var dueIso = String(req.dueDate || "").trim();
  var priority = Number(req.priority || 0);
  var Reminders = Application("Reminders");
  var targetList = Reminders.defaultList();
  if (listName) {
    var lists = Reminders.lists();
    for (var i = 0; i < lists.length; i++) {
      if (String(lists[i].name() || "").toLowerCase() === listName.toLowerCase()) {
        targetList = lists[i];
        break;
      }
    }
  }
  var props = { name: title };
  if (notes) props.body = notes;
  if (dueIso) props.dueDate = new Date(dueIso);
  if (priority > 0) props.priority = priority;
  var reminder = Reminders.Reminder(props);
  targetList.reminders.push(reminder);
  return JSON.stringify({
    id: String(reminder.id()),
    listName: String(targetList.name() || "Reminders"),
    title: title,
    notes: notes,
    completed: false,
    dueDate: dueIso || "",
    priority: priority
  });
})();
`.trim();
}

export function buildListCalendarEventsJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var days = Math.max(1, Math.min(60, Number(req.days) || 7));
  var calFilter = String(req.calendarName || "").trim().toLowerCase();
  var query = String(req.query || "").trim().toLowerCase();
  var limit = Math.max(1, Math.min(80, Number(req.limit) || 40));
  var Calendar = Application("Calendar");
  var now = new Date();
  var end = new Date(now.getTime() + days * 86400000);
  var cals = Calendar.calendars();
  var items = [];
  for (var c = 0; c < cals.length && items.length < limit; c++) {
    var cName = String(cals[c].name() || "Calendar");
    if (calFilter && cName.toLowerCase().indexOf(calFilter) === -1) continue;
    var events = cals[c].events.whose({
      _and: [
        { startDate: { _greaterThanEquals: now } },
        { startDate: { _lessThanEquals: end } }
      ]
    })();
    for (var i = 0; i < events.length && items.length < limit; i++) {
      var ev = events[i];
      var title = String(ev.summary() || "(Untitled)");
      var loc = String(ev.location() || "");
      var desc = String(ev.description() || "");
      if (
        query &&
        title.toLowerCase().indexOf(query) === -1 &&
        loc.toLowerCase().indexOf(query) === -1 &&
        desc.toLowerCase().indexOf(query) === -1
      ) {
        continue;
      }
      items.push({
        id: String(ev.uid() || (c + "-" + i)),
        calendar: cName,
        title: title.slice(0, 200),
        start: ev.startDate() ? ev.startDate().toISOString() : "",
        end: ev.endDate() ? ev.endDate().toISOString() : "",
        location: loc.slice(0, 200),
        notes: desc.slice(0, 400),
        allDay: Boolean(ev.alldayEvent())
      });
    }
  }
  return JSON.stringify({ items: items, days: days });
})();
`.trim();
}

export function buildSearchMailJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var query = String(req.query || "").trim().toLowerCase();
  var limit = Math.max(1, Math.min(40, Number(req.limit) || 15));
  var Mail = Application("Mail");
  var inbox = Mail.inbox();
  var msgs = inbox.messages();
  var items = [];
  var scanCap = Math.min(msgs.length, 200);
  for (var i = 0; i < scanCap && items.length < limit; i++) {
    var m = msgs[i];
    var subject = String(m.subject() || "(No Subject)");
    var sender = String(m.sender() || "unknown");
    var bodyPreview = query ? String(m.content() || "").slice(0, 1200) : "";
    if (
      query &&
      subject.toLowerCase().indexOf(query) === -1 &&
      sender.toLowerCase().indexOf(query) === -1 &&
      bodyPreview.toLowerCase().indexOf(query) === -1
    ) {
      continue;
    }
    items.push({
      id: String(m.id()),
      mailbox: "INBOX",
      subject: subject.slice(0, 200),
      from: sender.slice(0, 180),
      date: m.dateReceived() ? m.dateReceived().toISOString() : "",
      read: Boolean(m.readStatus()),
      snippet: bodyPreview.replace(/\\s+/g, " ").trim().slice(0, 240)
    });
  }
  return JSON.stringify({ items: items });
})();
`.trim();
}

/**
 * Local-only Apple Mail draft script: opens an editable compose draft (`visible: true`)
 * and NEVER calls `msg.send()`.
 */
export function buildCreateMailDraftJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var Mail = Application("Mail");
  var msg = Mail.OutgoingMessage({
    subject: String(req.subject || ""),
    content: String(req.body || ""),
    visible: true
  });
  Mail.outgoingMessages.push(msg);
  var toList = Array.isArray(req.to) ? req.to : [];
  for (var i = 0; i < toList.length; i++) {
    msg.toRecipients.push(Mail.Recipient({ address: String(toList[i]) }));
  }
  var ccList = Array.isArray(req.cc) ? req.cc : [];
  for (var j = 0; j < ccList.length; j++) {
    msg.ccRecipients.push(Mail.Recipient({ address: String(ccList[j]) }));
  }
  var bccList = Array.isArray(req.bcc) ? req.bcc : [];
  for (var k = 0; k < bccList.length; k++) {
    msg.bccRecipients.push(Mail.Recipient({ address: String(bccList[k]) }));
  }
  Mail.activate();
  return JSON.stringify({ created: true, openedInMailApp: true });
})();
`.trim();
}

/**
 * Direct Apple Mail send script: ONLY invoked after `OutboundConfirmationGate` approval!
 */
export function buildSendMailJxaScript(): string {
  return `
${JXA_READ_STDIN_HELPER}
(function () {
  var req = readStdinPayload();
  var Mail = Application("Mail");
  var msg = Mail.OutgoingMessage({
    subject: String(req.subject || ""),
    content: String(req.body || ""),
    visible: false
  });
  Mail.outgoingMessages.push(msg);
  var toList = Array.isArray(req.to) ? req.to : [];
  for (var i = 0; i < toList.length; i++) {
    msg.toRecipients.push(Mail.Recipient({ address: String(toList[i]) }));
  }
  var ccList = Array.isArray(req.cc) ? req.cc : [];
  for (var j = 0; j < ccList.length; j++) {
    msg.ccRecipients.push(Mail.Recipient({ address: String(ccList[j]) }));
  }
  var bccList = Array.isArray(req.bcc) ? req.bcc : [];
  for (var k = 0; k < bccList.length; k++) {
    msg.bccRecipients.push(Mail.Recipient({ address: String(bccList[k]) }));
  }
  msg.send();
  return JSON.stringify({ sent: true });
})();
`.trim();
}

function normalizeEmailList(input: string | readonly string[] | undefined): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : [input];
  const out: string[] = [];
  for (const entry of rawList) {
    for (const part of String(entry).split(/[,;]+/)) {
      const cleaned = part.trim();
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

export interface AppleProductivityOptions {
  platform?: NodeJS.Platform;
  runner?: NativeCommandRunner;
  confirmationGate?: OutboundConfirmationGate;
  now?: () => number;
}

/**
 * Unified adapter for macOS Notes, Reminders, Calendar, and Mail.
 */
export class AppleProductivityAdapter {
  private readonly platform: NodeJS.Platform;
  private readonly runner: NativeCommandRunner;
  private readonly gate: OutboundConfirmationGate;
  private readonly now: () => number;

  constructor(opts: AppleProductivityOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.runner = opts.runner ?? defaultNativeCommandRunner;
    this.gate = opts.confirmationGate ?? defaultOutboundConfirmationGate;
    this.now = opts.now ?? (() => Date.now());
  }

  // ---- Notes ----
  public async searchNotes(
    opts: { query?: string; folder?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<
    | { ok: true; app: "notes"; items: AppleNoteRecord[]; total: number }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Notes", this.platform);
    }
    const res = await runJxaJson<{ items?: AppleNoteRecord[] }>(
      this.runner,
      "Notes",
      buildSearchNotesJxaScript(),
      {
        query: opts.query ?? "",
        folder: opts.folder ?? "",
        limit: opts.limit ?? 20,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    const items = res.data.items ?? [];
    return { ok: true, app: "notes", items, total: items.length };
  }

  public async createNote(opts: {
    title: string;
    body: string;
    folder?: string;
    signal?: AbortSignal;
  }): Promise<
    { ok: true; app: "notes"; note: AppleNoteRecord } | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Notes", this.platform);
    }
    const title = (opts.title ?? "").trim();
    const body = (opts.body ?? "").trim();
    if (!title || !body) {
      return {
        ok: false,
        status: "invalid_input",
        message: "Both title and body are required to create a Note.",
        messageZh: "创建备忘录需要提供标题与正文内容。",
      };
    }
    const res = await runJxaJson<AppleNoteRecord>(
      this.runner,
      "Notes",
      buildCreateNoteJxaScript(),
      { title, body, folder: opts.folder ?? "" },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    return { ok: true, app: "notes", note: res.data };
  }

  // ---- Reminders ----
  public async listReminders(
    opts: {
      listName?: string;
      query?: string;
      includeCompleted?: boolean;
      limit?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<
    | { ok: true; app: "reminders"; items: AppleReminderRecord[]; total: number }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Reminders", this.platform);
    }
    const res = await runJxaJson<{ items?: AppleReminderRecord[] }>(
      this.runner,
      "Reminders",
      buildListRemindersJxaScript(),
      {
        listName: opts.listName ?? "",
        query: opts.query ?? "",
        includeCompleted: opts.includeCompleted ?? false,
        limit: opts.limit ?? 25,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    const items = res.data.items ?? [];
    return { ok: true, app: "reminders", items, total: items.length };
  }

  public async createReminder(opts: {
    title: string;
    notes?: string;
    listName?: string;
    dueDate?: string;
    priority?: number;
    signal?: AbortSignal;
  }): Promise<
    | { ok: true; app: "reminders"; reminder: AppleReminderRecord }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Reminders", this.platform);
    }
    const title = (opts.title ?? "").trim();
    if (!title) {
      return {
        ok: false,
        status: "invalid_input",
        message: "Reminder title is required.",
        messageZh: "新建提醒事项必须提供标题。",
      };
    }
    let normalizedDueDate = "";
    if (opts.dueDate?.trim()) {
      const parsed = new Date(opts.dueDate.trim());
      if (Number.isNaN(parsed.getTime())) {
        return {
          ok: false,
          status: "invalid_input",
          message: `Invalid dueDate "${opts.dueDate}". Provide a valid ISO-8601 date string.`,
          messageZh: `截止时间 "${opts.dueDate}" 格式无效，请提供标准 ISO 日期时间。`,
        };
      }
      normalizedDueDate = parsed.toISOString();
    }
    const res = await runJxaJson<AppleReminderRecord>(
      this.runner,
      "Reminders",
      buildCreateReminderJxaScript(),
      {
        title,
        notes: opts.notes ?? "",
        listName: opts.listName ?? "",
        dueDate: normalizedDueDate,
        priority: opts.priority ?? 0,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    return { ok: true, app: "reminders", reminder: res.data };
  }

  // ---- Calendar ----
  public async listCalendarEvents(
    opts: {
      days?: number;
      calendarName?: string;
      query?: string;
      limit?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<
    | {
        ok: true;
        app: "calendar";
        days: number;
        items: AppleCalendarEventRecord[];
        total: number;
      }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Calendar", this.platform);
    }
    const days = Math.max(1, Math.min(60, Math.trunc(opts.days ?? 7)));
    const res = await runJxaJson<{
      items?: AppleCalendarEventRecord[];
      days?: number;
    }>(
      this.runner,
      "Calendar",
      buildListCalendarEventsJxaScript(),
      {
        days,
        calendarName: opts.calendarName ?? "",
        query: opts.query ?? "",
        limit: opts.limit ?? 40,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    const items = res.data.items ?? [];
    return { ok: true, app: "calendar", days, items, total: items.length };
  }

  // ---- Mail ----
  public async searchMail(
    opts: { query?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<
    | { ok: true; app: "mail"; items: AppleMailSummaryRecord[]; total: number }
    | NativeBridgeFailure
  > {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Mail", this.platform);
    }
    const res = await runJxaJson<{ items?: AppleMailSummaryRecord[] }>(
      this.runner,
      "Mail",
      buildSearchMailJxaScript(),
      {
        query: opts.query ?? "",
        limit: opts.limit ?? 15,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;
    const items = res.data.items ?? [];
    return { ok: true, app: "mail", items, total: items.length };
  }

  /**
   * Creates a local compose draft in Apple Mail (NEVER sends automatically).
   * Exempt from outbound send confirmation.
   */
  public async createMailDraft(opts: {
    to: string | readonly string[];
    cc?: string | readonly string[];
    bcc?: string | readonly string[];
    subject: string;
    body: string;
    signal?: AbortSignal;
  }): Promise<AppleMailDraftCreatedResult | NativeBridgeFailure> {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Mail", this.platform);
    }
    const to = normalizeEmailList(opts.to);
    const cc = normalizeEmailList(opts.cc);
    const bcc = normalizeEmailList(opts.bcc);
    const subject = (opts.subject ?? "").trim();
    const body = (opts.body ?? "").trim();
    if (to.length === 0 || !subject || !body) {
      return {
        ok: false,
        status: "invalid_input",
        message: "Creating a Mail draft requires recipient(s), subject, and body.",
        messageZh: "创建邮件草稿需要填写收件人、主题和正文。",
      };
    }

    const res = await runJxaJson<{ created?: boolean; openedInMailApp?: boolean }>(
      this.runner,
      "Mail",
      buildCreateMailDraftJxaScript(),
      { to, cc, bcc, subject, body },
      { signal: opts.signal },
    );
    if (!res.ok) return res;

    return {
      ok: true,
      status: "draft_created",
      requiresConfirmation: false,
      platform: "apple_mail",
      to,
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
      subject,
      draftContent: body,
      openedInMailApp: Boolean(res.data.openedInMailApp ?? true),
    };
  }

  /**
   * Direct Apple Mail send — ALWAYS gated by Recipient Guard + Terminal Confirmation Gate.
   * Never calls `osascript` / `msg.send()` until explicitly confirmed!
   */
  public async sendMail(opts: {
    to: string | readonly string[];
    toDisplayName?: string;
    cc?: string | readonly string[];
    bcc?: string | readonly string[];
    subject: string;
    body: string;
    confirmed?: boolean;
    confirmationToken?: string;
    candidateRecipients?: readonly RecipientCandidate[];
    signal?: AbortSignal;
  }): Promise<NativeOutboundResult> {
    if (!isMacOsPlatform(this.platform)) {
      return makePlatformNotSupported("Apple Mail", this.platform);
    }

    const to = normalizeEmailList(opts.to);
    const cc = normalizeEmailList(opts.cc);
    const bcc = normalizeEmailList(opts.bcc);
    const subject = (opts.subject ?? "").trim();
    const body = (opts.body ?? "").trim();
    if (to.length === 0 || !subject || !body) {
      return {
        ok: false,
        status: "invalid_input",
        message: "Sending Mail requires at least one recipient, subject, and body.",
        messageZh: "发送邮件需要填写收件人、主题与正文内容。",
      };
    }

    const recipientId = to.join(", ");
    const recipientDisplayName = opts.toDisplayName?.trim() || recipientId;
    const channelOrThreadName =
      cc.length > 0 ? `Apple Mail (CC: ${cc.join(", ")})` : "Apple Mail";

    const decision = this.gate.evaluate({
      platform: "apple_mail",
      action: "send_mail",
      recipientId,
      recipientDisplayName,
      channelOrThreadName,
      subject,
      draftContent: body,
      confirmed: opts.confirmed,
      confirmationToken: opts.confirmationToken,
      candidateRecipients: opts.candidateRecipients,
    });

    if (!decision.allowed) {
      return decision.receipt;
    }

    const res = await runJxaJson<{ sent?: boolean }>(
      this.runner,
      "Mail",
      buildSendMailJxaScript(),
      {
        to,
        cc,
        bcc,
        subject: decision.finalSubject ?? subject,
        body: decision.finalDraftContent,
      },
      { signal: opts.signal },
    );
    if (!res.ok) return res;

    return {
      ok: true,
      status: "sent",
      requiresConfirmation: false,
      platform: "apple_mail",
      recipientId: decision.verifiedRecipientId,
      recipientDisplayName: decision.verifiedRecipientDisplayName,
      channelOrThreadName: decision.verifiedChannelOrThreadName,
      draftContent: decision.finalDraftContent,
      sentAt: new Date(this.now()).toISOString(),
      raw: res.data,
    };
  }
}
