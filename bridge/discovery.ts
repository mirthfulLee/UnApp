import { say } from "./locale.ts";
import { SaxesParser } from "saxes";
import { z } from "zod/v4";
import { domains, outputs, type Data, type Store } from "../src/discover.ts";
import { readResponseText } from "./http.ts";

const now = () => new Date().toISOString();

async function read(url: string, signal: AbortSignal) {
  const res = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    redirect: "error",
    credentials: "omit",
    headers: { "User-Agent": "UnApp-Personal-Agent/1.0 (personal interactive search)" },
  });
  if (!res.ok || !res.body) throw Error("source");
  return readResponseText(res, 2_000_000, "limit");
}

export function parseFeed(xml: string) {
  const parser = new SaxesParser();
  const items: Data<"webSearch">["items"] = [];
  let rss = false;
  let field = "";
  let item: Record<string, string> | undefined;
  const append = (s: string) => {
    if (item && (field === "title" || field === "description" || field === "link"))
      item[field] = (item[field] ?? "") + s;
  };
  parser.on("doctype", () => {
    throw Error("doctype");
  });
  parser.on("opentag", ({ name }) => {
    field = name;
    if (name === "rss") rss = true;
    if (name === "item") item = {};
  });
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", ({ name }) => {
    field = "";
    if (name !== "item" || !item) return;
    const result = outputs.webSearch.shape.items.element.safeParse({
      title: item.title?.trim().slice(0, 300),
      summary: item.description?.trim().slice(0, 800) ?? "",
      url: item.link?.trim(),
    });
    if (result.success && !items.some((x) => x.url === result.data.url))
      items.push(result.data);
    item = undefined;
  });
  parser.write(xml).close();
  if (!rss) throw Error("feed");
  return { at: now(), items: items.slice(0, 30) };
}

export const web = async (q: string, signal: AbortSignal) =>
  parseFeed(
    await read(
      "https://cn.bing.com/search?format=rss&q=" + encodeURIComponent(q),
      signal,
    ),
  );

const photonSchema = z.object({
  features: z.array(
    z.object({
      geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
      properties: z.record(z.string(), z.unknown()),
    }),
  ),
});

export async function places(q: string, signal: AbortSignal) {
  const coord = q.match(/^(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)$/);
  if (coord)
    return {
      at: now(),
      items: [
        {
          name: q,
          address: say("WGS84 · 纬度，经度"),
          point: [Number(coord[2]), Number(coord[1])],
        },
      ],
    };
  const { features } = photonSchema.parse(
    JSON.parse(
      await read(
        "https://photon.komoot.io/api/?limit=8&q=" + encodeURIComponent(q),
        signal,
      ),
    ),
  );
  return {
    at: now(),
    items: features.map(({ properties: p, geometry: g }) => ({
      name: String(p.name || p.street || q),
      address: [
        ...new Set(
          [
            p.country,
            p.state,
            p.city,
            p.district,
            p.street,
            p.housenumber,
            p.osm_value,
          ].filter(Boolean),
        ),
      ].join(" · "),
      point: g.coordinates,
    })),
  };
}

const maneuvers: Record<string, string> = {
  uturn: say("掉头"),
  "sharp right": say("向右急转"),
  right: say("右转"),
  "slight right": say("向右前方"),
  straight: say("直行"),
  "slight left": say("向左前方"),
  left: say("左转"),
  "sharp left": say("向左急转"),
};
const turnPrefix: Record<string, string> = {
  merge: say("并入主路，"),
  fork: say("岔路口"),
  "on ramp": say("驶入匝道，"),
  "off ramp": say("驶出匝道，"),
};

const osrmRoute = z.object({
  distance: z.number(),
  duration: z.number(),
  geometry: z.object({ coordinates: z.array(z.tuple([z.number(), z.number()])) }),
  legs: z.array(
    z.object({
      steps: z.array(
        z.object({
          distance: z.number(),
          name: z.string(),
          ref: z.string().optional(),
          maneuver: z.object({
            type: z.string(),
            modifier: z.string().optional(),
            exit: z.number().optional(),
          }),
        }),
      ),
    }),
  ),
});

