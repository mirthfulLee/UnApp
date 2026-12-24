import { say } from "./locale.ts";
import { domains, type Store } from "../src/discover.ts";

const at = "2026-12-01T08:00:00.000Z";
function empty(q: string) {
  if (q === "失败" || /^fail(ure)?$/i.test(q)) throw Error("fixture");
  return q === "空" || q === "无结果" || /^empty$/i.test(q);
}

const WEB_TOPICS =
  "参观指南|场馆介绍|展馆地图|开放时间|馆藏精选|交通信息|主题活动|常见问题".split("|");
const PRODUCT_TIERS: readonly [string, string, number][] = [
  ["轻便款", "灰色 · 轻量", 2999],
  ["标准款", "白色 · 标准", 4999],
  ["专业款", "黑色 · 加强", 9899],
  ["旅行款", "蓝色 · 便携", 3599],
];

export const web = (q: string) => ({
  at,
  items: empty(q)
    ? []
    : WEB_TOPICS.map((raw, i) => {
        const title = say(raw);
        return {
          title: `${q} · ${title}`,
          url: `https://example.org/demo/${i}`,
          summary: `${say("模拟资料 ")}${i + 1} · ${q}${say("的")}${title}${say("，仅作离线展示，不代表实际信息。")}`,
        };
      }),
});

export function places(q: string) {
  const end = /滩|终|站|bund|station|destination/i.test(q);
  return {
    at,
    items: empty(q)
      ? []
      : ["东门", "南门"].map((suffix, i) => ({
          name: `${q} · ${say(suffix)}`,
          address: say("模拟市 · 中心区"),
          point: [end ? 121.49 : 121.47, (end ? 31.24 : 31.23) + i * 0.002],
        })),
  };
}

export const route = (from: number[], to: number[]) => ({
  at,
  meters: 2600,
  seconds: 480,
  path: [from, [from[0] + 0.002, from[1] + 0.004], [to[0] - 0.003, to[1] - 0.002], to],
  steps: [
    { text: say("出发 · 示例路"), meters: 500 },
    { text: say("右转 · 模拟大道"), meters: 1700 },
    { text: say("直行 · 新街"), meters: 400 },
    { text: say("到达终点"), meters: 0 },
  ],
});

export const products = (q: string, store: Store) => ({
  at,
  items: empty(q)
    ? []
    : PRODUCT_TIERS.map(([name, detail, cents], i) => ({
        title: `${say("模拟 ")}${q} ${say(name)}`,
        category: q,
        store,
        detail: say(detail),
        at,
        currency: "USD",
        cents,
        range: false,
        url: `https://${domains[store]}/products/demo-${Buffer.from(q).toString("hex")}-${i}`,
      })),
});

export const repositories = (topic: string) => ({
  at: new Date().toISOString(),
  items: ["studio", "sandbox", "examples"].map((name, i) => ({
    name: `sample/${topic}-${name}`,
    language: ["Python", "TypeScript", "Go"][i],
    description: `Sample ${i + 1}`,
    stars: 1200 - i * 160,
    forks: 50 + i * 4,
    pushed: `2026-01-0${i + 1}T00:00:00Z`,
  })),
});
