import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PA_PRESET_CARDS,
  FORBIDDEN_JARGON_PATTERNS,
  PA_PRESET_CATEGORIES,
  PA_PRESET_UI_COPY,
  applyPresetSelection,
  applyResetToDefaults,
  buildResetToDefaultsPayload,
  buildSubmitPayload,
  countPresetsByCategory,
  createInitialFormState,
  fetchPaPresetCatalog,
  filterPresetCards,
  hasForbiddenJargon,
  isFormCustomizedFromPreset,
  localizePresetCard,
  normalizeCategoryId,
  normalizeServerPresetList,
  sanitizePresetDisplayCopy,
  switchToBlankCustom,
  updateFormField,
  type PaProfileWithPreset,
} from "../src/components/paPresets/paPresetCatalogView.ts";
import { isBuiltinAvatarId } from "../src/avatars.ts";
import { profile as profileSchema, type Profile } from "../src/identity.ts";

const EXISTING_PROFILES: PaProfileWithPreset[] = [
  {
    id: "default",
    name: "Personal",
    role: "Personal assistant",
    avatar: "pa-sunny-bot",
  },
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Trip Route Planner",
    role: "Plan trips",
    avatar: "pa-explorer-shiba",
    presetId: "life-travel-planner",
  },
];

test("Default catalog provides 9 representative roles across all 4 categories with valid built-in avatars and schema-safe names", () => {
  assert.equal(DEFAULT_PA_PRESET_CARDS.length, 9);

  const counts = countPresetsByCategory(DEFAULT_PA_PRESET_CARDS);
  assert.equal(counts.all, 9);
  assert.ok(counts.development >= 2);
  assert.ok(counts.office >= 2);
  assert.ok(counts["travel-life"] >= 2);
  assert.ok(counts["research-content"] >= 2);
  assert.equal(
    counts.development +
      counts.office +
      counts["travel-life"] +
      counts["research-content"],
    9,
  );

  const seenIds = new Set<string>();
  for (const card of DEFAULT_PA_PRESET_CARDS) {
    assert.ok(!seenIds.has(card.id), `Duplicate preset id: ${card.id}`);
    seenIds.add(card.id);
    assert.ok(isBuiltinAvatarId(card.avatar), `Invalid avatar on ${card.id}`);

    for (const lang of ["en", "zh"] as const) {
      const loc = localizePresetCard(card, lang);
      assert.ok(loc.name.length > 0 && loc.name.length <= 24);
      assert.ok(loc.defaultRole.length > 0 && loc.defaultRole.length <= 96);
      assert.ok(loc.skills.length >= 2);
      assert.ok(loc.avatarSrc.startsWith("/avatars/"));

      // Verify every preset's default name/role/avatar passes strict identity Profile schema
      const parsed = profileSchema.safeParse({
        id: "22222222-2222-4222-8222-222222222222",
        name: loc.name,
        role: loc.defaultRole,
        avatar: loc.avatar,
      });
      assert.equal(
        parsed.success,
        true,
        `Preset ${card.id} (${lang}) failed Profile schema validation`,
      );
    }
  }
});

test("Category filtering returns exact subsets for All and each of the 4 categories", () => {
  assert.equal(filterPresetCards(DEFAULT_PA_PRESET_CARDS, "all").length, 9);

  const dev = filterPresetCards(DEFAULT_PA_PRESET_CARDS, "development");
  assert.ok(dev.length >= 2);
  assert.ok(dev.every((c) => c.category === "development"));

  const office = filterPresetCards(DEFAULT_PA_PRESET_CARDS, "office");
  assert.ok(office.length >= 2);
  assert.ok(office.every((c) => c.category === "office"));

  const life = filterPresetCards(DEFAULT_PA_PRESET_CARDS, "travel-life");
  assert.ok(life.length >= 2);
  assert.ok(life.every((c) => c.category === "travel-life"));

  const research = filterPresetCards(
    DEFAULT_PA_PRESET_CARDS,
    "research-content",
  );
  assert.ok(research.length >= 2);
  assert.ok(research.every((c) => c.category === "research-content"));
});

