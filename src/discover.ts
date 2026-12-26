import { z } from "zod/v4";
import { local, tr } from "./i18n.ts";
import { openTask, uid, type Workspace } from "./model.ts";
import { effective } from "./personal.ts";
import { ensureDiscoverDatasets } from "./data/store.ts";

export const views = {
  repos: "GitHub 项目",
  web: "网页搜索",
  nav: "地点导航",
  shop: "商品购物",
  mail: "邮件收件箱",
};
export type View = keyof typeof views;

export const discoveryIntent = z.strictObject({
  action: z.literal("discover"),
  view: z.enum(["web", "nav", "shop", "repos", "mail"]),
  query: z.string().max(160),
  destination: z.string().max(160),
  usd: z.number().min(0).max(1000000).nullable(),
});
export type Goal = z.infer<typeof discoveryIntent>;

export const stores = ["Keychron", "JLab", "Baseus", "tomtoc"] as const;
export type Store = (typeof stores)[number];
export const domains = {
  Keychron: "www.keychron.com",
  JLab: "www.jlab.com",
  Baseus: "www.baseus.com",
  tomtoc: "www.tomtoc.com",
};

const q = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const point = z.tuple([z.number().min(-180).max(180), z.number().min(-85).max(85)]);
const label = z.string().min(1).max(300);
const at = z.iso.datetime();
const link = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((raw) => {
    const u = new URL(raw);
    return !u.username && !u.password && !/^(localhost|127\.|0\.|\[)/i.test(u.hostname);
  });
const page = z.strictObject({ title: label, summary: z.string().max(800), url: link });
const location = z.strictObject({ name: label, address: z.string().max(400), point });
const line = z.strictObject({ text: label, meters: z.number().nonnegative() });
const product = z
  .strictObject({
    title: label,
    url: link,
    store: z.enum(stores),
    cents: z.int().positive().max(100000000),
    range: z.boolean(),
    category: label,
    detail: label,
    at,
    currency: z.literal("USD"),
  })
  .refine((p) => {
    const u = new URL(p.url);
    return (
      u.origin === "https://" + domains[p.store] &&
      /^\/products\/[\w-]+$/.test(u.pathname)
    );
  });

export const topic = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,49}$/);
export const inputs = {
  repositories: z.strictObject({ topic }),
  webSearch: z.strictObject({ q }),
  findPlace: z.strictObject({ q }),
  planRoute: z.strictObject({ from: point, to: point }),
  products: z.strictObject({ q, store: z.enum(stores) }),
};
export const outputs = {
  repositories: z.strictObject({
    at,
    items: z
      .array(
        z.strictObject({
          name: z
            .string()
            .regex(/^[\w-]+\/[\w.-]+$/)
            .max(160)
            .refine((s) => ![".", ".."].includes(s.split("/")[1])),
          description: z.string().max(420),
          language: z.string().max(64),
          stars: z.int().nonnegative(),
          forks: z.int().nonnegative(),
          pushed: at,
        }),
      )
      .max(30),
  }),
  webSearch: z.strictObject({ at, items: z.array(page).max(30) }),
  findPlace: z.strictObject({ at, items: z.array(location).max(8) }),
  planRoute: z.strictObject({
    at,
    meters: z.number().positive(),
    seconds: z.number().positive(),
    path: z.array(point).min(2).max(2000),
    steps: z.array(line).min(1).max(160),
  }),
  products: z.strictObject({ at, items: z.array(product).max(10) }),
};

export type Tool = keyof typeof inputs;
export type Data<T extends Tool> = z.infer<(typeof outputs)[T]>;
export type Place = z.infer<typeof location>;
export type Product = z.infer<typeof product>;
export type End = { q: string; matches?: Data<"findPlace">; choice?: Place };
export type Panel = {
  repos?: Data<"repositories">;
  display?: {
    layout: "cards" | "list";
    filter: string;
    language: string;
    sort: "stars" | "forks" | "pushed";
  };
  stale?: boolean;
  initialRead?: boolean;
  budgetNotice?: string;
  query: string;
  web?: Data<"webSearch">;
  count: number;
  from: End;
  to: End;
  trip?: Data<"planRoute">;
  store: Store;
  results?: Data<"products">;
  budget: string;
  sort: "默认" | "低价优先" | "高价优先";
  compare: Product[];
  basket: (Product & { qty: number })[];
};
export type Discover = {
  id: string;
  kind: "discover";
  title: string;
  input: string;
  note: string;
  view: View;
  mode: "live" | "mock";
  live: Panel;
  mock: Panel;
  datasets?: import("./ui/datasets.ts").DatasetMap;
  bindings?: import("./ui/datasets.ts").DataBinding[];
};

const aliases: [RegExp, Store, string][] = [
  [/蓝牙耳机|无线耳机|入耳式耳机|耳机|耳塞/, "JLab", "earbuds"],
  [/耳麦/, "JLab", "headset"],
  [/充电宝|移动电源/, "Baseus", "power bank"],
  [/充电器|充电头/, "Baseus", "charger"],
  [/数据线/, "Baseus", "cable"],
  [/双肩包|背包/, "tomtoc", "backpack"],
  [/电脑包/, "tomtoc", "laptop bag"],
  [/机械键盘|键盘/, "Keychron", "keyboard"],
  [/无线鼠标|鼠标/, "Keychron", "mouse"],
  [/键帽/, "Keychron", "keycaps"],
];

