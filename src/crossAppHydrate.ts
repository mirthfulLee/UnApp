import {
  RESEARCH_BUNDLE_DATASET_ID,
  type CrossAppPrefetchedData,
} from "./crossAppResearchTypes.ts";
import { applyPAppActions, type PAppAction } from "./pappContract.ts";
import { smartTruncate } from "./smartTruncate.ts";
import { createDataset } from "./ui/datasets.ts";
import { ensureMiniDatasets, syncMiniRowsDataset } from "./data/store.ts";
import { tree, type Mini, type Row, type Spec } from "./studio.ts";
import type { Decision } from "./collaboration.ts";

export function parseCrossAppResearchData(
  raw: unknown,
): CrossAppPrefetchedData | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1 || typeof rec.query !== "string") return undefined;
  if (!Array.isArray(rec.recommendations) || !Array.isArray(rec.guides)) return undefined;
  return rec as CrossAppPrefetchedData;
}

export function projectResearchRowsForSpec(
  research: CrossAppPrefetchedData,
  spec: Spec,
  lang: "en" | "zh",
): Row[] {
  if (!research.recommendations.length || !spec.fields.length) return [];
  const firstField = spec.fields[0].id;
  const catField = spec.fields.find((f) => f.id === "category" || f.type === "choice");
  const distField = spec.fields.find((f) =>
    /dist|loc|place|addr|位置|距离|地点/i.test(`${f.id} ${f.label}`),
  );
  const fitField = spec.fields.find(
    (f) => f.id !== catField?.id && /weather|fit|天气|适配/i.test(`${f.id} ${f.label}`),
  );
  const notesField = spec.fields.find(
    (f) =>
      f.id !== firstField &&
      f.type === "text" &&
      /highlight|note|summary|desc|亮点|备注|说明|攻略/i.test(`${f.id} ${f.label}`),
  );

  return research.recommendations.map((rec, i) => {
    const values: Record<string, string> = {
      [firstField]: smartTruncate(rec.title || rec.name, 140),
    };
    if (catField) {
      values[catField.id] =
        catField.type === "choice" && catField.options.length > 0
          ? catField.options.includes(rec.category)
            ? rec.category
            : catField.options[0]
          : smartTruncate(rec.category, 80);
    }
    if (distField && distField.type === "text") {
      const distText =
        lang === "zh"
          ? rec.proximityLabelZh || rec.address || (research.anchor?.city ?? "")
          : rec.proximityLabelEn || rec.address || (research.anchor?.city ?? "");
      if (distText) values[distField.id] = smartTruncate(distText, 150);
    }
    if (fitField) {
      const rawFit =
        (lang === "zh" ? rec.weatherFitZh : rec.weatherFitEn) ??
        rec.bestFor ??
        rec.contextFit ??
        "";
      if (rawFit) {
        values[fitField.id] =
          fitField.type === "choice" && fitField.options.length > 0
            ? fitField.options.includes(rawFit)
              ? rawFit
              : fitField.options[0]
            : smartTruncate(rawFit, 120);
      }
    }
    if (notesField) {
      values[notesField.id] = smartTruncate(rec.summary || rec.highlights, 155);
    }
    // Fill any other required choice fields cleanly
    for (const f of spec.fields) {
      if (f.required && !values[f.id]) {
        if (f.type === "choice" && f.options.length > 0) values[f.id] = f.options[0];
        else if (f.type === "text") values[f.id] = smartTruncate(rec.title || rec.name, 120);
      }
    }
    return {
      id: rec.id || `research-rec-${i + 1}`,
      values,
    };
  });
}

export function hydrateMiniWithResearch(
  task: Mini,
  research: CrossAppPrefetchedData,
  lang: "en" | "zh",
): void {
  const { spec } = tree(task);
  ensureMiniDatasets(task, spec);
  task.research = research;
  const ds = createDataset<CrossAppPrefetchedData>({
    datasetId: RESEARCH_BUNDLE_DATASET_ID,
    source: RESEARCH_BUNDLE_DATASET_ID,
    schema: {
      kind: "research",
      itemKeys: ["weather", "anchor", "recommendations", "guides", "sources"],
    },
    requiredCapability: "local",
    data: research,
    status: "ready",
    updatedAt: research.queriedAt,
  });
  task.datasets = { ...(task.datasets ?? {}), [RESEARCH_BUNDLE_DATASET_ID]: ds };

  if (task.rows.length === 0 && research.recommendations.length > 0) {
    const projected = projectResearchRowsForSpec(research, spec, lang);
    if (projected.length > 0) {
      syncMiniRowsDataset(task, projected, spec);
    }
  }
}

export function hydrateDecisionWithResearch(
  decision: Decision,
  research: CrossAppPrefetchedData,
): void {
  decision.research = research;
}

/**
 * Applies PA-emitted declarative `pappActions` directly onto an active PApp task
 * (Mini or Decision) without wiping the PApp or losing user selections.
 */
export function applyPAppActionsToTask(
  task: Mini | Decision,
  actions: readonly PAppAction[],
  lang: "en" | "zh",
): { applied: boolean; summary?: string } {
  if (!task.research || actions.length === 0) return { applied: false };
  const result = applyPAppActions(
    task.research,
    task.research.interactionState,
    actions,
    { lang },
  );
  task.research = result.research;
  if (task.kind === "mini") {
    const { spec } = tree(task);
    ensureMiniDatasets(task, spec);
    const ds = createDataset<CrossAppPrefetchedData>({
      datasetId: RESEARCH_BUNDLE_DATASET_ID,
      source: RESEARCH_BUNDLE_DATASET_ID,
      schema: {
        kind: "research",
        itemKeys: ["weather", "anchor", "recommendations", "guides", "sources"],
      },
      requiredCapability: "local",
      data: result.research,
      status: "ready",
      updatedAt: result.state.lastPaActionAt ?? new Date().toISOString(),
    });
    task.datasets = { ...(task.datasets ?? {}), [RESEARCH_BUNDLE_DATASET_ID]: ds };
    const touchedItems = actions.some(
      (a) => a.type === "upsert_items" || a.type === "remove_items",
    );
    if (touchedItems) {
      const projected = projectResearchRowsForSpec(result.research, spec, lang);
      syncMiniRowsDataset(task, projected, spec);
    }
    task.note = result.summary;
  }
  return { applied: true, summary: result.summary };
}
