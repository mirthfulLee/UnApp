import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  PROTOCOL_VERSION,
  RequestError,
  client as createAcpClient,
  methods,
  ndJsonStream,
  type ClientCapabilities,
} from "@agentclientprotocol/sdk";
import {
  agentModelCatalogSchema,
  normalizeEffortOverride,
  normalizeModelOverride,
  reasoningEfforts,
  type AgentModelCatalog,
  type ModelCatalogEntry,
  type ReasoningEffort,
} from "../src/protocol.ts";
import { getAcpDialect } from "./acpDialect.ts";
import {
  resolveAcpTarget,
  type ResolvedAcpTarget,
} from "./acpRegistry.ts";
import { client as defaultCodexClient } from "./codex.ts";
import { buildAppServerArgs } from "./codexAppServer.ts";
import {
  normalizeAgentId,
  unifiedAgentToAcpAgentId,
  type UnifiedAgentId,
} from "./providers/agentIds.ts";
import { readAcpConfig } from "./providers/acp.ts";
import { readAgUiConfig } from "./providers/agUi.ts";
import { readAntigravityConfig } from "./providers/antigravity.ts";
import {
  readOpenAIConfig,
  type OpenAICompatibleConfig,
} from "./providers/openaiCompatible.ts";
import {
  createIsolatedCwd,
  runSandboxedProbe,
  spawnSandboxedProcess,
  type SandboxedEnvironment,
} from "./sandboxRunner.ts";

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 6000;
const EFFORT_ORDER: readonly ReasoningEffort[] = reasoningEfforts;

const READONLY_PROBE_CAPABILITIES: ClientCapabilities = Object.freeze({
  fs: Object.freeze({ readTextFile: false, writeTextFile: false }),
  terminal: false,
});

type CacheEntry = {
  expiresAt: number;
  catalog: AgentModelCatalog;
};

const catalogCache = new Map<string, CacheEntry>();

export function clearModelCatalogCache(): void {
  catalogCache.clear();
}

function sortUniqueEfforts(
  efforts: Iterable<string | null | undefined>,
): ReasoningEffort[] {
  const valid = new Set<ReasoningEffort>();
  for (const item of efforts) {
    const e = normalizeEffortOverride(item);
    if (e) valid.add(e);
  }
  return EFFORT_ORDER.filter((e) => valid.has(e));
}

function clampLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  const text = cleaned || fallback;
  return text.length <= 120 ? text : text.slice(0, 117) + "...";
}

// ── Codex catalog (app-server `model/list` + local cache + curated fallback) ─

