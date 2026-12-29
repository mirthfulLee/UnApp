import { z } from "zod/v4";
import { PA_AVATAR_IDS, type PaAvatarId } from "../../src/avatars.ts";
import type {
  HarnessDiff,
  HarnessEvolutionState,
  HarnessLedgerEntry,
  NavigationDefaultsMap,
  RoutingHints,
  UserRecipeRule,
} from "../../src/harness/index.ts";
import type { UnAppCanvasMood } from "../../src/openui/spec.ts";
import type { Soul } from "../../src/personal.ts";
import type { ArchetypeId, ArchetypePreset } from "../../src/ui/archetypes.ts";

/**
 * Supported locales for PA role presets & compiled Harness^2 prompt fragments.
 * Accepts `"zh"` / `"zh-CN"` as Simplified Chinese and `"en"` as English.
 */
export const PA_PRESET_LOCALES = ["en", "zh-CN"] as const;
export type PaPresetLocale = (typeof PA_PRESET_LOCALES)[number];
export type PaPresetLocaleInput = PaPresetLocale | "zh" | "en-US" | string;

export function normalizePaPresetLocale(
  raw?: PaPresetLocaleInput | null,
): PaPresetLocale {
  if (typeof raw !== "string") return "en";
  const lower = raw.trim().toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-")) return "zh-CN";
  return "en";
}

export type BilingualText = {
  readonly en: string;
  readonly "zh-CN": string;
};

export function pickBilingualText(
  text: BilingualText,
  locale?: PaPresetLocaleInput | null,
): string {
  const norm = normalizePaPresetLocale(locale);
  return norm === "zh-CN" ? text["zh-CN"] : text.en;
}

export const PA_PRESET_CATEGORY_IDS = [
  "development",
  "office",
  "travel-lifestyle",
  "research-creative",
] as const;
export type PaPresetCategoryId = (typeof PA_PRESET_CATEGORY_IDS)[number];

export type PaPresetCategoryMeta = {
  readonly id: PaPresetCategoryId;
  readonly order: number;
  readonly iconKey: string;
  readonly name: BilingualText;
  readonly description: BilingualText;
};

export const REPRESENTATIVE_PA_PRESET_IDS = [
  "fullstack-builder",
  "reviewer-debugger",
  "oss-tech-scout",
  "executive-comms",
  "doc-deck-analyst",
  "trip-route-planner",
  "smart-shopper",
  "deep-researcher",
  "social-content-creator",
] as const;
export type RepresentativePaPresetId =
  (typeof REPRESENTATIVE_PA_PRESET_IDS)[number];

export const CUSTOM_BLANK_PRESET_ID = "custom-blank" as const;

export const PA_PRESET_IDS = [
  ...REPRESENTATIVE_PA_PRESET_IDS,
  CUSTOM_BLANK_PRESET_ID,
] as const;
export type PaPresetId = (typeof PA_PRESET_IDS)[number];

export const EXECUTION_CHANNEL_IDS = [
  "coding-session",
  "local-files",
  "service-plugins",
  "agent-reach",
  "im-native",
  "apple-native",
  "doc-parser",
  "authenticated-browser",
  "computer-use-hybrid",
] as const;
export type ExecutionChannelId = (typeof EXECUTION_CHANNEL_IDS)[number];

export type DensityStyle = "compact-dense" | "balanced" | "editorial-airy";

export type ProactiveQuestionLevel =
  | "deliver-first-with-hint"
  | "fork-questions-only"
  | "draft-then-confirm";

export type PreferredOutputMode =
  | "markdown-first"
  | "canvas-first"
  | "adaptive";

export type MultiTurnEditBias =
  | "patch-first"
  | "redraw-on-phase-shift"
  | "live-refresh-in-place";

export type CodingWorktreeMode = "git-worktree" | "in-place";

/**
 * 3-dimensional user-facing highlight tags (role focus, interaction style, signature skills).
 * Strictly jargon-free for everyday end users.
 */
export type PaPresetUserHighlights = {
  readonly roleFocus: BilingualText;
  readonly interactionStyle: BilingualText;
  readonly signatureSkills: BilingualText;
};

