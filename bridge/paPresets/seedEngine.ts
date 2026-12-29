import {
  applyHarnessDiff,
  composeProposalIntoLedger,
  createInitialHarnessState,
  defaultHarnessSurfaceSpec,
  forgetHarnessEntry,
  HarnessKernelError,
  rebuildHarnessSpecFromLedger,
  recordCorrectionTrace,
  runShadowEvolutionCycle,
  sanitizeHarnessPersistencePayload,
  type CorrectionTraceInput,
  type HarnessDiff,
  type HarnessEvolutionState,
  type HarnessLedgerEntry,
  type ShadowEvolutionCycleResult,
} from "../../src/harness/index.ts";
import { soul as soulSchema, type Soul } from "../../src/personal.ts";
import { getPaPresetById } from "./catalog.ts";
import {
  assertGeneralizablePresetSeeds,
  assertPresetSecurityKernelSafe,
  assertSecurityKernelPolicyIntact,
  IMMUTABLE_SECURITY_KERNEL,
} from "./securityKernel.ts";
import {
  normalizePaPresetLocale,
  paPresetSeedOverridesSchema,
  pickBilingualText,
  type CodingSessionPolicy,
  type PaLedgerProvenance,
  type PaPresetId,
  type PaPresetLocale,
  type PaPresetSeedOverrides,
  type PaProvenanceLedgerEntry,
  type PaRolePreset,
  type PaSeedRecord,
  type PluginAffinityEntry,
  type ResolvedHarnessL1Policy,
  type ResolvedHarnessL2Policy,
  type ResolvedSoulProfile,
} from "./types.ts";

const SAFE_PA_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

function assertValidPaId(paId: string): string {
  const clean = typeof paId === "string" ? paId.trim() : "";
  if (!clean || !SAFE_PA_ID_RE.test(clean)) {
    throw new HarnessKernelError(
      `Invalid paId "${String(paId)}": expected 1-64 safe identifier characters`,
      "validation_error",
    );
  }
  return clean;
}

function resolvePresetOrThrow(presetId: string): PaRolePreset {
  const preset = getPaPresetById(presetId);
  if (!preset) {
    throw new HarnessKernelError(
      `Unknown PA preset "${String(presetId)}"`,
      "validation_error",
    );
  }
  return preset;
}

function inferDiffLayer(diff: HarnessDiff): "l1" | "l2" | "l1+l2" {
  const hasL1 = Boolean(diff.l1 && Object.keys(diff.l1).length > 0);
  const hasL2 = Boolean(diff.l2 && Object.keys(diff.l2).length > 0);
  if (hasL1 && hasL2) return "l1+l2";
  if (hasL2) return "l2";
  return "l1";
}

function syncProvenanceLedger(
  harnessState: HarnessEvolutionState,
  provenanceByEntryId: Readonly<Record<string, PaLedgerProvenance>>,
  presetId: PaPresetId,
): {
  provenanceByEntryId: Record<string, PaLedgerProvenance>;
  ledger: PaProvenanceLedgerEntry[];
} {
  const nextMap: Record<string, PaLedgerProvenance> = { ...provenanceByEntryId };
  const seedPrefix = `seed:${presetId}:`;
  const ledger: PaProvenanceLedgerEntry[] = harnessState.ledger.map((entry) => {
    let prov = nextMap[entry.entryId];
    if (!prov) {
      prov = entry.entryId.startsWith(seedPrefix)
        ? (`seed:${presetId}` as const)
        : "user-evolved";
      nextMap[entry.entryId] = prov;
    }
    return {
      ...entry,
      provenance: prov,
      layer: inferDiffLayer(entry.diff),
    };
  });
  return { provenanceByEntryId: nextMap, ledger };
}

