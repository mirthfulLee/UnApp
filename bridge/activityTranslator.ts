import {
  sanitizeActivityChips,
  sanitizeActivityText,
  type ActivityStep,
  type ActivityStepKind,
  type ActivityStepStatus,
} from "../src/liveActivity.ts";

export function humanizeToolName(
  rawName: string,
  lang: "en" | "zh",
): { kind: ActivityStepKind; title: string } {
  const zh = lang === "zh";
  const lower = rawName.trim().toLowerCase();

  if (lower.includes("coding_session_start")) {
    return {
      kind: "tool",
      title: zh ? "启动独立开发子会话" : "Starting coding sub-session",
    };
  }
  if (lower.includes("coding_session_send")) {
    return {
      kind: "tool",
      title: zh ? "向开发子会话追加指令" : "Continuing coding sub-session",
    };
  }
  if (lower.includes("coding_session_inspect")) {
    return {
      kind: "file",
      title: zh ? "检视代码改动与 Diff" : "Inspecting code diff & session",
    };
  }
  if (lower.includes("coding_session_list")) {
    return {
      kind: "tool",
      title: zh ? "查询开发子会话列表" : "Listing coding sessions",
    };
  }
  if (lower.includes("coding_session_control") || lower.startsWith("coding_session.")) {
    return {
      kind: "tool",
      title: zh ? "控制开发子会话" : "Controlling coding session",
    };
  }
  if (lower.includes("computer_list_windows") || lower.includes("list_windows")) {
    return {
      kind: "computer_use",
      title: zh ? "列出桌面窗口" : "Listing desktop windows",
    };
  }
  if (lower.includes("computer_inspect") || lower.includes("inspect_window")) {
    return {
      kind: "computer_use",
      title: zh ? "检查窗口控件结构" : "Inspecting desktop window",
    };
  }
  if (lower.includes("computer_capture") || lower.includes("capture_window")) {
    return {
      kind: "computer_use",
      title: zh ? "捕获目标窗口画面" : "Capturing window preview",
    };
  }
  if (lower.includes("computer_use_match_skill") || lower.includes("match_skill")) {
    return {
      kind: "computer_use",
      title: zh ? "匹配应用操作策略" : "Matching App Skill guidance",
    };
  }
  if (lower.includes("computer_act") || lower.startsWith("computer_use.")) {
    return {
      kind: "computer_use",
      title: zh ? "执行桌面交互动作" : "Operating desktop window",
    };
  }
  if (lower.includes("agent_reach")) {
    return {
      kind: "research",
      title: zh ? "检查多平台快检通道" : "Checking fast content channels",
    };
  }
  if (lower.includes("xiaohongshu_note")) {
    return {
      kind: "tool",
      title: zh ? "准备小红书图文草稿" : "Preparing Xiaohongshu note draft",
    };
  }
  if (lower.includes("xiaohongshu")) {
    return {
      kind: "research",
      title: zh ? "检索小红书登录态笔记" : "Searching Xiaohongshu notes",
    };
  }
  if (lower.includes("ecommerce_cart") || lower.includes("checkout")) {
    return {
      kind: "tool",
      title: zh ? "核对商品规格与加购" : "Preparing cart / checkout preview",
    };
  }
  if (lower.includes("ecommerce")) {
    return {
      kind: "research",
      title: zh ? "比价与提取商品规格" : "Comparing product prices & specs",
    };
  }
  if (lower.includes("open_login") || lower.includes("browser_bridge")) {
    return {
      kind: "tool",
      title: zh ? "连接已登录浏览器" : "Connecting browser session",
    };
  }
  if (lower.includes("feishu") || lower.includes("slack") || lower.includes("telegram")) {
    return {
      kind: lower.includes("send") ? "tool" : "research",
      title: lower.includes("send")
        ? zh
          ? "准备外发办公消息"
          : "Preparing outbound IM message"
        : zh
          ? "检索办公聊天记录"
          : "Searching IM messages",
    };
  }
  if (
    lower.includes("apple_imessage") ||
    lower.includes("apple_notes") ||
    lower.includes("apple_reminders") ||
    lower.includes("apple_calendar") ||
    lower.includes("apple_mail") ||
    lower.includes("apple_shortcuts")
  ) {
    return {
      kind: "tool",
      title: zh ? "访问 Mac 原生应用" : "Accessing Mac native app",
    };
  }
  if (
    lower.includes("read") ||
    lower.includes("excerpt") ||
    lower.includes("cat") ||
    lower.includes("glob") ||
    lower.includes("list_files") ||
    lower.includes("workspace_summary") ||
    lower.includes("local_files")
  ) {
    return {
      kind: "file",
      title: zh ? "读取本地文件" : "Reading local files",
    };
  }
  if (
    lower.includes("write") ||
    lower.includes("edit") ||
    lower.includes("save_file") ||
    lower.includes("create_draft") ||
    lower.includes("append")
  ) {
    return {
      kind: "file",
      title: zh ? "准备本地文件内容" : "Preparing local file update",
    };
  }
  if (
    lower.includes("web") ||
    lower.includes("search") ||
    lower.includes("grep") ||
    lower.includes("social") ||
    lower.includes("guide") ||
    lower.includes("weather") ||
    lower.includes("map") ||
    lower.includes("arxiv") ||
    lower.includes("wiki")
  ) {
    return {
      kind: "research",
      title: zh ? "检索外部信息来源" : "Searching external sources",
    };
  }
  if (lower.includes("github") || lower.includes("issue") || lower.includes("pr")) {
    return {
      kind: "tool",
      title: zh ? "查询 GitHub 仓库信息" : "Querying GitHub repository",
    };
  }

  const clean = sanitizeActivityText(
    rawName.replace(/[._-]+/g, " ").replace(/\bmcp\b/gi, "").trim(),
    48,
  );
  return {
    kind: "tool",
    title: clean
      ? zh
        ? `调用工具：${clean}`
        : `Using ${clean}`
      : zh
        ? "调用工具"
        : "Running tool",
  };
}

