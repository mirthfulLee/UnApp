import { smartTruncate } from "../../src/smartTruncate.ts";
import { checkClaudeCliVersion } from "../acp.ts";
import {
  probeAcpRegistry,
  resolveAcpTarget,
  type AcpPresetId,
} from "../acpRegistry.ts";
import { checkAgyAvailability } from "../antigravity.ts";
import { checkCodexAppServerSupport, execute as executeCodex } from "../codex.ts";
import { say } from "../locale.ts";
import { readAgUiConfig } from "./agUi.ts";
import { readOpenAIConfig } from "./openaiCompatible.ts";
import {
  UNIFIED_AGENT_IDS,
  isTestDemoEnabled,
  isUnifiedAgentId,
  normalizeAgentId,
  unifiedAgentToAcpAgentId,
  unifiedAgentToLegacyProvider,
  type UnifiedAgentId,
} from "./agentIds.ts";

export {
  UNIFIED_AGENT_IDS,
  isTestDemoEnabled,
  isUnifiedAgentId,
  normalizeAgentId,
  unifiedAgentToAcpAgentId,
  unifiedAgentToLegacyProvider,
  type UnifiedAgentId,
};
export type AgentCategory = "subscription" | "protocol" | "demo";
export type AgentDriverKind =
  | "acp"
  | "codex"
  | "claude"
  | "openai-compatible"
  | "ag-ui"
  | "acp-custom"
  | "demo";
export type AgentTransportKind =
  | "acp"
  | "app-server"
  | "codex-exec"
  | "claude-cli"
  | "agy-cli"
  | "http-sse"
  | "ag-ui"
  | "offline-demo";
export type ReadOnlyIsolation = "protocol" | "sandbox" | "endpoint" | "offline";

export type AgentCapabilities = {
  readonly streaming: boolean;
  readonly jsonSchema: boolean;
  readonly attachments: boolean;
  readonly readOnlyIsolation: ReadOnlyIsolation;
};

export type AgentCatalogEntry = {
  readonly id: UnifiedAgentId;
  readonly name: string;
  readonly vendor: string;
  readonly category: AgentCategory;
  readonly kind: AgentDriverKind;
  readonly transports: readonly AgentTransportKind[];
  readonly capabilities: AgentCapabilities;
  readonly acpPresetId?: AcpPresetId;
  readonly installHint: string;
};

export type UnifiedAgentStatus = {
  id: UnifiedAgentId;
  name: string;
  vendor: string;
  category: AgentCategory;
  kind: AgentDriverKind;
  available: boolean;
  detectedTransport: AgentTransportKind | null;
  transports: AgentTransportKind[];
  capabilities: AgentCapabilities;
  detail: string;
  resolvedCommand?: string;
  installHint?: string;
};

const ACP_CAPS: AgentCapabilities = Object.freeze({
  streaming: true,
  jsonSchema: false,
  attachments: true,
  readOnlyIsolation: "protocol",
});

const CODEX_CAPS: AgentCapabilities = Object.freeze({
  streaming: true,
  jsonSchema: true,
  attachments: true,
  readOnlyIsolation: "sandbox",
});

const CLAUDE_CAPS: AgentCapabilities = Object.freeze({
  streaming: true,
  jsonSchema: true,
  attachments: true,
  readOnlyIsolation: "protocol",
});

const ENDPOINT_CAPS: AgentCapabilities = Object.freeze({
  streaming: true,
  jsonSchema: true,
  attachments: true,
  readOnlyIsolation: "endpoint",
});

const DEMO_CAPS: AgentCapabilities = Object.freeze({
  streaming: true,
  jsonSchema: true,
  attachments: true,
  readOnlyIsolation: "offline",
});

/**
 * Single authoritative catalog of all UnApp AI backends.
 * Every subscription agent, protocol endpoint, and demo backend appears exactly once.
 */
