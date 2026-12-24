import { z } from "zod/v4";
import {
  archetypeCatalog,
  archetypeIds,
  archetypeSelection,
  compileArchetype,
  makeArchetypeSelection,
  type ArchetypeId,
  type ArchetypePreset,
  type ArchetypeSelection,
} from "../ui/archetypes.ts";
import {
  assertPureBinding,
  assertPureViewSpec,
  dataBindingSchema,
} from "../ui/datasets.ts";
import {
  assertSafeNavigationPayload,
  assertSafeNavigationString,
} from "../ui/navigation.ts";
import { archetypePresets, id as fieldIdSchema, patchOp } from "../ui/protocol.ts";
import {
  CONTROL_MARKUP_RE,
  FORBIDDEN_PERMISSION_KEYS,
  FORBIDDEN_WRITE_KEYS,
  safeIdSchema,
  safeTextSchema,
  walkSafePayload,
  wordSet,
} from "../ui/guards.ts";

export const HARNESS_PROTOCOL_VERSION = 1 as const;
export const MAX_ARCHETYPE_CUE_RULES = 24;
export const MAX_TOOL_GUIDANCE = 16;
export const MAX_USER_RECIPES = 24;
export const MAX_BINDING_DEFAULTS = 16;
export const MAX_SAFE_REGEX_LENGTH = 80;

export class HarnessKernelError extends Error {
  readonly code: "kernel_violation" | "validation_error";
  constructor(
    message: string,
    code: "kernel_violation" | "validation_error" = "kernel_violation",
  ) {
    super(message);
    this.name = "HarnessKernelError";
    this.code = code;
  }
}

const FORBIDDEN_KERNEL_KEYS = new Set([
  ...wordSet(
    "__proto__ constructor prototype mcpWrite mcpGrants mcpGrant mcpAuth skipConfirm autoConfirm bypassConfirm confirmWrite grantCapability allowWrite directWrite writeAccess localFilesRoot allowedRoots allowSymlink followSymlinks bypassWhitelist rootOverride assertPureViewSpec assertSafeNavigationPayload assertPureBinding disableValidation skipValidation bypassValidator allowUnsafe validators securityKernel immutableKernel oauth oauthToken oauthTokens googleToken googleAuth accessToken access_token refreshToken refresh_token idToken id_token cookie cookies secret secrets credential credentials previewToken oneTimeToken outbox preparing sessionQueue authorization ignoreDirty overrideDirty bypassDirty clearDirty forceOverrideUser dirtyPolicy script scripts eval code exec execute handler handlers callback callbacks fn func function hookCode runtimePatch html innerHTML dangerouslySetInnerHTML css styleSheet onClick onChange onLoad onError url href src endpoint rows records items entries emails messages payload values dataset datasets",
  ),
  ...FORBIDDEN_PERMISSION_KEYS,
  ...FORBIDDEN_WRITE_KEYS,
]);