const CODEX_FALLBACK_MODELS: readonly ModelCatalogEntry[] = Object.freeze([
  {
    id: "gpt-5.4",
    label: "GPT-5.4",
    isDefault: true,
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  {
    id: "gpt-5.3-codex",
    label: "GPT-5.3 Codex",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  {
    id: "gpt-5.2-codex",
    label: "GPT-5.2 Codex",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "medium",
  },
  {
    id: "o3",
    label: "o3",
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
]);

export function parseCodexModelList(rawItems: unknown): {
  models: ModelCatalogEntry[];
  defaultModelId?: string;
  defaultEffort?: ReasoningEffort;
} {
  if (!Array.isArray(rawItems)) return { models: [] };
  const models: ModelCatalogEntry[] = [];
  const seen = new Set<string>();
  let defaultModelId: string | undefined;
  let defaultEffort: ReasoningEffort | undefined;

  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (rec.hidden === true) continue;
    if (typeof rec.visibility === "string" && rec.visibility !== "list") continue;

    const rawId =
      typeof rec.model === "string"
        ? rec.model
        : typeof rec.slug === "string"
          ? rec.slug
          : typeof rec.id === "string"
            ? rec.id
            : "";
    const id = normalizeModelOverride(rawId);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawLabel =
      typeof rec.displayName === "string"
        ? rec.displayName
        : typeof rec.display_name === "string"
          ? rec.display_name
          : id;
    const label = clampLabel(rawLabel, id);

    const rawEfforts = Array.isArray(rec.supportedReasoningEfforts)
      ? rec.supportedReasoningEfforts
      : Array.isArray(rec.supported_reasoning_levels)
        ? rec.supported_reasoning_levels
        : [];
    const extractedEfforts: string[] = [];
    for (const entry of rawEfforts) {
      if (typeof entry === "string") extractedEfforts.push(entry);
      else if (entry && typeof entry === "object") {
        const er = entry as Record<string, unknown>;
        if (typeof er.reasoningEffort === "string") {
          extractedEfforts.push(er.reasoningEffort);
        } else if (typeof er.effort === "string") {
          extractedEfforts.push(er.effort);
        }
      }
    }
    const efforts = sortUniqueEfforts(extractedEfforts);
    const modelDefaultEffort = normalizeEffortOverride(
      typeof rec.defaultReasoningEffort === "string"
        ? rec.defaultReasoningEffort
        : typeof rec.default_reasoning_level === "string"
          ? rec.default_reasoning_level
          : undefined,
    );
    const effectiveDefaultEffort =
      modelDefaultEffort &&
      (!efforts.length || efforts.includes(modelDefaultEffort))
        ? modelDefaultEffort
        : efforts[0];

    const isDefault = rec.isDefault === true;
    if (isDefault && !defaultModelId) {
      defaultModelId = id;
      defaultEffort = effectiveDefaultEffort;
    }

    models.push({
      id,
      label,
      ...(isDefault ? { isDefault: true } : {}),
      ...(efforts.length ? { efforts } : {}),
      ...(effectiveDefaultEffort
        ? { defaultEffort: effectiveDefaultEffort }
        : {}),
    });
    if (models.length >= 64) break;
  }

  if (!defaultModelId && models.length > 0) {
    models[0].isDefault = true;
    defaultModelId = models[0].id;
    defaultEffort = models[0].defaultEffort;
  }

  return { models, defaultModelId, defaultEffort };
}

export function readCodexModelsCacheFile(
  cachePath?: string,
  home = homedir(),
): {
  models: ModelCatalogEntry[];
  defaultModelId?: string;
  defaultEffort?: ReasoningEffort;
} | null {
  const targetPath = cachePath ?? join(home, ".codex", "models_cache.json");
  if (!existsSync(targetPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(targetPath, "utf8")) as {
      models?: unknown;
      data?: unknown;
    };
    const parsed = parseCodexModelList(raw.models ?? raw.data);
    return parsed.models.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Zero-inference Codex model discovery:
 * performs ONLY `initialize` -> `initialized` -> `model/list` and immediately
 * closes the child process without ever starting a thread or turn.
 */
export async function probeCodexAppServerModels(
  signal: AbortSignal,
  opts: {
    executable?: string;
    environment?: SandboxedEnvironment;
    disabledMcpServers?: readonly string[];
    timeoutMs?: number;
  } = {},
): Promise<{
  models: ModelCatalogEntry[];
  defaultModelId?: string;
  defaultEffort?: ReasoningEffort;
} | null> {
  const executable = opts.executable ?? defaultCodexClient.executable;
  const environment = opts.environment ?? defaultCodexClient.environment;
  if (!existsSync(executable)) return null;

  const isolated = await createIsolatedCwd("unapp-codex-models-");
  const probeController = new AbortController();
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const timer = setTimeout(() => probeController.abort(), timeoutMs);
  const combinedSignal = AbortSignal.any([signal, probeController.signal]);

  try {
    const handle = spawnSandboxedProcess({
      executable,
      args: buildAppServerArgs(opts.disabledMcpServers ?? []),
      cwd: isolated.cwd,
      env: environment,
      signal: combinedSignal,
      stdinMode: "pipe",
    });

    const writeLine = (payload: Record<string, unknown>) => {
      if (handle.child.stdin.destroyed || handle.child.stdin.writableEnded) {
        return;
      }
      try {
        handle.child.stdin.write(JSON.stringify(payload) + "\n");
      } catch {
        /* ignore */
      }
    };

    try {
      const rawData = await new Promise<unknown>((resolve, reject) => {
        let settled = false;
        const done = (val: unknown, err?: Error) => {
          if (settled) return;
          settled = true;
          if (err) reject(err);
          else resolve(val);
        };

        let buf = "";
        handle.child.stdout.setEncoding("utf8");
        handle.child.stdout.on("data", (chunk: string) => {
          buf += chunk;
          if (Buffer.byteLength(buf, "utf8") > 512 * 1024) {
            done(null, new Error("model/list response too large"));
            return;
          }
          for (
            let nl = buf.indexOf("\n");
            nl !== -1;
            nl = buf.indexOf("\n")
          ) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (msg.id === 1) {
              if (msg.error) {
                done(null, new Error("initialize failed"));
                return;
              }
              writeLine({ jsonrpc: "2.0", method: "initialized" });
              writeLine({
                jsonrpc: "2.0",
                id: 2,
                method: "model/list",
                params: { includeHidden: false },
              });
            } else if (msg.id === 2) {
              if (msg.error) {
                done(null, new Error("model/list failed"));
                return;
              }
              const result = msg.result as { data?: unknown } | undefined;
              done(result?.data ?? []);
            }
          }
        });

        void handle.spawnError.catch((err) => done(null, err as Error));
        void handle.closed.then(() => {
          if (!settled) done(null, new Error("app-server exited before model/list"));
        });
        combinedSignal.addEventListener(
          "abort",
          () => done(null, new Error("aborted")),
          { once: true },
        );

        writeLine({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: {
              name: "unapp",
              title: "UnApp Model Discovery",
              version: "0.1.0",
            },
            capabilities: {
              experimentalApi: false,
              requestAttestation: false,
              mcpServerOpenaiFormElicitation: false,
            },
          },
        });
      });

      const parsed = parseCodexModelList(rawData);
      return parsed.models.length > 0 ? parsed : null;
    } finally {
      await handle.dispose();
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await isolated.cleanup();
  }
}

// ── ACP model family & effort grouping + protocol ID restoration ────────────

const EFFORT_SUFFIX_RE = /^(.*?)[:/-](low|medium|high|xhigh|max)$/i;
const EFFORT_LABEL_RE =
  /^(.*?)\s*\(\s*(low|medium|high|xhigh|extra(?:\s*high)?|max)\s*\)\s*$/i;

function parseEffortAlias(raw: string): ReasoningEffort | undefined {
  const norm = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (norm === "extra" || norm === "extrahigh" || norm === "xhigh") {
    return "xhigh";
  }
  return normalizeEffortOverride(norm);
}

export function splitEncodedModelVariant(
  modelId: string,
  name?: string,
): {
  familyId: string;
  familyLabel: string;
  effort?: ReasoningEffort;
} {
  const trimmedId = modelId.trim();
  const trimmedName = (name ?? trimmedId).trim();

  let familyId = trimmedId;
  let effort: ReasoningEffort | undefined;
  const idMatch = trimmedId.match(EFFORT_SUFFIX_RE);
  if (idMatch && idMatch[1]) {
    const parsed = parseEffortAlias(idMatch[2]);
    if (parsed) {
      familyId = idMatch[1];
      effort = parsed;
    }
  }

  let familyLabel = trimmedName;
  const nameMatch = trimmedName.match(EFFORT_LABEL_RE);
  if (nameMatch && nameMatch[1]) {
    const parsedLabelEffort = parseEffortAlias(nameMatch[2]);
    if (parsedLabelEffort) {
      familyLabel = nameMatch[1].trim();
      if (!effort) effort = parsedLabelEffort;
    }
  }

  return {
    familyId,
    familyLabel: clampLabel(familyLabel, familyId),
    effort,
  };
}

export type AcpVariantMap = Record<
  string,
  Partial<Record<ReasoningEffort, string>>
>;

export function groupAcpModelsByFamily(
  availableModels: ReadonlyArray<{ modelId: string; name?: string }>,
  currentModelId?: string,
): {
  models: ModelCatalogEntry[];
  defaultModelId?: string;
  defaultEffort?: ReasoningEffort;
  variantMap: AcpVariantMap;
  rawIdSet: Set<string>;
} {
  const families = new Map<
    string,
    {
      id: string;
      label: string;
      efforts: Set<ReasoningEffort>;
      defaultEffort?: ReasoningEffort;
      isDefault: boolean;
      hasPlain: boolean;
    }
  >();
  const order: string[] = [];
  const variantMap: AcpVariantMap = {};
  const rawIdSet = new Set<string>();

  const currentSplit = currentModelId
    ? splitEncodedModelVariant(currentModelId)
    : null;

  for (const item of availableModels) {
    const rawId = typeof item.modelId === "string" ? item.modelId.trim() : "";
    if (!rawId || !normalizeModelOverride(rawId)) continue;
    rawIdSet.add(rawId);

    const { familyId, familyLabel, effort } = splitEncodedModelVariant(
      rawId,
      item.name,
    );
    const safeFamilyId = normalizeModelOverride(familyId);
    if (!safeFamilyId) continue;

    let entry = families.get(safeFamilyId);
    if (!entry) {
      entry = {
        id: safeFamilyId,
        label: familyLabel,
        efforts: new Set<ReasoningEffort>(),
        isDefault: false,
        hasPlain: false,
      };
      families.set(safeFamilyId, entry);
      order.push(safeFamilyId);
    }

    if (effort) {
      entry.efforts.add(effort);
      variantMap[safeFamilyId] ??= {};
      variantMap[safeFamilyId][effort] = rawId;
    } else {
      entry.hasPlain = true;
    }

    if (currentModelId && rawId === currentModelId) {
      entry.isDefault = true;
      if (effort) entry.defaultEffort = effort;
    }
  }

  let defaultModelId: string | undefined;
  let defaultEffort: ReasoningEffort | undefined;
  const models: ModelCatalogEntry[] = [];

  for (const familyId of order) {
    const entry = families.get(familyId)!;
    const efforts = sortUniqueEfforts(entry.efforts);
    const fallbackEffort =
      entry.defaultEffort ??
      (efforts.includes("medium")
        ? "medium"
        : efforts.includes("high")
          ? "high"
          : efforts[0]);

    if (entry.isDefault) {
      defaultModelId = entry.id;
      defaultEffort = fallbackEffort;
    }

    models.push({
      id: entry.id,
      label: entry.label,
      ...(entry.isDefault ? { isDefault: true } : {}),
      ...(efforts.length ? { efforts } : {}),
      ...(efforts.length && fallbackEffort
        ? { defaultEffort: fallbackEffort }
        : {}),
    });
  }

  if (!defaultModelId && currentSplit) {
    const found = models.find((m) => m.id === currentSplit.familyId);
    if (found) {
      found.isDefault = true;
      defaultModelId = found.id;
      defaultEffort = currentSplit.effort ?? found.defaultEffort;
    }
  }

  return { models, defaultModelId, defaultEffort, variantMap, rawIdSet };
}

type RawConfigOption = {
  id?: string;
  category?: string;
  currentValue?: string;
  options?: Array<{ value?: string; name?: string }>;
};

export type ExtractedAcpSessionCatalog = {
  models: ModelCatalogEntry[];
  defaultModelId?: string;
  defaultEffort?: ReasoningEffort;
  supportsEffort: boolean;
  variantMap: AcpVariantMap;
  modelConfigId?: string;
  effortConfigId?: string;
  effortValues: ReasoningEffort[];
  configModelValues: Set<string>;
};

export function extractAcpSessionModelCatalog(
  sessionRes: unknown,
): ExtractedAcpSessionCatalog {
  const empty: ExtractedAcpSessionCatalog = {
    models: [],
    supportsEffort: false,
    variantMap: {},
    effortValues: [],
    configModelValues: new Set(),
  };
  if (!sessionRes || typeof sessionRes !== "object" || Array.isArray(sessionRes)) {
    return empty;
  }
  const rec = sessionRes as Record<string, unknown>;

  // 1. Parse `models.availableModels` if present
  const rawModelsObj =
    rec.models && typeof rec.models === "object"
      ? (rec.models as Record<string, unknown>)
      : undefined;
  const rawAvailable = Array.isArray(rawModelsObj?.availableModels)
    ? (rawModelsObj.availableModels as Array<{
        modelId?: unknown;
        name?: unknown;
      }>)
        .filter((x) => typeof x?.modelId === "string")
        .map((x) => ({
          modelId: String(x.modelId),
          name: typeof x.name === "string" ? x.name : undefined,
        }))
    : [];
  const currentModelId =
    typeof rawModelsObj?.currentModelId === "string"
      ? rawModelsObj.currentModelId
      : undefined;
  const grouped = groupAcpModelsByFamily(rawAvailable, currentModelId);

  // 2. Parse `configOptions` for model & thought_level/effort selectors
  const configOptions = Array.isArray(rec.configOptions)
    ? (rec.configOptions as RawConfigOption[])
    : [];
  const modelOption = configOptions.find(
    (opt) => opt.id === "model" || opt.category === "model",
  );
  const effortOption = configOptions.find(
    (opt) =>
      opt.category === "thought_level" ||
      opt.id === "thought_level" ||
      opt.id === "effort" ||
      opt.id === "reasoning_effort",
  );

  const effortValues = effortOption?.options
    ? sortUniqueEfforts(effortOption.options.map((o) => o.value))
    : [];
  const configDefaultEffort = effortOption?.currentValue
    ? parseEffortAlias(effortOption.currentValue)
    : undefined;

  const configModelValues = new Set<string>();
  const modelsFromConfig: ModelCatalogEntry[] = [];
  let defaultModelId = grouped.defaultModelId;
  let defaultEffort = configDefaultEffort ?? grouped.defaultEffort;

  if (modelOption?.options && modelOption.options.length > 0) {
    const groupedById = new Map(grouped.models.map((m) => [m.id, m]));
    const configCurrentModel =
      typeof modelOption.currentValue === "string"
        ? normalizeModelOverride(modelOption.currentValue)
        : undefined;

    for (const opt of modelOption.options) {
      const val =
        typeof opt.value === "string"
          ? normalizeModelOverride(opt.value)
          : undefined;
      if (!val || configModelValues.has(val)) continue;
      configModelValues.add(val);

      const matchedFamily = groupedById.get(val);
      const isPlainInAvailable =
        grouped.rawIdSet.has(val) && !matchedFamily?.efforts?.length;
      const modelEfforts = matchedFamily?.efforts?.length
        ? matchedFamily.efforts
        : isPlainInAvailable
          ? []
          : effortValues;
      const isDefault = configCurrentModel
        ? val === configCurrentModel
        : Boolean(matchedFamily?.isDefault);
      const effDefault =
        modelEfforts.length > 0
          ? configDefaultEffort && modelEfforts.includes(configDefaultEffort)
            ? configDefaultEffort
            : matchedFamily?.defaultEffort ?? modelEfforts[0]
          : undefined;

      if (isDefault) {
        defaultModelId = val;
        if (effDefault) defaultEffort = effDefault;
      }

      modelsFromConfig.push({
        id: val,
        label: clampLabel(
          typeof opt.name === "string" ? opt.name : matchedFamily?.label ?? val,
          val,
        ),
        ...(isDefault ? { isDefault: true } : {}),
        ...(modelEfforts.length ? { efforts: modelEfforts } : {}),
        ...(effDefault ? { defaultEffort: effDefault } : {}),
      });
    }
  }

  const finalModels =
    modelsFromConfig.length > 0 ? modelsFromConfig : grouped.models;

  if (!defaultModelId && finalModels.length > 0) {
    finalModels[0].isDefault = true;
    defaultModelId = finalModels[0].id;
    defaultEffort = defaultEffort ?? finalModels[0].defaultEffort;
  }

  const supportsEffort =
    effortValues.length > 0 ||
    finalModels.some((m) => Boolean(m.efforts && m.efforts.length > 0));

  return {
    models: finalModels,
    defaultModelId,
    defaultEffort: supportsEffort ? defaultEffort : undefined,
    supportsEffort,
    variantMap: grouped.variantMap,
    modelConfigId: modelOption?.id,
    effortConfigId: effortOption?.id,
    effortValues,
    configModelValues,
  };
}

function fitSupportedEffort(
  requested: ReasoningEffort,
  supported: readonly ReasoningEffort[],
): ReasoningEffort {
  if (!supported.length || supported.includes(requested)) return requested;
  if (requested === "max") {
    if (supported.includes("xhigh")) return "xhigh";
    if (supported.includes("high")) return "high";
  }
  if (requested === "xhigh" && supported.includes("high")) {
    return "high";
  }
  return supported[supported.length - 1];
}

/**
 * Maps a clean user selection `(requestedModel, requestedEffort)` back onto
 * the exact protocol parameters expected by an ACP agent (`set_config_option`
 * for `model` / `thought_level`, or restored encoded `modelId` like `family:high`
 * for `session/set_model`).
 */
export function resolveAcpModelAndEffort(opts: {
  requestedModel?: string;
  requestedEffort?: ReasoningEffort;
  sessionNewResult?: unknown;
}): {
  configModelValue?: string;
  configEffortValue?: string;
  protocolModelId?: string;
  modelConfigId?: string;
  effortConfigId?: string;
} {
  const safeModel = normalizeModelOverride(opts.requestedModel);
  const safeEffort = normalizeEffortOverride(opts.requestedEffort);
  if (!safeModel && !safeEffort) return {};

  const extracted = extractAcpSessionModelCatalog(opts.sessionNewResult);

  // If user passed an already-encoded model ID (e.g. "gemini-4-neon-high"), split it cleanly
  const splitReq = safeModel ? splitEncodedModelVariant(safeModel) : null;
  const familyId = splitReq?.familyId;
  const effectiveEffort = safeEffort ?? splitReq?.effort;

  // Case A: Agent exposes explicit `model` and/or `thought_level` configOptions (e.g. agy acp)
  if (extracted.modelConfigId || extracted.effortConfigId) {
    let configModelValue: string | undefined;
    let configEffortValue: string | undefined;

    if (safeModel) {
      if (extracted.configModelValues.has(safeModel)) {
        configModelValue = safeModel;
      } else if (familyId && extracted.configModelValues.has(familyId)) {
        configModelValue = familyId;
      } else {
        configModelValue = safeModel;
      }
    }

    if (effectiveEffort && extracted.effortConfigId) {
      const targetModelEntry = extracted.models.find(
        (m) => m.id === (configModelValue ?? extracted.defaultModelId),
      );
      const allowedEfforts =
        targetModelEntry?.efforts?.length
          ? targetModelEntry.efforts
          : extracted.effortValues;
      if (allowedEfforts.length > 0) {
        configEffortValue = fitSupportedEffort(effectiveEffort, allowedEfforts);
      } else if (!targetModelEntry) {
        configEffortValue = effectiveEffort;
      }
    }

    // If no separate effort configOption exists, try variantMap restoration into protocolModelId
    if (!extracted.effortConfigId && effectiveEffort) {
      const lookupFamily =
        familyId ?? safeModel ?? extracted.defaultModelId;
      const variants = lookupFamily
        ? extracted.variantMap[lookupFamily]
        : undefined;
      if (variants) {
        const available = sortUniqueEfforts(Object.keys(variants));
        const chosen = fitSupportedEffort(effectiveEffort, available);
        const restored = variants[chosen];
        if (restored) {
          return {
            modelConfigId: extracted.modelConfigId,
            configModelValue: restored,
            protocolModelId: restored,
          };
        }
      }
    }

    return {
      ...(extracted.modelConfigId && configModelValue
        ? { modelConfigId: extracted.modelConfigId, configModelValue }
        : {}),
      ...(extracted.effortConfigId && configEffortValue
        ? { effortConfigId: extracted.effortConfigId, configEffortValue }
        : {}),
    };
  }

  // Case B: Agent exposes `models.availableModels` with encoded variants (e.g. `family:high`)
  const lookupFamily = familyId ?? safeModel ?? extracted.defaultModelId;
  if (lookupFamily && extracted.variantMap[lookupFamily]) {
    const variants = extracted.variantMap[lookupFamily];
    const available = sortUniqueEfforts(Object.keys(variants));
    const desiredEffort =
      effectiveEffort ?? extracted.defaultEffort ?? available[0];
    if (desiredEffort) {
      const chosen = fitSupportedEffort(desiredEffort, available);
      const restored = variants[chosen];
      if (restored) {
        return { protocolModelId: restored };
      }
    }
  }

  if (safeModel) {
    return { protocolModelId: safeModel };
  }
  return {};
}

function createProbeStreams(
  child: ReturnType<typeof spawnSandboxedProcess>["child"],
): {
  writable: WritableStream<Uint8Array>;
  readable: ReadableStream<Uint8Array>;
} {
  child.stdin.on("error", () => {});
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve) => {
        if (child.stdin.destroyed || child.stdin.writableEnded) {
          resolve();
          return;
        }
        child.stdin.write(chunk, () => resolve());
      });
    },
    close() {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    },
  });
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const closeOnce = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      };
      child.stdout.on("data", (chunk: Buffer | string) => {
        if (closed) return;
        const bytes =
          typeof chunk === "string"
            ? Buffer.from(chunk, "utf8")
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        try {
          controller.enqueue(bytes);
        } catch {
          /* ignore */
        }
      });
      child.stdout.once("end", closeOnce);
      child.stdout.once("close", closeOnce);
      child.stdout.once("error", closeOnce);
    },
    cancel() {
      child.stdout.destroy();
    },
  });
  return { writable, readable };
}