export const AGENT_CATALOG: readonly AgentCatalogEntry[] = Object.freeze([
  // ── Local Subscription Agents ─────────────────────────────────────────────
  {
    id: "antigravity",
    name: "Google Antigravity",
    vendor: "Google",
    category: "subscription",
    kind: "acp",
    transports: ["acp", "agy-cli"],
    capabilities: Object.freeze({
      streaming: true,
      jsonSchema: true,
      attachments: true,
      readOnlyIsolation: "protocol",
    }),
    acpPresetId: "antigravity-acp",
    installHint:
      "Install Antigravity CLI (`agy`) and ensure `agy acp` is available in PATH",
  },
  {
    id: "codex",
    name: "Codex",
    vendor: "OpenAI",
    category: "subscription",
    kind: "codex",
    transports: ["app-server", "codex-exec", "acp"],
    capabilities: CODEX_CAPS,
    installHint: "Install Codex CLI (`npm i -g @openai/codex`) and sign in",
  },
  {
    id: "claude",
    name: "Claude Code",
    vendor: "Anthropic",
    category: "subscription",
    kind: "claude",
    transports: ["acp", "claude-cli"],
    capabilities: CLAUDE_CAPS,
    acpPresetId: "claude-acp",
    installHint:
      "Install `claude` CLI (or `npm i -g @zed-industries/claude-agent-acp`)",
  },
  {
    id: "cursor",
    name: "Cursor",
    vendor: "Cursor",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "cursor",
    installHint:
      "Install Cursor CLI (`cursor-agent`) so `cursor-agent acp` is available",
  },
  {
    id: "grok-build",
    name: "Grok Build",
    vendor: "xAI",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "grok-build",
    installHint:
      "Install Grok CLI (`grok`) with ACP `grok agent stdio` support",
  },
  {
    id: "muse-code",
    name: "Muse Code",
    vendor: "Muse",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "muse-code",
    installHint:
      "Install Muse Code CLI (`muse-code`) so `muse-code acp` is available",
  },
  {
    id: "opencode",
    name: "OpenCode",
    vendor: "Anomaly",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "opencode",
    installHint: "brew install opencode  (or npm i -g opencode-ai)",
  },
  {
    id: "minimax-code",
    name: "MiniMax Code",
    vendor: "MiniMax",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "minimax-code",
    installHint:
      "Install MiniMax Code CLI (`mcode` / `minimax-code`) with `acp` subcommand",
  },
  {
    id: "mimo-code",
    name: "MiMo Code",
    vendor: "Xiaomi",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "mimo-code",
    installHint:
      "Install MiMo Code CLI (`mimo-code` / `mimo`) locally with `acp` subcommand",
  },
  {
    id: "amp",
    name: "Amp",
    vendor: "Sourcegraph",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "amp-acp",
    installHint: "npm i -g @sourcegraph/amp  (provides `amp acp`)",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    vendor: "Alibaba",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "qwen-code",
    installHint: "npm i -g @qwen-code/qwen-code  (provides `qwen --acp`)",
  },
  {
    id: "codebuddy-code",
    name: "CodeBuddy Code",
    vendor: "Tencent",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "codebuddy-code",
    installHint:
      "npm i -g @tencent-ai/codebuddy-code  (provides `codebuddy --acp`)",
  },
  {
    id: "kimi-code",
    name: "Kimi Code",
    vendor: "Moonshot AI",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "kimi-code",
    installHint: "Install Kimi Code CLI (`kimi`) so `kimi acp` is available",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    vendor: "Google",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "gemini",
    installHint: "npm i -g @google/gemini-cli  (provides `gemini --acp`)",
  },
  {
    id: "github-copilot-cli",
    name: "GitHub Copilot CLI",
    vendor: "GitHub",
    category: "subscription",
    kind: "acp",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    acpPresetId: "github-copilot-cli",
    installHint: "npm i -g @github/copilot  (provides `copilot --acp`)",
  },

  // ── Protocol Endpoints ────────────────────────────────────────────────────
  {
    id: "openai-compatible",
    name: "OpenAI-Compatible API",
    vendor: "OpenAI / Custom",
    category: "protocol",
    kind: "openai-compatible",
    transports: ["http-sse"],
    capabilities: ENDPOINT_CAPS,
    installHint:
      "Configure API Base URL and Model ID in Runtime Settings or env vars",
  },
  {
    id: "ag-ui",
    name: "AG-UI Endpoint",
    vendor: "AG-UI / Antigravity",
    category: "protocol",
    kind: "ag-ui",
    transports: ["ag-ui"],
    capabilities: ENDPOINT_CAPS,
    installHint:
      "Configure an http(s) AG-UI SSE endpoint URL (@ag-ui/antigravity)",
  },
  {
    id: "acp-custom",
    name: "Custom ACP Command",
    vendor: "Custom",
    category: "protocol",
    kind: "acp-custom",
    transports: ["acp"],
    capabilities: ACP_CAPS,
    installHint:
      "Configure a local ACP binary path and safe arguments (no npx/uvx)",
  },

  // ── Offline Demo ──────────────────────────────────────────────────────────
  {
    id: "demo-stream",
    name: "Offline Stream Demo",
    vendor: "UnApp",
    category: "demo",
    kind: "demo",
    transports: ["offline-demo"],
    capabilities: DEMO_CAPS,
    installHint: "Built-in zero-config offline progressive streaming demo",
  },
]);