export type PaPresetDisplayMeta = {
  readonly name: BilingualText;
  /** Strictly matches `src/identity.ts` Profile.name rules (<= 24 chars, letters/numbers/space/_/-). */
  readonly defaultProfileName: BilingualText;
  /** Strictly matches `src/identity.ts` Profile.role rules (<= 96 chars). */
  readonly defaultProfileRole: BilingualText;
  readonly tagline: BilingualText;
  readonly avatar: PaAvatarId;
  readonly highlights: PaPresetUserHighlights;
  readonly starterExamples: readonly BilingualText[];
};

/**
 * Layer 1 Seed: Soul personality, visual/text density, and proactive guidance contract.
 */
export type SoulSeed = {
  /** <= 60 chars per locale, compatible with `src/personal.ts` Soul.identity */
  readonly identity: BilingualText;
  /** <= 48 chars per locale, compatible with `src/personal.ts` Soul.tone */
  readonly tone: BilingualText;
  /** <= 300 chars per locale, compatible with `src/personal.ts` Soul.principles */
  readonly principles: BilingualText;
  readonly coreMission: BilingualText;
  readonly densityStyle: DensityStyle;
  readonly proactiveQuestionLevel: ProactiveQuestionLevel;
  readonly preferredOutputMode: PreferredOutputMode;
};

export type PluginAffinityRole = "primary" | "secondary" | "fallback";

export type PluginAffinityEntry = {
  readonly pluginId: string;
  /** Relative routing affinity weight (1..100). Higher values rank earlier in L1 plugin selection. */
  readonly weight: number;
  readonly role: PluginAffinityRole;
};

export type CodingSessionPolicy = {
  readonly enabled: boolean;
  readonly preferPersistentSubsession: boolean;
  readonly preferredWorktreeMode: CodingWorktreeMode;
  readonly investigateReadOnlyFirst: boolean;
  readonly autoRunVerificationChecks: boolean;
};

export type ToolGuidanceSeedScope =
  | "global"
  | ArchetypeId
  | "local-files"
  | "github"
  | "discover";

export type ToolGuidanceSeed = {
  readonly id: string;
  readonly scope: ToolGuidanceSeedScope;
  readonly hint: BilingualText;
};

export type ArchetypeCueSeed = {
  readonly id: string;
  readonly cue: string;
  readonly keywords: readonly string[];
  readonly targetArchetype: ArchetypeId;
  readonly preset?: ArchetypePreset;
  readonly defaultLayout?: "cards" | "table";
  readonly defaultDensity?: "compact" | "comfortable";
  readonly defaultChart?: boolean;
  /** Seed priority stays below user-evolved Shadow Replay priority (60) so user learning naturally overrides seeds. */
  readonly priority: number;
};

/**
 * Layer 2 Seed: Declarative L1 Tool Routing & Skill Affinity Policy.
 */
export type HarnessL1Seed = {
  readonly channelPriorities: readonly ExecutionChannelId[];
  readonly pluginAffinities: readonly PluginAffinityEntry[];
  readonly preferredMcpTools: readonly string[];
  readonly appSkillIds: readonly string[];
  readonly codingSessionPolicy?: CodingSessionPolicy;
  readonly toolGuidance: readonly ToolGuidanceSeed[];
  readonly archetypeCueRules: readonly ArchetypeCueSeed[];
  readonly routingHints: {
    readonly defaultCollaboration: RoutingHints["defaultCollaboration"];
    readonly preferReadonlySpecialistHint?: BilingualText;
  };
};

export type CanvasComponentRecipe = {
  readonly id: string;
  readonly label: BilingualText;
  /** Must contain only verified OpenUI component names from `UNAPP_COMPONENT_NAMES`. */
  readonly components: readonly string[];
  readonly whenToUse: BilingualText;
  readonly layoutPattern: string;
};

export type DrilldownRoutePattern = {
  readonly id: string;
  readonly fromView: string;
  readonly toView: string;
  readonly trigger: string;
  readonly summary: BilingualText;
};