export function term(raw: string) {
  const match = aliases.find(([re]) => re.test(raw));
  if (match)
    return { store: match[1], q: raw.replace(match[0], " " + match[2] + " ").trim() };
  const store: Store = /jlab|earbuds|headphones/i.test(raw)
    ? "JLab"
    : /baseus|charger|power bank/i.test(raw)
      ? "Baseus"
      : /tomtoc|bag|backpack/i.test(raw)
        ? "tomtoc"
        : "Keychron";
  return { store, q: raw };
}

export const empty = (view: View, mock = false): Panel => ({
  query:
    view === "repos"
      ? "ai-agents"
      : mock
        ? view === "web"
          ? tr("上海博物馆")
          : tr("键盘")
        : "",
  count: 5,
  from: { q: mock ? tr("人民广场") : "" },
  to: { q: mock ? tr("外滩") : "" },
  store: "Keychron",
  budget: "",
  sort: "默认",
  compare: [],
  basket: [],
});

export function startDiscovery(s: Workspace, view: View, goal?: Goal, mock = false) {
  const task: Discover = {
    id: uid(),
    kind: "discover",
    view,
    title: tr(views[view]),
    note: "",
    input: "",
    mode: mock ? "mock" : "live",
    live: empty(view),
    mock: empty(view, true),
  };
  const p = task[task.mode];
  for (const mode of ["live", "mock"] as const) {
    const saved = effective(
      s.personal[mode === "mock" ? "demo" : "personal"],
      "服务 · " + views[view],
      "order",
    )?.value;
    if (saved === "低价优先" || saved === "高价优先") task[mode].sort = saved;
  }
  if (goal) {
    const sort = s.goal.match(/低价优先|高价优先|默认排序/)?.[0];
    if (view === "shop" && sort)
      p.sort = sort === "低价优先" || sort === "高价优先" ? sort : "默认";
    if (view === "nav") {
      p.from.q = goal.query;
      p.to.q = goal.destination;
    } else {
      p.query = goal.query || p.query;
      p.store = term(p.query).store;
      p.budget = goal.usd?.toString() ?? "";
      if (view === "shop" && goal.usd === null && /人民币|预算|\d\s*元/.test(s.goal))
        p.budgetNotice = tr("未指定美元预算，未自动换算。可填写美元单价上限。");
    }
    task.title = [tr(views[view]), goal.query, goal.destination]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 65);
    s.goal = "";
  }
  ensureDiscoverDatasets(task);
  s.tasks.push(task);
  openTask(s, task.id);
}