function buildSeedHarnessDiffs(
  preset: PaRolePreset,
  locale: PaPresetLocale,
): { l1Diff?: HarnessDiff; l2Diff?: HarnessDiff } {
  const l1ToolGuidance = preset.l1Seed.toolGuidance.map((g) => ({
    id: g.id,
    scope: g.scope,
    hint: pickBilingualText(g.hint, locale),
  }));
  const l1CueRules = preset.l1Seed.archetypeCueRules.map((r) => ({
    id: r.id,
    cue: r.cue,
    keywords: [...r.keywords],
    targetArchetype: r.targetArchetype,
    ...(r.preset ? { preset: r.preset } : {}),
    ...(r.defaultLayout ? { defaultLayout: r.defaultLayout } : {}),
    ...(r.defaultDensity ? { defaultDensity: r.defaultDensity } : {}),
    ...(r.defaultChart !== undefined ? { defaultChart: r.defaultChart } : {}),
    priority: r.priority,
  }));
  const l1Routing = {
    defaultCollaboration: preset.l1Seed.routingHints.defaultCollaboration,
    ...(preset.l1Seed.routingHints.preferReadonlySpecialistHint
      ? {
          preferReadonlySpecialistHint: pickBilingualText(
            preset.l1Seed.routingHints.preferReadonlySpecialistHint,
            locale,
          ),
        }
      : {}),
  };

  const hasL1 =
    l1ToolGuidance.length > 0 ||
    l1CueRules.length > 0 ||
    l1Routing.defaultCollaboration !== "solo" ||
    Boolean(l1Routing.preferReadonlySpecialistHint);

  const l1Diff: HarnessDiff | undefined = hasL1
    ? {
        l1: {
          ...(l1CueRules.length > 0
            ? { archetypeCueRules: { upsert: l1CueRules } }
            : {}),
          ...(l1ToolGuidance.length > 0
            ? { toolGuidance: { upsert: l1ToolGuidance } }
            : {}),
          routingHints: l1Routing,
        },
      }
    : undefined;

  const hasNav = Object.keys(preset.l2Seed.navigationDefaults).length > 0;
  const hasRecipes = Boolean(preset.l2Seed.userRecipes?.length);
  const l2Diff: HarnessDiff | undefined =
    hasNav || hasRecipes
      ? {
          l2: {
            ...(hasNav
              ? {
                  navigationDefaults: {
                    upsert: structuredClone(preset.l2Seed.navigationDefaults),
                  },
                }
              : {}),
            ...(hasRecipes
              ? {
                  userRecipes: {
                    upsert: structuredClone([...(preset.l2Seed.userRecipes ?? [])]),
                  },
                }
              : {}),
          },
        }
      : undefined;

  return { l1Diff, l2Diff };
}

function buildInitialSeededHarnessState(
  preset: PaRolePreset,
  locale: PaPresetLocale,
  now: number,
): {
  harnessState: HarnessEvolutionState;
  provenanceByEntryId: Record<string, PaLedgerProvenance>;
} {
  const iso = new Date(now).toISOString();
  const { l1Diff, l2Diff } = buildSeedHarnessDiffs(preset, locale);
  const seedProvenance: PaLedgerProvenance = `seed:${preset.id}`;
  const ledger: HarnessLedgerEntry[] = [];
  const provenanceByEntryId: Record<string, PaLedgerProvenance> = {};

  const pushSeedEntry = (
    suffix: "l1" | "l2",
    cue: string,
    lesson: string,
    diff: HarnessDiff,
  ) => {
    // Validate against immutable security kernel & surface schema before adding
    assertPresetSecurityKernelSafe(diff, `SeedDiff(${preset.id}:${suffix})`);
    applyHarnessDiff(defaultHarnessSurfaceSpec(), diff);

    const entryId = `seed:${preset.id}:${suffix}`;
    const entry: HarnessLedgerEntry = {
      entryId,
      createdAt: iso,
      cue: cue.slice(0, 100),
      lesson: lesson.slice(0, 200),
      evidence: {
        traceIds: [],
        sampleCount: 0,
        summary: `provenance=${seedProvenance} (${suffix.toUpperCase()} baseline)`.slice(
          0,
          200,
        ),
      },
      diff,
      probeSummary: {
        passed: true,
        reason: "passed",
        detail: `Seed baseline (${seedProvenance}) verified against immutable security kernel`,
        testedSamples: 0,
        improvedSamples: 0,
        regressedSamples: 0,
        baselineSteps: 0,
        candidateSteps: 0,
        stepReduction: 0,
        checkedAt: iso,
      },
      status: "active",
    };
    ledger.push(entry);
    provenanceByEntryId[entryId] = seedProvenance;
  };

  const presetTitle = pickBilingualText(preset.display.name, locale);
  if (l1Diff) {
    pushSeedEntry(
      "l1",
      `${preset.id} L1 routing baseline`,
      locale === "zh-CN"
        ? `角色预设「${presetTitle}」的初始工具与通道路由基线`
        : `Initial tool & channel routing baseline for preset "${presetTitle}"`,
      l1Diff,
    );
  }
  if (l2Diff) {
    pushSeedEntry(
      "l2",
      `${preset.id} L2 canvas & navigation baseline`,
      locale === "zh-CN"
        ? `角色预设「${presetTitle}」的初始画布与下钻导航基线`
        : `Initial canvas & drilldown navigation baseline for preset "${presetTitle}"`,
      l2Diff,
    );
  }

  const rawState: HarnessEvolutionState = {
    ...createInitialHarnessState(),
    ledger,
    effectiveSpec: rebuildHarnessSpecFromLedger(ledger),
  };
  const verifiedState = sanitizeHarnessPersistencePayload(rawState);
  return {
    harnessState: verifiedState,
    provenanceByEntryId,
  };
}