function mapToolStatus(raw: unknown): ActivityStepStatus {
  const s = String(raw ?? "").toLowerCase();
  if (s === "completed" || s === "done" || s === "success" || s === "ok") {
    return "done";
  }
  if (s === "failed" || s === "error" || s === "declined") {
    return "error";
  }
  if (s === "waiting_approval" || s === "requires_approval") {
    return "waiting_approval";
  }
  if (s === "paused") return "paused";
  if (s === "takeover") return "takeover";
  return "running";
}

function extractSafeTargetDetail(
  obj: Record<string, unknown>,
  maxLen = 140,
): string | undefined {
  const candidates = [
    obj.summary,
    obj.detail,
    obj.title,
    obj.query,
    obj.path,
    obj.filePath,
    obj.app,
    obj.appName,
    obj.elementLabel,
    obj.command,
    obj.text,
  ];
  for (const c of candidates) {
    if (typeof c === "string") {
      const clean = sanitizeActivityText(c, maxLen);
      if (clean) return clean;
    }
  }
  if (obj.arguments && typeof obj.arguments === "object" && !Array.isArray(obj.arguments)) {
    return extractSafeTargetDetail(obj.arguments as Record<string, unknown>, maxLen);
  }
  if (obj.input && typeof obj.input === "object" && !Array.isArray(obj.input)) {
    return extractSafeTargetDetail(obj.input as Record<string, unknown>, maxLen);
  }
  return undefined;
}

/**
 * Translates a `codex app-server` JSON-RPC notification (`item/started`,
 * `item/completed`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`)
 * into a clean, sanitized `ActivityStep`, or returns `null` if non-actionable.
 */
