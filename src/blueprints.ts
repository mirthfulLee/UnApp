import { z } from "zod/v4";
import { lang } from "./i18n.ts";
import { type Spec } from "./studio.ts";
import {
  archetypeBlueprint,
  archetypeCatalog,
  archetypeRecipeSchema,
  compileArchetype,
  makeArchetypeSelection,
  type ArchetypeId,
  type ArchetypeRecipe,
} from "./ui/archetypes.ts";

export * from "./ui/archetypes.ts";

export const examples: Spec[] = [
  archetypeCatalog.budget.build("home", lang),
  archetypeCatalog.progress.build("reading", lang),
];
export const recipeSchema = archetypeRecipeSchema;
export type Recipe = ArchetypeRecipe;
export const blueprint = (key: ArchetypeId): Recipe => archetypeBlueprint(key);

const options = z.strictObject({
  subject: z.enum(["reading", "course", "project", "home", "travel", "event"]),
  layout: z.enum(["cards", "table"]).optional(),
  chart: z.boolean().optional(),
  ceiling: z.number().int().min(1).max(999999999).optional(),
});
export type Parameters = z.infer<typeof options>;
export const families = ["progress", "budget"] as const;
export const family = (p: Parameters): (typeof families)[number] =>
  ["home", "travel", "event"].includes(p.subject) ? "budget" : "progress";

export function bind(raw: Parameters, recipe = blueprint(family(raw))): Spec {
  const p = options.parse(raw);
  return compileArchetype(
    makeArchetypeSelection({
      id: family(p),
      params: {
        preset: p.subject,
        layout: p.layout ?? null,
        chart: p.chart ?? null,
        ceiling: p.ceiling ?? null,
      },
    }),
    lang,
    recipe,
  ).spec;
}

const subjects: Record<string, Parameters["subject"]> = {
  reading: "reading",
  阅读: "reading",
  course: "course",
  课程: "course",
  project: "project",
  项目: "project",
  home: "home",
  household: "home",
  家庭: "home",
  travel: "travel",
  trip: "travel",
  旅行: "travel",
  旅游: "travel",
  event: "event",
  活动: "event",
};

export function parseTemplate(raw: string) {
  let text = raw
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!。！]$/, "")
    .replace(/^(?:please |请|帮我|给我)+/, "");
  const fresh =
    /^(?:(?:create|build|make|start) )?(?:a new |another |a separate |new |an independent )|^(?:再|另|独立|新建|全新)|^(?:创建|做|制作)(?:一个|一份)(?:新|独立)/.test(
      text,
    );
  const open = /^(?:open |show |launch |reopen |打开|启动|查看)/.test(text);
  text = text
    .replace(
      /^(?:(?:create|build|make|start|open|show|launch|reopen) )?(?:a new |another |a separate |new |an independent |a |the |my )?/,
      "",
    )
    .replace(
      /^(?:再|另|另外|独立)?(?:新建|创建|制作|做|打开|启动|查看)?(?:一个|一份)?(?:全新|新|独立)?的?/,
      "",
    );
  const match = text.match(
    /^(?:(reading|course|project)(?: progress)? (?:tracker|dashboard|app)|(?:reading|course|project) progress|(home|household|travel|trip|event) budget(?: tracker| app)?|(阅读|课程|项目)进度(?:管理|跟踪|追踪)?(?:工具|应用|表|看板|器)?|(家庭|旅行|旅游|活动)(?:收支|预算)(?:管理)?(?:工具|应用|表)?)(.*)$/,
  );
  if (!match) return;
  const params: Parameters = {
    subject: subjects[text.match(/^[a-z]+|^../)![0]],
  };
  let rest = match[5].trim();
  while (rest) {
    const m = rest.match(
      /^(?:(?:with |in |as |and |, ?|带|用|按|和|以|显示|上限|为|of |a )*)(without a chart|no chart|不带图表|chart|图表|cards?|卡片|table|表格|\d{1,9})(?: layout|布局|元)?(?=$|[ ,和带用以])/,
    );
    if (!m) return;
    const v = m[1];
    if (/^\d/.test(v)) {
      if (params.ceiling !== undefined || family(params) !== "budget" || !Number(v))
        return;
      params.ceiling = Number(v);
    } else if (/chart|图表/.test(v)) {
      if (params.chart !== undefined) return;
      params.chart = !/^(without|no|不)/.test(v);
    } else {
      if (params.layout) return;
      params.layout = /card|卡片/.test(v) ? "cards" : "table";
    }
    rest = rest.slice(m[0].length).trim();
  }
  const checked = options.safeParse(params);
  return checked.success ? { params: checked.data, open, fresh } : undefined;
}
