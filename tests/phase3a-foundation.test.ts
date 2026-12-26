import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_PA_AVATAR_ID,
  MAX_CUSTOM_AVATAR_BYTES,
  PA_AVATAR_IDS,
  PA_AVATARS,
  PA_PRESET_TEMPLATES,
  avatarLabel,
  isBuiltinAvatarId,
  isSafeCustomAvatarDataUrl,
  isValidProfileAvatar,
  localizedPaPreset,
  resolveProfileAvatar,
} from "../src/avatars.ts";
import { initialDirectory, profile } from "../src/identity.ts";
import {
  blankWorkspace,
  createList,
  openTask,
  setWindowAgent,
  setWindowModelSelection,
  type Workspace,
} from "../src/model.ts";
import {
  agentModelCatalogSchema,
  command,
  normalizeEffortOverride,
  normalizeModelOverride,
  streamCommand,
  type Command,
} from "../src/protocol.ts";
import { commitRun, type Job } from "../src/queue.ts";
import { context, preview } from "../src/intents.ts";
import { openHome } from "../src/workspace.ts";
import { migrate } from "../src/scenes.ts";
import { createStorageController } from "../src/storage/index.ts";
import { workspaceStorageKeyFor } from "../src/storage/adapter.ts";
import { WorkspaceDatabase } from "../bridge/workspaceDb.ts";
import { allowedAgentModels, isAgentModelsUrl } from "../bridge/http.ts";
import {
  clearModelCatalogCache,
  extractAcpSessionModelCatalog,
  getAgentModelCatalog,
  groupAcpModelsByFamily,
  parseCodexModelList,
  probeAcpSessionModels,
  probeCodexAppServerModels,
  probeOpenAICompatibleModels,
  readCodexModelsCacheFile,
  resolveAcpModelAndEffort,
} from "../bridge/modelCatalog.ts";
import { buildClaudeCliArgs } from "../bridge/acp.ts";
import { buildAgyArgs } from "../bridge/antigravity.ts";
import { buildExecArgs } from "../bridge/codex.ts";
import {
  executeCodexAppServer,
  streamCodexAppServer,
} from "../bridge/codexAppServer.ts";
import {
  createAcpProvider,
  createOpenAICompatibleProvider,
} from "../bridge/providers/index.ts";
import { buildSandboxedEnv } from "../bridge/sandboxRunner.ts";
import type { StreamEvent } from "../src/ui/stream.ts";

const MOCK_CODEX_SCRIPT = resolve("tests/fixtures/mockCodexAppServer.mjs");
const MOCK_ACP_AGENT = resolve("tests/fixtures/mockAcpAgent.mjs");

const BASE_COMMAND: Command = {
  provider: "codex",
  lang: "en",
  text: "Build a sprint tracker",
  today: "2026-12-25",
  activePlan: null,
  activeList: null,
  plans: [],
  lists: [],
};

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