/**
 * Zero-inference ACP session metadata probe:
 * runs ONLY `initialize` + `session/new` in a temporary empty sandbox cwd,
 * reads `models` / `configOptions`, and immediately terminates the child process.
 */
export async function probeAcpSessionModels(
  target: Extract<ResolvedAcpTarget, { found: true }>,
  signal: AbortSignal,
  opts: { timeoutMs?: number } = {},
): Promise<ExtractedAcpSessionCatalog | null> {
  if (target.transport !== "acp") return null;

  const dialect = getAcpDialect(target.dialectId);
  const isolated = await createIsolatedCwd("unapp-acp-models-");
  const probeController = new AbortController();
  const timer = setTimeout(
    () => probeController.abort(),
    opts.timeoutMs ?? PROBE_TIMEOUT_MS,
  );
  const combinedSignal = AbortSignal.any([signal, probeController.signal]);

  const launchArgs = dialect.prepareLaunchArgs
    ? dialect.prepareLaunchArgs(target.args, {})
    : [...target.args];
  const launchEnv = dialect.prepareEnv
    ? dialect.prepareEnv(target.environment)
    : target.environment;

  try {
    const handle = spawnSandboxedProcess({
      executable: target.executable,
      args: launchArgs,
      cwd: isolated.cwd,
      env: launchEnv,
      signal: combinedSignal,
      stdinMode: "pipe",
    });

    const { writable, readable } = createProbeStreams(handle.child);
    const stream = ndJsonStream(writable, readable);
    const deny = (m: string) => () => {
      throw RequestError.methodNotFound(m);
    };
    const app = createAcpClient({ name: "unapp-acp-model-probe" })
      .onRequest(methods.client.session.requestPermission, () => ({
        outcome: { outcome: "cancelled" as const },
      }))
      .onRequest(methods.client.fs.readTextFile, deny(methods.client.fs.readTextFile))
      .onRequest(methods.client.fs.writeTextFile, deny(methods.client.fs.writeTextFile))
      .onRequest(methods.client.terminal.create, deny(methods.client.terminal.create));

    const conn = app.connect(stream);
    const onEarlyExit = () => conn.close(new Error("ACP probe exited"));
    handle.child.once("close", onEarlyExit);

    try {
      await Promise.race([
        conn.agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: READONLY_PROBE_CAPABILITIES,
          clientInfo: {
            name: "unapp",
            title: "UnApp Model Discovery",
            version: "0.1.0",
          },
        }),
        handle.spawnError,
      ]);
      if (combinedSignal.aborted) return null;

      const sessionRes = await conn.agent.request(methods.agent.session.new, {
        cwd: isolated.cwd,
        mcpServers: [],
      });
      return extractAcpSessionModelCatalog(sessionRes);
    } finally {
      handle.child.removeListener("close", onEarlyExit);
      conn.close();
      await handle.dispose();
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    await isolated.cleanup();
  }
}