function mergePluginAffinities(
  base: readonly PluginAffinityEntry[],
  extras?: readonly PluginAffinityEntry[],
): PluginAffinityEntry[] {
  if (!extras?.length) return base.map((item) => ({ ...item }));
  const byId = new Map<string, PluginAffinityEntry>();
  for (const item of base) byId.set(item.pluginId, { ...item });
  for (const item of extras) byId.set(item.pluginId, { ...item });
  return [...byId.values()].sort(
    (a, b) => b.weight - a.weight || a.pluginId.localeCompare(b.pluginId),
  );
}

function resolveCodingPolicy(
  base: CodingSessionPolicy | undefined,
  override: PaPresetSeedOverrides["codingSessionPolicy"],
): CodingSessionPolicy | undefined {
  if (!base && !override) return undefined;
  const fallback: CodingSessionPolicy = base ?? {
    enabled: false,
    preferPersistentSubsession: false,
    preferredWorktreeMode: "git-worktree",
    investigateReadOnlyFirst: true,
    autoRunVerificationChecks: false,
  };
  if (!override) return { ...fallback };
  return {
    enabled: override.enabled ?? fallback.enabled,
    preferPersistentSubsession:
      override.preferPersistentSubsession ?? fallback.preferPersistentSubsession,
    preferredWorktreeMode:
      override.preferredWorktreeMode ?? fallback.preferredWorktreeMode,
    investigateReadOnlyFirst:
      override.investigateReadOnlyFirst ?? fallback.investigateReadOnlyFirst,
    autoRunVerificationChecks:
      override.autoRunVerificationChecks ?? fallback.autoRunVerificationChecks,
  };
}