export function directions(raw: unknown) {
  const r = osrmRoute.parse(raw);
  const coords = r.geometry.coordinates;
  const stride = Math.ceil(coords.length / 1999);
  return {
    at: now(),
    meters: r.distance,
    seconds: r.duration,
    path: coords.filter((_, i) => i % stride === 0 || i === coords.length - 1),
    steps: r.legs.flatMap((leg) =>
      leg.steps.map(({ distance, name, ref, maneuver: m }) => {
        const turn = maneuvers[m.modifier ?? ""] || say("继续行驶");
        const action =
          m.type === "depart"
            ? say("出发")
            : m.type === "arrive"
              ? say("到达终点")
              : m.exit
                ? say("经环岛第 ") + m.exit + say(" 出口驶出")
                : (turnPrefix[m.type] ?? "") + turn;
        return {
          text:
            action + (m.type !== "arrive" && (name || ref) ? " · " + (name || ref) : ""),
          meters: distance,
        };
      }),
    ),
  };
}

export async function route(from: number[], to: number[], signal: AbortSignal) {
  if (String(from) === String(to)) throw Error("same");
  const url =
    `https://router.project-osrm.org/route/v1/driving/${from.join(",")};${to.join(",")}` +
    "?steps=true&geometries=geojson&overview=simplified&radiuses=1500;1500";
  return directions(JSON.parse(await read(url, signal)).routes[0]);
}

const decimal = z.string().regex(/^\d+(\.\d{1,2})?$/);
const suggestSchema = z.object({
  resources: z.object({
    results: z.object({
      products: z.array(
        z.object({
          title: z.string(),
          handle: z.string(),
          available: z.boolean(),
          type: z.string().nullish(),
          vendor: z.string().nullish(),
          price_min: decimal,
          price_max: decimal,
          tags: z.array(z.string()).optional(),
        }),
      ),
    }),
  }),
});

export function catalogue(raw: unknown, currency: unknown, store: Store) {
  if (currency !== "USD") throw Error("currency");
  const items = suggestSchema.parse(raw).resources.results.products;
  const at = now();
  return {
    at,
    items: items
      .filter((x) => x.available && Number(x.price_min) > 0)
      .map((x) => {
        const specs = x.title.match(
          /(?:\d+(?:\.\d+)?\s*(?:W|L|mAh|Hz|mm|%|inch)|Bluetooth|Wireless|RGB|ANC|USB[- ]?C|Mechanical|Aluminum|Ergonomic|Slim|Silent|Waterproof|Travel|Laptop|Pro|Max|UltraLight)/gi,
        );
        return {
          title: x.title,
          category: x.type || x.vendor || store,
          detail:
            [...new Set([x.vendor, ...(specs || [])].filter(Boolean))]
              .join(" · ")
              .slice(0, 300) || store,
          at,
          store,
          currency: "USD",
          url: `https://${domains[store]}/products/${x.handle}`,
          cents: Math.round(Number(x.price_min) * 100),
          range: Number(x.price_max) > Number(x.price_min),
        };
      }),
  };
}

export async function products(q: string, store: Store, signal: AbortSignal) {
  const base = "https://" + domains[store];
  const params = new URLSearchParams({
    q,
    "resources[type]": "product",
    "resources[limit]": "10",
    "resources[options][unavailable_products]": "hide",
  });
  const [shop, results] = await Promise.all([
    read(base + "/cart.js", signal),
    read(base + "/search/suggest.json?" + params, signal),
  ]);
  return catalogue(JSON.parse(results), JSON.parse(shop).currency, store);
}

const repoSearch = z.object({
  incomplete_results: z.literal(false),
  items: z
    .array(
      z.object({
        full_name: z.string(),
        description: z.string().nullable(),
        language: z.string().nullable(),
        stargazers_count: z.number(),
        forks_count: z.number(),
        pushed_at: z.string(),
        private: z.literal(false),
        archived: z.literal(false),
      }),
    )
    .max(30),
});

export function parseRepositories(value: unknown) {
  const { items } = repoSearch.parse(value);
  return outputs.repositories.parse({
    at: now(),
    items: items.map((r) => ({
      name: r.full_name,
      description: r.description?.slice(0, 420) ?? "",
      language: r.language ?? "",
      stars: r.stargazers_count,
      forks: r.forks_count,
      pushed: r.pushed_at,
    })),
  });
}

export async function repositories(topic: string, signal: AbortSignal) {
  const url = new URL("https://api.github.com/search/repositories");
  url.search = new URLSearchParams({
    q: `topic:${topic} archived:false`,
    sort: "stars",
    order: "desc",
    per_page: "30",
  }).toString();
  const once = () => read(url.href, AbortSignal.any([signal, AbortSignal.timeout(6500)]));
  const response = await once().catch((error) => {
    if (
      signal.aborted ||
      (!(error instanceof TypeError) && error.name !== "TimeoutError")
    )
      throw error;
    return once();
  });
  return parseRepositories(JSON.parse(response));
}
