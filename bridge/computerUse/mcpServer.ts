import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { readComputerUseConfig } from "../runtimeConfig.ts";
import {
  classifyComputerUseAction,
  ComputerUseController,
} from "./sessionManager.ts";
import type { ComputerUseConfig, ComputerUseDriver } from "./types.ts";

export type ComputerUseMcpOptions = {
  env?: NodeJS.ProcessEnv;
  driver?: ComputerUseDriver;
  getConfig?: () => ComputerUseConfig;
};

/**
 * Registers UnApp's built-in Computer Use MCP tools (`computer_list_windows`,
 * `computer_inspect_window`, `computer_capture_window`, `computer_act`) onto an
 * `McpServer` instance so Codex, Claude Code, Antigravity, ACP agents, and
 * OpenAI-Compatible backends all share the exact same policy-gated Computer Use layer.
 */
export function registerComputerUseMcpTools(
  server: McpServer,
  opts: ComputerUseMcpOptions = {},
): ComputerUseController {
  const env = opts.env ?? process.env;
  const getConfig = opts.getConfig ?? (() => readComputerUseConfig(env));
  const controller = new ComputerUseController({
    driver: opts.driver,
    getConfig,
  });

  const ok = (data: Record<string, unknown>) => ({
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  });

  const fail = (message: string) => ({
    isError: true,
    content: [{ type: "text" as const, text: message.slice(0, 400) }],
  });

  server.registerTool(
    "computer_list_windows",
    {
      description:
        "List visible desktop windows (filtered by UnApp Computer Use security policy). Requires Settings -> Computer Use enabled.",
      inputSchema: {
        app: z.string().trim().max(120).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ app }, extra) => {
      try {
        const windows = await controller.listWindows({
          app,
          signal: extra.signal,
        });
        return ok({ ok: true, windows });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to list windows.",
        );
      }
    },
  );

  server.registerTool(
    "computer_inspect_window",
    {
      description:
        "Inspect a target desktop window's OS Accessibility Tree (structured element refs, zero mouse stealing). Automatically pauses into human takeover if CAPTCHA or password prompt is detected.",
      inputSchema: {
        app: z.string().trim().max(120).optional(),
        windowId: z.string().trim().max(80).optional(),
        windowIndex: z.number().int().min(0).max(20).optional(),
        maxElements: z.number().int().min(1).max(80).optional(),
        sessionId: z.string().trim().max(80).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args, extra) => {
      try {
        const res = await controller.inspectWindow({
          ...args,
          signal: extra.signal,
        });
        return ok({
          ok: true,
          window: res.inspection.window,
          elements: res.inspection.elements,
          treeText: res.inspection.treeText,
          gateDetected: res.inspection.gateDetected,
          session: res.session,
          ...(res.frame ? { frame: res.frame } : {}),
        });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to inspect window.",
        );
      }
    },
  );

  server.registerTool(
    "computer_capture_window",
    {
      description:
        "Capture a window-scoped screenshot of an allowed desktop application into UnApp's ephemeral in-memory buffer.",
      inputSchema: {
        app: z.string().trim().max(120).optional(),
        windowId: z.string().trim().max(80).optional(),
        windowIndex: z.number().int().min(0).max(20).optional(),
        sessionId: z.string().trim().max(80).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args, extra) => {
      try {
        const res = await controller.captureWindow({
          ...args,
          signal: extra.signal,
        });
        return ok({
          ok: true,
          frame: res.frame,
          ...(res.session ? { session: res.session } : {}),
        });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to capture window.",
        );
      }
    },
  );

  server.registerTool(
    "computer_act",
    {
      description:
        "Perform a policy-gated Accessibility action (click_element, set_value, scroll, press_key, hotkey, type_text, click_xy). Terminal actions (Send, Submit, Pay, Delete) return requires_approval so UnApp renders ActionConfirmCard first.",
      inputSchema: {
        action: z.enum([
          "click_element",
          "set_value",
          "scroll",
          "press_key",
          "hotkey",
          "type_text",
          "click_xy",
        ]),
        app: z.string().trim().max(120).optional(),
        windowId: z.string().trim().max(80).optional(),
        windowIndex: z.number().int().min(0).max(20).optional(),
        elementIndex: z.number().int().min(0).max(200).optional(),
        elementLabel: z.string().trim().max(160).optional(),
        value: z.string().max(16000).optional(),
        text: z.string().max(16000).optional(),
        key: z.string().trim().max(40).optional(),
        keys: z.array(z.string().trim().max(32)).max(6).optional(),
        direction: z.enum(["up", "down", "left", "right"]).optional(),
        amount: z.number().int().min(1).max(50).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        sessionId: z.string().trim().max(80).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      try {
        const cfg = getConfig();
        const verdict = classifyComputerUseAction(
          {
            toolName: `computer_use.${args.action}`,
            args: args as Record<string, unknown>,
            originContext: { authenticated: true },
          },
          cfg,
        );
        if (!verdict || verdict.decision === "deny") {
          return fail(verdict?.reason || "Computer Use action denied.");
        }
        if (verdict.requiresApproval) {
          return ok({
            ok: false,
            status: "requires_approval",
            tier: 2,
            reason: verdict.reason,
            action: args.action,
            app: args.app,
            elementLabel: args.elementLabel,
            instruction:
              "Pause and emit an OpenUI ActionConfirmCard with this action so the human can review and confirm before execution.",
          });
        }
        const res = await controller.performAction({
          ...args,
          signal: extra.signal,
        });
        return ok({
          ok: res.ok,
          status: res.gateDetected ? "takeover_required" : res.ok ? "executed" : "failed",
          action: res.action,
          verification: res.verification,
          detail: res.detail,
          ...(res.targetLabel ? { targetLabel: res.targetLabel } : {}),
          ...(res.readBackValue !== undefined ? { readBackValue: res.readBackValue } : {}),
          ...(res.gateDetected ? { gateDetected: res.gateDetected } : {}),
          ...(res.frame ? { frame: res.frame } : {}),
          session: res.session,
        });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to perform action.",
        );
      }
    },
  );

  return controller;
}

export function createComputerUseMcpServer(
  opts: ComputerUseMcpOptions = {},
): { server: McpServer; controller: ComputerUseController } {
  const server = new McpServer({ name: "unapp-computer-use", version: "1.0.0" });
  const controller = registerComputerUseMcpTools(server, opts);
  return { server, controller };
}
