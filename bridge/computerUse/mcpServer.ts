import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { readComputerUseConfig } from "../runtimeConfig.ts";
import { buildAppSkillMatchSummary, type AppSkillRegistry } from "./appSkills.ts";
import {
  classifyComputerUseAction,
  ComputerUseController,
} from "./sessionManager.ts";
import type {
  ComputerUseConfig,
  ComputerUseDriver,
  WindowOcrEngine,
} from "./types.ts";

export type ComputerUseMcpOptions = {
  env?: NodeJS.ProcessEnv;
  driver?: ComputerUseDriver;
  ocrEngine?: WindowOcrEngine;
  skillRegistry?: AppSkillRegistry;
  getConfig?: () => ComputerUseConfig;
  fetchImpl?: typeof fetch;
};

function resolveInternalBridgeConfig(env: NodeJS.ProcessEnv): {
  baseUrl: string;
  token: string;
  taskId?: string;
  runId?: string;
} | null {
  const rawUrl = env.UNAPP_INTERNAL_BRIDGE_URL?.trim();
  const token = env.UNAPP_INTERNAL_BRIDGE_TOKEN?.trim();
  if (!rawUrl || !token) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      (host !== "127.0.0.1" && host !== "localhost" && host !== "::1")
    ) {
      return null;
    }
    return {
      baseUrl: parsed.origin,
      token,
      taskId: env.UNAPP_ACTIVE_TASK_ID?.trim() || undefined,
      runId: env.UNAPP_ACTIVE_RUN_ID?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Registers UnApp's built-in Computer Use MCP tools (`computer_list_windows`,
 * `computer_inspect_window`, `computer_capture_window`, `computer_act`) onto an
 * `McpServer` instance so Codex, Claude Code, Antigravity, ACP agents, and
 * OpenAI-Compatible backends all share the exact same policy-gated Computer Use layer.
 *
 * When `UNAPP_INTERNAL_BRIDGE_URL` + `UNAPP_INTERNAL_BRIDGE_TOKEN` are present,
 * tool calls forward over authenticated loopback HTTP to the live in-process
 * `ComputerUseController` & `TaskExecutionRegistry` so live screenshots, target
 * bounding boxes, action logs, and Tier 2 `ActionConfirmCard` proposals stream
 * immediately onto the browser canvas. Falls back cleanly to a local driver when
 * invoked standalone without a live bridge URL.
 */