test("Selecting a preset pre-fills name, avatar, and role; user edits override fields while preserving presetId", () => {
  const initial = createInitialFormState({
    mode: "create",
    profiles: EXISTING_PROFILES,
    currentProfile: EXISTING_PROFILES[0],
    presets: DEFAULT_PA_PRESET_CARDS,
    lang: "en",
  });
  assert.equal(initial.selectedPresetId, null);
  assert.equal(initial.isBlankCustom, false);
  assert.equal(initial.name, "");

  // Existing profiles already have "Trip Route Planner", so uniquePresetName deduplicates cleanly
  const afterSelect = applyPresetSelection(initial, "life-travel-planner", {
    presets: DEFAULT_PA_PRESET_CARDS,
    profiles: EXISTING_PROFILES,
    lang: "en",
  });
  assert.equal(afterSelect.selectedPresetId, "life-travel-planner");
  assert.equal(afterSelect.isBlankCustom, false);
  assert.equal(afterSelect.name, "Trip Route Planner 2");
  assert.equal(afterSelect.avatar, "pa-explorer-shiba");
  assert.ok(afterSelect.role.length > 10);
  assert.equal(isFormCustomizedFromPreset(afterSelect), false);

  // User customizes name, avatar, and preference notes before creating
  let edited = updateFormField(afterSelect, "name", "Kyoto Trip Buddy");
  edited = updateFormField(edited, "avatar", "pa-cozy-cat");
  edited = updateFormField(
    edited,
    "role",
    "Focus on slow-paced walks, ramen shops, and rainy-day backups",
  );
  assert.equal(edited.selectedPresetId, "life-travel-planner");
  assert.equal(isFormCustomizedFromPreset(edited), true);

  const built = buildSubmitPayload(edited, {
    currentProfile: EXISTING_PROFILES[0],
    lang: "en",
    generateId: () => "33333333-3333-4333-8333-333333333333",
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.payload.mode, "create");
    assert.equal(built.payload.presetId, "life-travel-planner");
    assert.equal(built.payload.customized, true);
    assert.equal(built.payload.profile.name, "Kyoto Trip Buddy");
    assert.equal(built.payload.profile.avatar, "pa-cozy-cat");
    assert.equal(
      built.payload.profile.role,
      "Focus on slow-paced walks, ramen shops, and rainy-day backups",
    );
    // Strict Profile object must validate cleanly with zero extra keys
    assert.deepEqual(profileSchema.parse(built.payload.profile), built.payload.profile);
  }
});

test("Switching to Custom Blank clears preset binding and yields null presetId on submit", () => {
  const initial = createInitialFormState({
    mode: "create",
    profiles: EXISTING_PROFILES,
    currentProfile: EXISTING_PROFILES[0],
    presets: DEFAULT_PA_PRESET_CARDS,
    lang: "zh",
  });

  const picked = applyPresetSelection(initial, "dev-fullstack-engineer", {
    presets: DEFAULT_PA_PRESET_CARDS,
    profiles: EXISTING_PROFILES,
    lang: "zh",
  });
  assert.equal(picked.selectedPresetId, "dev-fullstack-engineer");
  assert.equal(picked.name, "全栈研发助手");

  const blank = switchToBlankCustom(picked, { profiles: EXISTING_PROFILES });
  assert.equal(blank.selectedPresetId, null);
  assert.equal(blank.isBlankCustom, true);
  assert.equal(blank.name, "");
  assert.equal(blank.role, "");
  assert.ok(isBuiltinAvatarId(blank.avatar));
  // Picks an unused avatar instead of reusing pa-sunny-bot or pa-explorer-shiba
  assert.notEqual(blank.avatar, "pa-sunny-bot");
  assert.notEqual(blank.avatar, "pa-explorer-shiba");

  // Empty name is rejected with localized error
  const invalid = buildSubmitPayload(blank, {
    currentProfile: EXISTING_PROFILES[0],
    lang: "zh",
  });
  assert.equal(invalid.ok, false);

  const filled = updateFormField(
    updateFormField(blank, "name", "周末读书角"),
    "role",
    "每周帮我整理书摘与阅读思考",
  );
  const built = buildSubmitPayload(filled, {
    currentProfile: EXISTING_PROFILES[0],
    lang: "zh",
    generateId: () => "44444444-4444-4444-8444-444444444444",
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.payload.presetId, null);
    assert.equal(built.payload.profile.name, "周末读书角");
    assert.equal(built.payload.profile.role, "每周帮我整理书摘与阅读思考");
  }
});