function buildSeedRecordFromPreset(
  paId: string,
  preset: PaRolePreset,
  overrides: PaPresetSeedOverrides | undefined,
  now: number,
): PaSeedRecord {
  assertGeneralizablePresetSeeds(preset);

  const locale: PaPresetLocale = normalizePaPresetLocale(overrides?.locale);
  const iso = new Date(now).toISOString();

  const resolvedSoul: Soul = soulSchema.parse({
    identity:
      overrides?.soul?.identity ??
      pickBilingualText(preset.soulSeed.identity, locale),
    tone:
      overrides?.soul?.tone ?? pickBilingualText(preset.soulSeed.tone, locale),
    principles:
      overrides?.soul?.principles ??
      pickBilingualText(preset.soulSeed.principles, locale),
  });

  const soulProfile: ResolvedSoulProfile = {
    identity: resolvedSoul.identity,
    tone: resolvedSoul.tone,
    principles: resolvedSoul.principles,
    coreMission:
      overrides?.soul?.coreMission ??
      pickBilingualText(preset.soulSeed.coreMission, locale),
    densityStyle: overrides?.soul?.densityStyle ?? preset.soulSeed.densityStyle,
    proactiveQuestionLevel:
      overrides?.soul?.proactiveQuestionLevel ??
      preset.soulSeed.proactiveQuestionLevel,
    preferredOutputMode:
      overrides?.soul?.preferredOutputMode ??
      preset.soulSeed.preferredOutputMode,
  };

  const l1Policy: ResolvedHarnessL1Policy = {
    channelPriorities: [...preset.l1Seed.channelPriorities],
    pluginAffinities: mergePluginAffinities(
      preset.l1Seed.pluginAffinities,
      overrides?.extraPluginAffinities,
    ),
    preferredMcpTools: [...preset.l1Seed.preferredMcpTools],
    appSkillIds: Array.from(
      new Set([
        ...preset.l1Seed.appSkillIds,
        ...(overrides?.extraAppSkillIds ?? []),
      ]),
    ),
    ...(resolveCodingPolicy(
      preset.l1Seed.codingSessionPolicy,
      overrides?.codingSessionPolicy,
    )
      ? {
          codingSessionPolicy: resolveCodingPolicy(
            preset.l1Seed.codingSessionPolicy,
            overrides?.codingSessionPolicy,
          ),
        }
      : {}),
  };

  const l2Policy: ResolvedHarnessL2Policy = {
    preferredComponents: [...preset.l2Seed.preferredComponents],
    componentRecipes: preset.l2Seed.componentRecipes.map((r) => ({
      id: r.id,
      label: pickBilingualText(r.label, locale),
      components: [...r.components],
      whenToUse: pickBilingualText(r.whenToUse, locale),
      layoutPattern: r.layoutPattern,
    })),
    drilldownFlows: preset.l2Seed.drilldownFlows.map((d) => ({
      id: d.id,
      fromView: d.fromView,
      toView: d.toView,
      trigger: d.trigger,
      summary: pickBilingualText(d.summary, locale),
    })),
    recommendedMood: overrides?.preferredMood ?? preset.l2Seed.recommendedMood,
    multiTurnEditBias:
      overrides?.multiTurnEditBias ?? preset.l2Seed.multiTurnEditBias,
  };

  const { harnessState, provenanceByEntryId } = buildInitialSeededHarnessState(
    preset,
    locale,
    now,
  );
  const synced = syncProvenanceLedger(
    harnessState,
    provenanceByEntryId,
    preset.id,
  );

  const profile = {
    id: paId,
    name:
      overrides?.name ??
      pickBilingualText(preset.display.defaultProfileName, locale),
    role:
      overrides?.role ??
      pickBilingualText(preset.display.defaultProfileRole, locale),
    avatar: overrides?.avatar ?? preset.display.avatar,
    presetId: preset.id,
  };

  return {
    version: 1,
    paId,
    presetId: preset.id,
    categoryId: preset.categoryId,
    locale,
    seededAt: iso,
    updatedAt: iso,
    profile,
    soul: resolvedSoul,
    soulProfile,
    l1Policy,
    l2Policy,
    securityKernel: IMMUTABLE_SECURITY_KERNEL,
    harnessState,
    provenanceByEntryId: synced.provenanceByEntryId,
    ledger: synced.ledger,
    ...(overrides ? { appliedOverrides: structuredClone(overrides) } : {}),
  };
}

/**
 * Isolated per-PA Harness^2 seed & evolution state store.
 * Keeps every PA's Soul, L1 routing policy, L2 canvas recipes, and Harness ledger
 * cleanly partitioned by `paId`.
 */
export class PaHarnessStore {
  private readonly records = new Map<string, PaSeedRecord>();

  get(paId: string): PaSeedRecord | undefined {
    const rec = this.records.get(paId);
    return rec ? structuredClone(rec) : undefined;
  }

  has(paId: string): boolean {
    return this.records.has(paId);
  }

  set(record: PaSeedRecord): PaSeedRecord {
    assertSecurityKernelPolicyIntact(
      record.securityKernel,
      `PaHarnessStore.set(${record.paId})`,
    );
    const cloned = structuredClone(record);
    this.records.set(record.paId, cloned);
    return structuredClone(cloned);
  }

  delete(paId: string): boolean {
    return this.records.delete(paId);
  }

  list(): PaSeedRecord[] {
    return [...this.records.values()].map((r) => structuredClone(r));
  }

  clear(): void {
    this.records.clear();
  }
}

export const defaultPaHarnessStore = new PaHarnessStore();

/**
 * Initializes a newly created PA from a role preset (or `custom-blank`),
 * injecting Soul + L1 routing + L2 canvas recipes + provenance-tagged (`seed:<presetId>`)
 * Harness ledger entries while enforcing UnApp's immutable 3-tier security kernel.
 */
