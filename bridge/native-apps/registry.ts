import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import type { PluginMethodSpec } from "../../src/servicePluginTypes.ts";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
  ExecutionPolicySettings,
} from "../executionPolicy.ts";
import type { ConnectorPluginDescriptor } from "../im-connectors/registry.ts";
import { ImConnectorError, type RecipientCandidate } from "../im-connectors/types.ts";
import { AppleNativeBridge, type AppleNativeBridgeOptions } from "./bridge.ts";
import { classifyShortcutRisk } from "./shortcuts.ts";

const M_READ = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({
  name,
  label,
  labelZh,
  mode: "read",
  description,
  argKeys,
});

const M_WRITE = (
  name: string,
  label: string,
  labelZh: string,
  description: string,
  argKeys: readonly string[],
): PluginMethodSpec => ({
  name,
  label,
  labelZh,
  mode: "write",
  description,
  argKeys,
});

/**
 * Service Market plugin descriptors for macOS native apps & Apple Shortcuts.
 */
export const NATIVE_APP_PLUGINS: readonly ConnectorPluginDescriptor[] = [
  {
    id: "apple-imessage",
    name: "Apple iMessage",
    nameZh: "Apple 信息 (iMessage)",
    description:
      "macOS read-only chat.db search with friendly Full Disk Access guidance, local drafting, and confirmation-gated JXA sending.",
    descriptionZh:
      "macOS 本机只读检索信息历史（自动探测完全磁盘访问权限并给出引导）、拟定草稿及经终局确认后发送 iMessage",
    category: "collaboration",
    region: "global",
    authMode: "local_os",
    defaultEnabled: false,
    brandDomain: "icloud.com",
    iconKey: "message-circle",
    license: "MIT",
    methods: [
      M_READ("probe_access", "Check Disk Access", "权限探测", "Check read-only access to ~/Library/Messages/chat.db", []),
      M_READ("search_messages", "Search iMessage", "检索信息", "Search recent iMessages by contact or keyword (read-only)", ["query", "contact", "limit", "sinceDays"]),
      M_READ("draft_message", "Draft iMessage", "拟定草稿", "Create local iMessage draft without sending", ["recipient", "recipientDisplayName", "text", "service"]),
      M_WRITE("send_message", "Send iMessage", "发送信息", "Send iMessage/SMS via JXA (requires recipient guard + confirmation)", ["recipient", "recipientDisplayName", "text", "service", "confirmed", "confirmationToken"]),
    ],
    configFields: [],
    keywords: ["imessage", "messages", "sms", "苹果信息", "发短信", "发信息", "macos"],
  },
  {
    id: "apple-productivity",
    name: "Apple Notes, Reminders, Calendar & Mail",
    nameZh: "Apple 备忘录 / 提醒 / 日历 / 邮件",
    description:
      "Zero-dependency macOS native productivity bridge via stdin-safe JXA: search & create Notes/Reminders, query Calendar, search Mail, open local Mail drafts, and send Mail with confirmation.",
    descriptionZh:
      "零重依赖 macOS 原生生产力套件：检索与新建备忘录、管理带截止时间提醒事项、查看近期日程、检索邮件、创建本地邮件草稿及经终局确认后发送邮件",
    category: "mail-calendar",
    region: "global",
    authMode: "local_os",
    defaultEnabled: false,
    brandDomain: "icloud.com",
    iconKey: "calendar-days",
    license: "MIT",
    methods: [
      M_READ("search_notes", "Search Notes", "搜索备忘录", "Search Apple Notes by keyword or folder", ["query", "folder", "limit"]),
      M_READ("create_note", "Create Note", "新建备忘录", "Create a local Apple Note", ["title", "body", "folder"]),
      M_READ("list_reminders", "List Reminders", "查询提醒事项", "List Apple Reminders", ["listName", "query", "includeCompleted", "limit"]),
      M_READ("create_reminder", "Create Reminder", "新建提醒事项", "Create a reminder with optional ISO due date", ["title", "notes", "listName", "dueDate", "priority"]),
      M_READ("list_calendar_events", "List Events", "近期日程", "Query upcoming Apple Calendar events", ["days", "calendarName", "query", "limit"]),
      M_READ("search_mail", "Search Mail", "检索邮件", "Search recent Apple Mail inbox messages", ["query", "limit"]),
      M_READ("create_mail_draft", "Create Mail Draft", "创建邮件草稿", "Open a local editable Mail draft without sending", ["to", "cc", "bcc", "subject", "body"]),
      M_WRITE("send_mail", "Send Mail", "发送系统邮件", "Send email via Apple Mail (requires recipient guard + confirmation)", ["to", "toDisplayName", "cc", "bcc", "subject", "body", "confirmed", "confirmationToken"]),
    ],
    configFields: [],
    keywords: [
      "apple notes",
      "reminders",
      "calendar",
      "apple mail",
      "备忘录",
      "提醒事项",
      "日历",
      "日程",
      "邮件草稿",
      "macos",
    ],
  },
  {
    id: "apple-shortcuts",
    name: "Apple Shortcuts",
    nameZh: "Apple 快捷指令",
    description:
      "Discover and invoke installed macOS Shortcuts via the native `shortcuts` CLI with mandatory confirmation for outbound or unverified shortcuts.",
    descriptionZh:
      "通过系统 shortcuts CLI 发现并调用用户本机快捷指令，高敏或未知快捷指令强制终局确认",
    category: "developer-custom",
    region: "global",
    authMode: "local_os",
    defaultEnabled: false,
    brandDomain: "apple.com",
    iconKey: "zap",
    license: "MIT",
    methods: [
      M_READ("list_shortcuts", "List Shortcuts", "快捷指令列表", "List installed macOS Shortcuts", ["folder", "showIdentifiers"]),
      M_WRITE("run_shortcut", "Run Shortcut", "运行快捷指令", "Execute a macOS Shortcut (confirmation required for outbound/unverified shortcuts)", ["name", "inputText", "outputType", "highRiskOutbound", "confirmed", "confirmationToken"]),
    ],
    configFields: [],
    keywords: ["shortcuts", "快捷指令", "自动化", "apple shortcuts", "macos"],
  },
];