// ── Claude CLI curated catalog + zero-inference `--help` effort check ───────

const CLAUDE_CURATED_MODELS: readonly ModelCatalogEntry[] = Object.freeze([
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    isDefault: true,
    efforts: ["low", "medium", "high", "max"],
    defaultEffort: "medium",
  },
  {
    id: "claude-opus-4-6",
    label: "Claude Opus 4.6",
    efforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
  },
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    efforts: ["low", "medium", "high"],
    defaultEffort: "low",
  },
]);

export async function probeClaudeCliCatalog(
  target: Extract<ResolvedAcpTarget, { found: true }> | null,
  signal: AbortSignal,
  opts: { configuredModel?: string } = {},
): Promise<AgentModelCatalog> {
  // If claude-agent-acp (ACP transport) is installed, try live zero-inference ACP metadata first
  if (target?.transport === "acp") {
    const live = await probeAcpSessionModels(target, signal);
    if (live && live.models.length > 0) {
      return agentModelCatalogSchema.parse({
        agentId: "claude",
        models: live.models,
        ...(live.defaultModelId ? { defaultModelId: live.defaultModelId } : {}),
        ...(live.defaultEffort ? { defaultEffort: live.defaultEffort } : {}),
        supportsEffort: live.supportsEffort,
        source: "live",
      });
    }
  }

  let supportsEffort = true;
  let source: "live" | "fallback" = "fallback";
  if (target?.transport === "claude-cli") {
    const helpRes = await runSandboxedProbe({
      executable: target.executable,
      args: ["--help"],
      env: target.environment,
      signal,
      cwdPrefix: "unapp-claude-help-",
      timeoutMs: 4000,
      maxStdoutBytes: 32 * 1024,
    });
    if (helpRes.ok && !helpRes.exceeded && helpRes.code === 0) {
      const text = `${helpRes.stdout}\n${helpRes.stderr}`;
      supportsEffort = /--effort\b/i.test(text);
      source = "live";
    }
  }

  const models: ModelCatalogEntry[] = CLAUDE_CURATED_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    ...(m.isDefault ? { isDefault: true } : {}),
    ...(supportsEffort && m.efforts ? { efforts: [...m.efforts] } : {}),
    ...(supportsEffort && m.defaultEffort
      ? { defaultEffort: m.defaultEffort }
      : {}),
  }));

  const configured = normalizeModelOverride(opts.configuredModel);
  if (configured && !models.some((m) => m.id === configured)) {
    for (const m of models) delete m.isDefault;
    models.unshift({
      id: configured,
      label: configured,
      isDefault: true,
      ...(supportsEffort
        ? {
            efforts: ["low", "medium", "high", "max"] as ReasoningEffort[],
            defaultEffort: "medium" as ReasoningEffort,
          }
        : {}),
    });
  }

  const defaultEntry = models.find((m) => m.isDefault) ?? models[0];
  return agentModelCatalogSchema.parse({
    agentId: "claude",
    models,
    ...(defaultEntry ? { defaultModelId: defaultEntry.id } : {}),
    ...(supportsEffort && defaultEntry?.defaultEffort
      ? { defaultEffort: defaultEntry.defaultEffort }
      : {}),
    supportsEffort,
    source,
  });
}

