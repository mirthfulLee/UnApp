import { choiceScope } from "./uiChoices.ts";
import { semanticLookup, clearSemanticCache, rememberSemantic } from "./semanticCache.ts";
import { z } from "zod/v4";
import { currentId, readDirectory, scoped } from "./identity.ts";
import { result, type Intent, type Mode } from "./protocol.ts";
import { lang } from "./i18n.ts";
import { iso, type Workspace, type Task } from "./model.ts";
import { standardSoul, projection, type Memory } from "./personal.ts";
import { extensions } from "./extensions/index.ts";
import {
  archetypeCatalog,
  archetypeIds,
  compileArchetype,
  makeArchetypeSelection,
  parseTemplate,
  parseClassicArchetype,
  family,
  bind,
  recipeSchema,
  blueprint,
  type ArchetypeSelection,
} from "./blueprints.ts";
import { manifest } from "./componentRegistry.ts";
import { catalogId, version, components } from "./services.ts";
import { tree } from "./studio.ts";
import { namedApp } from "./workspace.ts";

const key = scoped("personal-agent.templates.2");
const legacy = scoped("personal-agent.templates.1");
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const entry = z.strictObject({
  rev: z.literal(2),
  scope: hex,
  hash: hex,
  kind: z.enum([...archetypeIds, "exact"]),
  signature: hex,
  recipe: recipeSchema.optional(),
});
type Entry = z.infer<typeof entry>;