const CATALOG_MAP = new Map<UnifiedAgentId, AgentCatalogEntry>(
  AGENT_CATALOG.map((entry) => [entry.id, entry]),
);

export function getAgentCatalogEntry(id: UnifiedAgentId): AgentCatalogEntry {
  const entry = CATALOG_MAP.get(id);
  if (!entry) throw new Error(`Unknown agent catalog id: ${id}`);
  return entry;
}

function truncateDetail(text: string): string {
  return smartTruncate(text, 150);
}

export async function probeUnifiedAgentCatalog(
  signal: AbortSignal,
  opts: {
    env?: NodeJS.ProcessEnv;
    customAcp?: { command?: string; args?: readonly string[] };
  } = {},
): Promise<UnifiedAgentStatus[]> {
  const env = opts.env ?? process.env;
  const acpDetected = probeAcpRegistry({ env });
  const acpById = new Map(acpDetected.map((item) => [item.id, item]));

  const preferCodexExec = env.UNAPP_CODEX_TRANSPORT?.trim() === "exec";

  const [codexBase, codexHasAppServer, agyCheck, claudeCheck] =
    await Promise.all([
      executeCodex(null, signal)
        .then((res) => (res as { codex: { available: boolean; detail: string } }).codex)
        .catch(() => ({
          available: false,
          detail: say("Codex 客户端检查失败。"),
        })),
      preferCodexExec
        ? Promise.resolve(false)
        : checkCodexAppServerSupport(signal).catch(() => false),
      checkAgyAvailability(signal, env).catch(() => ({
        available: false,
        version: null,
        acpSupported: false,
        detail: say("未找到本机 Antigravity CLI（agy）。"),
      })),
      (async () => {
        const claudePreset = acpById.get("claude-acp");
        if (!claudePreset?.installed || !claudePreset.executable) {
          return {
            available: false,
            transport: null as AgentTransportKind | null,
            version: null as string | null,
            resolvedCommand: claudePreset?.resolvedCommand,
          };
        }
        if (claudePreset.transport === "acp") {
          return {
            available: true,
            transport: "acp" as AgentTransportKind,
            version: null,
            resolvedCommand: claudePreset.resolvedCommand,
          };
        }
        const target = resolveAcpTarget({ agentId: "claude-acp" }, { env });
        if (!target.found) {
          return {
            available: false,
            transport: null as AgentTransportKind | null,
            version: null,
            resolvedCommand: claudePreset.resolvedCommand,
          };
        }
        const ver = await checkClaudeCliVersion(
          target.executable,
          target.environment,
          signal,
        );
        return {
          available: Boolean(ver.ok && ver.version),
          transport: (ver.ok && ver.version ? "claude-cli" : null) as
            | AgentTransportKind
            | null,
          version: ver.version,
          resolvedCommand: claudePreset.resolvedCommand,
        };
      })(),
    ]);

  const codexAcpPreset = acpById.get("codex-acp");
  const openaiCfg = readOpenAIConfig(env);
  const agUiCfg = readAgUiConfig(env);
  const customAcpTarget = resolveAcpTarget(
    {
      agentId: "custom",
      customCommand: opts.customAcp?.command,
      customArgs: opts.customAcp?.args,
    },
    { env },
  );

  const demoEnabled = isTestDemoEnabled(env);
  const catalogEntries = demoEnabled
    ? AGENT_CATALOG
    : AGENT_CATALOG.filter((entry) => entry.category !== "demo");

  return catalogEntries.map((entry): UnifiedAgentStatus => {
    if (entry.id === "antigravity") {
      const detectedTransport: AgentTransportKind | null = !agyCheck.available
        ? null
        : agyCheck.acpSupported
          ? "acp"
          : "agy-cli";
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: agyCheck.available,
        detectedTransport,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(agyCheck.detail),
        resolvedCommand: agyCheck.acpSupported
          ? "agy acp --stdio --sandbox --disable-telemetry"
          : 'agy -p --output-format stream-json --sandbox',
        installHint: entry.installHint,
      };
    }

    if (entry.id === "codex") {
      const hasCodexAcp = Boolean(codexAcpPreset?.installed);
      const detectedTransport: AgentTransportKind | null = codexBase.available
        ? codexHasAppServer
          ? "app-server"
          : "codex-exec"
        : hasCodexAcp
          ? "acp"
          : null;
      const available = codexBase.available || hasCodexAcp;
      const suffix =
        codexBase.available && codexHasAppServer
          ? hasCodexAcp
            ? " · app-server (+ codex-acp)"
            : " · app-server"
          : !codexBase.available && hasCodexAcp
            ? "Codex · codex-acp (ACP)"
            : "";
      const detail = codexBase.available
        ? `${codexBase.detail}${suffix}`
        : hasCodexAcp
          ? suffix
          : codexBase.detail;
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available,
        detectedTransport,
        transports: [...entry.transports],
        capabilities: {
          ...entry.capabilities,
          streaming: detectedTransport !== "codex-exec",
        },
        detail: truncateDetail(detail),
        resolvedCommand:
          detectedTransport === "app-server"
            ? "codex app-server --stdio"
            : detectedTransport === "acp"
              ? "codex-acp"
              : "codex exec --sandbox read-only",
        installHint: entry.installHint,
      };
    }

    if (entry.id === "claude") {
      const detail = claudeCheck.available
        ? claudeCheck.transport === "acp"
          ? `Claude Code · ${claudeCheck.resolvedCommand ?? "claude-agent-acp"} (ACP)`
          : `Claude Code · claude ${claudeCheck.version}${say("（只读流式）")}`
        : `${entry.name} ${say("未安装")}`;
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: claudeCheck.available,
        detectedTransport: claudeCheck.transport,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(detail),
        resolvedCommand: claudeCheck.resolvedCommand,
        installHint: entry.installHint,
      };
    }

    if (entry.kind === "acp" && entry.acpPresetId) {
      const preset = acpById.get(entry.acpPresetId);
      const installed = Boolean(preset?.installed);
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: installed,
        detectedTransport: installed ? "acp" : null,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(
          installed
            ? `${entry.name} (${preset?.resolvedCommand ?? "acp"}) · ACP`
            : `${entry.name} ${say("未安装")}`,
        ),
        resolvedCommand: preset?.resolvedCommand,
        installHint: entry.installHint,
      };
    }

    if (entry.id === "openai-compatible") {
      let detail = say("未配置 OpenAI-compatible 端点");
      if (openaiCfg) {
        let host = openaiCfg.apiBase;
        try {
          host = new URL(openaiCfg.apiBase).host;
        } catch {
          /* ignore */
        }
        detail = `OpenAI-compatible · ${openaiCfg.model} @ ${host}`;
      }
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: Boolean(openaiCfg),
        detectedTransport: openaiCfg ? "http-sse" : null,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(detail),
        installHint: entry.installHint,
      };
    }

    if (entry.id === "ag-ui") {
      let detail = say("未配置 AG-UI 端点地址");
      if (agUiCfg.endpointUrl) {
        let host = agUiCfg.endpointUrl;
        try {
          host = new URL(agUiCfg.endpointUrl).host;
        } catch {
          /* ignore */
        }
        detail = `AG-UI · ${host} (@ag-ui/antigravity)`;
      }
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: Boolean(agUiCfg.endpointUrl),
        detectedTransport: agUiCfg.endpointUrl ? "ag-ui" : null,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(detail),
        installHint: entry.installHint,
      };
    }

    if (entry.id === "acp-custom") {
      return {
        id: entry.id,
        name: entry.name,
        vendor: entry.vendor,
        category: entry.category,
        kind: entry.kind,
        available: customAcpTarget.found,
        detectedTransport: customAcpTarget.found ? "acp" : null,
        transports: [...entry.transports],
        capabilities: { ...entry.capabilities },
        detail: truncateDetail(
          customAcpTarget.found
            ? `Custom ACP · ${customAcpTarget.resolvedCommand}`
            : customAcpTarget.reason,
        ),
        resolvedCommand: customAcpTarget.found
          ? customAcpTarget.resolvedCommand
          : undefined,
        installHint: entry.installHint,
      };
    }

    // demo-stream
    return {
      id: entry.id,
      name: entry.name,
      vendor: entry.vendor,
      category: entry.category,
      kind: entry.kind,
      available: true,
      detectedTransport: "offline-demo",
      transports: [...entry.transports],
      capabilities: { ...entry.capabilities },
      detail: say("本地离线流式演示（零外网、可控帧率与故障注入）"),
      installHint: entry.installHint,
    };
  });
}