// ── OpenAI-compatible & AG-UI catalog ───────────────────────────────────────

const OPENAI_GENERIC_EFFORTS: readonly ReasoningEffort[] = Object.freeze([
  "low",
  "medium",
  "high",
]);

function modelsEndpointUrl(apiBase: string): string {
  const cleaned = apiBase.replace(/\/+$/, "");
  if (cleaned.endsWith("/chat/completions")) {
    return cleaned.slice(0, -"/chat/completions".length) + "/models";
  }
  return `${cleaned}/models`;
}

export async function probeOpenAICompatibleModels(
  cfg: OpenAICompatibleConfig | null,
  signal: AbortSignal,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AgentModelCatalog> {
  if (!cfg) {
    return agentModelCatalogSchema.parse({
      agentId: "openai-compatible",
      models: [],
      supportsEffort: true,
      defaultEffort: "medium",
      source: "fallback",
    });
  }

  const configuredId = normalizeModelOverride(cfg.model) ?? cfg.model;
  const discovered: ModelCatalogEntry[] = [];
  const seen = new Set<string>();
  let source: "live" | "fallback" = "fallback";

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 2500);
  try {
    const res = await fetchImpl(modelsEndpointUrl(cfg.apiBase), {
      method: "GET",
      signal: AbortSignal.any([signal, timeoutSignal]),
      headers: {
        Accept: "application/json",
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
    });
    if (res.ok) {
      const body = (await res.json()) as { data?: unknown };
      if (Array.isArray(body?.data)) {
        for (const item of body.data) {
          if (!item || typeof item !== "object") continue;
          const rawId = (item as Record<string, unknown>).id;
          const id =
            typeof rawId === "string" ? normalizeModelOverride(rawId) : undefined;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          discovered.push({
            id,
            label: id,
            ...(id === configuredId ? { isDefault: true } : {}),
            efforts: [...OPENAI_GENERIC_EFFORTS],
            defaultEffort: "medium",
          });
          if (discovered.length >= 64) break;
        }
        if (discovered.length > 0) source = "live";
      }
    }
  } catch {
    /* silent fallback to configured model */
  }

  if (configuredId && !seen.has(configuredId)) {
    discovered.unshift({
      id: configuredId,
      label: configuredId,
      isDefault: true,
      efforts: [...OPENAI_GENERIC_EFFORTS],
      defaultEffort: "medium",
    });
  } else if (configuredId) {
    for (const m of discovered) {
      if (m.id === configuredId) m.isDefault = true;
    }
  }

  return agentModelCatalogSchema.parse({
    agentId: "openai-compatible",
    models: discovered,
    ...(configuredId ? { defaultModelId: configuredId } : {}),
    defaultEffort: "medium",
    supportsEffort: true,
    source,
  });
}

// ── Unified cached catalog entry point ──────────────────────────────────────

function configFingerprintFor(
  agentId: UnifiedAgentId,
  env: NodeJS.ProcessEnv,
): string {
  if (agentId === "openai-compatible") {
    const cfg = readOpenAIConfig(env);
    return cfg ? `${cfg.apiBase}|${cfg.model}` : "none";
  }
  if (agentId === "ag-ui") {
    const cfg = readAgUiConfig(env);
    return `${cfg.endpointUrl ?? ""}|${cfg.model ?? ""}`;
  }
  if (agentId === "antigravity") {
    const cfg = readAntigravityConfig(env);
    return `${env.UNAPP_AGY_BIN ?? ""}|${cfg.model ?? ""}|${cfg.effort ?? ""}`;
  }
  if (agentId === "claude") {
    const cfg = readAcpConfig(env);
    return `${env.UNAPP_CLAUDE_BIN ?? ""}|${cfg.model ?? ""}`;
  }
  if (agentId === "codex") {
    return `${env.UNAPP_CODEX_TRANSPORT ?? ""}`;
  }
  const cfg = readAcpConfig(env);
  return `${env.UNAPP_ACP_BIN ?? ""}|${cfg.customCommand ?? ""}|${cfg.model ?? ""}`;
}

export async function getAgentModelCatalog(
  rawAgentId: string,
  signal: AbortSignal,
  opts: {
    env?: NodeJS.ProcessEnv;
    refresh?: boolean;
    ttlMs?: number;
    fetchImpl?: typeof fetch;
    codexExecutable?: string;
    codexEnv?: SandboxedEnvironment;
    codexCachePath?: string;
    codexSkipLive?: boolean;
  } = {},
): Promise<AgentModelCatalog> {
  const agentId = normalizeAgentId(rawAgentId);
  if (!agentId) {
    throw new Error(`Unknown agentId: ${rawAgentId}`);
  }
  const env = opts.env ?? process.env;
  const ttlMs = opts.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const cacheKey = `${agentId}|${configFingerprintFor(agentId, env)}`;

  if (!opts.refresh) {
    const cached = catalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.catalog;
    }
  }

  let catalog: AgentModelCatalog;

  if (agentId === "codex") {
    const live = opts.codexSkipLive
      ? null
      : await probeCodexAppServerModels(signal, {
          executable: opts.codexExecutable,
          environment: opts.codexEnv,
        });
    if (live && live.models.length > 0) {
      catalog = agentModelCatalogSchema.parse({
        agentId: "codex",
        models: live.models,
        ...(live.defaultModelId ? { defaultModelId: live.defaultModelId } : {}),
        ...(live.defaultEffort ? { defaultEffort: live.defaultEffort } : {}),
        supportsEffort: live.models.some((m) => Boolean(m.efforts?.length)),
        source: "live",
      });
    } else {
      const fromFile = readCodexModelsCacheFile(
        opts.codexCachePath,
        env.HOME?.trim() || homedir(),
      );
      if (fromFile && fromFile.models.length > 0) {
        catalog = agentModelCatalogSchema.parse({
          agentId: "codex",
          models: fromFile.models,
          ...(fromFile.defaultModelId
            ? { defaultModelId: fromFile.defaultModelId }
            : {}),
          ...(fromFile.defaultEffort
            ? { defaultEffort: fromFile.defaultEffort }
            : {}),
          supportsEffort: fromFile.models.some((m) =>
            Boolean(m.efforts?.length),
          ),
          source: "cache",
        });
      } else {
        catalog = agentModelCatalogSchema.parse({
          agentId: "codex",
          models: CODEX_FALLBACK_MODELS.map((m) => ({
            ...m,
            ...(m.efforts ? { efforts: [...m.efforts] } : {}),
          })),
          defaultModelId: CODEX_FALLBACK_MODELS[0].id,
          defaultEffort: "medium",
          supportsEffort: true,
          source: "fallback",
        });
      }
    }
  } else if (agentId === "claude") {
    const acpCfg = readAcpConfig(env);
    const target = resolveAcpTarget({ agentId: "claude-acp" }, { env });
    catalog = await probeClaudeCliCatalog(
      target.found ? target : null,
      signal,
      { configuredModel: acpCfg.model },
    );
  } else if (agentId === "openai-compatible") {
    catalog = await probeOpenAICompatibleModels(readOpenAIConfig(env), signal, {
      fetchImpl: opts.fetchImpl,
    });
  } else if (agentId === "ag-ui") {
    const cfg = readAgUiConfig(env);
    const configuredId = normalizeModelOverride(cfg.model);
    catalog = agentModelCatalogSchema.parse({
      agentId: "ag-ui",
      models: configuredId
        ? [
            {
              id: configuredId,
              label: configuredId,
              isDefault: true,
              efforts: [...OPENAI_GENERIC_EFFORTS],
              defaultEffort: "medium",
            },
          ]
        : [],
      ...(configuredId ? { defaultModelId: configuredId } : {}),
      defaultEffort: "medium",
      supportsEffort: true,
      source: "fallback",
    });
  } else if (agentId === "demo-stream") {
    catalog = agentModelCatalogSchema.parse({
      agentId: "demo-stream",
      models: [],
      supportsEffort: false,
      source: "fallback",
    });
  } else {
    // Antigravity & all other ACP agents (including acp-custom)
    const acpId = unifiedAgentToAcpAgentId(agentId) ?? "custom";
    const acpCfg = readAcpConfig(env);
    const agCfg =
      agentId === "antigravity" ? readAntigravityConfig(env) : undefined;
    const target = resolveAcpTarget(
      {
        agentId: acpId,
        customCommand: acpCfg.customCommand,
        customArgs: acpCfg.customArgs,
      },
      { env },
    );

    const live =
      target.found && target.transport === "acp"
        ? await probeAcpSessionModels(target, signal)
        : null;

    if (live && live.models.length > 0) {
      catalog = agentModelCatalogSchema.parse({
        agentId,
        models: live.models,
        ...(live.defaultModelId ? { defaultModelId: live.defaultModelId } : {}),
        ...(live.defaultEffort ? { defaultEffort: live.defaultEffort } : {}),
        supportsEffort: live.supportsEffort,
        source: "live",
      });
    } else {
      const configuredId = normalizeModelOverride(
        agCfg?.model ?? acpCfg.model,
      );
      const isAntigravity = agentId === "antigravity";
      const fallbackEfforts: ReasoningEffort[] = ["low", "medium", "high", "xhigh"];
      catalog = agentModelCatalogSchema.parse({
        agentId,
        models: configuredId
          ? [
              {
                id: configuredId,
                label: configuredId,
                isDefault: true,
                ...(isAntigravity
                  ? {
                      efforts: fallbackEfforts,
                      defaultEffort: agCfg?.effort ?? "medium",
                    }
                  : {}),
              },
            ]
          : [],
        ...(configuredId ? { defaultModelId: configuredId } : {}),
        ...(isAntigravity
          ? { defaultEffort: agCfg?.effort ?? "medium" }
          : {}),
        supportsEffort: isAntigravity,
        source: "fallback",
      });
    }
  }

  catalogCache.set(cacheKey, {
    expiresAt: Date.now() + ttlMs,
    catalog,
  });
  return catalog;
}
