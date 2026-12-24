import { lang, tr } from "./i18n.ts";
import { tree, type Mini } from "./studio.ts";
import {
  archetypeCatalog,
  compileArchetype,
  examples,
  parseClassicArchetype,
  type ArchetypeSelection,
} from "./blueprints.ts";

const PROMPT_KEYS = [
  "帮我做一个家庭收支管理工具，支持按月统计、分类筛选和预算预警。",
  "做一个阅读进度管理应用，用卡片展示每本书已读页数、总页数和进度，按状态筛选。",
] as const;

export const getPrompts = () => PROMPT_KEYS.map((k) => tr(k));
export const prompts = getPrompts();
export { examples };
export function demoArchetype(text: string): ArchetypeSelection | undefined {
  const hit = parseClassicArchetype(text);
  return hit && !hit.open ? hit.selection : undefined;
}
export function demoDesign(text: string, task?: Mini) {
  if (
    !task &&
    /^(?:build|make|create|做|帮我做).*(?:household budget|home budget|家庭收支)/i.test(text)
  )
    return archetypeCatalog.budget.build("home", lang);
  if (
    !task &&
    /^(?:build|make|create|做|帮我做).*(?:reading tracker|reading progress|阅读进度)/i.test(text)
  )
    return archetypeCatalog.progress.build("reading", lang);
  if (!task) {
    const classic = demoArchetype(text);
    if (classic) return compileArchetype(classic, lang).spec;
    const idx = getPrompts().findIndex(
      (p) => p.replace(/。$/, "") === text.replace(/。$/, ""),
    );
    if (idx === 0) return archetypeCatalog.budget.build("home", lang);
    if (idx === 1) return archetypeCatalog.progress.build("reading", lang);
    return undefined;
  }
  const spec = tree(task).spec;
  const add =
    text.match(/^add (?:a )?(?:text )?field\s*:?\s+([a-z ]{1,20})$/i) ??
    text.match(
      /^(?:新增|添加|增加|追加|加)(?:一个)?(?:文本)?字段[：: ]?[「“]?([\p{L}\d]{1,14})[」”]?。?$/u,
    );
  if (add)
    spec.fields.push({
      id: "extra" + spec.fields.length,
      type: "text",
      label: add[1],
      required: false,
      options: [],
    });
  else if (/^(?:改成卡片|改成表格|(?:switch to |use )(?:cards|table))$/i.test(text))
    spec.layout = /卡片|cards/i.test(text) ? "cards" : "table";
  else
    throw Error(
      tr("本地演示支持“添加字段：成员”、“改成卡片”或“改成表格”。开放式调整请选择 Codex。"),
    );
  return spec;
}