export function seedPaFromPreset(
  paId: string,
  presetId: PaPresetId | string,
  rawOverrides?: unknown,
  opts?: {
    store?: PaHarnessStore;
    now?: number;
  },
): PaSeedRecord {
  const cleanPaId = assertValidPaId(paId);
  const preset = resolvePresetOrThrow(presetId);

  let overrides: PaPresetSeedOverrides | undefined;
  if (rawOverrides !== undefined && rawOverrides !== null) {
    // Enforce immutable security kernel BEFORE schema validation so tampering attempts
    // always produce explicit PaSecurityKernelError / HarnessKernelError verdicts.
    assertPresetSecurityKernelSafe(rawOverrides, `seedPaFromPreset(${cleanPaId}).overrides`);
    const parsed = paPresetSeedOverridesSchema.safeParse(rawOverrides);
    if (!parsed.success) {
      throw new HarnessKernelError(
        `Invalid PA preset overrides: ${parsed.error.issues[0]?.message ?? "schema error"}`,
        "validation_error",
      );
    }
    overrides = parsed.data;
  }

  const record = buildSeedRecordFromPreset(
    cleanPaId,
    preset,
    overrides,
    opts?.now ?? Date.now(),
  );

  const store = opts?.store ?? defaultPaHarnessStore;
  return store.set(record);
}

/**
 * Records a zero-business-data structural correction trace on a seeded PA
 * so Harness^2 Shadow Replay can naturally learn higher-priority user habits over time.
 */
export function recordPaCorrectionTrace(
  paId: string,
  traceInput: CorrectionTraceInput,
  opts?: { store?: PaHarnessStore; now?: number },
): PaSeedRecord {
  const store = opts?.store ?? defaultPaHarnessStore;
  const existing = store.get(paId);
  if (!existing) {
    throw new HarnessKernelError(`PA "${paId}" is not seeded in store`, "validation_error");
  }
  const now = opts?.now ?? Date.now();
  const nextTraces = recordCorrectionTrace(existing.harnessState.traces, {
    ...traceInput,
    at: traceInput.at ?? new Date(now).toISOString(),
  });
  const nextHarness: HarnessEvolutionState = {
    ...existing.harnessState,
    traces: nextTraces,
  };
  const updated: PaSeedRecord = {
    ...existing,
    updatedAt: new Date(now).toISOString(),
    harnessState: nextHarness,
  };
  return store.set(updated);
}

/**
 * Runs Harness^2 Shadow Replay evolution on top of a seeded PA's baseline.
 * Newly accepted entries are tagged `provenance: "user-evolved"` and naturally
 * outrank `seed:<presetId>` entries (priority 60 vs seed priority 40) without
 * erasing or locking out the preset baseline.
 */
export function evolvePaHarness(
  paId: string,
  opts?: {
    store?: PaHarnessStore;
    manual?: boolean;
    now?: number;
    minSupport?: number;
    externalProposals?: readonly unknown[];
  },
): {
  record: PaSeedRecord;
  cycle: ShadowEvolutionCycleResult;
} {
  const store = opts?.store ?? defaultPaHarnessStore;
  const existing = store.get(paId);
  if (!existing) {
    throw new HarnessKernelError(`PA "${paId}" is not seeded in store`, "validation_error");
  }

  for (const ext of opts?.externalProposals ?? []) {
    assertPresetSecurityKernelSafe(ext, `evolvePaHarness(${paId}).externalProposal`);
  }

  const now = opts?.now ?? Date.now();
  const cycle = runShadowEvolutionCycle(existing.harnessState, {
    manual: opts?.manual ?? true,
    now,
    lang: existing.locale === "zh-CN" ? "zh" : "en",
    minSupport: opts?.minSupport,
    externalProposals: opts?.externalProposals,
  });

  const nextMap: Record<string, PaLedgerProvenance> = {
    ...existing.provenanceByEntryId,
  };
  for (const acc of cycle.accepted) {
    nextMap[acc.entryId] = "user-evolved";
  }
  const synced = syncProvenanceLedger(cycle.state, nextMap, existing.presetId);

  const updated: PaSeedRecord = {
    ...existing,
    updatedAt: new Date(now).toISOString(),
    harnessState: cycle.state,
    provenanceByEntryId: synced.provenanceByEntryId,
    ledger: synced.ledger,
  };
  return {
    record: store.set(updated),
    cycle,
  };
}

/**
 * Applies a single Harness^2 proposal onto a seeded PA through Shadow Replay probe
 * and immutable security kernel checks.
 */