test("Edit mode constructs Reset to role defaults payload and restores preset fields cleanly", () => {
  const editedExisting: PaProfileWithPreset = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "My Custom Trip Bot",
    role: "Custom edited travel notes",
    avatar: "pa-cozy-cat",
    presetId: "life-travel-planner",
    grants: ["budget", "duration"],
  };
  const profiles: PaProfileWithPreset[] = [EXISTING_PROFILES[0], editedExisting];

  const editState = createInitialFormState({
    mode: "edit",
    profiles,
    currentProfile: editedExisting,
    presets: DEFAULT_PA_PRESET_CARDS,
    lang: "zh",
  });
  assert.equal(editState.mode, "edit");
  assert.equal(editState.originPresetId, "life-travel-planner");
  assert.equal(editState.name, "My Custom Trip Bot");
  assert.equal(editState.avatar, "pa-cozy-cat");

  const resetPayload = buildResetToDefaultsPayload({
    currentProfile: editedExisting,
    presetId: "life-travel-planner",
    presets: DEFAULT_PA_PRESET_CARDS,
    profiles,
    lang: "zh",
  });
  assert.ok(resetPayload);
  assert.equal(resetPayload.paId, editedExisting.id);
  assert.equal(resetPayload.presetId, "life-travel-planner");
  assert.equal(resetPayload.defaults.name, "旅行规划师");
  assert.equal(resetPayload.defaults.avatar, "pa-explorer-shiba");
  assert.ok(resetPayload.defaults.role.includes("地图"));

  const restored = applyResetToDefaults(editState, resetPayload);
  assert.equal(restored.name, "旅行规划师");
  assert.equal(restored.avatar, "pa-explorer-shiba");
  assert.equal(restored.role, resetPayload.defaults.role);
  assert.equal(isFormCustomizedFromPreset(restored), false);

  const submitAfterReset = buildSubmitPayload(restored, {
    currentProfile: editedExisting,
    lang: "zh",
  });
  assert.equal(submitAfterReset.ok, true);
  if (submitAfterReset.ok) {
    assert.equal(submitAfterReset.payload.mode, "edit");
    assert.equal(submitAfterReset.payload.presetId, "life-travel-planner");
    assert.equal(submitAfterReset.payload.customized, false);
    assert.deepEqual(submitAfterReset.payload.profile.grants, [
      "budget",
      "duration",
    ]);
    // previousProfile is stripped to strict Profile shape for saveProfile optimistic locking
    const prev: Profile | undefined = submitAfterReset.payload.previousProfile;
    assert.ok(prev);
    assert.equal("presetId" in prev, false);
    assert.deepEqual(profileSchema.parse(prev), prev);
  }
});