async function withMockLocalStorage<T>(
  fn: (ls: MemoryStorage) => T | Promise<T>,
): Promise<T> {
  const prevL = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const ls = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: ls,
    configurable: true,
    writable: true,
  });
  try {
    return await fn(ls);
  } finally {
    if (prevL) Object.defineProperty(globalThis, "localStorage", prevL);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockWorkspaceFetch(db: WorkspaceDatabase): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input), "http://127.0.0.1:4217");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/workspace/status" && method === "GET") {
      return new Response(
        JSON.stringify(db.status(url.searchParams.get("scope") ?? undefined)),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname === "/api/workspace/state" && method === "GET") {
      const st = db.readState({
        scopeId: url.searchParams.get("scope") ?? undefined,
        paId: url.searchParams.get("paId") ?? undefined,
        workspaceKey: url.searchParams.get("workspaceKey") ?? undefined,
      });
      return new Response(JSON.stringify({ ok: true, ...st }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname === "/api/workspace/state" && method === "PUT") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const res = db.writeState(body);
      if (!res.ok) {
        return new Response(
          JSON.stringify({
            error: "conflict",
            currentVersion: res.currentVersion,
            updatedAt: res.updatedAt,
            state: res.state,
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(res), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };
}

// ── 1. Built-in 8 cartoon PA avatars, size budgets, presets, and legacy PA compat ──

test("8 built-in cartoon PA avatars exist in public/avatars/, are valid JPEGs <= 25 KB each (< 200 KB total), and presets are complete", () => {
  assert.equal(PA_AVATAR_IDS.length, 8);
  assert.equal(PA_AVATARS.length, 8);
  const accents = new Set<string>();
  let totalBytes = 0;

  for (const item of PA_AVATARS) {
    assert.ok(isBuiltinAvatarId(item.id));
    assert.equal(item.src, `/avatars/${item.id}.jpg`);
    assert.ok(avatarLabel(item, "en").length > 0);
    assert.ok(avatarLabel(item, "zh").length > 0);
    accents.add(item.accent);

    const filePath = resolve("public", item.src.replace(/^\/+/, ""));
    assert.equal(existsSync(filePath), true, `Missing avatar asset: ${filePath}`);
    const st = statSync(filePath);
    assert.ok(st.size > 1000, `Avatar asset unexpectedly tiny: ${item.id}`);
    assert.ok(
      st.size <= 25 * 1024,
      `Avatar ${item.id} exceeded 25 KB budget (${st.size} bytes)`,
    );
    const bytes = readFileSync(filePath);
    assert.equal(bytes[0], 0xff, `${item.id} must be valid JPEG (0xFF)`);
    assert.equal(bytes[1], 0xd8, `${item.id} must be valid JPEG (0xD8)`);
    totalBytes += st.size;
  }

  assert.equal(accents.size, 8, "Each avatar should have a distinct accent color");
  assert.ok(
    totalBytes < 200 * 1024,
    `Total avatar bundle exceeded 200 KB (${totalBytes} bytes)`,
  );

  // 5 non-technical everyday PA starter templates
  assert.equal(PA_PRESET_TEMPLATES.length, 5);
  for (const tpl of PA_PRESET_TEMPLATES) {
    assert.ok(isBuiltinAvatarId(tpl.avatar));
    const zh = localizedPaPreset(tpl, "zh");
    const en = localizedPaPreset(tpl, "en");
    assert.ok(zh.name.length > 0 && zh.role.length > 0);
    assert.ok(en.name.length > 0 && en.role.length > 0);
  }
});

test("Profile avatar schema & resolver remain 100% backward compatible with legacy PAs and validate custom data URLs", () => {
  // Default directory assigns pa-sunny-bot
  const initDir = initialDirectory();
  assert.equal(initDir.profiles[0].avatar, DEFAULT_PA_AVATAR_ID);

  // Legacy PA record without `avatar` parses cleanly & resolves default cartoon avatars
  const legacyDefault = profile.parse({
    id: "default",
    name: "Personal",
    role: "Personal assistant",
  });
  assert.equal(legacyDefault.avatar, undefined);
  assert.equal(resolveProfileAvatar(legacyDefault, 0).id, "pa-sunny-bot");

  const legacySecond = profile.parse({
    id: crypto.randomUUID(),
    name: "Travel",
    role: "Trip helper",
  });
  const legacyThird = profile.parse({
    id: crypto.randomUUID(),
    name: "Finance",
    role: "Expense keeper",
  });
  const resolved2 = resolveProfileAvatar(legacySecond, 1);
  const resolved3 = resolveProfileAvatar(legacyThird, 2);
  assert.equal(resolved2.id, "pa-scholar-owl");
  assert.equal(resolved3.id, "pa-explorer-shiba");
  assert.notEqual(resolved2.id, resolved3.id);

  // Valid small custom JPEG data URL passes validation
  const smallJpegB64 = Buffer.alloc(1024, 0xaa).toString("base64");
  const validCustom = `data:image/jpeg;base64,${smallJpegB64}`;
  assert.equal(isSafeCustomAvatarDataUrl(validCustom), true);
  assert.equal(isValidProfileAvatar(validCustom), true);
  const customProfile = profile.parse({
    id: crypto.randomUUID(),
    name: "Custom",
    role: "Helper",
    avatar: validCustom,
  });
  assert.equal(resolveProfileAvatar(customProfile, 3).isCustom, true);
  assert.equal(resolveProfileAvatar(customProfile, 3).src, validCustom);

  // Rejects SVG/XSS payloads, arbitrary URLs, and oversized >24 KB data URLs
  const oversizedB64 = Buffer.alloc(MAX_CUSTOM_AVATAR_BYTES + 2048, 0xbb).toString(
    "base64",
  );
  for (const bad of [
    "data:image/svg+xml;base64,PHN2Zy8+",
    "javascript:alert(1)",
    "https://evil.example/a.png",
    `data:image/jpeg;base64,${oversizedB64}`,
    "pa-nonexistent",
  ]) {
    assert.equal(isValidProfileAvatar(bad), false, `Must reject avatar: ${bad.slice(0, 40)}`);
    assert.equal(
      profile.safeParse({
        id: "default",
        name: "Personal",
        role: "Assistant",
        avatar: bad,
      }).success,
      false,
    );
  }
});

// ── 2. Zero-inference `/api/agents/models` discovery, family grouping & caching ──

test("Codex model catalog: zero-inference app-server `model/list`, TTL cache, cache-file fallback, and curated fallback", async () => {
  clearModelCatalogCache();
  const tmp = makeTempDir("unapp-codex-catalog-");
  const auditFile = join(tmp, "audit.json");
  const mockBin = join(tmp, "codex");
  writeFileSync(
    mockBin,
    `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MOCK_CODEX_SCRIPT)} "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(mockBin, 0o755);

  try {
    const env = buildSandboxedEnv(mockBin, { home: tmp });
    const mockEnv = { ...env, MOCK_CODEX_AUDIT: auditFile };

    // 1. Direct live zero-inference `model/list` probe
    const live = await probeCodexAppServerModels(AbortSignal.timeout(8000), {
      executable: mockBin,
      environment: mockEnv,
    });
    assert.ok(live);
    assert.equal(live.models.length, 2, "Hidden models must be filtered out");
    assert.equal(live.defaultModelId, "gpt-5.4");
    assert.equal(live.defaultEffort, "medium");
    assert.deepEqual(live.models[0].efforts, ["low", "medium", "high", "xhigh"]);

    // Verify ZERO inference calls (`thread/start` and `turn/start` were never invoked)
    const audit = JSON.parse(readFileSync(auditFile, "utf8"));
    assert.equal(audit.modelListCalls, 1);
    assert.equal(audit.threadStartParams, null);
    assert.equal(audit.turnStartParams, null);

    // 2. Unified `getAgentModelCatalog` caches result within TTL (does not respawn)
    const cat1 = await getAgentModelCatalog("codex", AbortSignal.timeout(8000), {
      codexExecutable: mockBin,
      codexEnv: mockEnv,
      ttlMs: 60_000,
    });
    assert.equal(cat1.source, "live");
    assert.equal(cat1.supportsEffort, true);
    assert.equal(agentModelCatalogSchema.safeParse(cat1).success, true);

    const cat2 = await getAgentModelCatalog("codex", AbortSignal.timeout(8000), {
      codexExecutable: join(tmp, "does-not-exist"),
      codexEnv: mockEnv,
      ttlMs: 60_000,
    });
    assert.deepEqual(cat2, cat1, "Second call within TTL should serve cached catalog");

    // 3. `models_cache.json` fallback when live app-server unavailable
    const cacheFile = join(tmp, "models_cache.json");
    writeFileSync(
      cacheFile,
      JSON.stringify({
        models: [
          {
            slug: "gpt-6-sol",
            display_name: "GPT-6 Sol",
            visibility: "list",
            default_reasoning_level: "low",
            supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
          },
          {
            slug: "hidden-beta",
            display_name: "Hidden",
            visibility: "hide",
            supported_reasoning_levels: ["low"],
          },
        ],
      }),
    );
    const parsedFile = readCodexModelsCacheFile(cacheFile);
    assert.ok(parsedFile);
    assert.equal(parsedFile.models.length, 1);
    assert.equal(parsedFile.models[0].id, "gpt-6-sol");
    assert.deepEqual(parsedFile.models[0].efforts, [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);

    const fromCache = await getAgentModelCatalog(
      "codex",
      AbortSignal.timeout(5000),
      {
        refresh: true,
        codexSkipLive: true,
        codexCachePath: cacheFile,
      },
    );
    assert.equal(fromCache.source, "cache");
    assert.equal(fromCache.defaultModelId, "gpt-6-sol");

    // 4. Static curated fallback when both live and cache file are absent
    const fallback = await getAgentModelCatalog(
      "codex",
      AbortSignal.timeout(5000),
      {
        refresh: true,
        codexSkipLive: true,
        codexCachePath: join(tmp, "missing.json"),
      },
    );
    assert.equal(fallback.source, "fallback");
    assert.ok(fallback.models.length >= 3);
    assert.equal(fallback.supportsEffort, true);
    assert.equal(parseCodexModelList(null).models.length, 0);
  } finally {
    clearModelCatalogCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ACP / Antigravity model catalog: zero-inference session/new probe, encoded effort family grouping, and protocol ID restoration", async () => {
  clearModelCatalogCache();
  const tmp = makeTempDir("unapp-acp-catalog-");
  const auditAgy = join(tmp, "audit-agy.json");
  const auditEnc = join(tmp, "audit-enc.json");

  try {
    // 1. Antigravity-style ACP (both `availableModels` + `configOptions`)
    const agyTarget = {
      found: true as const,
      agentId: "antigravity-acp" as const,
      name: "Google Antigravity",
      vendor: "Google",
      registryId: "antigravity-acp",
      dialectId: "antigravity" as const,
      transport: "acp" as const,
      executable: process.execPath,
      args: [MOCK_ACP_AGENT, "--models=antigravity", `--audit=${auditAgy}`],
      resolvedCommand: "mock-agy",
      installHint: "",
      environment: buildSandboxedEnv(process.execPath, { home: tmp }),
      launchSpec: {
        id: "antigravity-acp",
        name: "Google Antigravity",
        vendor: "Google",
        registryId: "antigravity-acp",
        binary: process.execPath,
        args: [MOCK_ACP_AGENT, "--models=antigravity"],
        transport: "acp" as const,
        dialectId: "antigravity" as const,
        installHint: "",
      },
    };
    const agyCatalog = await probeAcpSessionModels(
      agyTarget,
      AbortSignal.timeout(8000),
    );
    assert.ok(agyCatalog);
    assert.equal(agyCatalog.supportsEffort, true);
    assert.equal(agyCatalog.defaultModelId, "gemini-4-neon");
    assert.equal(agyCatalog.defaultEffort, "high");
    assert.equal(agyCatalog.models.length, 3);
    const neon = agyCatalog.models.find((m) => m.id === "gemini-4-neon");
    const opus = agyCatalog.models.find((m) => m.id === "claude-opus-5-5");
    const orch = agyCatalog.models.find(
      (m) => m.id === "gemini-pro-orchestrator-neon",
    );
    assert.deepEqual(neon?.efforts, ["low", "medium", "high", "xhigh"]);
    assert.deepEqual(opus?.efforts, ["low", "high"]);
    assert.equal(orch?.efforts, undefined, "Plain orchestrator model should not invent efforts");

    // Verify zero inference: `session/prompt` was NEVER called
    const agyAuditData = JSON.parse(readFileSync(auditAgy, "utf8"));
    assert.equal(agyAuditData.promptCalled, false);

    // 2. Encoded-only ACP (`availableModels` with `family:effort` & `(High)` labels, no `configOptions`)
    const encTarget = {
      ...agyTarget,
      agentId: "custom" as const,
      dialectId: "default" as const,
      args: [MOCK_ACP_AGENT, "--models=encoded-only", `--audit=${auditEnc}`],
    };
    const encCatalog = await probeAcpSessionModels(
      encTarget,
      AbortSignal.timeout(8000),
    );
    assert.ok(encCatalog);
    assert.equal(encCatalog.supportsEffort, true);
    assert.equal(encCatalog.models.length, 2);
    assert.equal(encCatalog.defaultModelId, "gemini-pro");
    assert.equal(encCatalog.defaultEffort, "high");
    const geminiPro = encCatalog.models.find((m) => m.id === "gemini-pro");
    assert.equal(geminiPro?.label, "Gemini Pro");
    assert.deepEqual(geminiPro?.efforts, ["low", "medium", "high"]);
    assert.equal(encCatalog.variantMap["gemini-pro"]?.low, "gemini-pro:low");
    assert.equal(encCatalog.variantMap["gemini-pro"]?.high, "gemini-pro:high");

    const encAuditData = JSON.parse(readFileSync(auditEnc, "utf8"));
    assert.equal(encAuditData.promptCalled, false);

    // Verify clean restoration `(family, effort) -> underlying protocol model ID`
    const restored = resolveAcpModelAndEffort({
      requestedModel: "gemini-pro",
      requestedEffort: "low",
      sessionNewResult: {
        models: {
          currentModelId: "gemini-pro:high",
          availableModels: [
            { modelId: "gemini-pro:low", name: "Gemini Pro (Low)" },
            { modelId: "gemini-pro:high", name: "Gemini Pro (High)" },
          ],
        },
      },
    });
    assert.equal(restored.protocolModelId, "gemini-pro:low");

    // Verify `groupAcpModelsByFamily` + `extractAcpSessionModelCatalog` with empty/uninstalled fallback
    assert.equal(groupAcpModelsByFamily([]).models.length, 0);
    assert.equal(extractAcpSessionModelCatalog(null).supportsEffort, false);

    const uninstalledCatalog = await getAgentModelCatalog(
      "opencode",
      AbortSignal.timeout(5000),
      {
        refresh: true,
        env: { PATH: tmp, HOME: tmp, UNAPP_RUNTIME_CONFIG: join(tmp, "rt.json") },
      },
    );
    assert.equal(uninstalledCatalog.source, "fallback");
    assert.equal(uninstalledCatalog.supportsEffort, false);
    assert.deepEqual(uninstalledCatalog.models, []);
  } finally {
    clearModelCatalogCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Claude & OpenAI-compatible model catalogs: zero-inference `--help`, `/models` discovery, fallback, and HTTP route policy", async () => {
  clearModelCatalogCache();
  const tmp = makeTempDir("unapp-claude-oai-cat-");
  const mockClaude = join(tmp, "claude");
  writeFileSync(
    mockClaude,
    `#!/usr/bin/env node
if (process.argv.includes("--help")) {
  console.log("Usage: claude [options]\\n  --model <model>\\n  --effort <level> (low, medium, high, max)");
  process.exit(0);
}
process.exit(1);
`,
    { mode: 0o755 },
  );
  chmodSync(mockClaude, 0o755);

  try {
    const claudeCat = await getAgentModelCatalog(
      "claude",
      AbortSignal.timeout(8000),
      {
        refresh: true,
        env: {
          PATH: tmp,
          HOME: tmp,
          UNAPP_CLAUDE_BIN: mockClaude,
          UNAPP_RUNTIME_CONFIG: join(tmp, "rt.json"),
        },
      },
    );
    assert.equal(claudeCat.source, "live");
    assert.equal(claudeCat.supportsEffort, true);
    assert.equal(claudeCat.defaultModelId, "claude-sonnet-4-6");
    assert.ok(claudeCat.models.some((m) => m.id === "claude-opus-4-6"));
    assert.ok(claudeCat.models.some((m) => m.id === "claude-haiku-4-5"));

    // OpenAI-compatible live `/models` discovery
    const oaiLive = await probeOpenAICompatibleModels(
      { apiBase: "https://api.example.test/v1", apiKey: "k", model: "my-default" },
      AbortSignal.timeout(5000),
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              data: [{ id: "gpt-4o" }, { id: "my-default" }, { id: "o3-mini" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    assert.equal(oaiLive.source, "live");
    assert.equal(oaiLive.defaultModelId, "my-default");
    assert.equal(oaiLive.supportsEffort, true);
    assert.deepEqual(
      oaiLive.models.map((m) => m.id),
      ["gpt-4o", "my-default", "o3-mini"],
    );

    // OpenAI-compatible silent fallback on network failure
    const oaiFallback = await probeOpenAICompatibleModels(
      { apiBase: "https://api.example.test/v1", model: "local-llama" },
      AbortSignal.timeout(5000),
      {
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      },
    );
    assert.equal(oaiFallback.source, "fallback");
    assert.equal(oaiFallback.models.length, 1);
    assert.equal(oaiFallback.models[0].id, "local-llama");

    // HTTP policy for `/api/agents/models`
    assert.equal(isAgentModelsUrl("/api/agents/models?agentId=codex"), true);
    assert.equal(isAgentModelsUrl("/api/agents/models?agentId=codex;rm"), false);
    assert.equal(
      allowedAgentModels({
        url: "/api/agents/models?agentId=codex",
        method: "GET",
        headers: {
          host: "127.0.0.1:4217",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
        },
      }),
      true,
    );
    assert.equal(
      allowedAgentModels({
        url: "/api/agents/models?agentId=codex",
        method: "POST",
        headers: {
          host: "127.0.0.1:4217",
          "sec-fetch-site": "same-origin",
          "x-personal-agent": "1",
        },
      }),
      false,
    );
    assert.equal(
      allowedAgentModels({
        url: "/api/agents/models?agentId=codex",
        method: "GET",
        headers: {
          host: "127.0.0.1:4217",
          "sec-fetch-site": "cross-site",
          "x-personal-agent": "1",
        },
      }),
      false,
    );
  } finally {
    clearModelCatalogCache();
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 3. `{ agentId, modelId, effort }` passthrough & allowlist security validation ──

test("Protocol & drivers enforce strict modelId/effort allowlists and pass overrides through Codex, ACP, Claude, and OpenAI-compatible", async () => {
  // Allowlist normalization
  assert.equal(normalizeModelOverride("default"), undefined);
  assert.equal(normalizeModelOverride("  "), undefined);
  assert.equal(normalizeModelOverride("--evil-flag"), undefined);
  assert.equal(normalizeModelOverride("gpt-5;rm -rf /"), undefined);
  assert.equal(normalizeModelOverride("gpt-5.4"), "gpt-5.4");
  assert.equal(normalizeEffortOverride("high"), "high");
  assert.equal(normalizeEffortOverride("ultra"), undefined);
  assert.equal(normalizeEffortOverride("high;id"), undefined);

  // Protocol Zod schema accepts valid & rejects injected values
  assert.equal(
    command.safeParse({
      ...BASE_COMMAND,
      agentId: "codex",
      modelId: "gpt-5.4",
      effort: "xhigh",
    }).success,
    true,
  );
  assert.equal(
    streamCommand.safeParse({
      ...BASE_COMMAND,
      agentId: "claude",
      modelId: "claude-opus-4-6",
      effort: "max",
    }).success,
    true,
  );
  assert.equal(
    command.safeParse({ ...BASE_COMMAND, modelId: "--inject" }).success,
    false,
  );
  assert.equal(
    command.safeParse({ ...BASE_COMMAND, effort: "extreme" }).success,
    false,
  );

  // CLI arg builders
  const claudeArgs = buildClaudeCliArgs({
    prompt: "hi",
    schemaJson: "{}",
    model: "claude-opus-4-6",
    effort: "max",
  });
  assert.ok(claudeArgs.includes("--model") && claudeArgs.includes("claude-opus-4-6"));
  assert.ok(claudeArgs.includes("--effort") && claudeArgs.includes("max"));
  const claudeXhigh = buildClaudeCliArgs({
    prompt: "hi",
    schemaJson: "{}",
    model: "default",
    effort: "xhigh",
  });
  assert.ok(!claudeXhigh.includes("--model"), '"default" should not pass --model');
  assert.equal(claudeXhigh[claudeXhigh.indexOf("--effort") + 1], "high");

  const agyArgs = buildAgyArgs({
    prompt: "hi",
    schemaPath: "/tmp/s.json",
    model: "gemini-4-neon",
    effort: "max",
  });
  assert.equal(agyArgs[agyArgs.indexOf("--effort") + 1], "xhigh");

  const execArgs = buildExecArgs([], { model: "gpt-5.4", effort: "high" });
  assert.equal(execArgs[execArgs.indexOf("-m") + 1], "gpt-5.4");
  assert.ok(execArgs.includes('model_reasoning_effort="high"'));

  const tmp = makeTempDir("unapp-passthrough-");
  try {
    // A. Codex App Server passthrough: verifies `thread/start.model` + `turn/start.model` & `turn/start.effort`
    const codexAudit = join(tmp, "codex-audit.json");
    const mockCodex = join(tmp, "codex");
    writeFileSync(
      mockCodex,
      `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(MOCK_CODEX_SCRIPT)} "$@"\n`,
      { mode: 0o755 },
    );
    chmodSync(mockCodex, 0o755);
    const codexEnv = {
      ...buildSandboxedEnv(mockCodex, { home: tmp }),
      MOCK_CODEX_AUDIT: codexAudit,
      MOCK_CODEX_MODE: "intent",
    };

    const codexRes = (await executeCodexAppServer(
      { ...BASE_COMMAND, modelId: "gpt-5.4", effort: "high" },
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockCodex,
        environment: codexEnv,
        skipMcpAccessCheck: true,
      },
    )) as { intent: { action: string } };
    assert.equal(codexRes.intent.action, "option");
    const cAudit = JSON.parse(readFileSync(codexAudit, "utf8"));
    assert.equal(cAudit.threadStartParams.model, "gpt-5.4");
    assert.equal(cAudit.turnStartParams.model, "gpt-5.4");
    assert.equal(cAudit.turnStartParams.effort, "high");

    // Also verify streamCodexAppServer passes modelId + effort
    const codexStreamAudit = join(tmp, "codex-stream-audit.json");
    const codexStreamEnv = {
      ...buildSandboxedEnv(mockCodex, { home: tmp }),
      MOCK_CODEX_AUDIT: codexStreamAudit,
      MOCK_CODEX_MODE: "stream",
    };
    const streamEvents: StreamEvent[] = [];
    await streamCodexAppServer(
      { ...BASE_COMMAND, modelId: "gpt-5.3-codex", effort: "xhigh" },
      {
        runId: "run-codex-pass",
        surfaceId: "00000000-0000-4000-8000-000000000021",
        baseRevision: 0,
        lang: "en",
      },
      (ev) => streamEvents.push(ev),
      AbortSignal.timeout(10000),
      undefined,
      {
        executable: mockCodex,
        environment: codexStreamEnv,
        skipMcpAccessCheck: true,
      },
    );
    assert.equal(streamEvents.at(-1)?.type, "commit");
    const csAudit = JSON.parse(readFileSync(codexStreamAudit, "utf8"));
    assert.equal(csAudit.threadStartParams.model, "gpt-5.3-codex");
    assert.equal(csAudit.turnStartParams.effort, "xhigh");

    // B. ACP Antigravity-style configOptions passthrough (sets BOTH `model` and `thought_level`)
    const agyAudit = join(tmp, "acp-agy-audit.json");
    const agyProvider = createAcpProvider({
      agentId: "custom",
      customCommand: process.execPath,
      customArgs: [
        MOCK_ACP_AGENT,
        "--mode=stream",
        "--models=antigravity",
        `--audit=${agyAudit}`,
      ],
    });
    const agyEvents: StreamEvent[] = [];
    await agyProvider.inferStream(
      { ...BASE_COMMAND, modelId: "claude-opus-5-5", effort: "low" },
      {
        runId: "run-agy-pass",
        surfaceId: "00000000-0000-4000-8000-000000000022",
        baseRevision: 0,
        lang: "en",
      },
      (ev) => agyEvents.push(ev),
      AbortSignal.timeout(10000),
    );
    assert.equal(agyEvents.at(-1)?.type, "commit");
    const aAudit = JSON.parse(readFileSync(agyAudit, "utf8"));
    assert.deepEqual(aAudit.configOptionsRequested, [
      { configId: "model", value: "claude-opus-5-5" },
      { configId: "thought_level", value: "low" },
    ]);

    // C. ACP encoded-only `availableModels` passthrough (restores `gemini-pro:low` via `session/set_model`)
    const encAudit = join(tmp, "acp-enc-audit.json");
    const encProvider = createAcpProvider({
      agentId: "custom",
      customCommand: process.execPath,
      customArgs: [
        MOCK_ACP_AGENT,
        "--mode=intent",
        "--models=encoded-only",
        `--audit=${encAudit}`,
      ],
    });
    await encProvider.infer(
      { ...BASE_COMMAND, modelId: "gemini-pro", effort: "low" },
      AbortSignal.timeout(10000),
    );
    const eAudit = JSON.parse(readFileSync(encAudit, "utf8"));
    assert.equal(eAudit.setModelRequested?.modelId, "gemini-pro:low");

    // D. OpenAI-compatible HTTP passthrough (overrides `model` and sends `reasoning_effort`)
    const capturedOaiBodies: Array<Record<string, unknown>> = [];
    const oaiServer = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        capturedOaiBodies.push(JSON.parse(body) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    intent: { action: "option", option: 1 },
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        );
      });
    });
    await new Promise<void>((r) => oaiServer.listen(0, "127.0.0.1", r));
    const addr = oaiServer.address() as { port: number };
    try {
      const oaiProvider = createOpenAICompatibleProvider({
        apiBase: `http://127.0.0.1:${addr.port}/v1`,
        model: "default-model",
      });
      await oaiProvider.infer(
        { ...BASE_COMMAND, modelId: "o3-mini", effort: "high" },
        AbortSignal.timeout(8000),
      );
      assert.equal(capturedOaiBodies[0]?.model, "o3-mini");
      assert.equal(capturedOaiBodies[0]?.reasoning_effort, "high");
    } finally {
      await new Promise<void>((r) => oaiServer.close(() => r()));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 4. Per-window `{ agentId, modelId, effort }` state + silent auto SQLite sync ──

test("Per-window { agentId, modelId, effort } persists across commitRun/SQLite and resets model/effort on Agent switch", () => {
  const tmp = makeTempDir("unapp-win-model-");
  const dbPath = join(tmp, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);
  try {
    const ws = blankWorkspace();
    const winA = createList(ws, "Window A", ["Item A"]);
    setWindowAgent(ws, winA.id, "claude");
    setWindowModelSelection(ws, winA.id, {
      modelId: "claude-opus-4-6",
      effort: "max",
    });

    const winB = createList(ws, "Window B", ["Item B"]);
    setWindowAgent(ws, winB.id, "codex");
    setWindowModelSelection(ws, winB.id, {
      modelId: "gpt-5.4",
      effort: "high",
    });

    // Draft blank window state + Agent switch auto-reset
    setWindowAgent(ws, undefined, "antigravity");
    setWindowModelSelection(ws, undefined, {
      modelId: "gemini-4-neon",
      effort: "xhigh",
    });
    assert.equal(ws.draftAgentId, "antigravity");
    assert.equal(ws.draftModelId, "gemini-4-neon");
    assert.equal(ws.draftEffort, "xhigh");

    // Re-selecting same Agent preserves modelId & effort
    setWindowAgent(ws, undefined, "antigravity");
    assert.equal(ws.draftModelId, "gemini-4-neon");
    assert.equal(ws.draftEffort, "xhigh");

    // Switching to a different Agent automatically resets modelId & effort
    setWindowAgent(ws, undefined, "codex");
    assert.equal(ws.draftAgentId, "codex");
    assert.equal(ws.draftModelId, undefined);
    assert.equal(ws.draftEffort, undefined);

    // Same auto-reset rule on an existing task window
    setWindowAgent(ws, winA.id, "antigravity");
    assert.equal(winA.agentId, "antigravity");
    assert.equal(winA.modelId, undefined);
    assert.equal(winA.effort, undefined);

    // Re-bind winA and verify commitRun + SQLite roundtrip preserve both windows independently
    setWindowModelSelection(ws, winA.id, {
      modelId: "gemini-4-neon",
      effort: "low",
    });
    const base = structuredClone(ws);
    const result = structuredClone(ws);
    result.tasks.find((t) => t.id === winB.id)!.note = "Saved";
    const job: Job = {
      id: "00000000-0000-4000-8000-000000000099",
      source: winB.id,
      text: "Update",
      mode: "codex",
      agentId: "codex",
      modelId: "gpt-5.4",
      effort: "high",
    };
    const merged = commitRun(ws, base, result, job);
    assert.equal(merged.tasks.find((t) => t.id === winA.id)?.modelId, "gemini-4-neon");
    assert.equal(merged.tasks.find((t) => t.id === winA.id)?.effort, "low");
    assert.equal(merged.tasks.find((t) => t.id === winB.id)?.modelId, "gpt-5.4");
    assert.equal(merged.tasks.find((t) => t.id === winB.id)?.effort, "high");

    // `context()` & `preview()` propagate modelId and effort cleanly
    const cmd = context(merged, "codex", "Add item", false, undefined, undefined, {
      agentId: "codex",
      modelId: "gpt-5.4",
      effort: "high",
    });
    assert.equal(cmd.agentId, "codex");
    assert.equal(cmd.modelId, "gpt-5.4");
    assert.equal(cmd.effort, "high");

    const drafted = preview(
      merged,
      { action: "createList", title: "Fresh List", items: ["One"] },
      true,
      "Codex",
      { agentId: "claude", modelId: "claude-sonnet-4-6", effort: "medium" },
    );
    const createdTask = drafted.next.tasks.find((t) => t.title === "Fresh List");
    assert.equal(createdTask?.agentId, "claude");
    assert.equal(createdTask?.modelId, "claude-sonnet-4-6");
    assert.equal(createdTask?.effort, "medium");

    // SQLite roundtrip & `openHome` clears all draft selections
    db.writeState({ scopeId: "win-model", paId: "default", workspace: merged });
    const restored = migrate(
      db.readState({ scopeId: "win-model", paId: "default" })
        .workspace as unknown as Workspace,
    );
    assert.equal(restored.tasks.find((t) => t.id === winB.id)?.modelId, "gpt-5.4");
    assert.equal(restored.tasks.find((t) => t.id === winB.id)?.effort, "high");

    openTask(restored, winA.id);
    restored.draftAgentId = "codex";
    restored.draftModelId = "gpt-5.4";
    restored.draftEffort = "high";
    openHome(restored);
    assert.equal(restored.draftAgentId, undefined);
    assert.equal(restored.draftModelId, undefined);
    assert.equal(restored.draftEffort, undefined);
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Automatic silent SQLite persistence activates when available, protects non-empty local data, and strictly isolates multi-PA partitions", async () => {
  const tmp = makeTempDir("unapp-auto-sqlite-");
  const dbPath = join(tmp, "workspace.sqlite");
  const db = new WorkspaceDatabase(dbPath);

  try {
    const fetchImpl = createMockWorkspaceFetch(db);

    await withMockLocalStorage(async (ls) => {
      // 1. PA "default" has non-empty localStorage data while SQLite starts empty (`enabled: false`)
      const localDefaultWs = blankWorkspace();
      createList(localDefaultWs, "Local Default Tasks", ["Buy milk"]);
      ls.setItem(
        workspaceStorageKeyFor("default"),
        JSON.stringify(localDefaultWs),
      );

      assert.equal(db.status("auto-scope").enabled, false);

      const ctrlDefault = createStorageController({
        paId: "default",
        scopeId: "auto-scope",
        preference: "auto",
        fetchImpl,
      });
      const hydrated1 = await ctrlDefault.init();
      // Non-empty local data must NOT be overwritten by empty remote; returns null and pushes up safely
      assert.equal(hydrated1, null);
      assert.equal(ctrlDefault.snapshot.mode, "server");
      assert.equal(ctrlDefault.snapshot.serverAvailable, true);
      assert.equal(ctrlDefault.snapshot.serverEnabled, true);
      assert.equal(ctrlDefault.snapshot.version, 1);

      const storedDefault = db.readState({
        scopeId: "auto-scope",
        paId: "default",
      });
      assert.equal(storedDefault.exists, true);
      assert.equal(
        (storedDefault.workspace as unknown as Workspace).tasks[0]?.title,
        "Local Default Tasks",
      );

      // 2. PA "pa-travel" starts with empty SQLite AND its own independent localStorage data
      const localTravelWs = blankWorkspace();
      createList(localTravelWs, "Kyoto Packing", ["Passport"]);
      ls.setItem(
        workspaceStorageKeyFor("pa-travel"),
        JSON.stringify(localTravelWs),
      );

      const ctrlTravel = createStorageController({
        paId: "pa-travel",
        scopeId: "auto-scope",
        preference: "auto",
        fetchImpl,
      });
      const hydratedTravel = await ctrlTravel.init();
      assert.equal(hydratedTravel, null);
      assert.equal(ctrlTravel.snapshot.mode, "server");
      assert.equal(ctrlTravel.snapshot.version, 1);

      // Verify strict multi-PA partition isolation in SQLite
      const storedTravel = db.readState({
        scopeId: "auto-scope",
        paId: "pa-travel",
      });
      assert.equal(
        (storedTravel.workspace as unknown as Workspace).tasks[0]?.title,
        "Kyoto Packing",
      );
      assert.equal(
        (
          db.readState({ scopeId: "auto-scope", paId: "default" })
            .workspace as unknown as Workspace
        ).tasks[0]?.title,
        "Local Default Tasks",
      );

      // 3. Server-authoritative hydration: if SQLite already has a persisted row (version > 0),
      //    an unhydrated browser hydrates from SQLite rather than overwriting the server row
      const serverFinanceWs = blankWorkspace();
      db.writeState({
        scopeId: "auto-scope",
        paId: "pa-finance",
        workspace: serverFinanceWs,
      });
      const staleLocalFinanceWs = blankWorkspace();
      createList(staleLocalFinanceWs, "Stale Local Budget", ["Rent"]);
      ls.setItem(
        workspaceStorageKeyFor("pa-finance"),
        JSON.stringify(staleLocalFinanceWs),
      );
      const ctrlFinance = createStorageController({
        paId: "pa-finance",
        scopeId: "auto-scope",
        preference: "auto",
        fetchImpl,
      });
      const hydratedFinance = await ctrlFinance.init();
      assert.ok(hydratedFinance);
      assert.equal(hydratedFinance.source, "server");
      assert.deepEqual(hydratedFinance.workspace?.tasks, []);
      assert.deepEqual(
        (
          db.readState({ scopeId: "auto-scope", paId: "pa-finance" })
            .workspace as unknown as Workspace
        ).tasks,
        [],
      );

      // 4. Fresh browser (empty localStorage) automatically hydrates from existing SQLite snapshot
      ls.clear();
      const ctrlFreshBrowser = createStorageController({
        paId: "default",
        scopeId: "auto-scope",
        preference: "auto",
        fetchImpl,
      });
      const hydratedFromDb = await ctrlFreshBrowser.init();
      assert.ok(hydratedFromDb);
      assert.equal(hydratedFromDb.source, "server");
      assert.equal(hydratedFromDb.workspace?.tasks[0]?.title, "Local Default Tasks");

      // 5. Offline / 404 server gracefully stays in browser mode without throwing
      const ctrlOffline = createStorageController({
        paId: "default",
        scopeId: "auto-scope",
        preference: "auto",
        fetchImpl: async () => new Response("Not Found", { status: 404 }),
      });
      const offlineRes = await ctrlOffline.init();
      assert.equal(offlineRes, null);
      assert.equal(ctrlOffline.snapshot.mode, "browser");
      assert.equal(ctrlOffline.snapshot.serverAvailable, false);
    });
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("deleteProfile removes secondary PA and protects the last remaining assistant", async () => {
  const { deleteProfile, directoryKey, initialDirectory, readDirectory, saveProfile } =
    await import("../src/identity.ts");
  const ls = new MemoryStorage();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevLS = (globalThis as Record<string, unknown>).localStorage;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  (globalThis as Record<string, unknown>).localStorage = ls;
  (globalThis as Record<string, unknown>).window = {
    dispatchEvent: () => true,
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, cb: () => unknown) => await cb(),
      },
    },
  });

  try {
    ls.setItem(directoryKey, JSON.stringify(initialDirectory()));
    await assert.rejects(() => deleteProfile("default"));

    const secondId = "33333333-3333-4333-8333-333333333333";
    await saveProfile({
      id: secondId,
      name: "Travel Planner",
      role: "Plan trips",
      avatar: "pa-explorer-shiba",
    });
    assert.equal(readDirectory().profiles.length, 2);

    await deleteProfile(secondId);
    assert.equal(readDirectory().profiles.length, 1);
    assert.equal(readDirectory().profiles[0].id, "default");
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevLS === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevLS;
    if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
  }
});
