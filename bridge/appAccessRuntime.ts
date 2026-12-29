import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ActionClassificationRequest,
  ActionPolicyVerdict,
} from "./executionPolicy.ts";
import {
  AgentReachAdapter,
  AppContentRouter,
  BrowserBridgeManager,
  ConfirmationTokenStore,
  EcommerceWorkflow,
  ExtensionRelayServer,
  HardPaymentBlockerError,
  XiaohongshuWorkflow,
  assertNotPaymentAction,
  classifyBrowserBridgeAction,
  type BrowserAppPlatform,
  type BrowserBridgeMode,
  type EcommercePlatform,
} from "./browserBridge/index.ts";
import {
  OutboundConfirmationGate,
  classifyImConnectorAction,
  createImConnectorsExecutor,
  type ImConnectorsExecutor,
} from "./im-connectors/index.ts";
import {
  AppleNativeBridge,
  classifyNativeAppAction,
  createNativeAppsExecutor,
  type NativeAppsExecutor,
} from "./native-apps/index.ts";
import { AppSkillRegistry, buildAppSkillMatchSummary } from "./computerUse/appSkills.ts";
import { readServicePluginsConfig } from "./runtimeConfig.ts";
import { getPluginSecrets } from "./sessionVault.ts";
import { PluginDriverError } from "./pluginDrivers/httpSafe.ts";
import type { DriverContext } from "./pluginDrivers/searchDrivers.ts";
import {
  TaskRunnerError,
  type HostActionDriver,
  type TaskExecutionRegistry,
} from "./taskRunner.ts";

export type AppAccessRuntimeOptions = {
  env?: NodeJS.ProcessEnv;
  agentReach?: AgentReachAdapter;
  browserBridge?: BrowserBridgeManager;
  extensionRelay?: ExtensionRelayServer;
  confirmations?: ConfirmationTokenStore;
  outboundGate?: OutboundConfirmationGate;
  nativeBridge?: AppleNativeBridge;
  skillRegistry?: AppSkillRegistry;
  taskRegistry?: TaskExecutionRegistry;
};

const VALID_BRIDGE_MODES = new Set<BrowserBridgeMode>([
  "extension",
  "persistent-profile",
  "cdp-attach",
]);

function parseBridgeMode(raw: unknown): BrowserBridgeMode {
  if (typeof raw === "string" && VALID_BRIDGE_MODES.has(raw as BrowserBridgeMode)) {
    return raw as BrowserBridgeMode;
  }
  return "persistent-profile";
}

