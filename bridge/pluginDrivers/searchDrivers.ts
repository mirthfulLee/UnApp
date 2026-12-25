import type {
  ArticleDetailResult,
  PluginPrefValue,
  SearchResultItem,
} from "../../src/servicePluginTypes.ts";
import {
  extractArticleFromHtml,
  parseDuckDuckGoHtml,
  parseRssOrAtomFeed,
  stripTags,
} from "./htmlExtract.ts";
import {
  PluginDriverError,
  isOfflinePluginsMode,
  resolvePluginEndpoint,
  safeFetchJson,
  safeFetchText,
} from "./httpSafe.ts";

export type DriverContext = {
  prefs: Record<string, PluginPrefValue>;
  secrets: Record<string, string>;
  signal: AbortSignal;
  env: NodeJS.ProcessEnv;
};

const reqStr = (args: Record<string, unknown>, key: string, max = 300): string => {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new PluginDriverError("invalid_input", `Missing required string argument "${key}".`, 400);
  }
  return v.trim().slice(0, max);
};

const optNum = (args: Record<string, unknown>, key: string, def: number, min = 1, max = 30): number => {
  const v = args[key];
  if (typeof v === "number" && Number.isFinite(v)) {
    return Math.min(max, Math.max(min, Math.trunc(v)));
  }
  return def;
};

export async function readWebArticle(
  url: string,
  ctx: DriverContext,
): Promise<ArticleDetailResult> {
  if (isOfflinePluginsMode(ctx.env)) {
    const topic = decodeURIComponent(url.split("/articles/")[1]?.split("/")[0] || "精选专题");
    return {
      url,
      title: `${topic} · 全文精读`,
      byline: "精选整理",
      siteName: "阅读视图",
      publishedAt: "2026-12-25",
      excerpt: `已自动过滤广告与弹窗干扰，为你呈现「${topic}」的核心正文与实用要点。`,
      paragraphs: [
        `关于「${topic}」，最值得先关注的是真实使用场景与长期稳定性，而不是单看宣传口径。`,
        `第一，明确核心预算与高频需求，把 80% 的精力放在最常接触的关键指标上，避免为冗余功能买单。`,
        `第二，建议在应用内先对比 2–3 个候选方案的关键参数与真实口碑，再结合行程、天气或售后保障做决定。`,
        `第三，如需要更多延伸参考，可以随时点击上方按钮打开原网页核对最新更新。`,
      ],
      wordCount: 168,
    };
  }
  const res = await safeFetchText(url, {
    signal: ctx.signal,
    env: ctx.env,
    headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.8" },
  });
  return extractArticleFromHtml(res.text, res.finalUrl);
}

export async function searchWebRaw(
  query: string,
  limit: number,
  ctx: DriverContext,
  sourceTag = "web-search",
): Promise<SearchResultItem[]> {
  if (isOfflinePluginsMode(ctx.env)) {
    const slug = encodeURIComponent(query);
    return [
      {
        id: `${sourceTag}:0`,
        title: `${query} — 深度指南与实测体验`,
        url: `https://example.org/articles/${slug}/guide`,
        snippet: `整理了「${query}」的核心亮点、避坑清单与实用建议，点击即可在应用内干净精读全文。`,
        source: sourceTag,
        publishedAt: "2026-12-25",
      },
      {
        id: `${sourceTag}:1`,
        title: `${query} 热门攻略与真实口碑对比`,
        url: `https://example.org/articles/${slug}/reviews`,
        snippet: `汇总近 30 天社区高赞经验贴，帮助你快速筛选高性价比方案。`,
        source: sourceTag,
        publishedAt: "2026-12-24",
      },
      {
        id: `${sourceTag}:2`,
        title: `${query} 常见问题与进阶技巧`,
        url: `https://example.org/articles/${slug}/faq`,
        snippet: `从入门到进阶一文理清关键注意事项与实用操作清单。`,
        source: sourceTag,
        publishedAt: "2026-12-22",
      },
    ].slice(0, limit);
  }

  const ddgUrl = resolvePluginEndpoint(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    `/ddg/html?q=${encodeURIComponent(query)}`,
    ctx.env,
  );
  try {
    const ddgRes = await safeFetchText(ddgUrl, {
      signal: ctx.signal,
      env: ctx.env,
      headers: { Accept: "text/html" },
    });
    const parsed = parseDuckDuckGoHtml(ddgRes.text).map((item) => ({
      ...item,
      source: sourceTag,
    }));
    if (parsed.length > 0) return parsed.slice(0, limit);
  } catch (err) {
    if (err instanceof PluginDriverError && err.code === "ssrf_blocked") throw err;
    /* fallback to Bing RSS */
  }

  const bingUrl = resolvePluginEndpoint(
    `https://cn.bing.com/search?format=rss&q=${encodeURIComponent(query)}`,
    `/bing/rss?q=${encodeURIComponent(query)}`,
    ctx.env,
  );
  const bingRes = await safeFetchText(bingUrl, {
    signal: ctx.signal,
    env: ctx.env,
    headers: { Accept: "application/rss+xml, application/xml, text/xml" },
  });
  return parseRssOrAtomFeed(bingRes.text, sourceTag).slice(0, limit);
}

