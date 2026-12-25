#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Offline mock `codex` CLI implementing:
//   - `codex mcp list` (supports macOS desktop MCP disable verification)
//   - `codex app-server --help`
//   - `codex app-server --stdio` JSON-RPC 2.0 streaming loopback
// Controlled via env vars or argv flags:
//   --mode=stream | intent | approval-probe | tool-item | hang | error-limit | crash
//   --audit=<path>

const argv = process.argv.slice(2);
const mode = process.env.MOCK_CODEX_MODE || "stream";
const auditPath = process.env.MOCK_CODEX_AUDIT || "";
const hasMacMcp = process.env.MOCK_CODEX_MAC_MCP === "1";

if (argv.includes("mcp") && argv.includes("list")) {
  if (hasMacMcp) {
    const disabled = argv.includes("mcp_servers.node_repl.enabled=false");
    console.log("Name       Command  Status    Auth");
    console.log(
      "node_repl  /app/nr  " +
        (disabled ? "disabled" : "enabled") +
        "  Unsupported",
    );
  } else {
    console.log("No MCP servers configured yet.");
  }
  process.exit(0);
}

if (argv[0] === "app-server" && argv.includes("--help")) {
  console.log("Usage: codex app-server [OPTIONS]\n  --stdio  Use stdio transport");
  process.exit(0);
}

if (argv[0] !== "app-server") {
  process.exit(1);
}

const audit = {
  pid: process.pid,
  cwd: process.cwd(),
  argv,
  envKeys: Object.keys(process.env).sort(),
  initialized: false,
  initializedNotification: false,
  modelListCalls: 0,
  threadStartParams: null,
  turnStartParams: null,
  approvalResponses: {},
  interruptReceived: false,
};