const NATIVE_READ_OR_LOCAL_DRAFT_TOOLS = new Set([
  "apple_native.probe_capabilities",
  "apple_imessage.probe_access",
  "apple_imessage.search_messages",
  "apple_imessage.draft_message",
  "apple_notes.search_notes",
  "apple_reminders.list_reminders",
  "apple_calendar.list_events",
  "apple_mail.search_mail",
  "apple_mail.create_draft",
  "apple_shortcuts.list_shortcuts",
]);

const NATIVE_SCOPED_LOCAL_CREATE_TOOLS = new Set([
  "apple_notes.create_note",
  "apple_reminders.create_reminder",
]);

const NATIVE_CONFIRM_OUTBOUND_TOOLS = new Set([
  "apple_imessage.send_message",
  "apple_mail.send_mail",
]);

/**
 * Execution policy classifier pluggable into `registerExecutionPolicyClassifier`
 * (`bridge/executionPolicy.ts`).
 */
export function classifyNativeAppAction(
  req: ActionClassificationRequest,
  _settings?: ExecutionPolicySettings,
): ActionPolicyVerdict | null {
  const tool = (req.toolName ?? "").trim();
  if (
    !tool.startsWith("apple_native.") &&
    !tool.startsWith("apple_imessage.") &&
    !tool.startsWith("apple_notes.") &&
    !tool.startsWith("apple_reminders.") &&
    !tool.startsWith("apple_calendar.") &&
    !tool.startsWith("apple_mail.") &&
    !tool.startsWith("apple_shortcuts.")
  ) {
    return null;
  }

  if (NATIVE_READ_OR_LOCAL_DRAFT_TOOLS.has(tool)) {
    return {
      tier: 0,
      decision: "auto",
      family: "read",
      actionKind: tool,
      riskLevel: "low",
      reason:
        "Read-only macOS native query or local-only draft creation allowed automatically (Tier 0).",
      requiresApproval: false,
    };
  }

  if (NATIVE_SCOPED_LOCAL_CREATE_TOOLS.has(tool)) {
    return {
      tier: 1,
      decision: "scoped",
      family: "plugin",
      actionKind: tool,
      riskLevel: "normal",
      reason:
        "Local macOS Note/Reminder creation has no external recipient delivery (Tier 1).",
      requiresApproval: false,
    };
  }

  if (tool === "apple_shortcuts.run_shortcut") {
    const shortcutName =
      typeof req.args?.name === "string" ? req.args.name : "";
    const highRiskFlag = req.args?.highRiskOutbound === true;
    const risk = classifyShortcutRisk(shortcutName, {
      highRiskOutbound: highRiskFlag,
    });
    return {
      tier: 2,
      decision: "confirm",
      family: "plugin",
      actionKind: tool,
      riskLevel: risk.riskLevel === "high_risk_outbound" ? "high" : "normal",
      reason:
        risk.reason ||
        "Running a macOS Shortcut requires confirmation to prevent unintended outbound actions (Tier 2).",
      requiresApproval: true,
    };
  }

  if (NATIVE_CONFIRM_OUTBOUND_TOOLS.has(tool) || tool.includes("send")) {
    return {
      tier: 2,
      decision: "confirm",
      family: "plugin",
      actionKind: tool,
      riskLevel: "high",
      reason:
        "Outbound iMessage / Apple Mail delivery requires explicit recipient verification and human confirmation (Tier 2).",
      requiresApproval: true,
    };
  }

  return {
    tier: 2,
    decision: "confirm",
    family: "plugin",
    actionKind: tool,
    riskLevel: "high",
    reason: "Unrecognized macOS native app action defaults to Tier 2 confirmation.",
    requiresApproval: true,
  };
}

