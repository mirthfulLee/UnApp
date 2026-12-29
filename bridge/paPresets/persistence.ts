import { blankWorkspace, type Workspace } from "../../src/model.ts";
import { sanitizeHarnessPersistencePayload } from "../../src/harness/index.ts";
import type { WorkspaceDatabase } from "../workspaceDb.ts";
import { resolvePaPresetIdAlias } from "./catalog.ts";
import { compilePaHarnessPromptFragment, type CompiledPaHarnessPrompt } from "./compiler.ts";
import {
  defaultPaHarnessStore,
  PaHarnessStore,
  resetPaHarnessToPreset,
  seedPaFromPreset,
} from "./seedEngine.ts";
import {
  CUSTOM_BLANK_PRESET_ID,
  normalizePaPresetLocale,
  type PaPresetId,
  type PaPresetLocaleInput,
  type PaSeedRecord,
} from "./types.ts";

export type ActivePaSeedResolver = (
  paId: string,
  scopeId?: string,
) => PaSeedRecord | undefined;

let activeResolver: ActivePaSeedResolver | null = null;

export function setActivePaSeedResolver(
  resolver: ActivePaSeedResolver | null,
): void {
  activeResolver = resolver;
}

export function resolveActivePaSeedRecord(
  paId?: string | null,
  scopeId?: string,
): PaSeedRecord | undefined {
  const cleanId = typeof paId === "string" ? paId.trim() : "";
  if (!cleanId) return undefined;
  const fromResolver = activeResolver?.(cleanId, scopeId);
  if (fromResolver) return fromResolver;
  return defaultPaHarnessStore.get(cleanId);
}

function isPaSeedRecordShape(raw: unknown): raw is PaSeedRecord {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return (
    r.version === 1 &&
    typeof r.paId === "string" &&
    typeof r.presetId === "string" &&
    typeof r.soul === "object" &&
    r.soul !== null &&
    typeof r.l1Policy === "object" &&
    r.l1Policy !== null &&
    typeof r.l2Policy === "object" &&
    r.l2Policy !== null &&
    typeof r.harnessState === "object" &&
    r.harnessState !== null &&
    typeof r.securityKernel === "object" &&
    r.securityKernel !== null
  );
}

export function loadPersistedPaSeedRecord(
  db: WorkspaceDatabase,
  paId: string,
  scopeId?: string,
): PaSeedRecord | undefined {
  const raw = db.readPaSeedRecord({ scopeId, paId });
  if (raw && isPaSeedRecordShape(raw)) {
    return raw;
  }
  return defaultPaHarnessStore.get(paId);
}

function syncWorkspaceSnapshotForPaSeed(
  db: WorkspaceDatabase,
  record: PaSeedRecord,
  scopeId?: string,
): void {
  const existing = db.readState({ scopeId, paId: record.paId });
  const baseWorkspace: Workspace =
    existing.exists && existing.workspace
      ? (structuredClone(existing.workspace) as unknown as Workspace)
      : blankWorkspace();

  // Preserve ALL user tasks, events, scenes, and preferences — only update Soul + Harness!
  if (!baseWorkspace.personal) {
    baseWorkspace.personal = blankWorkspace().personal;
  }
  if (!baseWorkspace.personal.personal) {
    baseWorkspace.personal.personal = blankWorkspace().personal.personal;
  }
  baseWorkspace.personal.personal.soul = structuredClone(record.soul);

  const sanitizedHarness = sanitizeHarnessPersistencePayload(record.harnessState);
  db.writeState({
    scopeId,
    paId: record.paId,
    workspace: baseWorkspace,
    harness: sanitizedHarness,
  });
}

export function seedAndPersistPa(
  db: WorkspaceDatabase,
  input: {
    scopeId?: string;
    paId: string;
    presetId?: string | null;
    overrides?: unknown;
    now?: number;
  },
): {
  record: PaSeedRecord;
  compiled: CompiledPaHarnessPrompt;
} {
  const resolvedPresetId: PaPresetId =
    resolvePaPresetIdAlias(input.presetId) ??
    (input.presetId ? (input.presetId as PaPresetId) : CUSTOM_BLANK_PRESET_ID);

  const isolatedStore = new PaHarnessStore();
  const record = seedPaFromPreset(input.paId, resolvedPresetId, input.overrides, {
    store: isolatedStore,
    now: input.now,
  });

  db.writePaSeedRecord({
    scopeId: input.scopeId,
    paId: record.paId,
    presetId: record.presetId,
    record,
  });
  syncWorkspaceSnapshotForPaSeed(db, record, input.scopeId);

  const compiled = compilePaHarnessPromptFragment(record, record.locale);
  return { record, compiled };
}

export function resetAndPersistPa(
  db: WorkspaceDatabase,
  input: {
    scopeId?: string;
    paId: string;
    presetId?: string | null;
    resetProfile?: boolean;
    locale?: PaPresetLocaleInput | null;
    now?: number;
  },
): {
  record: PaSeedRecord;
  compiled: CompiledPaHarnessPrompt;
} {
  const isolatedStore = new PaHarnessStore();
  const existing = loadPersistedPaSeedRecord(db, input.paId, input.scopeId);
  const requestedPresetId = input.presetId
    ? resolvePaPresetIdAlias(input.presetId) ?? (input.presetId as PaPresetId)
    : undefined;

  let record: PaSeedRecord;
  if (existing) {
    isolatedStore.set(existing);
    record = resetPaHarnessToPreset(input.paId, {
      store: isolatedStore,
      presetId: requestedPresetId,
      resetProfile: input.resetProfile ?? false,
      now: input.now,
    });
  } else {
    const fallbackPreset = requestedPresetId ?? CUSTOM_BLANK_PRESET_ID;
    const locale = normalizePaPresetLocale(input.locale);
    record = seedPaFromPreset(
      input.paId,
      fallbackPreset,
      { locale },
      { store: isolatedStore, now: input.now },
    );
  }

  db.writePaSeedRecord({
    scopeId: input.scopeId,
    paId: record.paId,
    presetId: record.presetId,
    record,
  });
  // Sync Soul + Harness into workspace snapshot while keeping all user tasks & events untouched!
  syncWorkspaceSnapshotForPaSeed(db, record, input.scopeId);

  const compiled = compilePaHarnessPromptFragment(record, input.locale ?? record.locale);
  return { record, compiled };
}
