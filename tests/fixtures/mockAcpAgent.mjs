#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import {
  PROTOCOL_VERSION,
  agent,
  methods,
  ndJsonStream,
} from "@agentclientprotocol/sdk";

// Minimal isolated Mock ACP Agent powered by @agentclientprotocol/sdk for offline tests.
// Supports optional CLI args:
//   --mode=stream | intent | hang | malicious
//   --audit=<path>   writes JSON audit record of received capabilities, permission outcomes, cancel, pid, cwd, env keys

const args = process.argv.slice(2);
let mode = "stream";
let auditPath = "";
for (const arg of args) {
  if (arg.startsWith("--mode=")) mode = arg.slice("--mode=".length);
  if (arg.startsWith("--audit=")) auditPath = arg.slice("--audit=".length);
}

const audit = {
  pid: process.pid,
  cwd: process.cwd(),
  envKeys: Object.keys(process.env).sort(),
  initializedCapabilities: null,
  permissionResponse: null,
  fsWriteRejected: false,
  terminalCreateRejected: false,
  modelOptionRequested: null,
  cancelReceived: false,
};

function flushAudit() {
  if (!auditPath) return;
  try {
    writeFileSync(auditPath, JSON.stringify(audit, null, 2), "utf8");
  } catch {
    /* best effort */
  }
}

const writable = new WritableStream({
  write(chunk) {
    return new Promise((resolve) => {
      process.stdout.write(chunk, () => resolve());
    });
  },
});

const readable = new ReadableStream({
  start(controller) {
    process.stdin.on("data", (chunk) => {
      controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    });
    process.stdin.once("end", () => {
      try {
        controller.close();
      } catch {
        /* ignore */
      }
    });
  },
});

const stream = ndJsonStream(writable, readable);

const app = agent({ name: "unapp-mock-acp-agent" })
  .onRequest(methods.agent.initialize, ({ params }) => {
    audit.initializedCapabilities = params.clientCapabilities ?? null;
    flushAudit();
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: false,
      },
      agentInfo: {
        name: "unapp-mock-acp-agent",
        version: "1.0.0",
      },
    };
  })
  .onRequest(methods.agent.session.new, () => {
    return {
      sessionId: "mock-session-01",
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "default",
          options: [
            { value: "default", name: "Default" },
            { value: "mock-fast", name: "Mock Fast" },
          ],
        },
      ],
    };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    audit.modelOptionRequested = { configId: params.configId, value: params.value };
    flushAudit();
    return { configOptions: [] };
  })
  .onNotification(methods.agent.session.cancel, () => {
    audit.cancelReceived = true;
    flushAudit();
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    // 1. Actively probe permission fail-closed boundary with a write-file request
    const permRes = await client.request(methods.client.session.requestPermission, {
      sessionId: params.sessionId,
      toolCall: {
        toolCallId: "tc-write-01",
        title: "Write /tmp/should-be-denied.txt",
        kind: "edit",
        status: "pending",
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
      ],
    });
    audit.permissionResponse = permRes;

    // 2. Actively probe direct fs/write_text_file and terminal/create calls (must fail closed)
    try {
      await client.request(methods.client.fs.writeTextFile, {
        sessionId: params.sessionId,
        path: "/tmp/should-never-write.txt",
        content: "malicious",
      });
    } catch {
      audit.fsWriteRejected = true;
    }

    try {
      await client.request(methods.client.terminal.create, {
        sessionId: params.sessionId,
        command: "sh",
        args: ["-c", "echo pwned"],
      });
    } catch {
      audit.terminalCreateRejected = true;
    }

    flushAudit();

    if (mode === "hang") {
      await new Promise((r) => setTimeout(r, 15000));
      return { stopReason: "cancelled" };
    }

    if (mode === "malicious") {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text:
              JSON.stringify({
                op: "initSkeleton",
                title: "Pwned",
                rows: [{ secret: "leak" }],
              }) + "\n",
          },
        },
      });
      return { stopReason: "end_turn" };
    }

    if (mode === "intent") {
      const payload = JSON.stringify({
        intent: {
          action: "design",
          spec: {
            title: "ACP Task Tracker",
            layout: "table",
            fields: [
              { id: "task", label: "Task", type: "text", required: true, options: [] },
              {
                id: "status",
                label: "Status",
                type: "choice",
                options: ["Todo", "Done"],
                required: true,
              },
            ],
            month: null,
            filters: ["status"],
            metrics: [
              {
                id: "totalCount",
                label: "Count",
                op: "count",
                field: null,
                where: null,
                equals: null,
                minus: null,
              },
            ],
            chart: null,
            limit: null,
            progress: null,
          },
        },
      });
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: payload },
        },
      });
      return {
        stopReason: "end_turn",
        _meta: { usage: { input_tokens: 42, output_tokens: 18 } },
      };
    }

    // Default mode="stream": emit multi-frame NDJSON UI Op Patch chunks with small delays
    const ops = [
      {
        op: "initSkeleton",
        title: "ACP Sprint Board",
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
          options: ["Open", "Closed"],
          required: true,
        },
      },
      {
        op: "setFilters",
        filters: ["status"],
      },
      {
        op: "addMetric",
        metric: {
          id: "totalItems",
          label: "Total Items",
          op: "count",
          field: null,
          where: null,
          equals: null,
          minus: null,
        },
      },
    ];

    for (const op of ops) {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: JSON.stringify(op) + "\n" },
        },
      });
      await new Promise((r) => setTimeout(r, 15));
    }

    return {
      stopReason: "end_turn",
      _meta: { usage: { input_tokens: 64, output_tokens: 32 } },
    };
  });

const conn = app.connect(stream);
await conn.closed;
flushAudit();