test("Server /api/pa-presets adapter handles aliases, fallback, and strips technical jargon from external responses", async () => {
  assert.equal(normalizeCategoryId("dev"), "development");
  assert.equal(normalizeCategoryId("engineering"), "development");
  assert.equal(normalizeCategoryId("workplace"), "office");
  assert.equal(normalizeCategoryId("travel_life"), "travel-life");
  assert.equal(normalizeCategoryId("creative"), "research-content");
  assert.equal(normalizeCategoryId("unknown-cat"), null);

  const serverPayload = {
    presets: [
      {
        id: "dev-fullstack-engineer",
        category: "dev",
        nameEn: "Full-Stack Engineer",
        nameZh: "全栈研发助手",
        taglineEn: "Uses Harness^2 L1/L2 Shadow Replay with MCP and ACP",
        taglineZh: "基于 Harness^2 与 L1/L2 的轻应用 PApp 引擎",
        interactionEn: "read-only isolation dry-run",
        interactionZh: "使用 Shadow Replay 安全验证",
        skillsEn: ["MCP tools", "ACP session", "Worktree isolation"],
        skillsZh: ["MCP 工具", "独立代码会话", "单测审阅"],
      },
    ],
  };

  const normalized = normalizeServerPresetList(serverPayload);
  assert.equal(normalized.length, 1);
  const card = normalized[0];
  for (const lang of ["en", "zh"] as const) {
    const loc = localizePresetCard(card, lang);
    const fields = [
      loc.name,
      loc.tagline,
      loc.style,
      loc.interaction,
      loc.defaultRole,
      ...loc.skills,
    ];
    for (const text of fields) {
      assert.equal(
        hasForbiddenJargon(text),
        false,
        `Sanitized server copy leaked forbidden jargon (${lang}): "${text}"`,
      );
    }
  }

  // Offline / failed fetch falls back seamlessly to built-in 9 presets
  const offline = await fetchPaPresetCatalog({
    endpoint: "/api/pa-presets",
    fetchImpl: async () => {
      throw new Error("Network offline");
    },
  });
  assert.equal(offline.source, "fallback");
  assert.equal(offline.presets.length, 9);

  // Successful server fetch returns normalized server presets
  const online = await fetchPaPresetCatalog({
    endpoint: "/api/pa-presets",
    fetchImpl: async () =>
      new Response(JSON.stringify(serverPayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  assert.equal(online.source, "server");
  assert.equal(online.presets.length, 1);
  assert.equal(online.presets[0].id, "dev-fullstack-engineer");
});

test("Anti-jargon full bilingual scan: zero Harness, L1, L2, Shadow Replay, ACP, MCP, read-only isolation, PApp, or 轻应用 across all UI copy", () => {
  const forbiddenChecks: Array<{ label: string; text: string }> = [];

  for (const cat of PA_PRESET_CATEGORIES) {
    forbiddenChecks.push(
      { label: `category.${cat.id}.label.en`, text: cat.label.en },
      { label: `category.${cat.id}.label.zh`, text: cat.label.zh },
      { label: `category.${cat.id}.description.en`, text: cat.description.en },
      { label: `category.${cat.id}.description.zh`, text: cat.description.zh },
    );
  }

  for (const card of DEFAULT_PA_PRESET_CARDS) {
    for (const lang of ["en", "zh"] as const) {
      const loc = localizePresetCard(card, lang);
      forbiddenChecks.push(
        { label: `card.${card.id}.name.${lang}`, text: loc.name },
        { label: `card.${card.id}.tagline.${lang}`, text: loc.tagline },
        { label: `card.${card.id}.style.${lang}`, text: loc.style },
        { label: `card.${card.id}.interaction.${lang}`, text: loc.interaction },
        { label: `card.${card.id}.defaultRole.${lang}`, text: loc.defaultRole },
      );
      loc.skills.forEach((skill, idx) => {
        forbiddenChecks.push({
          label: `card.${card.id}.skills[${idx}].${lang}`,
          text: skill,
        });
      });
    }
  }

  for (const [key, entry] of Object.entries(PA_PRESET_UI_COPY)) {
    forbiddenChecks.push(
      { label: `ui.${key}.en`, text: entry.en },
      { label: `ui.${key}.zh`, text: entry.zh },
    );
  }

  // Also scan PaPresetPickerModal.tsx source directly to ensure no hardcoded jargon slips into JSX
  const modalSource = readFileSync(
    join(
      process.cwd(),
      "src/components/paPresets/PaPresetPickerModal.tsx",
    ),
    "utf8",
  );
  forbiddenChecks.push({ label: "PaPresetPickerModal.tsx", text: modalSource });

  for (const item of forbiddenChecks) {
    for (const pattern of FORBIDDEN_JARGON_PATTERNS) {
      assert.equal(
        pattern.test(item.text),
        false,
        `Forbidden jargon matched ${pattern} in ${item.label}: "${item.text}"`,
      );
    }
  }

  // Verify the sanitizer itself neutralizes every forbidden token
  const dirty =
    "Harness^2 L1/L2 Shadow Replay ACP MCP read-only isolation PApp 轻应用";
  assert.equal(hasForbiddenJargon(dirty), true);
  assert.equal(hasForbiddenJargon(sanitizePresetDisplayCopy(dirty, "en")), false);
  assert.equal(hasForbiddenJargon(sanitizePresetDisplayCopy(dirty, "zh")), false);
});

test("PaPresetPickerModal supports React.lazy default and named exports with self-contained stylesheet", () => {
  const modalSource = readFileSync(
    join(
      process.cwd(),
      "src/components/paPresets/PaPresetPickerModal.tsx",
    ),
    "utf8",
  );
  assert.match(modalSource, /export function PaPresetPickerModal\b/);
  assert.match(modalSource, /export default PaPresetPickerModal\b/);
  assert.match(modalSource, /import "\.\/paPresetPicker\.css";/);
  assert.match(modalSource, /data-pa-blank-custom/);
  assert.match(modalSource, /data-pa-reset-preset-btn/);
  assert.match(modalSource, /data-pa-reset-preset-confirm/);
});