export function applyPaHarnessProposal(
  paId: string,
  rawProposal: unknown,
  opts?: { store?: PaHarnessStore; now?: number },
): {
  record: PaSeedRecord;
  entry: PaProvenanceLedgerEntry;
  accepted: boolean;
} {
  const store = opts?.store ?? defaultPaHarnessStore;
  const existing = store.get(paId);
  if (!existing) {
    throw new HarnessKernelError(`PA "${paId}" is not seeded in store`, "validation_error");
  }

  assertPresetSecurityKernelSafe(rawProposal, `applyPaHarnessProposal(${paId})`);
  const now = opts?.now ?? Date.now();
  const composed = composeProposalIntoLedger(existing.harnessState, rawProposal, now);
  const nextMap: Record<string, PaLedgerProvenance> = {
    ...existing.provenanceByEntryId,
    [composed.entry.entryId]: "user-evolved",
  };
  const synced = syncProvenanceLedger(composed.state, nextMap, existing.presetId);
  const updated: PaSeedRecord = {
    ...existing,
    updatedAt: new Date(now).toISOString(),
    harnessState: composed.state,
    provenanceByEntryId: synced.provenanceByEntryId,
    ledger: synced.ledger,
  };
  const saved = store.set(updated);
  const entry =
    saved.ledger.find((e) => e.entryId === composed.entry.entryId) ?? {
      ...composed.entry,
      provenance: "user-evolved" as const,
      layer: inferDiffLayer(composed.entry.diff),
    };
  return {
    record: saved,
    entry,
    accepted: composed.accepted,
  };
}

/**
 * Forgets a single ledger entry (either a user-evolved entry or a specific seed entry)
 * and deterministically rebuilds `effectiveSpec` from all remaining active entries.
 */
export function forgetPaHarnessEntry(
  paId: string,
  entryId: string,
  opts?: { store?: PaHarnessStore; now?: number },
): PaSeedRecord {
  const store = opts?.store ?? defaultPaHarnessStore;
  const existing = store.get(paId);
  if (!existing) {
    throw new HarnessKernelError(`PA "${paId}" is not seeded in store`, "validation_error");
  }
  const now = opts?.now ?? Date.now();
  const nextHarness = forgetHarnessEntry(existing.harnessState, entryId, now);
  const synced = syncProvenanceLedger(
    nextHarness,
    existing.provenanceByEntryId,
    existing.presetId,
  );
  const updated: PaSeedRecord = {
    ...existing,
    updatedAt: new Date(now).toISOString(),
    harnessState: nextHarness,
    provenanceByEntryId: synced.provenanceByEntryId,
    ledger: synced.ledger,
  };
  return store.set(updated);
}

/**
 * One-click rollback of a PA's Harness^2 state back to its original `seed:<presetId>` baseline.
 * By default preserves the PA's user-chosen name/avatar/role while resetting Soul, L1, L2,
 * traces, and evolved ledger entries cleanly back to the preset baseline (pass `resetProfile: true`
 * to also restore the preset's default profile name/avatar/role).
 */
export function resetPaHarnessToPreset(
  paId: string,
  opts?: {
    store?: PaHarnessStore;
    presetId?: PaPresetId;
    resetProfile?: boolean;
    now?: number;
  },
): PaSeedRecord {
  const store = opts?.store ?? defaultPaHarnessStore;
  const existing = store.get(paId);
  if (!existing) {
    throw new HarnessKernelError(`PA "${paId}" is not seeded in store`, "validation_error");
  }
  const targetPresetId = opts?.presetId ?? existing.presetId;
  const preset = resolvePresetOrThrow(targetPresetId);
  const now = opts?.now ?? Date.now();

  const preservedOverrides: PaPresetSeedOverrides | undefined = opts?.resetProfile
    ? { locale: existing.locale }
    : {
        locale: existing.locale,
        name: existing.profile.name,
        role: existing.profile.role,
        avatar: existing.profile.avatar,
      };

  const resetRecord = buildSeedRecordFromPreset(
    existing.paId,
    preset,
    preservedOverrides,
    now,
  );

  // Preserve original seededAt timestamp & lastAutoRunAt cooldown marker
  const finalRecord: PaSeedRecord = {
    ...resetRecord,
    seededAt: existing.seededAt,
    harnessState: {
      ...resetRecord.harnessState,
      lastAutoRunAt: existing.harnessState.lastAutoRunAt,
    },
  };
  return store.set(finalRecord);
}

export function getPaSeedRecord(
  paId: string,
  store: PaHarnessStore = defaultPaHarnessStore,
): PaSeedRecord | undefined {
  return store.get(paId);
}

export function listPaSeedRecords(
  store: PaHarnessStore = defaultPaHarnessStore,
): PaSeedRecord[] {
  return store.list();
}

export function deletePaSeedRecord(
  paId: string,
  store: PaHarnessStore = defaultPaHarnessStore,
): boolean {
  return store.delete(paId);
}