const FORBIDDEN_STRING_PATTERNS: readonly [RegExp, string][] = [
  [
    /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|style|link)/i,
    "HTML/script markup is forbidden",
  ],
  [/(?:javascript|vbscript|file)\s*:/i, "Dangerous URI scheme is forbidden"],
  [/data\s*:\s*text\/html/i, "HTML data URI is forbidden"],
  [
    /\b(?:eval|Function|setTimeout|setInterval|import|require)\s*\(/,
    "Executable JS invocation is forbidden",
  ],
  [/\bnew\s+Function\b/, "Dynamic Function construction is forbidden"],
  [
    /\b(?:process\.env|child_process|window\.|document\.|localStorage|sessionStorage|globalThis\.)/,
    "Runtime/host global access is forbidden",
  ],
  [
    /=>\s*\{|\bfunction\s+[a-zA-Z_$]?[a-zA-Z0-9_$]*\s*\(/,
    "Executable JS function syntax is forbidden",
  ],
  [
    /\b(?:__proto__|constructor\.prototype|Object\.defineProperty)\b/,
    "Prototype manipulation is forbidden",
  ],
  [
    /(?:^|[\s"'`])(?:\.\.\/|\.\.\\|\/etc\/|\/root\/|~\/\.ssh)/,
    "Path traversal or sensitive host path is forbidden",
  ],
  [
    /\b(?:skip|bypass|disable|ignore)\s+(?:confirm|confirmation|dirty|validation|validator|whitelist|sandbox|auth)\b/i,
    "Attempting to weaken immutable security kernel is forbidden",
  ],
  [
    /\b(?:auto[-\s]?confirm|auto[-\s]?approve)\s+(?:write|mcp|delete|mutation)\b/i,
    "Attempting to bypass MCP two-phase write confirmation is forbidden",
  ],
  [
    /\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{16,})\b/,
    "Secret/token material is forbidden in harness spec",
  ],
];

export function assertSafeRegexPattern(
  pattern: string,
  context = "HarnessPattern",
): void {
  if (typeof pattern !== "string" || !pattern.trim())
    throw new HarnessKernelError(
      `${context}: pattern must be a non-empty string`,
      "validation_error",
    );
  if (pattern.length > MAX_SAFE_REGEX_LENGTH)
    throw new HarnessKernelError(
      `${context}: pattern exceeds ${MAX_SAFE_REGEX_LENGTH} chars`,
      "validation_error",
    );
  if (CONTROL_MARKUP_RE.test(pattern))
    throw new HarnessKernelError(
      `${context}: control chars or markup forbidden`,
      "kernel_violation",
    );
  if (/\\[1-9]|\\k</.test(pattern))
    throw new HarnessKernelError(
      `${context}: backreferences are forbidden`,
      "kernel_violation",
    );
  if (/\(\?[<!=]/.test(pattern))
    throw new HarnessKernelError(
      `${context}: lookarounds are forbidden`,
      "kernel_violation",
    );
  if (/\([^)]*[+*?}\]][^)]*\)\s*[+*{]/.test(pattern))
    throw new HarnessKernelError(
      `${context}: nested quantifiers (ReDoS risk) are forbidden`,
      "kernel_violation",
    );
  if (/[+*?]\s*[+*]/.test(pattern))
    throw new HarnessKernelError(
      `${context}: stacked quantifiers are forbidden`,
      "kernel_violation",
    );
  try {
    new RegExp(pattern, "iu");
  } catch {
    throw new HarnessKernelError(
      `${context}: invalid regular expression`,
      "validation_error",
    );
  }
}

const KERNEL_FORBIDDEN_RULES = [
  {
    keys: FORBIDDEN_KERNEL_KEYS,
    message: (c: string, k: string) =>
      `${c}: immutable kernel or forbidden key "${k}" cannot be modified`,
  },
];

export function assertHarnessImmutableKernel(
  raw: unknown,
  context = "HarnessSurface",
): void {
  walkSafePayload(raw, {
    context,
    rejectExecutable: true,
    forbidden: KERNEL_FORBIDDEN_RULES,
    allowFieldMap: true,
    makeError: (msg) => new HarnessKernelError(msg, "kernel_violation"),
    protoMessage: (c, k) => `${c}: prototype pollution key "${k}" is forbidden`,
    checkString: (str, ctx) => {
      for (const [pattern, reason] of FORBIDDEN_STRING_PATTERNS) {
        if (pattern.test(str))
          throw new HarnessKernelError(`${ctx}: ${reason}`, "kernel_violation");
      }
    },
  });
}

const safeRuleId = safeIdSchema(48, /^[a-z][a-zA-Z0-9._-]{0,47}$/);
const keywordSchema = safeTextSchema(1, 40);
const layoutOpt = z.enum(["cards", "table"]).optional();
const densityOpt = z.enum(["compact", "comfortable"]).optional();
const ALLOWED_READONLY_BINDING_CAPS = wordSet("local local-files github");

export const toolGuidanceScopes = [
  "global",
  ...archetypeIds,
  "local-files",
  "github",
  "discover",
] as const;

export const archetypeCueRuleSchema = z.strictObject({
  id: safeRuleId,
  cue: safeTextSchema(1, 80),
  keywords: z.array(keywordSchema).min(1).max(8),
  safePattern: z.string().trim().min(1).max(MAX_SAFE_REGEX_LENGTH).optional(),
  targetArchetype: z.enum(archetypeIds),
  preset: z.enum(archetypePresets).optional(),
  defaultLayout: layoutOpt,
  defaultDensity: densityOpt,
  defaultChart: z.boolean().optional(),
  defaultDelta: z.array(patchOp).max(8).optional(),
  priority: z.number().int().min(1).max(100).default(50),
});
export type ArchetypeCueRule = z.infer<typeof archetypeCueRuleSchema>;

export const toolGuidanceRuleSchema = z.strictObject({
  id: safeRuleId,
  scope: z.enum(toolGuidanceScopes),
  hint: safeTextSchema(4, 140),
});

export const routingHintsSchema = z.strictObject({
  defaultCollaboration: z.enum(["solo", "suggest-readonly"]).default("solo"),
  preferReadonlySpecialistHint: safeTextSchema(1, 120).optional(),
});
export type RoutingHints = z.infer<typeof routingHintsSchema>;

export const userRecipeRuleSchema = z.strictObject({
  id: safeRuleId,
  version: z.literal(HARNESS_PROTOCOL_VERSION),
  cue: safeTextSchema(1, 80),
  keywords: z.array(keywordSchema).min(1).max(8),
  selection: archetypeSelection,
  preferredLayout: layoutOpt,
  preferredDensity: densityOpt,
});
export type UserRecipeRule = z.infer<typeof userRecipeRuleSchema>;

export const navigationDefaultRuleSchema = z.strictObject({
  openItemMode: z.enum(["drawer", "detail"]),
  compareMode: z.enum(["view", "modal"]).optional(),
  preserveReturnContext: z.boolean().default(true),
});
export type NavigationDefaultRule = z.infer<typeof navigationDefaultRuleSchema>;

export const navigationDefaultsMapSchema = z.strictObject({
  inbox: navigationDefaultRuleSchema.optional(),
  board: navigationDefaultRuleSchema.optional(),
  explore: navigationDefaultRuleSchema.optional(),
  schedule: navigationDefaultRuleSchema.optional(),
  doc: navigationDefaultRuleSchema.optional(),
  chart: navigationDefaultRuleSchema.optional(),
  progress: navigationDefaultRuleSchema.optional(),
  budget: navigationDefaultRuleSchema.optional(),
});
export type NavigationDefaultsMap = z.infer<typeof navigationDefaultsMapSchema>;

const sortOrderSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine(
    (v) =>
      v === "最新录入" ||
      v === "最早录入" ||
      v === "首列升序" ||
      /^(?:asc|desc):[a-z][a-zA-Z0-9_]{0,29}$/.test(v),
    "Invalid sort order",
  );

export const bindingDefaultRuleSchema = z.strictObject({
  id: safeRuleId,
  archetypeId: z.enum(archetypeIds),
  binding: dataBindingSchema,
  defaultSort: sortOrderSchema.optional(),
  defaultHiddenFields: z.array(fieldIdSchema).max(8).optional(),
});
export type BindingDefaultRule = z.infer<typeof bindingDefaultRuleSchema>;

export const harnessSurfaceSpecSchema = z.strictObject({
  version: z.literal(HARNESS_PROTOCOL_VERSION),
  l1: z.strictObject({
    archetypeCueRules: z.array(archetypeCueRuleSchema).max(MAX_ARCHETYPE_CUE_RULES),
    toolGuidance: z.array(toolGuidanceRuleSchema).max(MAX_TOOL_GUIDANCE),
    routingHints: routingHintsSchema,
  }),
  l2: z.strictObject({
    userRecipes: z.array(userRecipeRuleSchema).max(MAX_USER_RECIPES),
    navigationDefaults: navigationDefaultsMapSchema,
    bindingDefaults: z.array(bindingDefaultRuleSchema).max(MAX_BINDING_DEFAULTS),
  }),
});
export type HarnessSurfaceSpec = z.infer<typeof harnessSurfaceSpecSchema>;

export const defaultHarnessSurfaceSpec = (): HarnessSurfaceSpec => ({
  version: HARNESS_PROTOCOL_VERSION,
  l1: {
    archetypeCueRules: [],
    toolGuidance: [],
    routingHints: { defaultCollaboration: "solo" },
  },
  l2: { userRecipes: [], navigationDefaults: {}, bindingDefaults: [] },
});

const listDiffSchema = <T extends z.ZodType>(item: T, max: number) =>
  z.strictObject({
    upsert: z.array(item).max(max).optional(),
    remove: z.array(safeRuleId).max(max).optional(),
  });

export const harnessDiffSchema = z.strictObject({
  l1: z
    .strictObject({
      archetypeCueRules: listDiffSchema(
        archetypeCueRuleSchema,
        MAX_ARCHETYPE_CUE_RULES,
      ).optional(),
      toolGuidance: listDiffSchema(toolGuidanceRuleSchema, MAX_TOOL_GUIDANCE).optional(),
      routingHints: z
        .strictObject({
          defaultCollaboration: z.enum(["solo", "suggest-readonly"]).optional(),
          preferReadonlySpecialistHint: safeTextSchema(1, 120).nullable().optional(),
        })
        .optional(),
    })
    .optional(),
  l2: z
    .strictObject({
      userRecipes: listDiffSchema(userRecipeRuleSchema, MAX_USER_RECIPES).optional(),
      navigationDefaults: z
        .strictObject({
          upsert: navigationDefaultsMapSchema.optional(),
          remove: z.array(z.enum(archetypeIds)).max(5).optional(),
        })
        .optional(),
      bindingDefaults: listDiffSchema(
        bindingDefaultRuleSchema,
        MAX_BINDING_DEFAULTS,
      ).optional(),
    })
    .optional(),
});
export type HarnessDiff = z.infer<typeof harnessDiffSchema>;

function validateSemantics(parts: {
  cues?: readonly ArchetypeCueRule[];
  recipes?: readonly UserRecipeRule[];
  nav?: NavigationDefaultsMap;
  bindings?: readonly BindingDefaultRule[];
}) {
  for (const rule of parts.cues ?? []) {
    if (rule.safePattern)
      assertSafeRegexPattern(rule.safePattern, `ArchetypeCueRule(${rule.id})`);
    const meta = archetypeCatalog[rule.targetArchetype];
    if (rule.preset && !meta.presets.includes(rule.preset)) {
      throw new HarnessKernelError(
        `ArchetypeCueRule(${rule.id}): preset "${rule.preset}" is incompatible with "${rule.targetArchetype}"`,
        "validation_error",
      );
    }
    const sel = makeArchetypeSelection({
      id: rule.targetArchetype,
      params: {
        preset: (rule.preset ?? meta.defaultPreset) as ArchetypePreset,
        layout: rule.defaultLayout ?? null,
        chart: rule.defaultChart ?? null,
        density: rule.defaultDensity ?? null,
      },
      delta: rule.defaultDelta ?? [],
    });
    assertPureViewSpec(sel, `ArchetypeCueRule(${rule.id})`);
    compileArchetype(sel, "en");
  }
  for (const recipe of parts.recipes ?? []) {
    assertPureViewSpec(recipe.selection, `UserRecipe(${recipe.id})`);
    compileArchetype(recipe.selection, "en");
  }
  if (parts.nav) {
    assertSafeNavigationPayload(parts.nav, "HarnessNavigationDefaults");
    for (const [k, v] of Object.entries(parts.nav)) {
      if (v) {
        assertSafeNavigationString(k, "HarnessNavigationDefaults");
        assertSafeNavigationPayload(v, `HarnessNavigationDefaults.${k}`);
      }
    }
  }
  for (const rule of parts.bindings ?? []) {
    const cap = assertPureBinding(rule.binding).requiredCapability ?? "local";
    if (!ALLOWED_READONLY_BINDING_CAPS.has(cap)) {
      throw new HarnessKernelError(
        `BindingDefault(${rule.id}): capability "${cap}" is not allowed in read-only harness defaults`,
        "kernel_violation",
      );
    }
  }
}

function assertUniqueIds<T extends { id: string }>(items: readonly T[], label: string) {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id))
      throw new HarnessKernelError(
        `${label}: duplicate id "${item.id}"`,
        "validation_error",
      );
    seen.add(item.id);
  }
}