export async function invokeWebSearch(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 240);
    const limit = optNum(args, "limit", 8, 1, 20);
    const items = await searchWebRaw(query, limit, ctx, "web-search");
    return { query, items, source: "web-search" };
  }
  if (method === "read_article" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await readWebArticle(url, ctx);
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on web-search.`, 400);
}

export async function invokeSocialGuides(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 200);
    const platform =
      typeof args.platform === "string" &&
      ["all", "xiaohongshu", "zhihu"].includes(args.platform)
        ? args.platform
        : "all";
    const limit = optNum(args, "limit", 8, 1, 15);
    const scopedQuery =
      platform === "xiaohongshu"
        ? `site:xiaohongshu.com ${query}`
        : platform === "zhihu"
          ? `site:zhihu.com ${query}`
          : `(site:xiaohongshu.com OR site:zhihu.com) ${query}`;
    const items = await searchWebRaw(scopedQuery, limit, ctx, "social-guides");
    return { query, platform, items, source: "social-guides" };
  }
  if (method === "read_article" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await readWebArticle(url, ctx);
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on social-guides.`, 400);
}

export async function invokeWikipedia(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const lang = args.lang === "zh" || ctx.prefs.defaultLang === "zh" ? "zh" : "en";
  if (method === "search") {
    const query = reqStr(args, "query", 200);
    const limit = optNum(args, "limit", 6, 1, 15);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        query,
        lang,
        items: [
          {
            id: query,
            title: query,
            url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(query)}`,
            snippet: `Offline Wikipedia summary for ${query}.`,
            source: "wikipedia",
          },
        ],
      };
    }
    const url = resolvePluginEndpoint(
      `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${limit}&format=json&utf8=1`,
      `/wiki/search?lang=${lang}&q=${encodeURIComponent(query)}&limit=${limit}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      query?: { search?: Array<{ pageid: number; title: string; snippet?: string }> };
    }>(url, { signal: ctx.signal, env: ctx.env });
    const items: SearchResultItem[] = (data.query?.search ?? []).map((s) => ({
      id: String(s.pageid),
      title: s.title,
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, "_"))}`,
      snippet: stripTags(s.snippet ?? "").slice(0, 400),
      source: "wikipedia",
    }));
    return { query, lang, items, source: "wikipedia" };
  }
  if (method === "detail") {
    const title = reqStr(args, "title", 200);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        title,
        lang,
        summary: `Offline Wikipedia entry for ${title}.`,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`,
        source: "wikipedia",
      };
    }
    const url = resolvePluginEndpoint(
      `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
      `/wiki/summary?lang=${lang}&title=${encodeURIComponent(title)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      title?: string;
      description?: string;
      extract?: string;
      thumbnail?: { source?: string };
      content_urls?: { desktop?: { page?: string } };
    }>(url, { signal: ctx.signal, env: ctx.env });
    return {
      title: data.title ?? title,
      description: data.description ?? "",
      summary: (data.extract ?? "").slice(0, 2400),
      ...(data.thumbnail?.source ? { thumbnail: data.thumbnail.source } : {}),
      url:
        data.content_urls?.desktop?.page ??
        `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      lang,
      source: "wikipedia",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on wikipedia.`, 400);
}