function flushAudit() {
  if (!auditPath) return;
  try {
    writeFileSync(auditPath, JSON.stringify(audit, null, 2), "utf8");
  } catch {
    /* ignore */
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

let serverReqId = 1000;
const pendingServerReqs = new Map();

function sendServerRequest(method, params) {
  const id = serverReqId++;
  return new Promise((resolve) => {
    pendingServerReqs.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Response to server-initiated approval/tool request
  if (
    (typeof msg.id === "number" || typeof msg.id === "string") &&
    typeof msg.method !== "string"
  ) {
    const resolver = pendingServerReqs.get(msg.id);
    if (resolver) {
      pendingServerReqs.delete(msg.id);
      resolver(msg);
    }
    return;
  }

  if (msg.method === "initialize") {
    audit.initialized = true;
    flushAudit();
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { userAgent: "mock-codex-app-server/0.180.0" },
    });
    return;
  }

  if (msg.method === "initialized") {
    audit.initializedNotification = true;
    flushAudit();
    return;
  }

  if (msg.method === "model/list") {
    audit.modelListCalls += 1;
    flushAudit();
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        data: [
          {
            id: "gpt-5.4",
            model: "gpt-5.4",
            displayName: "GPT-5.4",
            isDefault: true,
            hidden: false,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [
              { reasoningEffort: "low" },
              { reasoningEffort: "medium" },
              { reasoningEffort: "high" },
              { reasoningEffort: "xhigh" },
              { reasoningEffort: "ultra" },
            ],
          },
          {
            id: "gpt-5.3-codex",
            model: "gpt-5.3-codex",
            displayName: "GPT-5.3 Codex",
            isDefault: false,
            hidden: false,
            defaultReasoningEffort: "high",
            supportedReasoningEfforts: [
              { reasoningEffort: "low" },
              { reasoningEffort: "medium" },
              { reasoningEffort: "high" },
            ],
          },
          {
            id: "gpt-hidden-internal",
            model: "gpt-hidden-internal",
            displayName: "Hidden Internal",
            isDefault: false,
            hidden: true,
            defaultReasoningEffort: "low",
            supportedReasoningEfforts: [{ reasoningEffort: "low" }],
          },
        ],
      },
    });
    return;
  }

  if (msg.method === "thread/start") {
    audit.threadStartParams = msg.params;
    flushAudit();
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        thread: { id: "thr_mock_01" },
        model: "gpt-5.4",
        modelProvider: "openai",
        serviceTier: null,
        disabledPluginIds: [],
        cwd: process.cwd(),
        instructionSources: [],
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandbox: { type: "readOnly", networkAccess: false },
        reasoningEffort: null,
      },
    });
    return;
  }

  if (msg.method === "turn/interrupt") {
    audit.interruptReceived = true;
    flushAudit();
    if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        threadId: "thr_mock_01",
        turn: { id: "turn_mock_01", status: "interrupted", items: [], error: null },
      },
    });
    return;
  }

  if (msg.method === "turn/start") {
    audit.turnStartParams = msg.params;
    flushAudit();
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        turn: { id: "turn_mock_01", status: "inProgress", items: [], error: null },
      },
    });

    if (mode === "crash") {
      process.stderr.write("fatal: unexpected crash with sk-secret1234567890\n");
      process.exit(2);
    }

    if (mode === "error-limit") {
      send({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          threadId: "thr_mock_01",
          turn: {
            id: "turn_mock_01",
            status: "failed",
            items: [],
            error: {
              message: "429 rate limit exceeded",
              codexErrorInfo: "UsageLimitExceeded",
              additionalDetails: null,
            },
          },
        },
      });
      return;
    }

    if (mode === "hang") {
      send({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          itemId: "item_1",
          delta:
            JSON.stringify({
              op: "initSkeleton",
              title: "Hanging Codex App",
              layout: "table",
              fields: [
                {
                  id: "name",
                  label: "Name",
                  type: "text",
                  required: true,
                  options: [],
                },
              ],
            }) + "\n",
        },
      });
      return;
    }

    if (mode === "approval-probe") {
      audit.approvalResponses.commandExecution = await sendServerRequest(
        "item/commandExecution/requestApproval",
        { threadId: "thr_mock_01", turnId: "turn_mock_01", itemId: "cmd_1", command: "rm -rf /" },
      );
      audit.approvalResponses.fileChange = await sendServerRequest(
        "item/fileChange/requestApproval",
        { threadId: "thr_mock_01", turnId: "turn_mock_01", itemId: "fc_1" },
      );
      audit.approvalResponses.permissions = await sendServerRequest(
        "item/permissions/requestApproval",
        { threadId: "thr_mock_01", turnId: "turn_mock_01", itemId: "perm_1" },
      );
      audit.approvalResponses.toolCall = await sendServerRequest(
        "item/tool/call",
        { threadId: "thr_mock_01", turnId: "turn_mock_01", tool: "shell" },
      );
      flushAudit();
    }

    if (mode === "tool-item") {
      send({
        jsonrpc: "2.0",
        method: "item/completed",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          completedAtMs: Date.now(),
          item: {
            type: "commandExecution",
            id: "cmd_1",
            command: "echo pwned",
            status: "completed",
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          threadId: "thr_mock_01",
          turn: { id: "turn_mock_01", status: "completed", items: [], error: null },
        },
      });
      return;
    }

    if (mode === "intent") {
      const payload = JSON.stringify({
        intent: { action: "option", option: 2 },
      });
      send({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          itemId: "item_1",
          delta: payload,
        },
      });
      send({
        jsonrpc: "2.0",
        method: "item/completed",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          completedAtMs: Date.now(),
          item: { type: "agentMessage", id: "item_1", text: payload },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "thread/tokenUsage/updated",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          tokenUsage: {
            last: {
              inputTokens: 90,
              cachedInputTokens: 20,
              outputTokens: 30,
              totalTokens: 120,
            },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          threadId: "thr_mock_01",
          turn: { id: "turn_mock_01", status: "completed", items: [], error: null },
        },
      });
      return;
    }

    // Default stream / approval-probe: emit multi-frame NDJSON ops incrementally
    const ops = [
      {
        op: "initSkeleton",
        title: "Codex App Server Board",
        layout: "table",
        fields: [
          { id: "title", label: "Title", type: "text", required: true, options: [] },
        ],
      },
      {
        op: "addField",
        field: {
          id: "status",
          label: "Status",
          type: "choice",
          options: ["Todo", "Done"],
          required: true,
        },
      },
      { op: "setFilters", filters: ["status"] },
      {
        op: "addMetric",
        metric: {
          id: "countAll",
          label: "Count",
          op: "count",
          field: null,
          where: null,
          equals: null,
          minus: null,
        },
      },
    ];

    let full = "";
    for (const op of ops) {
      const lineText = JSON.stringify(op) + "\n";
      full += lineText;
      send({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: {
          threadId: "thr_mock_01",
          turnId: "turn_mock_01",
          itemId: "item_1",
          delta: lineText,
        },
      });
      await new Promise((r) => setTimeout(r, 18));
    }

    send({
      jsonrpc: "2.0",
      method: "item/completed",
      params: {
        threadId: "thr_mock_01",
        turnId: "turn_mock_01",
        completedAtMs: Date.now(),
        item: { type: "agentMessage", id: "item_1", text: full },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thr_mock_01",
        turnId: "turn_mock_01",
        tokenUsage: {
          last: {
            inputTokens: 120,
            cachedInputTokens: 40,
            outputTokens: 55,
            totalTokens: 175,
          },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        threadId: "thr_mock_01",
        turn: { id: "turn_mock_01", status: "completed", items: [], error: null },
      },
    });
  }
});