export function registerComputerUseMcpTools(
  server: McpServer,
  opts: ComputerUseMcpOptions = {},
): ComputerUseController {
  const env = opts.env ?? process.env;
  const getConfig = opts.getConfig ?? (() => readComputerUseConfig(env));
  const fetchFn = opts.fetchImpl ?? fetch;
  const controller = new ComputerUseController({
    driver: opts.driver,
    ocrEngine: opts.ocrEngine,
    skillRegistry: opts.skillRegistry,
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

  async function forwardToLiveBridge(
    method: "GET" | "POST",
    path: string,
    payload?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const bridge = resolveInternalBridgeConfig(env);
    if (!bridge) return null;
    const url = `${bridge.baseUrl}${path}`;
    const bodyObj =
      method === "POST"
        ? {
            ...(bridge.taskId ? { taskId: bridge.taskId } : {}),
            ...(bridge.runId ? { runId: bridge.runId } : {}),
            ...(payload ?? {}),
          }
        : undefined;
    const res = await fetchFn(url, {
      method,
      headers: {
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        "X-Personal-Agent": "1",
        "X-UnApp-Internal-Token": bridge.token,
      },
      ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        String(data.detail || data.error || `Bridge returned HTTP ${res.status}`),
      );
    }
    return data;
  }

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
        const qs = app ? `?app=${encodeURIComponent(app)}` : "";
        const forwarded = await forwardToLiveBridge(
          "GET",
          `/api/computer-use/windows${qs}`,
          undefined,
          extra.signal,
        );
        if (forwarded) {
          return ok({ ok: true, windows: forwarded.windows ?? [] });
        }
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
        "Inspect a target desktop window's OS Accessibility Tree fused with optional local offline OCR (auto-enabled for self-drawn apps when AX nodes are sparse) and matched declarative App Skill invariants. Automatically pauses into human takeover if CAPTCHA or password prompt is detected.",
      inputSchema: {
        app: z.string().trim().max(120).optional(),
        windowId: z.string().trim().max(80).optional(),
        windowIndex: z.number().int().min(0).max(20).optional(),
        maxElements: z.number().int().min(1).max(160).optional(),
        ocrMode: z.enum(["auto", "always", "never"]).optional(),
        sessionId: z.string().trim().max(80).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args, extra) => {
      try {
        const forwarded = await forwardToLiveBridge(
          "POST",
          "/api/computer-use/inspect",
          args as Record<string, unknown>,
          extra.signal,
        );
        if (forwarded) {
          const inspection = (forwarded.inspection ?? {}) as Record<string, unknown>;
          return ok({
            ok: true,
            window: inspection.window,
            elements: inspection.elements,
            treeText: inspection.treeText,
            gateDetected: inspection.gateDetected ?? null,
            ...(inspection.ocr ? { ocr: inspection.ocr } : {}),
            ...(inspection.matchedSkill
              ? { matchedSkill: inspection.matchedSkill }
              : {}),
            session: forwarded.session,
            ...(forwarded.frame ? { frame: forwarded.frame } : {}),
          });
        }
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
          ...(res.inspection.ocr ? { ocr: res.inspection.ocr } : {}),
          ...(res.inspection.matchedSkill
            ? { matchedSkill: res.inspection.matchedSkill }
            : {}),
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
    "computer_use_match_skill",
    {
      description:
        "Match declarative App Skills (skills/apps/*/SKILL.md + user custom skills) by app name, bundleId, processName, windowTitle, URL, domain, or free-text query to retrieve preferred strategy, shortcuts, verification invariants, confirm-required actions, and blocked actions.",
      inputSchema: {
        appName: z.string().trim().max(120).optional(),
        bundleId: z.string().trim().max(160).optional(),
        processName: z.string().trim().max(120).optional(),
        windowTitle: z.string().trim().max(200).optional(),
        url: z.string().trim().max(512).optional(),
        domain: z.string().trim().max(200).optional(),
        query: z.string().trim().max(200).optional(),
        includeBody: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const registry = controller.getSkillRegistry();
        const match = registry.match({
          appName: args.appName,
          bundleId: args.bundleId,
          processName: args.processName,
          windowTitle: args.windowTitle,
          url: args.url,
          domain: args.domain,
          query: args.query,
        });
        const availableSkills = registry.list().map((s) => ({
          id: s.id,
          title: s.title,
          preferredStrategy: s.preferredStrategy,
          origin: s.origin,
        }));
        if (!match) {
          return ok({
            ok: true,
            matched: false,
            availableSkills,
          });
        }
        const summary = buildAppSkillMatchSummary(match);
        return ok({
          ok: true,
          matched: true,
          skill: {
            ...summary,
            origin: match.skill.origin,
            match: match.skill.match,
            ...(args.includeBody !== false ? { body: match.skill.body } : {}),
          },
          availableSkills,
        });
      } catch (err) {
        return fail(
          err instanceof Error ? err.message : "Failed to match App Skill.",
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
        const forwarded = await forwardToLiveBridge(
          "POST",
          "/api/computer-use/capture",
          args as Record<string, unknown>,
          extra.signal,
        );
        if (forwarded) {
          return ok({
            ok: true,
            frame: forwarded.frame,
            ...(forwarded.session ? { session: forwarded.session } : {}),
          });
        }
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
        const forwarded = await forwardToLiveBridge(
          "POST",
          "/api/computer-use/act",
          args as Record<string, unknown>,
          extra.signal,
        );
        if (forwarded) {
          if (forwarded.status === "requires_approval") {
            return ok({
              ok: false,
              status: "requires_approval",
              tier: 2,
              proposal: forwarded.proposal,
              session: forwarded.session,
              action: args.action,
              app: args.app,
              elementLabel: args.elementLabel,
              instruction:
                "Pause and emit an OpenUI ActionConfirmCard with this proposalId so the human can review and confirm before execution.",
            });
          }
          const actResult = (forwarded.result ?? forwarded) as Record<string, unknown>;
          return ok({
            ok: actResult.status !== "failed",
            status: actResult.gateDetected
              ? "takeover_required"
              : actResult.status ?? "executed",
            action: actResult.action ?? args.action,
            verification: actResult.verification,
            detail: actResult.detail,
            ...(actResult.targetLabel ? { targetLabel: actResult.targetLabel } : {}),
            ...(actResult.readBackValue !== undefined
              ? { readBackValue: actResult.readBackValue }
              : {}),
            ...(actResult.gateDetected ? { gateDetected: actResult.gateDetected } : {}),
            ...(actResult.frame ? { frame: actResult.frame } : {}),
            session: actResult.session ?? forwarded.session,
          });
        }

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