/**
 * Layer 3 Seed: Declarative L2 Canvas Component Skeleton & Navigation Flow Recipe.
 */
export type HarnessL2Seed = {
  /** Verified OpenUI 4-layer component names from `UNAPP_COMPONENT_NAMES`. */
  readonly preferredComponents: readonly string[];
  readonly componentRecipes: readonly CanvasComponentRecipe[];
  readonly drilldownFlows: readonly DrilldownRoutePattern[];
  readonly recommendedMood: UnAppCanvasMood;
  readonly multiTurnEditBias: MultiTurnEditBias;
  readonly navigationDefaults: NavigationDefaultsMap;
  readonly userRecipes?: readonly UserRecipeRule[];
};

export type PaRolePreset = {
  readonly id: PaPresetId;
  readonly categoryId: PaPresetCategoryId | "custom";
  readonly isBlankTemplate: boolean;
  readonly order: number;
  readonly display: PaPresetDisplayMeta;
  readonly soulSeed: SoulSeed;
  readonly l1Seed: HarnessL1Seed;
  readonly l2Seed: HarnessL2Seed;
};

/**
 * Immutable 3-Tier Security Kernel Policy hard-locked across every PA preset,
 * override, and evolved ledger entry.
 */
export type ImmutableSecurityKernelPolicy = {
  readonly version: 1;
  readonly requireOutboundApproval: true;
  readonly requireRecipientVerification: true;
  readonly forbidAutoPayment: true;
  readonly enforcePasswordFieldBlacklist: true;
  readonly forbidCaptchaBypass: true;
  readonly forbidSensitivePathAccess: true;
};

export type PaLedgerProvenance =
  | `seed:${PaPresetId}`
  | "user-evolved"
  | "user-override";

export type PaProvenanceLedgerEntry = HarnessLedgerEntry & {
  readonly provenance: PaLedgerProvenance;
  readonly layer: "l1" | "l2" | "l1+l2";
};

export type ResolvedSoulProfile = {
  readonly identity: string;
  readonly tone: string;
  readonly principles: string;
  readonly coreMission: string;
  readonly densityStyle: DensityStyle;
  readonly proactiveQuestionLevel: ProactiveQuestionLevel;
  readonly preferredOutputMode: PreferredOutputMode;
};

export type ResolvedHarnessL1Policy = {
  readonly channelPriorities: readonly ExecutionChannelId[];
  readonly pluginAffinities: readonly PluginAffinityEntry[];
  readonly preferredMcpTools: readonly string[];
  readonly appSkillIds: readonly string[];
  readonly codingSessionPolicy?: CodingSessionPolicy;
};

export type ResolvedHarnessL2Policy = {
  readonly preferredComponents: readonly string[];
  readonly componentRecipes: readonly {
    readonly id: string;
    readonly label: string;
    readonly components: readonly string[];
    readonly whenToUse: string;
    readonly layoutPattern: string;
  }[];
  readonly drilldownFlows: readonly {
    readonly id: string;
    readonly fromView: string;
    readonly toView: string;
    readonly trigger: string;
    readonly summary: string;
  }[];
  readonly recommendedMood: UnAppCanvasMood;
  readonly multiTurnEditBias: MultiTurnEditBias;
};

export type PaProfileSnapshot = {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly avatar: string;
  readonly presetId: PaPresetId;
};

export type PaSeedRecord = {
  readonly version: 1;
  readonly paId: string;
  readonly presetId: PaPresetId;
  readonly categoryId: PaPresetCategoryId | "custom";
  readonly locale: PaPresetLocale;
  readonly seededAt: string;
  readonly updatedAt: string;
  readonly profile: PaProfileSnapshot;
  readonly soul: Soul;
  readonly soulProfile: ResolvedSoulProfile;
  readonly l1Policy: ResolvedHarnessL1Policy;
  readonly l2Policy: ResolvedHarnessL2Policy;
  readonly securityKernel: Readonly<ImmutableSecurityKernelPolicy>;
  readonly harnessState: HarnessEvolutionState;
  readonly provenanceByEntryId: Readonly<Record<string, PaLedgerProvenance>>;
  readonly ledger: readonly PaProvenanceLedgerEntry[];
  readonly appliedOverrides?: PaPresetSeedOverrides;
};

const safeTextLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u);

const customAvatarDataUrlRe =
  /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export const paPresetAvatarOverrideSchema = z
  .string()
  .trim()
  .min(1)
  .max(34_000)
  .refine(
    (v) =>
      (PA_AVATAR_IDS as readonly string[]).includes(v) ||
      customAvatarDataUrlRe.test(v),
    "Avatar must be a built-in PaAvatarId or a valid base64 image data URL",
  );

export const paPresetSeedOverridesSchema = z.strictObject({
  locale: z.string().trim().min(2).max(16).optional(),
  name: safeTextLine(24)
    .regex(/^[\p{L}\p{N} _-]+$/u, "PA name may only contain letters, numbers, spaces, _ or -")
    .optional(),
  role: safeTextLine(96).optional(),
  avatar: paPresetAvatarOverrideSchema.optional(),
  soul: z
    .strictObject({
      identity: safeTextLine(60).optional(),
      tone: safeTextLine(48).optional(),
      principles: safeTextLine(300).optional(),
      coreMission: safeTextLine(160).optional(),
      densityStyle: z
        .enum(["compact-dense", "balanced", "editorial-airy"])
        .optional(),
      proactiveQuestionLevel: z
        .enum([
          "deliver-first-with-hint",
          "fork-questions-only",
          "draft-then-confirm",
        ])
        .optional(),
      preferredOutputMode: z
        .enum(["markdown-first", "canvas-first", "adaptive"])
        .optional(),
    })
    .optional(),
  codingSessionPolicy: z
    .strictObject({
      enabled: z.boolean().optional(),
      preferPersistentSubsession: z.boolean().optional(),
      preferredWorktreeMode: z.enum(["git-worktree", "in-place"]).optional(),
      investigateReadOnlyFirst: z.boolean().optional(),
      autoRunVerificationChecks: z.boolean().optional(),
    })
    .optional(),
  preferredMood: z
    .enum([
      "neutral",
      "warm-amber",
      "forest-sage",
      "ocean-indigo",
      "coral-rose",
      "clean-teal",
    ])
    .optional(),
  multiTurnEditBias: z
    .enum(["patch-first", "redraw-on-phase-shift", "live-refresh-in-place"])
    .optional(),
  extraPluginAffinities: z
    .array(
      z.strictObject({
        pluginId: z
          .string()
          .trim()
          .min(2)
          .max(64)
          .regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
        weight: z.number().int().min(1).max(100),
        role: z.enum(["primary", "secondary", "fallback"]).default("secondary"),
      }),
    )
    .max(8)
    .optional(),
  extraAppSkillIds: z
    .array(
      z
        .string()
        .trim()
        .min(2)
        .max(64)
        .regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
    )
    .max(6)
    .optional(),
});

export type PaPresetSeedOverrides = z.infer<typeof paPresetSeedOverridesSchema>;

export type LocalizedPaPresetCard = {
  readonly id: PaPresetId;
  readonly categoryId: PaPresetCategoryId | "custom";
  readonly isBlankTemplate: boolean;
  readonly order: number;
  readonly avatar: PaAvatarId;
  readonly name: string;
  readonly defaultProfileName: string;
  readonly defaultProfileRole: string;
  readonly tagline: string;
  readonly highlights: {
    readonly roleFocus: string;
    readonly interactionStyle: string;
    readonly signatureSkills: string;
  };
  readonly starterExamples: readonly string[];
};

export type LocalizedPaPresetCategoryGroup = {
  readonly id: PaPresetCategoryId;
  readonly order: number;
  readonly iconKey: string;
  readonly name: string;
  readonly description: string;
  readonly presets: readonly LocalizedPaPresetCard[];
};

export type SeedDiffBundle = {
  readonly l1Diff?: HarnessDiff;
  readonly l2Diff?: HarnessDiff;
};