function entries(): Entry[] {
  try {
    localStorage.removeItem(legacy);
    return z
      .array(entry)
      .max(24)
      .parse(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return [];
  }
}
let generation = 0;
export function clearTemplates() {
  generation++;
  clearSemanticCache();
  localStorage.removeItem(key);
  localStorage.removeItem(legacy);
}
async function digest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
const preferences = (m: Memory) => [
  projection(m, "全局"),
  m.prefs.filter((p) => p.state === "confirmed"),
  m.evolution.current,
  m.evolution.muted,
];

export async function scopeKey(s: Workspace, mode: Mode) {
  const directory = readDirectory();
  if (!directory.profiles.some((p) => p.id === currentId)) throw Error("Invalid PA");
  const appearance = choiceScope();
  const harnessIds = extensions.getHarness()?.activeEntryIds() ?? [];
  return digest([
    2,
    manifest,
    version,
    catalogId,
    lang,
    mode,
    iso(),
    currentId,
    directory,
    ...(extensions.has("soul")
      ? [preferences(s.personal.personal), preferences(s.personal.demo)]
      : ["core-no-soul"]),
    ...(appearance === null ? [] : [appearance]),
    ...(harnessIds.length ? [["harness", harnessIds]] : []),
  ]);
}

type Route = {
  generation?: number;
  scope: string;
  hash: string;
  kind: Entry["kind"];
  existing?: Task;
  intent?: Intent;
  hit?: boolean;
  semantic?: boolean;
  explicitLayout?: "cards" | "table";
  seed?: { text: string; params: import("./blueprints.ts").Parameters };
  missing?: boolean;
};

function valid(t: Task) {
  try {
    if (t.kind === "mini") return !!tree(t);
    if (t.kind === "flow") return !t.saved && !!components(t);
    return t.kind === "discover" && !!t[t.mode];
  } catch {
    return false;
  }
}

function extract(t: Task) {
  if (t.kind === "mini") return { action: "design", spec: tree(t).spec };
  if (t.kind === "flow")
    return { action: "compose", steps: components(t), title: t.title, buffer: t.buffer };
  if (t.kind === "discover") {
    const p = t[t.mode];
    const nav = t.view === "nav";
    return {
      action: "discover",
      view: t.view,
      query: nav ? p.from.q : p.query,
      destination: nav ? p.to.q : "",
      usd: p.budget ? Number(p.budget) : null,
    };
  }
}

export async function route(
  s: Workspace,
  mode: Mode,
  text: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<Route | undefined> {
  try {
    const named = namedApp(s, text);
    if (named && (named.kind !== "mini" || valid(named)))
      return { existing: named, scope: "", kind: "exact", hash: "" };
    if (
      /^(?:add |delete |remove |modify |edit |update |switch |send |confirm |schedule |mark |move |cancel |添加|修改|改成|删除|确认|取消|完成|勾选|发送|移动|切换)/i.test(
        text,
      )
    )
      return;
    const started = generation;
    const scope = await scopeKey(s, mode);
    const p = parseTemplate(text);
    const classic = !p ? parseClassicArchetype(text) : undefined;
    const harness = extensions.getHarness();
    const personal = extensions.projectContext(s, "全局");
    const standard =
      mode === "demo" ||
      !personal ||
      (!personal.preferences.length && standardSoul(personal.soul) && !personal.role);
    const builtin = p && standard;
    const matchedClassic = classic && standard ? classic : undefined;
    const harnessOnly =
      !builtin && !matchedClassic && standard && harness
        ? harness.matchIntent(text)
        : undefined;
    const harnessRouteArchetype =
      harnessOnly && (harnessOnly.matchedRecipe || harnessOnly.matchedRule)
        ? harnessOnly.targetArchetype
        : undefined;
    const kind = builtin
      ? family(p.params)
      : matchedClassic
        ? matchedClassic.selection.id
        : (harnessRouteArchetype ?? "exact");
    const hash = await digest([
      scope,
      builtin ? p.params : matchedClassic ? matchedClassic.selection : text.trim(),
    ]);
    const routeObj: Route = { scope, hash, kind, generation: started };
    const cached = entries().filter((x) => x.scope === scope && x.kind === kind);
    const expected = kind === "exact" ? undefined : blueprint(kind);
    const signature = expected ? await digest([scope, expected]) : undefined;
    const expectedJson = expected ? JSON.stringify(expected) : undefined;
    const recipeMatches = (x: Entry) =>
      x.signature === signature && JSON.stringify(x.recipe) === expectedJson;
    const template = cached.find((x) => x.recipe && recipeMatches(x));
    const exact = cached.find(
      (x) => x.hash === hash && (kind === "exact" ? !x.recipe : recipeMatches(x)),
    );
    const independent =
      p?.fresh ||
      matchedClassic?.fresh ||
      /\b(another|new|separate|independent|fresh)\b|再做|另建|新建|独立/i.test(text);
    const matches = s.tasks.filter(
      (t) =>
        t.intentKey === hash &&
        valid(t) &&
        (kind !== "exact" || exact?.signature === t.intentSignature),
    );
    const existing = matches.find(
      (t) =>
        !t.archived ||
        t.pin ||
        s.personal.scenes.some((x) => x.pinned && x.original === t.id),
    );
    if (existing && !independent && exact) return { ...routeObj, existing };
    if (p?.open || matchedClassic?.open) return { hash: "", scope, kind, missing: true };

    const mergeHarness = (
      baseSel: ArchetypeSelection,
      explicitLayout?: "cards" | "table",
      explicitChart?: boolean,
    ): { sel: ArchetypeSelection; changed: boolean } => {
      if (!harness) return { sel: baseSel, changed: false };
      const hm = harness.matchIntent(text, baseSel.id, { explicitLayout, explicitChart });
      if (
        !hm.layoutOverride &&
        !hm.densityOverride &&
        hm.chartOverride === undefined &&
        !hm.deltaOps.length
      )
        return { sel: baseSel, changed: false };
      const nextSel = structuredClone(baseSel);
      if (!explicitLayout && nextSel.params.layout === null && hm.layoutOverride)
        nextSel.params.layout = hm.layoutOverride;
      if (nextSel.params.density === null && hm.densityOverride)
        nextSel.params.density = hm.densityOverride;
      if (
        explicitChart === undefined &&
        nextSel.params.chart === null &&
        hm.chartOverride !== undefined
      )
        nextSel.params.chart = hm.chartOverride;
      const baseFields = archetypeCatalog[nextSel.id].build(
        nextSel.params.preset ?? archetypeCatalog[nextSel.id].defaultPreset,
        lang,
      ).fields;
      const existingLabels = new Set([
        ...baseFields.map((f) => f.label.trim().toLowerCase()),
        ...nextSel.delta
          .filter((d) => d.op === "addField")
          .map((d) => d.field.label.trim().toLowerCase()),
      ]);
      for (const op of hm.deltaOps) {
        if (nextSel.delta.length >= 8) break;
        if (op.op === "layout" && explicitLayout) continue;
        if (op.op === "addField") {
          const lbl = op.field.label.trim().toLowerCase();
          if (existingLabels.has(lbl)) continue;
          existingLabels.add(lbl);
        }
        nextSel.delta.push(structuredClone(op));
      }
      try {
        compileArchetype(nextSel, lang);
        return { sel: nextSel, changed: true };
      } catch {
        return { sel: baseSel, changed: false };
      }
    };

    if (builtin) {
      if (harness) {
        const baseSel = makeArchetypeSelection({
          id: family(p.params),
          params: {
            preset: p.params.subject,
            layout: p.params.layout ?? null,
            chart: p.params.chart ?? null,
            ceiling: p.params.ceiling ?? null,
          },
        });
        const merged = mergeHarness(baseSel, p.params.layout, p.params.chart);
        if (merged.changed) {
          return {
            ...routeObj,
            explicitLayout: p.params.layout,
            intent: { action: "archetype", archetype: merged.sel } as const,
            hit: !!template,
          };
        }
      }
      return {
        ...routeObj,
        seed: { text, params: p.params },
        intent: {
          action: "design",
          spec: bind(p.params, template?.recipe ?? expected),
        } as const,
        hit: !!template,
      };
    }
    if (matchedClassic) {
      const { sel } = mergeHarness(
        matchedClassic.selection,
        matchedClassic.explicitLayout,
        matchedClassic.selection.params.chart ?? undefined,
      );
      return {
        ...routeObj,
        explicitLayout: matchedClassic.explicitLayout,
        intent: { action: "archetype", archetype: sel } as const,
        hit: !!template,
      };
    }
    if (harnessRouteArchetype && harnessOnly) {
      const baseSel = harnessOnly.matchedRecipe
        ? structuredClone(harnessOnly.matchedRecipe.selection)
        : makeArchetypeSelection({
            id: harnessRouteArchetype,
            params: {
              preset:
                harnessOnly.matchedRule?.preset ??
                archetypeCatalog[harnessRouteArchetype].defaultPreset,
              layout: harnessOnly.layoutOverride ?? null,
              chart: harnessOnly.chartOverride ?? null,
              density: harnessOnly.densityOverride ?? null,
            },
            delta: harnessOnly.deltaOps.slice(0, 8),
          });
      try {
        compileArchetype(baseSel, lang);
        return {
          ...routeObj,
          intent: { action: "archetype", archetype: baseSel } as const,
          hit: false,
        };
      } catch {
        /* ignore invalid harness selection */
      }
    }
    if (exact) {
      for (const task of matches) {
        const candidate = result.safeParse({ intent: extract(task) });
        if (
          candidate.success &&
          (await digest([scope, hash, candidate.data.intent])) === exact.signature
        )
          return { ...routeObj, intent: candidate.data.intent, hit: true };
      }
    }
    if (!p && !matchedClassic && standard && !signal.aborted) {
      const hit = await semanticLookup(text, scope, signal);
      if (hit && !signal.aborted) {
        const semKind = family(hit.params);
        const semExpected = blueprint(semKind);
        const semSig = await digest([scope, semExpected]);
        const isValid = entries().some(
          (x) =>
            x.scope === scope &&
            x.kind === semKind &&
            x.signature === semSig &&
            JSON.stringify(x.recipe) === JSON.stringify(semExpected),
        );
        if (isValid && !signal.aborted)
          return {
            scope,
            kind: semKind,
            hash: "",
            hit: true,
            semantic: true,
            explicitLayout: hit.params.layout,
            intent: { action: "design", spec: bind(hit.params, semExpected) },
          };
      }
    }
    return routeObj;
  } catch {
    return;
  }
}

export async function remember(routeObj: Route, intent: Intent, signal: AbortSignal) {
  try {
    const { scope, kind, hash } = routeObj;
    const recipe = kind === "exact" ? undefined : blueprint(kind);
    const signature = await digest(recipe ? [scope, recipe] : [scope, hash, intent]);
    if (signal.aborted || routeObj.generation !== generation) return;
    const next = entry.parse({ rev: 2, scope, hash, kind, signature, recipe });
    localStorage.setItem(
      key,
      JSON.stringify([next, ...entries().filter((x) => x.hash !== hash)].slice(0, 24)),
    );
    if (routeObj.seed && recipe && !signal.aborted)
      rememberSemantic(routeObj.seed.text, scope, routeObj.seed.params);
    return signature;
  } catch {
    /* Cache is optional. */
  }
}