function parseAuthorizedChatIds(raw: unknown): (string | number)[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === "number" || typeof item === "string" ? String(item).trim() : ""))
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[\s,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asOptionalString(value: unknown): string | undefined {
  const s = asString(value);
  return s.length > 0 ? s : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .map((v) => (typeof v === "string" ? v.trim() : ""))
      .filter(Boolean);
  }
  if (typeof value === "string" && value.trim()) {
    return value
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return undefined;
}

function toBrowserPlatform(raw: unknown, fallback: BrowserAppPlatform = "xiaohongshu"): BrowserAppPlatform {
  const s = asString(raw).toLowerCase();
  const allowed: readonly BrowserAppPlatform[] = [
    "xiaohongshu",
    "taobao",
    "jd",
    "bilibili",
    "youtube",
    "reddit",
    "x",
    "weibo",
    "v2ex",
    "github",
    "rss",
    "web",
  ];
  return (allowed as readonly string[]).includes(s) ? (s as BrowserAppPlatform) : fallback;
}

function toEcommercePlatform(raw: unknown): EcommercePlatform {
  const s = asString(raw).toLowerCase();
  if (s === "jd") return "jd";
  return "taobao";
}

/**
 * Unified host runtime coordinating Stage 2A Cross-App Access:
 * - P0: Authenticated Browser Bridge + Agent-Reach + XHS/E-commerce safety guards
 * - P1-A: Feishu/Lark, Slack, Telegram IM Connectors + macOS Native Apps & Shortcuts
 * - P1-B: Declarative App Skills registry (`skills/apps/<id>/SKILL.md`)
 */
export class AppAccessRuntime {
  readonly agentReach: AgentReachAdapter;
  readonly extensionRelay: ExtensionRelayServer;
  readonly browserBridge: BrowserBridgeManager;
  readonly confirmations: ConfirmationTokenStore;
  readonly contentRouter: AppContentRouter;
  readonly xiaohongshu: XiaohongshuWorkflow;
  readonly ecommerce: EcommerceWorkflow;
  readonly outboundGate: OutboundConfirmationGate;
  readonly nativeBridge: AppleNativeBridge;
  readonly skillRegistry: AppSkillRegistry;
  private taskRegistry?: TaskExecutionRegistry;
  private readonly defaultEnv: NodeJS.ProcessEnv;

  constructor(opts: AppAccessRuntimeOptions = {}) {
    this.defaultEnv = opts.env ?? process.env;
    this.agentReach = opts.agentReach ?? new AgentReachAdapter({ env: this.defaultEnv });
    this.extensionRelay = opts.extensionRelay ?? new ExtensionRelayServer();
    this.browserBridge =
      opts.browserBridge ??
      new BrowserBridgeManager({
        env: this.defaultEnv,
        extensionRelay: this.extensionRelay,
      });
    this.confirmations = opts.confirmations ?? new ConfirmationTokenStore();
    this.contentRouter = new AppContentRouter({
      agentReach: this.agentReach,
      browserBridge: this.browserBridge,
    });
    this.xiaohongshu = new XiaohongshuWorkflow({
      browserBridge: this.browserBridge,
      agentReach: this.agentReach,
      confirmations: this.confirmations,
    });
    this.ecommerce = new EcommerceWorkflow({
      browserBridge: this.browserBridge,
    });
    this.outboundGate = opts.outboundGate ?? new OutboundConfirmationGate();
    this.nativeBridge =
      opts.nativeBridge ??
      new AppleNativeBridge({
        confirmationGate: this.outboundGate,
      });
    this.skillRegistry = opts.skillRegistry ?? new AppSkillRegistry();
    this.taskRegistry = opts.taskRegistry;
  }

  attachTaskRegistry(registry: TaskExecutionRegistry | undefined): void {
    this.taskRegistry = registry;
  }

  /**
   * Synchronizes BrowserBridgeManager runtime config from Service Market plugin prefs.
   */
  syncBrowserBridgeFromConfig(env: NodeJS.ProcessEnv = this.defaultEnv): BrowserBridgeManager {
    const stored = readServicePluginsConfig(env);
    const prefs = stored.pluginPrefs?.["authenticated-browser-bridge"] ?? {};
    const mode = parseBridgeMode(prefs.mode);
    const cdpEndpoint = asOptionalString(prefs.cdpEndpoint);
    this.browserBridge.setMode(mode);
    if (cdpEndpoint) {
      try {
        this.browserBridge.setCdpEndpoint(cdpEndpoint);
      } catch {
        /* ignore invalid user draft until validated on update */
      }
    }
    return this.browserBridge;
  }

  /**
   * Builds a fresh IM Connectors executor using live Service Market prefs and
   * vault-encrypted secrets (never exposes secrets to plaintext logs or UI).
   */
  createImExecutor(
    env: NodeJS.ProcessEnv = this.defaultEnv,
    overrides?: {
      pluginId?: string;
      ctx?: DriverContext;
    },
  ): ImConnectorsExecutor {
    const stored = readServicePluginsConfig(env);
    const prefsMap = stored.pluginPrefs ?? {};

    const feishuPrefs =
      overrides?.pluginId === "feishu-lark-connector" && overrides.ctx
        ? overrides.ctx.prefs
        : (prefsMap["feishu-lark-connector"] ?? {});
    const feishuSecrets =
      overrides?.pluginId === "feishu-lark-connector" && overrides.ctx
        ? overrides.ctx.secrets
        : getPluginSecrets("feishu-lark-connector", env);

    const slackPrefs =
      overrides?.pluginId === "slack-connector" && overrides.ctx
        ? overrides.ctx.prefs
        : (prefsMap["slack-connector"] ?? {});
    const slackSecrets =
      overrides?.pluginId === "slack-connector" && overrides.ctx
        ? overrides.ctx.secrets
        : getPluginSecrets("slack-connector", env);

    const tgPrefs =
      overrides?.pluginId === "telegram-connector" && overrides.ctx
        ? overrides.ctx.prefs
        : (prefsMap["telegram-connector"] ?? {});
    const tgSecrets =
      overrides?.pluginId === "telegram-connector" && overrides.ctx
        ? overrides.ctx.secrets
        : getPluginSecrets("telegram-connector", env);

    return createImConnectorsExecutor({
      confirmationGate: this.outboundGate,
      feishu: {
        appId: asString(feishuPrefs.appId) || asString(env.FEISHU_APP_ID),
        appSecret: asString(feishuSecrets.appSecret) || asString(env.FEISHU_APP_SECRET),
        userAccessToken:
          asOptionalString(feishuSecrets.userAccessToken) ||
          asOptionalString(env.FEISHU_USER_ACCESS_TOKEN),
        domain: feishuPrefs.domain === "lark" ? "lark" : "feishu",
      },
      slack: {
        botToken: asString(slackSecrets.botToken) || asString(env.SLACK_BOT_TOKEN),
        userToken:
          asOptionalString(slackSecrets.userToken) || asOptionalString(env.SLACK_USER_TOKEN),
        teamId: asOptionalString(slackPrefs.teamId) || asOptionalString(env.SLACK_TEAM_ID),
      },
      telegram: {
        botToken: asString(tgSecrets.botToken) || asString(env.TELEGRAM_BOT_TOKEN),
        authorizedChatIds: parseAuthorizedChatIds(tgPrefs.authorizedChatIds),
      },
    });
  }

  createNativeExecutor(): NativeAppsExecutor {
    return createNativeAppsExecutor(this.nativeBridge);
  }

  /**
   * Secret-free live status snapshot for Service Market UI and `/api/app-access/status`.
   */
  async getStatusSnapshot(opts: {
    env?: NodeJS.ProcessEnv;
    includeDoctor?: boolean;
    forceRefreshDoctor?: boolean;
    signal?: AbortSignal;
  } = {}): Promise<Record<string, unknown>> {
    const env = opts.env ?? this.defaultEnv;
    this.syncBrowserBridgeFromConfig(env);
    const browserStatus = this.browserBridge.getStatusSummary();
    const extensionDir =
      browserStatus.companionExtensionPath || resolve("extensions", "unapp-browser-bridge");
    const extensionExists = existsSync(resolve(extensionDir, "manifest.json"));

    let doctor: Record<string, unknown> | null = null;
    if (opts.includeDoctor) {
      try {
        const rep = await this.agentReach.doctor({
          forceRefresh: opts.forceRefreshDoctor,
          signal: opts.signal,
        });
        doctor = rep as unknown as Record<string, unknown>;
      } catch (err) {
        doctor = {
          installed: false,
          error: err instanceof Error ? err.message : "doctor_failed",
          platforms: [],
        };
      }
    }

    const stored = readServicePluginsConfig(env);
    const prefsMap = stored.pluginPrefs ?? {};
    const feishuPrefs = prefsMap["feishu-lark-connector"] ?? {};
    const feishuSec = getPluginSecrets("feishu-lark-connector", env);
    const slackSec = getPluginSecrets("slack-connector", env);
    const tgPrefs = prefsMap["telegram-connector"] ?? {};
    const tgSec = getPluginSecrets("telegram-connector", env);

    const nativeCapabilities = this.nativeBridge.probeCapabilities({
      includeIMessageProbe: true,
    });

    const skills = this.skillRegistry.list().map((s) => ({
      id: s.id,
      title: s.title,
      preferredStrategy: s.preferredStrategy,
      match: s.match,
      origin: s.origin,
      confirmRequiredActions: s.confirmRequiredActions,
      blockedActions: s.blockedActions,
    }));

    return {
      ok: true,
      browserBridge: {
        mode: browserStatus.mode,
        profileDir: browserStatus.profileDir,
        detectedBrowsers: browserStatus.detectedBrowsers,
        companionExtensionPath: extensionDir,
        companionExtensionReady: extensionExists,
        extensionRelay: browserStatus.extensionRelay,
        playwrightMcpConfigs: browserStatus.mcpConfigs,
      },
      agentReach: doctor,
      imConnectors: {
        feishu: {
          domain: feishuPrefs.domain === "lark" ? "lark" : "feishu",
          hasAppId: Boolean(asString(feishuPrefs.appId) || asString(env.FEISHU_APP_ID)),
          hasAppSecret: Boolean(asString(feishuSec.appSecret) || asString(env.FEISHU_APP_SECRET)),
          hasUserToken: Boolean(asString(feishuSec.userAccessToken)),
          configured: Boolean(
            (asString(feishuPrefs.appId) || asString(env.FEISHU_APP_ID)) &&
              (asString(feishuSec.appSecret) || asString(env.FEISHU_APP_SECRET)),
          ),
          mcpPackage: "@larksuiteoapi/lark-mcp",
        },
        slack: {
          hasBotToken: Boolean(asString(slackSec.botToken) || asString(env.SLACK_BOT_TOKEN)),
          hasUserToken: Boolean(asString(slackSec.userToken) || asString(env.SLACK_USER_TOKEN)),
          configured: Boolean(asString(slackSec.botToken) || asString(env.SLACK_BOT_TOKEN)),
        },
        telegram: {
          hasBotToken: Boolean(asString(tgSec.botToken) || asString(env.TELEGRAM_BOT_TOKEN)),
          authorizedChatCount: parseAuthorizedChatIds(tgPrefs.authorizedChatIds).length,
          configured: Boolean(asString(tgSec.botToken) || asString(env.TELEGRAM_BOT_TOKEN)),
        },
      },
      nativeApps: nativeCapabilities,
      appSkills: {
        count: skills.length,
        skills,
      },
    };
  }

  private pushLiveActivity(opts: {
    taskId?: string;
    runId?: string;
    id: string;
    title: string;
    detail?: string;
    kind?: "tool" | "research" | "computer_use";
    status: "running" | "done" | "waiting_approval" | "error";
    chips?: string[];
  }): void {
    if (!this.taskRegistry || !opts.taskId) return;
    try {
      const nowMs = Date.now();
      this.taskRegistry.recordActivityStep(
        opts.taskId,
        {
          id: opts.id,
          kind: opts.kind ?? "tool",
          title: opts.title,
          ...(opts.detail ? { detail: opts.detail } : {}),
          status: opts.status,
          ...(opts.chips?.length ? { chips: opts.chips } : {}),
          startedAt: nowMs,
          ...(opts.status === "done" || opts.status === "error"
            ? { finishedAt: nowMs }
            : {}),
        },
        { runId: opts.runId },
      );
    } catch {
      /* telemetry is best-effort */
    }
  }

  /**
   * Dispatches a P0 Browser Bridge / Agent-Reach tool with full payment hard-block,
   * confirmation gating, and live execution telemetry.
   */
  async dispatchBrowserTool(
    toolName: string,
    args: Record<string, unknown>,
    opts: {
      env?: NodeJS.ProcessEnv;
      signal?: AbortSignal;
      taskId?: string;
      runId?: string;
      bypassPaymentNever?: never;
    } = {},
  ): Promise<Record<string, unknown>> {
    const env = opts.env ?? this.defaultEnv;
    this.syncBrowserBridgeFromConfig(env);

    // Unbypassable Hard Payment Blocker check on every mutating browser tool entry
    assertNotPaymentAction({
      action: toolName,
      stage: asOptionalString(args.stage),
      label: asOptionalString(args.targetLabel) ?? asOptionalString(args.label),
      selector: asOptionalString(args.targetSelector) ?? asOptionalString(args.selector),
      url: asOptionalString(args.url),
      payload: args,
      isMutating:
        toolName === "app_ecommerce_cart_checkout" ||
        toolName === "app_xiaohongshu_note" ||
        toolName === "app_browser_open_login",
    });

    const stepId = `app-access-${toolName}-${Date.now().toString(36)}`;
    this.pushLiveActivity({
      taskId: opts.taskId,
      runId: opts.runId,
      id: stepId,
      kind: toolName.includes("search") || toolName.includes("compare") ? "research" : "tool",
      title: `Running ${toolName}`,
      status: "running",
      chips: [toolName],
    });

    try {
      let result: Record<string, unknown>;
      switch (toolName) {
        case "agent_reach_doctor": {
          const report = await this.agentReach.doctor({
            forceRefresh: asOptionalBoolean(args.forceRefresh),
            signal: opts.signal,
          });
          result = { ok: true, report };
          break;
        }
        case "app_content_search": {
          const res = await this.contentRouter.search({
            query: asString(args.query),
            platform: toBrowserPlatform(args.platform, "web"),
            limit: asOptionalNumber(args.limit),
            preferBrowser: asOptionalBoolean(args.preferBrowser),
            signal: opts.signal,
          });
          result = res as unknown as Record<string, unknown>;
          break;
        }
        case "app_content_read": {
          const res = await this.contentRouter.read({
            url: asString(args.url),
            platform: args.platform ? toBrowserPlatform(args.platform, "web") : undefined,
            preferBrowser: asOptionalBoolean(args.preferBrowser),
            signal: opts.signal,
          });
          result = res as unknown as Record<string, unknown>;
          break;
        }
        case "app_browser_bridge_status": {
          result = { ok: true, status: this.browserBridge.getStatusSummary() };
          break;
        }
        case "app_browser_mcp_config": {
          const mode = args.mode ? parseBridgeMode(args.mode) : undefined;
          result = { ok: true, config: this.browserBridge.buildPlaywrightMcpConfig(mode) };
          break;
        }
        case "app_browser_open_login": {
          const opened = await this.browserBridge.openLoginWindow({
            platform: toBrowserPlatform(args.platform, "xiaohongshu"),
            url: asOptionalString(args.url),
            mode: args.mode ? parseBridgeMode(args.mode) : undefined,
            signal: opts.signal,
          });
          result = opened as unknown as Record<string, unknown>;
          break;
        }
        case "app_xiaohongshu_search": {
          const searched = await this.xiaohongshu.searchNotes({
            query: asString(args.query),
            limit: asOptionalNumber(args.limit),
            preferBrowser: asOptionalBoolean(args.preferBrowser),
            signal: opts.signal,
          });
          result = searched as unknown as Record<string, unknown>;
          break;
        }
        case "app_xiaohongshu_note": {
          const noteRes = await this.xiaohongshu.prepareOrPublishNote(
            {
              title: asString(args.title),
              body: asString(args.body),
              tags: asStringArray(args.tags),
              imagePaths: asStringArray(args.imagePaths),
              mode: args.mode === "publish" ? "publish" : "draft",
              confirmed: asOptionalBoolean(args.confirmed),
              confirmationToken: asOptionalString(args.confirmationToken),
              visibility: args.visibility === "private" ? "private" : "public",
            },
            opts.signal,
          );
          result = noteRes as unknown as Record<string, unknown>;
          break;
        }
        case "app_ecommerce_compare": {
          const rawItems = Array.isArray(args.items) ? args.items : [];
          const items = rawItems
            .map((entry) => {
              if (!entry || typeof entry !== "object") return null;
              const rec = entry as Record<string, unknown>;
              const url = asString(rec.url);
              if (!url) return null;
              return {
                url,
                ...(rec.platform ? { platform: toEcommercePlatform(rec.platform) } : {}),
              };
            })
            .filter((x): x is { url: string; platform?: EcommercePlatform } => x !== null);
          const compared = await this.ecommerce.compareProducts({
            items,
            signal: opts.signal,
          });
          result = compared as unknown as Record<string, unknown>;
          break;
        }
        case "app_ecommerce_cart_checkout": {
          const stage = args.stage === "checkout_preview" ? "checkout_preview" : "add_to_cart";
          const res = await this.ecommerce.addToCartOrCheckoutPreview(
            {
              platform: toEcommercePlatform(args.platform),
              url: asString(args.url),
              itemId: asOptionalString(args.itemId),
              skuId: asOptionalString(args.skuId),
              skuLabel: asOptionalString(args.skuLabel),
              quantity: asOptionalNumber(args.quantity),
              stage,
              actionHint: asOptionalString(args.actionHint),
              targetSelector: asOptionalString(args.targetSelector),
              targetLabel: asOptionalString(args.targetLabel),
            },
            opts.signal,
          );
          result = res as unknown as Record<string, unknown>;
          break;
        }
        default:
          throw new PluginDriverError(
            "invalid_input",
            `Unknown browser bridge tool "${toolName}".`,
            400,
          );
      }

      const needsConfirm =
        result.status === "requires_confirmation" ||
        result.requiresConfirmation === true;
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: needsConfirm
          ? `Awaiting confirmation: ${toolName}`
          : `Completed ${toolName}`,
        status: needsConfirm ? "waiting_approval" : "done",
        chips: [toolName],
      });
      return result;
    } catch (err) {
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: `Stopped: ${toolName}`,
        detail: err instanceof Error ? err.message : String(err),
        status: "error",
        chips: [toolName],
      });
      throw err;
    }
  }

  /**
   * Dispatches a P1-A IM Connector tool (Feishu/Lark, Slack, Telegram).
   */
  async dispatchImTool(
    toolName: string,
    args: Record<string, unknown>,
    opts: {
      env?: NodeJS.ProcessEnv;
      signal?: AbortSignal;
      taskId?: string;
      runId?: string;
    } = {},
  ): Promise<Record<string, unknown>> {
    const env = opts.env ?? this.defaultEnv;
    const executor = this.createImExecutor(env);
    const stepId = `im-${toolName}-${Date.now().toString(36)}`;
    this.pushLiveActivity({
      taskId: opts.taskId,
      runId: opts.runId,
      id: stepId,
      title: `Running ${toolName}`,
      status: "running",
      chips: [toolName],
    });
    try {
      const out = await executor.execute(toolName, args, opts.signal);
      const record =
        out && typeof out === "object"
          ? (out as Record<string, unknown>)
          : { ok: true, result: out };
      const needsConfirm = record.requiresConfirmation === true;
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: needsConfirm
          ? `Awaiting recipient confirmation: ${toolName}`
          : `Completed ${toolName}`,
        status: needsConfirm ? "waiting_approval" : "done",
        chips: [toolName],
      });
      return record;
    } catch (err) {
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: `Failed: ${toolName}`,
        detail: err instanceof Error ? err.message : String(err),
        status: "error",
        chips: [toolName],
      });
      throw err;
    }
  }

  /**
   * Dispatches a P1-A macOS Native App or Apple Shortcuts tool.
   */
  async dispatchNativeTool(
    toolName: string,
    args: Record<string, unknown>,
    opts: {
      signal?: AbortSignal;
      taskId?: string;
      runId?: string;
    } = {},
  ): Promise<Record<string, unknown>> {
    const executor = this.createNativeExecutor();
    const stepId = `native-${toolName}-${Date.now().toString(36)}`;
    this.pushLiveActivity({
      taskId: opts.taskId,
      runId: opts.runId,
      id: stepId,
      title: `Running ${toolName}`,
      status: "running",
      chips: [toolName],
    });
    try {
      const out = await executor.execute(toolName, args, opts.signal);
      const record =
        out && typeof out === "object"
          ? (out as Record<string, unknown>)
          : { ok: true, result: out };
      const needsConfirm = record.requiresConfirmation === true;
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: needsConfirm
          ? `Awaiting confirmation: ${toolName}`
          : `Completed ${toolName}`,
        status: needsConfirm ? "waiting_approval" : "done",
        chips: [toolName],
      });
      return record;
    } catch (err) {
      this.pushLiveActivity({
        taskId: opts.taskId,
        runId: opts.runId,
        id: stepId,
        title: `Failed: ${toolName}`,
        detail: err instanceof Error ? err.message : String(err),
        status: "error",
        chips: [toolName],
      });
      throw err;
    }
  }

  /**
   * Matches declarative App Skills (`skills/apps/<id>/SKILL.md` + user skills).
   */
  matchAppSkill(args: {
    appName?: string;
    bundleId?: string;
    processName?: string;
    windowTitle?: string;
    url?: string;
    domain?: string;
    query?: string;
    includeBody?: boolean;
  }): Record<string, unknown> {
    const match = this.skillRegistry.match(args);
    return {
      ok: true,
      matched: Boolean(match),
      skill: match ? buildAppSkillMatchSummary(match) : null,
      ...(match && args.includeBody ? { body: match.skill.body } : {}),
      availableSkills: this.skillRegistry.list().map((s) => ({
        id: s.id,
        title: s.title,
        preferredStrategy: s.preferredStrategy,
        match: s.match,
        origin: s.origin,
      })),
    };
  }

  /**
   * Unified 3-tier execution policy classifier covering P0 Browser Bridge,
   * P1-A IM Connectors, and P1-A macOS Native Apps & Shortcuts.
   */
  classifyAction(req: ActionClassificationRequest): ActionPolicyVerdict | null {
    return (
      classifyBrowserBridgeAction(req) ??
      classifyImConnectorAction(req) ??
      classifyNativeAppAction(req)
    );
  }

  /**
   * Host action drivers plugged into `TaskExecutionRegistry` so approving a Tier 2
   * `ActionConfirmCard` (Xiaohongshu publish, Feishu/Slack/TG/iMessage/Mail send,
   * Apple Shortcut run) executes with a freshly bound single-use confirmation token,
   * while `HardPaymentBlocker` stays permanently unbypassable.
   */
  createHostActionDrivers(): Array<{ prefix: string; driver: HostActionDriver }> {
    const browserDriver: HostActionDriver = async (toolName, args, ctx) => {
      try {
        // Hard Payment Blocker FIRST — cannot ever be bypassed even after approval!
        assertNotPaymentAction({
          action: toolName,
          stage: asOptionalString(args.stage),
          label: asOptionalString(args.targetLabel) ?? asOptionalString(args.label),
          selector: asOptionalString(args.targetSelector) ?? asOptionalString(args.selector),
          url: asOptionalString(args.url),
          payload: args,
          isMutating: true,
        });
      } catch (err) {
        if (err instanceof HardPaymentBlockerError) {
          throw new TaskRunnerError("policy_denied", 403, err.message);
        }
        throw err;
      }

      if (toolName === "app_xiaohongshu_note" || toolName === "browser_bridge.xhs_publish") {
        // Issue a single-use token bound to the exact user-approved draft fields
        const title = asString(args.title);
        const body = asString(args.body);
        const tags = asStringArray(args.tags);
        const imagePaths = asStringArray(args.imagePaths);
        const mode = args.mode === "draft" ? "draft" : "publish";

        if (mode === "publish") {
          // Stage 1: ask workflow to issue a single-use token bound to this exact draft
          const preview = await this.xiaohongshu.prepareOrPublishNote(
            {
              title,
              body,
              tags,
              imagePaths,
              mode: "publish",
              confirmed: false,
            },
            ctx.signal,
          );
          if (preview.status !== "requires_confirmation") {
            return preview as unknown as Record<string, unknown>;
          }
          // Stage 2: consume the bound token now that ActionConfirmCard approval succeeded
          const published = await this.xiaohongshu.prepareOrPublishNote(
            {
              title,
              body,
              tags,
              imagePaths,
              mode: "publish",
              confirmed: true,
              confirmationToken: preview.confirmationToken,
            },
            ctx.signal,
          );
          return published as unknown as Record<string, unknown>;
        }
        const drafted = await this.xiaohongshu.prepareOrPublishNote(
          { title, body, tags, imagePaths, mode: "draft" },
          ctx.signal,
        );
        return drafted as unknown as Record<string, unknown>;
      }

      return await this.dispatchBrowserTool(toolName, args, {
        env: ctx.env,
        signal: ctx.signal,
      });
    };

    const imDriver: HostActionDriver = async (toolName, args, ctx) => {
      const executor = this.createImExecutor(ctx.env);
      const isSend = toolName.endsWith(".send_message");
      if (isSend) {
        const execArgs = {
          ...args,
          text: asString(args.draftContent) || asString(args.text),
          confirmed: true,
        };
        const out = await executor.execute(toolName, execArgs, ctx.signal);
        return (out && typeof out === "object"
          ? (out as Record<string, unknown>)
          : { ok: true, result: out });
      }
      const out = await executor.execute(toolName, args, ctx.signal);
      return (out && typeof out === "object"
        ? (out as Record<string, unknown>)
        : { ok: true, result: out });
    };

    const nativeDriver: HostActionDriver = async (toolName, args, ctx) => {
      const executor = this.createNativeExecutor();
      const isOutbound =
        toolName === "apple_imessage.send_message" ||
        toolName === "apple_mail.send_mail" ||
        toolName === "apple_shortcuts.run_shortcut";
      const execArgs = isOutbound
        ? {
            ...args,
            ...(asString(args.draftContent)
              ? {
                  text: asString(args.draftContent),
                  body: asString(args.draftContent),
                }
              : {}),
            confirmed: true,
          }
        : args;
      const out = await executor.execute(toolName, execArgs, ctx.signal);
      return (out && typeof out === "object"
        ? (out as Record<string, unknown>)
        : { ok: true, result: out });
    };

    return [
      { prefix: "browser_bridge.", driver: browserDriver },
      { prefix: "app_xiaohongshu_", driver: browserDriver },
      { prefix: "app_ecommerce_", driver: browserDriver },
      { prefix: "app_browser_", driver: browserDriver },
      { prefix: "feishu.", driver: imDriver },
      { prefix: "slack.", driver: imDriver },
      { prefix: "telegram.", driver: imDriver },
      { prefix: "apple_imessage.", driver: nativeDriver },
      { prefix: "apple_notes.", driver: nativeDriver },
      { prefix: "apple_reminders.", driver: nativeDriver },
      { prefix: "apple_calendar.", driver: nativeDriver },
      { prefix: "apple_mail.", driver: nativeDriver },
      { prefix: "apple_shortcuts.", driver: nativeDriver },
    ];
  }

  /**
   * Service Market plugin invoker for P0 Browser Bridge plugins.
   */
  async invokeBrowserPlugin(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
    ctx: DriverContext,
  ): Promise<unknown> {
    this.syncBrowserBridgeFromConfig(ctx.env);
    if (pluginId === "agent-reach-cli") {
      if (method === "doctor") {
        return await this.dispatchBrowserTool("agent_reach_doctor", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "search") {
        return await this.dispatchBrowserTool("app_content_search", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "read") {
        return await this.dispatchBrowserTool("app_content_read", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
    }
    if (pluginId === "authenticated-browser-bridge") {
      if (method === "status") {
        return await this.dispatchBrowserTool("app_browser_bridge_status", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "mcp_config") {
        return await this.dispatchBrowserTool("app_browser_mcp_config", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "open_login") {
        return await this.dispatchBrowserTool("app_browser_open_login", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
    }
    if (pluginId === "xiaohongshu-creator-bridge") {
      if (method === "search") {
        return await this.dispatchBrowserTool("app_xiaohongshu_search", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "prepare_or_publish_note") {
        return await this.dispatchBrowserTool("app_xiaohongshu_note", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
    }
    if (pluginId === "ecommerce-authenticated-bridge") {
      if (method === "compare") {
        return await this.dispatchBrowserTool("app_ecommerce_compare", args, {
          env: ctx.env,
          signal: ctx.signal,
        });
      }
      if (method === "cart_or_checkout_preview") {
        try {
          return await this.dispatchBrowserTool("app_ecommerce_cart_checkout", args, {
            env: ctx.env,
            signal: ctx.signal,
          });
        } catch (err) {
          if (err instanceof HardPaymentBlockerError) {
            throw new PluginDriverError("payment_blocked", err.message, 403);
          }
          throw err;
        }
      }
    }
    throw new PluginDriverError(
      "invalid_input",
      `Unsupported method "${method}" for plugin "${pluginId}".`,
      400,
    );
  }

  /**
   * Two-phase write preview for P0 Browser Bridge write methods in Service Market.
   */
  previewBrowserWrite(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    if (pluginId === "ecommerce-authenticated-bridge") {
      try {
        assertNotPaymentAction({
          action: method,
          stage: asOptionalString(args.stage),
          label: asOptionalString(args.targetLabel) ?? asOptionalString(args.label),
          selector: asOptionalString(args.targetSelector) ?? asOptionalString(args.selector),
          url: asOptionalString(args.url),
          payload: args,
          isMutating: true,
        });
      } catch (err) {
        if (err instanceof HardPaymentBlockerError) {
          throw new PluginDriverError("payment_blocked", err.message, 403);
        }
        throw err;
      }
      return {
        target: `${toEcommercePlatform(args.platform).toUpperCase()} Cart / Checkout Preview`,
        url: asString(args.url),
        skuLabel: asString(args.skuLabel) || asString(args.skuId) || "Default SKU",
        quantity: asOptionalNumber(args.quantity) ?? 1,
        stage: args.stage === "checkout_preview" ? "checkout_preview" : "add_to_cart",
        paymentBlocked: true,
      };
    }
    if (pluginId === "xiaohongshu-creator-bridge") {
      return {
        target: "Xiaohongshu Creator Center",
        mode: args.mode === "publish" ? "publish" : "draft",
        title: asString(args.title),
        bodyPreview: asString(args.body).slice(0, 400),
        tags: asStringArray(args.tags) ?? [],
      };
    }
    if (pluginId === "authenticated-browser-bridge" && method === "open_login") {
      return {
        target: "Browser Login Window",
        platform: toBrowserPlatform(args.platform, "xiaohongshu"),
        url: asOptionalString(args.url) ?? "",
      };
    }
    return { pluginId, method, args };
  }

  /**
   * Service Market plugin invoker for P1-A IM Connectors.
   */
  async invokeImPlugin(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
    ctx: DriverContext,
  ): Promise<unknown> {
    const prefix =
      pluginId === "feishu-lark-connector"
        ? "feishu"
        : pluginId === "slack-connector"
          ? "slack"
          : pluginId === "telegram-connector"
            ? "telegram"
            : null;
    if (!prefix) {
      throw new PluginDriverError("plugin_not_found", `Unknown IM plugin "${pluginId}".`, 404);
    }
    const executor = this.createImExecutor(ctx.env, { pluginId, ctx });
    const toolName = `${prefix}.${method}`;
    const finalArgs = method === "send_message" ? { ...args, confirmed: true } : args;
    try {
      return await executor.execute(toolName, finalArgs, ctx.signal);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 400;
      const rawCode = (err as { code?: string })?.code;
      const code =
        rawCode === "not_configured"
          ? "not_configured"
          : rawCode === "confirmation_required"
            ? "confirmation_required"
            : rawCode === "invalid_input"
              ? "invalid_input"
              : "upstream_failed";
      throw new PluginDriverError(
        code,
        err instanceof Error ? err.message : "IM connector invocation failed.",
        status,
      );
    }
  }

  previewImWrite(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    const platform =
      pluginId === "feishu-lark-connector"
        ? "Feishu / 飞书"
        : pluginId === "slack-connector"
          ? "Slack"
          : "Telegram";
    const recipient =
      asString(args.recipientDisplayName) ||
      asString(args.channelName) ||
      asString(args.recipientId) ||
      asString(args.channelId) ||
      String(args.chatId ?? "");
    const text = asString(args.text) || asString(args.draftContent);
    return {
      target: platform,
      method,
      recipient,
      channelOrThreadName: asString(args.channelOrThreadName) || asString(args.channelName),
      textPreview: text.slice(0, 600),
    };
  }

  /**
   * Service Market plugin invoker for P1-A macOS Native Apps & Shortcuts.
   */
  async invokeNativePlugin(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
    ctx: DriverContext,
  ): Promise<unknown> {
    const executor = this.createNativeExecutor();
    const mapMethodToTool = (): string | null => {
      if (pluginId === "apple-imessage") {
        return `apple_imessage.${method}`;
      }
      if (pluginId === "apple-shortcuts") {
        return `apple_shortcuts.${method}`;
      }
      if (pluginId === "apple-productivity") {
        if (method === "search_notes" || method === "create_note") {
          return `apple_notes.${method}`;
        }
        if (method === "list_reminders" || method === "create_reminder") {
          return `apple_reminders.${method}`;
        }
        if (method === "list_calendar_events") {
          return "apple_calendar.list_events";
        }
        if (method === "search_mail") return "apple_mail.search_mail";
        if (method === "create_mail_draft") return "apple_mail.create_draft";
        if (method === "send_mail") return "apple_mail.send_mail";
      }
      return null;
    };

    const toolName = mapMethodToTool();
    if (!toolName) {
      throw new PluginDriverError(
        "invalid_input",
        `Unsupported method "${method}" for plugin "${pluginId}".`,
        400,
      );
    }
    const isOutbound =
      method === "send_message" || method === "send_mail" || method === "run_shortcut";
    const finalArgs = isOutbound ? { ...args, confirmed: true } : args;
    try {
      return await executor.execute(toolName, finalArgs, ctx.signal);
    } catch (err) {
      const status = (err as { status?: number })?.status ?? 400;
      const rawCode = (err as { code?: string })?.code;
      const code =
        rawCode === "platform_not_supported"
          ? "platform_unsupported"
          : rawCode === "confirmation_required"
            ? "confirmation_required"
            : rawCode === "invalid_input"
              ? "invalid_input"
              : "upstream_failed";
      throw new PluginDriverError(
        code,
        err instanceof Error ? err.message : "macOS native app invocation failed.",
        status,
      );
    }
  }

  previewNativeWrite(
    pluginId: string,
    method: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    if (pluginId === "apple-imessage") {
      return {
        target: "Apple iMessage",
        recipient: asString(args.recipientDisplayName) || asString(args.recipient),
        textPreview: asString(args.text).slice(0, 600),
      };
    }
    if (pluginId === "apple-productivity" && method === "send_mail") {
      return {
        target: "Apple Mail",
        recipient: Array.isArray(args.to) ? args.to.join(", ") : asString(args.to),
        subject: asString(args.subject),
        bodyPreview: asString(args.body).slice(0, 600),
      };
    }
    return {
      target: "Apple Shortcuts",
      shortcutName: asString(args.name),
      inputPreview: asString(args.inputText).slice(0, 400),
    };
  }
}

let sharedRuntime: AppAccessRuntime | null = null;

export function getAppAccessRuntime(): AppAccessRuntime {
  if (!sharedRuntime) {
    sharedRuntime = new AppAccessRuntime();
  }
  return sharedRuntime;
}