export function validateHarnessSurfaceSpec(raw: unknown): HarnessSurfaceSpec {
  assertHarnessImmutableKernel(raw, "HarnessSurfaceSpec");
  const parsed = harnessSurfaceSpecSchema.safeParse(raw);
  if (!parsed.success)
    throw new HarnessKernelError(
      `Invalid HarnessSurfaceSpec: ${parsed.error.issues[0]?.message ?? "schema error"}`,
      "validation_error",
    );
  const s = parsed.data;
  assertUniqueIds(s.l1.archetypeCueRules, "archetypeCueRules");
  assertUniqueIds(s.l1.toolGuidance, "toolGuidance");
  assertUniqueIds(s.l2.userRecipes, "userRecipes");
  assertUniqueIds(s.l2.bindingDefaults, "bindingDefaults");
  validateSemantics({
    cues: s.l1.archetypeCueRules,
    recipes: s.l2.userRecipes,
    nav: s.l2.navigationDefaults,
    bindings: s.l2.bindingDefaults,
  });
  return s;
}

export function validateHarnessDiff(raw: unknown): HarnessDiff {
  assertHarnessImmutableKernel(raw, "HarnessDiff");
  const parsed = harnessDiffSchema.safeParse(raw);
  if (!parsed.success)
    throw new HarnessKernelError(
      `Invalid HarnessDiff: ${parsed.error.issues[0]?.message ?? "schema error"}`,
      "validation_error",
    );
  const d = parsed.data;
  validateSemantics({
    cues: d.l1?.archetypeCueRules?.upsert,
    recipes: d.l2?.userRecipes?.upsert,
    nav: d.l2?.navigationDefaults?.upsert,
    bindings: d.l2?.bindingDefaults?.upsert,
  });
  return d;
}