export function translateCodexNotificationToActivityStep(
  method: string,
  params: Record<string, unknown>,
  lang: "en" | "zh",
  now = Date.now(),
): ActivityStep | null {
  const zh = lang === "zh";

  if (
    method === "item/reasoning/summaryTextDelta" ||
    method === "item/reasoning/textDelta"
  ) {
    const rawDelta =
      typeof params.delta === "string"
        ? params.delta
        : typeof params.text === "string"
          ? params.text
          : "";
    const digest = sanitizeActivityText(rawDelta, 120);
    if (!digest || digest.length < 4) return null;
    const itemId =
      typeof params.itemId === "string" && params.itemId.trim()
        ? `codex:reason:${params.itemId.trim().slice(0, 48)}`
        : "codex:reasoning";
    return {
      id: itemId,
      kind: "reasoning",
      title: zh ? "分析思路与方案规划" : "Reasoning through plan",
      status: "running",
      detail: digest,
      startedAt: now,
    };
  }

  if (method !== "item/started" && method !== "item/completed") {
    return null;
  }

  const item =
    params.item && typeof params.item === "object" && !Array.isArray(params.item)
      ? (params.item as Record<string, unknown>)
      : null;
  if (!item) return null;

  const itemType = String(item.type ?? "").trim();
  if (
    !itemType ||
    itemType === "userMessage" ||
    itemType === "agentMessage" ||
    itemType === "agent_message"
  ) {
    return null;
  }

  const rawId =
    typeof item.id === "string" && item.id.trim()
      ? item.id.trim().slice(0, 48)
      : itemType;
  const isCompleted = method === "item/completed";
  const status: ActivityStepStatus = isCompleted
    ? item.status
      ? mapToolStatus(item.status)
      : "done"
    : "running";

  if (itemType === "reasoning") {
    const summaryArr = Array.isArray(item.summary) ? item.summary : [];
    const firstSummary =
      typeof summaryArr[0] === "string"
        ? summaryArr[0]
        : summaryArr[0] &&
            typeof summaryArr[0] === "object" &&
            typeof (summaryArr[0] as { text?: unknown }).text === "string"
          ? String((summaryArr[0] as { text?: unknown }).text)
          : typeof item.text === "string"
            ? item.text
            : "";
    const detail = sanitizeActivityText(firstSummary, 140);
    return {
      id: `codex:reason:${rawId}`,
      kind: "reasoning",
      title: zh ? "分析思路与方案规划" : "Reasoning through plan",
      status,
      ...(detail ? { detail } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  if (itemType === "plan") {
    const detail = sanitizeActivityText(
      typeof item.text === "string" ? item.text : extractSafeTargetDetail(item),
      140,
    );
    return {
      id: `codex:plan:${rawId}`,
      kind: "plan",
      title: zh ? "制定执行计划" : "Planning execution steps",
      status,
      ...(detail ? { detail } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  if (itemType === "mcpToolCall" || itemType === "mcp_tool_call") {
    const toolName = String(item.tool ?? item.name ?? item.toolName ?? "tool");
    const serverName =
      typeof item.server === "string" ? sanitizeActivityText(item.server, 32) : "";
    const mapped = humanizeToolName(toolName, lang);
    const detail = extractSafeTargetDetail(item, 140);
    const chips = sanitizeActivityChips(
      [
        ...(serverName ? [serverName] : []),
        ...(isCompleted && status === "done"
          ? [zh ? "已完成" : "Completed"]
          : []),
      ],
      3,
    );
    return {
      id: `codex:mcp:${rawId}`,
      kind: mapped.kind,
      title: mapped.title,
      status,
      ...(detail ? { detail } : {}),
      ...(chips ? { chips } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  if (itemType === "webSearch" || itemType === "web_search") {
    const query = sanitizeActivityText(
      typeof item.query === "string" ? item.query : extractSafeTargetDetail(item),
      120,
    );
    return {
      id: `codex:web:${rawId}`,
      kind: "research",
      title: zh ? "检索实时网页资料" : "Searching live web sources",
      status,
      ...(query ? { detail: query } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  if (itemType === "fileChange" || itemType === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const detail =
      extractSafeTargetDetail(item, 120) ||
      (changes.length > 0
        ? zh
          ? `涉及 ${changes.length} 处文件变更`
          : `${changes.length} file change${changes.length > 1 ? "s" : ""}`
        : undefined);
    const chips =
      changes.length > 0
        ? sanitizeActivityChips([
            zh ? `${changes.length} 个文件` : `${changes.length} files`,
          ])
        : undefined;
    return {
      id: `codex:file:${rawId}`,
      kind: "file",
      title: zh ? "处理本地文件" : "Updating local files",
      status,
      ...(detail ? { detail } : {}),
      ...(chips ? { chips } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  if (itemType === "commandExecution" || itemType === "command_execution") {
    const detail = sanitizeActivityText(
      typeof item.command === "string" ? item.command : extractSafeTargetDetail(item),
      100,
    );
    return {
      id: `codex:cmd:${rawId}`,
      kind: "tool",
      title: zh ? "执行命令检查" : "Running workspace check",
      status,
      ...(detail ? { detail } : {}),
      startedAt: now,
      ...(isCompleted ? { finishedAt: now } : {}),
    };
  }

  return null;
}

/**
 * Translates an ACP `session/update` payload (`agent_thought_chunk`, `tool_call`,
 * `tool_call_update`, `plan`) into a sanitized `ActivityStep`, or `null` if irrelevant.
 */
export function translateAcpUpdateToActivityStep(
  update: unknown,
  lang: "en" | "zh",
  now = Date.now(),
): ActivityStep | null {
  if (!update || typeof update !== "object" || Array.isArray(update)) return null;
  const rec = update as Record<string, unknown>;
  const kindRaw = String(rec.sessionUpdate ?? rec.type ?? "").trim();
  const zh = lang === "zh";

  if (kindRaw === "agent_thought_chunk") {
    const content =
      rec.content && typeof rec.content === "object"
        ? (rec.content as Record<string, unknown>)
        : undefined;
    const text =
      typeof content?.text === "string"
        ? content.text
        : typeof rec.text === "string"
          ? rec.text
          : "";
    const digest = sanitizeActivityText(text, 120);
    if (!digest || digest.length < 4) return null;
    return {
      id: "acp:thought",
      kind: "reasoning",
      title: zh ? "分析思路与方案规划" : "Reasoning through plan",
      status: "running",
      detail: digest,
      startedAt: now,
    };
  }

  if (kindRaw === "tool_call" || kindRaw === "tool_call_update") {
    const callId =
      typeof rec.toolCallId === "string" && rec.toolCallId.trim()
        ? rec.toolCallId.trim().slice(0, 48)
        : typeof rec.id === "string" && rec.id.trim()
          ? rec.id.trim().slice(0, 48)
          : "call";
    const rawToolName = String(
      rec.title ?? rec.toolName ?? rec.name ?? rec.kind ?? "tool",
    );
    const mapped = humanizeToolName(rawToolName, lang);
    const status = mapToolStatus(rec.status);
    const detail = extractSafeTargetDetail(rec, 140);
    const locations = Array.isArray(rec.locations) ? rec.locations : [];
    const locChip =
      locations.length > 0
        ? zh
          ? `${locations.length} 个位置`
          : `${locations.length} location${locations.length > 1 ? "s" : ""}`
        : undefined;
    const chips = sanitizeActivityChips(
      [
        ...(locChip ? [locChip] : []),
        ...(status === "done" ? [zh ? "已完成" : "Done"] : []),
      ],
      3,
    );
    return {
      id: `acp:tool:${callId}`,
      kind: mapped.kind,
      title: mapped.title,
      status,
      ...(detail ? { detail } : {}),
      ...(chips ? { chips } : {}),
      startedAt: now,
      ...(status === "done" || status === "error" ? { finishedAt: now } : {}),
    };
  }

  if (kindRaw === "plan") {
    const entries = Array.isArray(rec.entries) ? rec.entries : [];
    const activeEntry = entries.find(
      (e) =>
        e &&
        typeof e === "object" &&
        String((e as { status?: unknown }).status ?? "") === "in_progress",
    ) as { content?: unknown } | undefined;
    const firstEntry = entries[0] as { content?: unknown } | undefined;
    const detail = sanitizeActivityText(
      String(activeEntry?.content ?? firstEntry?.content ?? ""),
      140,
    );
    const chips =
      entries.length > 0
        ? sanitizeActivityChips([
            zh ? `共 ${entries.length} 步` : `${entries.length} steps`,
          ])
        : undefined;
    return {
      id: "acp:plan",
      kind: "plan",
      title: zh ? "制定执行计划" : "Planning task steps",
      status: "running",
      ...(detail ? { detail } : {}),
      ...(chips ? { chips } : {}),
      startedAt: now,
    };
  }

  return null;
}

export type StructuredProgressInput = {
  id?: string;
  stage: string;
  kind?: ActivityStepKind;
  status?: ActivityStepStatus;
  label: string;
  labelZh: string;
  detail?: string;
  detailZh?: string;
  chips?: string[];
  chipsZh?: string[];
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
};

export function progressUpdateToActivityStep(
  upd: StructuredProgressInput,
  lang: "en" | "zh",
  now = Date.now(),
): ActivityStep {
  const zh = lang === "zh";
  const stage = upd.stage.trim() || "progress";
  const inferredKind: ActivityStepKind =
    upd.kind ??
    (stage === "weather" || stage === "guides" || stage === "enrich" || stage === "research"
      ? "research"
      : stage === "synthesize" || stage === "morph"
        ? "synthesis"
        : stage === "computer_use"
          ? "computer_use"
          : stage === "file"
            ? "file"
            : "plan");
  const title = sanitizeActivityText(zh ? upd.labelZh : upd.label, 140) ||
    (zh ? "正在处理" : "Working");
  const detailRaw = zh ? (upd.detailZh ?? upd.detail) : (upd.detail ?? upd.detailZh);
  const detail = detailRaw ? sanitizeActivityText(detailRaw, 240) : undefined;
  const chipsRaw = zh ? (upd.chipsZh ?? upd.chips) : (upd.chips ?? upd.chipsZh);
  const chips = sanitizeActivityChips(chipsRaw, 4);
  const status: ActivityStepStatus = upd.status ?? "running";
  const startedAt = upd.startedAt ?? now;
  const finishedAt =
    upd.finishedAt ?? (status === "done" || status === "error" ? now : undefined);
  const durationMs =
    upd.durationMs ??
    (finishedAt !== undefined ? Math.max(0, finishedAt - startedAt) : undefined);

  return {
    id: (upd.id || stage).slice(0, 80),
    kind: inferredKind,
    title,
    status,
    ...(detail ? { detail } : {}),
    ...(chips ? { chips } : {}),
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}