export function localDiscovery(raw: string): Goal | undefined {
  const text = raw
    .trim()
    .replace(/^(?:离线模拟|模拟|Mock|联网)\s*/i, "")
    .replace(/^(?:请|帮我|我想|我要)+/, "")
    .replace(/[。？?]$/, "");
  const make = (
    view: View,
    query = "",
    destination = "",
    usd: number | null = null,
  ): Goal => ({
    action: "discover",
    view,
    query: query.trim().slice(0, 160),
    destination: destination.trim().slice(0, 160),
    usd,
  });
  if (
    /github/i.test(text) &&
    /agent|智能体|topic[:：]|热门|trending|popular|repos?\b|项目/i.test(text)
  ) {
    const subject =
      text.match(/topic[:：]\s*([\w-]+)/i)?.[1] ||
      (/agent|智能体/i.test(text)
        ? "ai-agents"
        : text.match(
            /\b(rust|python|typescript|go|react|mcp|llm|machine-learning)\b/i,
          )?.[1]);
    if (subject && topic.safeParse(subject).success)
      return make("repos", subject.toLowerCase());
  }
  if (
    /^(?:新建|添加|完成|勾选|制作|创建|做一个)|会议邀请|规划参会|清单|待办|预算表格|预算表单|出行方案|管理工具/.test(
      text,
    )
  )
    return;
  // Never hijack multi-intent, weather+activity, or recommendation/guide requests into a bare single-plugin web search shell
  const isCompoundOrRec =
    /(?:天气|气温|下雨|预报).*(?:活动|推荐|攻略|小红书|知乎|好玩|去哪|打卡|逛)|(?:活动|推荐|攻略|小红书|知乎|好玩).*(?:天气|气温|下雨|预报)/.test(
      text,
    ) ||
    (/(?:推荐|如何|怎么样|攻略|对比|规划|有什么.*(?:玩|活动))/.test(text) &&
      /(?:小红书|知乎|攻略|附近|周边|活动|天气|好玩|打卡)/.test(text)) ||
    (text.split(/[？?！!。]+/).filter((s) => s.trim().length >= 3).length >= 2 &&
      /(?:天气|小红书|知乎|攻略|推荐|活动|对比|规划)/.test(text));
  if (isCompoundOrRec) return;
  if (
    /^(?:查看邮件|打开邮箱|邮件收件箱|查收件箱|读邮件|我的邮件|check\s+(?:my\s+)?(?:mail|email|inbox)|open\s+(?:my\s+)?(?:mail|inbox)|read\s+emails?)$/i.test(
      text,
    )
  ) {
    return make("mail");
  }
  let m = text.match(/^(?:directions |drive |navigate |route )?from (.+?) to (.+)$/i);
  if (m) return make("nav", m[1], m[2]);
  m = text.match(/^(?:find place|navigate to|directions to)\s+(.+)$/i);
  if (m) return make("nav", "", m[1]);
  m = text.match(
    /^(?:buy|shop for|compare prices for|find products?)\s+(.+?)(?:\s+(?:under|up to|below)\s*(?:USD\s*|\$)([\d.]+))?$/i,
  );
  if (m) return make("shop", m[1], "", m[2] ? Number(m[2]) : null);
  m = text.match(/^(?:search(?: the web)?(?: for)?|web search|look up)\s+(.+)$/i);
  if (m) return make("web", m[1]);
  m = text.match(
    /^(?:规划路线|驾车|开车|导航|路线|规划|查询路线|查路线|出行|[:：，,\s])*从(.+?)(?:开车|驾车|导航)?(?:到|去|前往)(.+?)(?:怎么走|的路线|的导航|驾车路线|怎么开|开车多久)?$/,
  );
  if (m) return make("nav", m[1], m[2]);
  if (/^(?:地点搜索|搜索地点|查地点|地点导航|导航|路线规划|开车去)/.test(text))
    return make(
      "nav",
      "",
      text.replace(
        /^(?:地点搜索|搜索地点|查地点|地点导航|导航|路线规划|开车去)(?:到|去)?[:：\s]*/,
        "",
      ),
    );
  if (
    /^(?:购物|商品|购买|买|选购|比价|找商品|搜商品|搜索商品|查商品)|预算|多少钱|比价|想买/.test(
      text,
    )
  ) {
    const budget = text.match(
      /(?:预算|不超过|上限|低于)?\s*(?:\$\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:美元|美金|USD|元|人民币))(?:以内|以下)?/i,
    );
    const usd =
      budget && /\$|美元|美金|USD/i.test(budget[0])
        ? Number(budget[0].match(/[\d.]+/)![0])
        : null;
    return make(
      "shop",
      text
        .replace(budget?.[0] ?? "", "")
        .replace(
          /^(?:购物|商品搜索|商品|购买|买|选购|比价|找商品|搜商品|搜索商品|查商品|搜索|找|搜|一下|一款|一个|一把|一副|一对|[:：,\s，的])+/,
          "",
        )
        .replace(/(?:比价|多少钱|预算|[，, ])+$/, ""),
      "",
      usd,
    );
  }
  if (
    /^(?:网页搜索|搜索网页|网络搜索|搜索|查找网页|上网查|搜|查一下|查查|查一查)/.test(
      text,
    )
  )
    return make(
      "web",
      text.replace(
        /^(?:网页搜索|搜索网页|网络搜索|搜索|查找网页|上网查|搜|查一下|查查|查一查)(?:一下|一搜)?[:：\s]*/,
        "",
      ),
    );
}

export function sorted(p: Panel) {
  const limit = p.budget === "" ? Infinity : Math.round(Number(p.budget) * 100);
  const rows = (p.results?.items ?? []).filter((x) => x.cents <= limit);
  return p.sort === "默认"
    ? rows
    : rows.sort((a, b) => (a.cents - b.cents) * (p.sort === "低价优先" ? 1 : -1));
}

export const total = (p: Panel) =>
  p.basket.reduce((n, item) => n + item.cents * item.qty, 0);

export const projectDefaults: NonNullable<Panel["display"]> = {
  layout: "cards",
  filter: "",
  language: "",
  sort: "stars",
};

export function adjustProjects(p: Panel, text: string) {
  const d = (p.display ??= { ...projectDefaults });
  const filter = text.match(/^(?:filter(?: by)?|筛选|只看)[:： ]*(.+)$/i);
  if (/cards?|卡片/i.test(text)) d.layout = "cards";
  else if (/list|列表/i.test(text)) d.layout = "list";
  else if (/fork|分叉/i.test(text)) d.sort = "forks";
  else if (/push|recent|最新|最近/i.test(text)) d.sort = "pushed";
  else if (/star|星标/i.test(text)) d.sort = "stars";
  else if (/clear|清除|全部/i.test(text)) {
    d.language = "";
    d.filter = "";
  } else if (filter) {
    const matched = p.repos?.items.find(
      (x) => x.language.toLowerCase() === filter[1].toLowerCase(),
    )?.language;
    if (matched) d.language = matched;
    else d.filter = filter[1];
  } else
    throw Error(
      local(
        "Try list, cards, most stars, most forks, recent pushes or filter by Python.",
        "可改为列表、卡片，按星标、分叉或推送排序，或只看 Python。",
      ),
    );
}