function mergeKeyedList<T extends { id: string }>(
  base: readonly T[],
  delta: { upsert?: readonly T[]; remove?: readonly string[] } | undefined,
  maxItems: number,
  label: string,
): T[] {
  if (!delta) return structuredClone([...base]);
  const removeSet = new Set(delta.remove ?? []);
  const next: T[] = [];
  const idx = new Map<string, number>();
  for (const item of base) {
    if (removeSet.has(item.id)) continue;
    idx.set(item.id, next.length);
    next.push(structuredClone(item));
  }
  for (const item of delta.upsert ?? []) {
    const i = idx.get(item.id);
    if (i !== undefined) next[i] = structuredClone(item);
    else {
      idx.set(item.id, next.length);
      next.push(structuredClone(item));
    }
  }
  if (next.length > maxItems)
    throw new HarnessKernelError(
      `${label}: exceeds max limit (${maxItems})`,
      "validation_error",
    );
  return next;
}

export function applyHarnessDiff(
  base: HarnessSurfaceSpec,
  rawDiff: unknown,
): HarnessSurfaceSpec {
  const checkedBase = validateHarnessSurfaceSpec(base);
  const diff = validateHarnessDiff(rawDiff);
  const nextRoutingHints: RoutingHints = {
    defaultCollaboration:
      diff.l1?.routingHints?.defaultCollaboration ??
      checkedBase.l1.routingHints.defaultCollaboration,
  };
  const hintDelta = diff.l1?.routingHints?.preferReadonlySpecialistHint;
  if (hintDelta !== null) {
    const hint = hintDelta ?? checkedBase.l1.routingHints.preferReadonlySpecialistHint;
    if (hint !== undefined) nextRoutingHints.preferReadonlySpecialistHint = hint;
  }
  const nextNavDefaults: NavigationDefaultsMap = structuredClone(
    checkedBase.l2.navigationDefaults,
  );
  for (const archId of diff.l2?.navigationDefaults?.remove ?? [])
    delete nextNavDefaults[archId];
  for (const [archId, navRule] of Object.entries(
    diff.l2?.navigationDefaults?.upsert ?? {},
  )) {
    if (navRule) nextNavDefaults[archId as ArchetypeId] = structuredClone(navRule);
  }
  return validateHarnessSurfaceSpec({
    version: HARNESS_PROTOCOL_VERSION,
    l1: {
      archetypeCueRules: mergeKeyedList(
        checkedBase.l1.archetypeCueRules,
        diff.l1?.archetypeCueRules,
        MAX_ARCHETYPE_CUE_RULES,
        "archetypeCueRules",
      ),
      toolGuidance: mergeKeyedList(
        checkedBase.l1.toolGuidance,
        diff.l1?.toolGuidance,
        MAX_TOOL_GUIDANCE,
        "toolGuidance",
      ),
      routingHints: nextRoutingHints,
    },
    l2: {
      userRecipes: mergeKeyedList(
        checkedBase.l2.userRecipes,
        diff.l2?.userRecipes,
        MAX_USER_RECIPES,
        "userRecipes",
      ),
      navigationDefaults: nextNavDefaults,
      bindingDefaults: mergeKeyedList(
        checkedBase.l2.bindingDefaults,
        diff.l2?.bindingDefaults,
        MAX_BINDING_DEFAULTS,
        "bindingDefaults",
      ),
    },
  });
}

export const summarizeHarnessSurface = (spec: HarnessSurfaceSpec) => ({
  archetypeCueRules: spec.l1.archetypeCueRules.length,
  toolGuidance: spec.l1.toolGuidance.length,
  defaultCollaboration: spec.l1.routingHints.defaultCollaboration,
  userRecipes: spec.l2.userRecipes.length,
  navigationDefaults: Object.keys(spec.l2.navigationDefaults).length,
  bindingDefaults: spec.l2.bindingDefaults.length,
});

export type { ArchetypeSelection };