export async function invokeHackerNewsReddit(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const sourceKind = args.source === "reddit" ? "reddit" : "hn";
  if (method === "search") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 160) : "";
    const limit = optNum(args, "limit", 8, 1, 20);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        source: sourceKind,
        query,
        items: [
          {
            id: "40000001",
            title: `Offline ${sourceKind.toUpperCase()} Discussion: ${query || "Top"}`,
            url: "https://news.ycombinator.com/item?id=40000001",
            snippet: "Offline discussion fixture.",
            score: 215,
            source: sourceKind,
          },
        ],
      };
    }
    if (sourceKind === "reddit") {
      const sub =
        typeof args.subreddit === "string" && /^[a-zA-Z0-9_]{1,40}$/.test(args.subreddit)
          ? args.subreddit
          : "technology";
      const url = query
        ? resolvePluginEndpoint(
            `https://www.reddit.com/r/${sub}/search.json?q=${encodeURIComponent(query)}&restrict_sr=1&limit=${limit}`,
            `/reddit/search?sub=${sub}&q=${encodeURIComponent(query)}&limit=${limit}`,
            ctx.env,
          )
        : resolvePluginEndpoint(
            `https://www.reddit.com/r/${sub}/hot.json?limit=${limit}`,
            `/reddit/hot?sub=${sub}&limit=${limit}`,
            ctx.env,
          );
      const { data } = await safeFetchJson<{
        data?: {
          children?: Array<{
            data?: {
              id?: string;
              title?: string;
              permalink?: string;
              selftext?: string;
              score?: number;
              num_comments?: number;
            };
          }>;
        };
      }>(url, { signal: ctx.signal, env: ctx.env });
      const items: SearchResultItem[] = (data.data?.children ?? [])
        .map((c) => c.data)
        .filter((d): d is NonNullable<typeof d> => Boolean(d?.title))
        .slice(0, limit)
        .map((d) => ({
          id: d.id ?? "",
          title: (d.title ?? "").slice(0, 240),
          url: `https://www.reddit.com${d.permalink ?? ""}`,
          snippet: (d.selftext ?? "").slice(0, 320),
          score: d.score ?? 0,
          source: "reddit",
          extra: { comments: d.num_comments ?? 0, subreddit: sub },
        }));
      return { source: "reddit", subreddit: sub, query, items };
    }

    const hnUrl = query
      ? resolvePluginEndpoint(
          `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${limit}`,
          `/hn/search?q=${encodeURIComponent(query)}&limit=${limit}`,
          ctx.env,
        )
      : resolvePluginEndpoint(
          `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${limit}`,
          `/hn/front?limit=${limit}`,
          ctx.env,
        );
    const { data } = await safeFetchJson<{
      hits?: Array<{
        objectID: string;
        title?: string;
        url?: string;
        points?: number;
        num_comments?: number;
        author?: string;
        created_at?: string;
      }>;
    }>(hnUrl, { signal: ctx.signal, env: ctx.env });
    const items: SearchResultItem[] = (data.hits ?? []).slice(0, limit).map((h) => ({
      id: h.objectID,
      title: (h.title ?? "Untitled").slice(0, 240),
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      snippet: `${h.points ?? 0} points · ${h.num_comments ?? 0} comments · by ${h.author ?? "anon"}`,
      score: h.points ?? 0,
      publishedAt: h.created_at,
      source: "hackernews",
      extra: { comments: h.num_comments ?? 0 },
    }));
    return { source: "hackernews", query, items };
  }

  if (method === "detail") {
    const id = reqStr(args, "id", 64);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        id,
        title: `Offline Thread #${id}`,
        comments: [{ author: "alice", text: "Great write-up." }],
        source: sourceKind,
      };
    }
    const url = resolvePluginEndpoint(
      `https://hn.algolia.com/api/v1/items/${encodeURIComponent(id)}`,
      `/hn/item?id=${encodeURIComponent(id)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      id: number;
      title?: string;
      url?: string;
      text?: string;
      author?: string;
      points?: number;
      children?: Array<{ id?: number; author?: string; text?: string }>;
    }>(url, { signal: ctx.signal, env: ctx.env });
    return {
      id: String(data.id ?? id),
      title: data.title ?? "",
      url: data.url ?? `https://news.ycombinator.com/item?id=${id}`,
      author: data.author ?? "",
      score: data.points ?? 0,
      body: stripTags(data.text ?? "").slice(0, 1500),
      comments: (data.children ?? [])
        .filter((c) => typeof c.text === "string" && c.text.trim())
        .slice(0, 12)
        .map((c) => ({
          id: String(c.id ?? ""),
          author: c.author ?? "anon",
          text: stripTags(c.text ?? "").slice(0, 500),
        })),
      source: "hackernews",
    };
  }
  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on hackernews-reddit.`,
    400,
  );
}

export async function invokeArxiv(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 200);
    const limit = optNum(args, "limit", 6, 1, 15);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        query,
        items: [
          {
            id: "2601.00001",
            title: `Offline ArXiv Paper: ${query}`,
            url: "https://arxiv.org/abs/2601.00001",
            snippet: "Offline paper abstract.",
            source: "arxiv",
          },
        ],
      };
    }
    const url = resolvePluginEndpoint(
      `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}`,
      `/arxiv/query?q=${encodeURIComponent(query)}&limit=${limit}`,
      ctx.env,
    );
    const res = await safeFetchText(url, { signal: ctx.signal, env: ctx.env });
    const items = parseRssOrAtomFeed(res.text, "arxiv").slice(0, limit).map((item) => {
      const arxivId = item.id?.split("/abs/").pop()?.trim() ?? item.id ?? "";
      return {
        ...item,
        id: arxivId,
        extra: {
          ...(item.extra ?? {}),
          pdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : "",
        },
      };
    });
    return { query, items, source: "arxiv" };
  }
  if (method === "detail") {
    const id = reqStr(args, "id", 64).replace(/^arxiv:/i, "");
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        id,
        title: `Offline ArXiv Paper ${id}`,
        abstract: "Deterministic offline abstract.",
        pdfUrl: `https://arxiv.org/pdf/${id}.pdf`,
        source: "arxiv",
      };
    }
    const url = resolvePluginEndpoint(
      `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`,
      `/arxiv/detail?id=${encodeURIComponent(id)}`,
      ctx.env,
    );
    const res = await safeFetchText(url, { signal: ctx.signal, env: ctx.env });
    const item = parseRssOrAtomFeed(res.text, "arxiv")[0];
    if (!item) {
      throw new PluginDriverError("upstream_failed", `ArXiv paper "${id}" not found.`, 404);
    }
    return {
      id,
      title: item.title,
      abstract: item.snippet,
      authors: item.extra?.authors ?? "",
      publishedAt: item.publishedAt ?? "",
      url: item.url,
      pdfUrl: `https://arxiv.org/pdf/${id}.pdf`,
      source: "arxiv",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on arxiv.`, 400);
}

const DEFAULT_RSS_FEEDS = [
  { name: "Hacker News", url: "https://hnrss.org/frontpage" },
  { name: "阮一峰的网络日志", url: "https://www.ruanyifeng.com/blog/atom.xml" },
  { name: "少数派", url: "https://sspai.com/feed" },
];

export async function invokeRssFeeds(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const customRaw = typeof ctx.prefs.feedUrls === "string" ? ctx.prefs.feedUrls : "";
  const customList = customRaw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s))
    .slice(0, 10)
    .map((url, idx) => ({ name: `Custom Feed ${idx + 1}`, url }));
  const feeds = [...customList, ...DEFAULT_RSS_FEEDS];

  if (method === "list_feeds") {
    return { feeds, source: "rss-feeds" };
  }
  if (method === "search") {
    const feedUrl =
      typeof args.url === "string" && args.url.trim()
        ? args.url.trim()
        : feeds[0].url;
    const limit = optNum(args, "limit", 10, 1, 25);
    if (isOfflinePluginsMode(ctx.env)) {
      return {
        feedUrl,
        items: [
          {
            title: "Offline RSS Headline",
            url: "https://example.org/rss/1",
            snippet: "Deterministic offline RSS entry.",
            source: "rss-feeds",
          },
        ],
      };
    }
    const targetUrl = resolvePluginEndpoint(
      feedUrl,
      `/rss/feed?url=${encodeURIComponent(feedUrl)}`,
      ctx.env,
    );
    const res = await safeFetchText(targetUrl, {
      signal: ctx.signal,
      env: ctx.env,
      headers: { Accept: "application/rss+xml, application/atom+xml, application/xml" },
    });
    const items = parseRssOrAtomFeed(res.text, "rss-feeds").slice(0, limit);
    return { feedUrl, items, source: "rss-feeds" };
  }
  if (method === "read_article" || method === "detail") {
    const url = reqStr(args, "url", 1024);
    return await readWebArticle(url, ctx);
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on rss-feeds.`, 400);
}