export interface NativeAppsExecutor {
  readonly bridge: AppleNativeBridge;
  readonly listToolNames: () => string[];
  readonly execute: (
    toolName: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>;
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function asStringOrArray(v: unknown): string | string[] | undefined {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string");
  }
  return undefined;
}

function asCandidates(v: unknown): RecipientCandidate[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RecipientCandidate[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id === "string" && typeof obj.displayName === "string") {
      out.push({
        id: obj.id,
        displayName: obj.displayName,
        ...(typeof obj.hint === "string" ? { hint: obj.hint } : {}),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function createNativeAppsExecutor(
  opts: AppleNativeBridgeOptions | AppleNativeBridge = {},
): NativeAppsExecutor {
  const bridge =
    opts instanceof AppleNativeBridge ? opts : new AppleNativeBridge(opts);

  const toolNames = [
    ...NATIVE_READ_OR_LOCAL_DRAFT_TOOLS,
    ...NATIVE_SCOPED_LOCAL_CREATE_TOOLS,
    ...NATIVE_CONFIRM_OUTBOUND_TOOLS,
    "apple_shortcuts.run_shortcut",
  ];

  async function execute(
    toolName: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (toolName.trim()) {
      case "apple_native.probe_capabilities":
        return bridge.probeCapabilities({
          includeIMessageProbe: asBool(args.includeIMessageProbe),
        });

      // ---- iMessage ----
      case "apple_imessage.probe_access":
        return bridge.imessage.probeAccess();
      case "apple_imessage.search_messages":
        return bridge.imessage.searchMessages({
          query: asStr(args.query),
          contact: asStr(args.contact),
          limit: asNum(args.limit),
          sinceDays: asNum(args.sinceDays),
        });
      case "apple_imessage.draft_message":
        return bridge.imessage.draftMessage({
          recipient: asStr(args.recipient) ?? "",
          recipientDisplayName: asStr(args.recipientDisplayName),
          text: asStr(args.text) ?? "",
          service: args.service === "SMS" ? "SMS" : "iMessage",
          candidateRecipients: asCandidates(args.candidateRecipients),
        });
      case "apple_imessage.send_message":
        return await bridge.imessage.sendMessage({
          recipient: asStr(args.recipient) ?? "",
          recipientDisplayName: asStr(args.recipientDisplayName),
          text: asStr(args.text) ?? "",
          service: args.service === "SMS" ? "SMS" : "iMessage",
          confirmed: asBool(args.confirmed),
          confirmationToken: asStr(args.confirmationToken),
          candidateRecipients: asCandidates(args.candidateRecipients),
          signal,
        });

      // ---- Notes ----
      case "apple_notes.search_notes":
        return await bridge.productivity.searchNotes({
          query: asStr(args.query),
          folder: asStr(args.folder),
          limit: asNum(args.limit),
          signal,
        });
      case "apple_notes.create_note":
        return await bridge.productivity.createNote({
          title: asStr(args.title) ?? "",
          body: asStr(args.body) ?? "",
          folder: asStr(args.folder),
          signal,
        });

      // ---- Reminders ----
      case "apple_reminders.list_reminders":
        return await bridge.productivity.listReminders({
          listName: asStr(args.listName),
          query: asStr(args.query),
          includeCompleted: asBool(args.includeCompleted),
          limit: asNum(args.limit),
          signal,
        });
      case "apple_reminders.create_reminder":
        return await bridge.productivity.createReminder({
          title: asStr(args.title) ?? "",
          notes: asStr(args.notes),
          listName: asStr(args.listName),
          dueDate: asStr(args.dueDate),
          priority: asNum(args.priority),
          signal,
        });

      // ---- Calendar ----
      case "apple_calendar.list_events":
        return await bridge.productivity.listCalendarEvents({
          days: asNum(args.days),
          calendarName: asStr(args.calendarName),
          query: asStr(args.query),
          limit: asNum(args.limit),
          signal,
        });

      // ---- Mail ----
      case "apple_mail.search_mail":
        return await bridge.productivity.searchMail({
          query: asStr(args.query),
          limit: asNum(args.limit),
          signal,
        });
      case "apple_mail.create_draft":
        return await bridge.productivity.createMailDraft({
          to: asStringOrArray(args.to) ?? "",
          cc: asStringOrArray(args.cc),
          bcc: asStringOrArray(args.bcc),
          subject: asStr(args.subject) ?? "",
          body: asStr(args.body) ?? "",
          signal,
        });
      case "apple_mail.send_mail":
        return await bridge.productivity.sendMail({
          to: asStringOrArray(args.to) ?? "",
          toDisplayName: asStr(args.toDisplayName),
          cc: asStringOrArray(args.cc),
          bcc: asStringOrArray(args.bcc),
          subject: asStr(args.subject) ?? "",
          body: asStr(args.body) ?? "",
          confirmed: asBool(args.confirmed),
          confirmationToken: asStr(args.confirmationToken),
          candidateRecipients: asCandidates(args.candidateRecipients),
          signal,
        });

      // ---- Shortcuts ----
      case "apple_shortcuts.list_shortcuts":
        return await bridge.shortcuts.listShortcuts({
          folder: asStr(args.folder),
          showIdentifiers: asBool(args.showIdentifiers),
          signal,
        });
      case "apple_shortcuts.run_shortcut":
        return await bridge.shortcuts.runShortcut({
          name: asStr(args.name) ?? "",
          inputText: typeof args.inputText === "string" ? args.inputText : undefined,
          outputType: asStr(args.outputType),
          highRiskOutbound: asBool(args.highRiskOutbound),
          recipientHint: asStr(args.recipientHint),
          confirmed: asBool(args.confirmed),
          confirmationToken: asStr(args.confirmationToken),
          signal,
        });

      default:
        throw new ImConnectorError(
          "invalid_input",
          `Unsupported native app tool "${toolName}".`,
          400,
        );
    }
  }

  return {
    bridge,
    listToolNames: () => [...toolNames],
    execute,
  };
}

/**
 * Registers macOS native app & Shortcuts tools onto an `@modelcontextprotocol/sdk` `McpServer`.
 */
export function registerNativeAppMcpTools(
  server: McpServer,
  opts: AppleNativeBridgeOptions | AppleNativeBridge = {},
): NativeAppsExecutor {
  const executor = createNativeAppsExecutor(opts);

  const ok = (data: unknown) => {
    const record =
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : { result: data };
    return {
      content: [{ type: "text" as const, text: JSON.stringify(record) }],
      structuredContent: record,
    };
  };

  server.registerTool(
    "apple_imessage_search",
    {
      description:
        "Search macOS iMessage history in read-only mode (returns Full Disk Access guide if not granted).",
      inputSchema: {
        query: z.string().optional(),
        contact: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        sinceDays: z.number().int().min(1).max(365).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_imessage.search_messages", args, extra.signal)),
  );

  server.registerTool(
    "apple_imessage_send",
    {
      description:
        "Send an iMessage/SMS via macOS Messages.app. Strictly returns a confirmation receipt until confirmed/confirmationToken is verified.",
      inputSchema: {
        recipient: z.string().min(1),
        recipientDisplayName: z.string().optional(),
        text: z.string().min(1),
        service: z.enum(["iMessage", "SMS"]).optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_imessage.send_message", args, extra.signal)),
  );

  server.registerTool(
    "apple_notes_search",
    {
      description: "Search macOS Apple Notes (read-only).",
      inputSchema: {
        query: z.string().optional(),
        folder: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_notes.search_notes", args, extra.signal)),
  );

  server.registerTool(
    "apple_notes_create",
    {
      description: "Create a local Apple Note on macOS.",
      inputSchema: {
        title: z.string().min(1),
        body: z.string().min(1),
        folder: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_notes.create_note", args, extra.signal)),
  );

  server.registerTool(
    "apple_reminders_list",
    {
      description: "List macOS Apple Reminders (read-only).",
      inputSchema: {
        listName: z.string().optional(),
        query: z.string().optional(),
        includeCompleted: z.boolean().optional(),
        limit: z.number().int().min(1).max(60).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_reminders.list_reminders", args, extra.signal)),
  );

  server.registerTool(
    "apple_reminders_create",
    {
      description: "Create a macOS Apple Reminder with optional ISO dueDate.",
      inputSchema: {
        title: z.string().min(1),
        notes: z.string().optional(),
        listName: z.string().optional(),
        dueDate: z.string().optional(),
        priority: z.number().int().min(0).max(9).optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_reminders.create_reminder", args, extra.signal)),
  );

  server.registerTool(
    "apple_calendar_list_events",
    {
      description: "List upcoming macOS Apple Calendar events (read-only).",
      inputSchema: {
        days: z.number().int().min(1).max(60).optional(),
        calendarName: z.string().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(80).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_calendar.list_events", args, extra.signal)),
  );

  server.registerTool(
    "apple_mail_search",
    {
      description: "Search recent macOS Apple Mail inbox messages (read-only).",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(1).max(40).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_mail.search_mail", args, extra.signal)),
  );

  server.registerTool(
    "apple_mail_create_draft",
    {
      description: "Create a local editable Apple Mail compose draft without sending.",
      inputSchema: {
        to: z.union([z.string(), z.array(z.string())]),
        cc: z.union([z.string(), z.array(z.string())]).optional(),
        bcc: z.union([z.string(), z.array(z.string())]).optional(),
        subject: z.string().min(1),
        body: z.string().min(1),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_mail.create_draft", args, extra.signal)),
  );

  server.registerTool(
    "apple_mail_send",
    {
      description:
        "Send email via macOS Apple Mail. Strictly returns a confirmation receipt until confirmed/confirmationToken is verified.",
      inputSchema: {
        to: z.union([z.string(), z.array(z.string())]),
        toDisplayName: z.string().optional(),
        cc: z.union([z.string(), z.array(z.string())]).optional(),
        bcc: z.union([z.string(), z.array(z.string())]).optional(),
        subject: z.string().min(1),
        body: z.string().min(1),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_mail.send_mail", args, extra.signal)),
  );

  server.registerTool(
    "apple_shortcuts_list",
    {
      description: "List installed macOS Apple Shortcuts via `shortcuts list` (read-only).",
      inputSchema: {
        folder: z.string().optional(),
        showIdentifiers: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_shortcuts.list_shortcuts", args, extra.signal)),
  );

  server.registerTool(
    "apple_shortcuts_run",
    {
      description:
        "Run a macOS Apple Shortcut via `shortcuts run`. High-risk outbound and unverified shortcuts require confirmation.",
      inputSchema: {
        name: z.string().min(1),
        inputText: z.string().optional(),
        outputType: z.string().optional(),
        highRiskOutbound: z.boolean().optional(),
        recipientHint: z.string().optional(),
        confirmed: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    async (args, extra) =>
      ok(await executor.execute("apple_shortcuts.run_shortcut", args, extra.signal)),
  );

  return executor;
}
