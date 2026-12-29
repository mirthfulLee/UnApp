import { randomUUID } from "node:crypto";
import type { AgentReachAdapter } from "./agentReachAdapter.ts";
import type { BrowserBridgeManager } from "./browserBridgeManager.ts";
import { detectHumanHandoff, inferPlatformFromUrl } from "./safetyGuards.ts";
import type {
  AppContentItem,
  AppContentReadResult,
  AppContentSearchResult,
  BrowserAppPlatform,
} from "./types.ts";

export type AppContentSearchInput = {
  query: string;
  platform: BrowserAppPlatform;
  limit?: number;
  preferBrowser?: boolean;
  signal?: AbortSignal;
};

export type AppContentReadInput = {
  url: string;
  platform?: BrowserAppPlatform;
  preferBrowser?: boolean;
  signal?: AbortSignal;
};

function buildPlatformSearchUrl(
  platform: BrowserAppPlatform,
  query: string,
): string {
  const q = encodeURIComponent(query);
  switch (platform) {
    case "xiaohongshu":
      return `https://www.xiaohongshu.com/search_result?keyword=${q}`;
    case "taobao":
      return `https://s.taobao.com/search?q=${q}`;
    case "jd":
      return `https://search.jd.com/Search?keyword=${q}`;
    case "bilibili":
      return `https://search.bilibili.com/all?keyword=${q}`;
    case "youtube":
      return `https://www.youtube.com/results?search_query=${q}`;
    case "reddit":
      return `https://www.reddit.com/search/?q=${q}`;
    case "x":
      return `https://x.com/search?q=${q}`;
    case "weibo":
      return `https://s.weibo.com/weibo?q=${q}`;
    case "v2ex":
      return `https://www.v2ex.com/?q=${q}`;
    case "github":
      return `https://github.com/search?q=${q}`;
    default:
      return `https://www.google.com/search?q=${q}`;
  }
}

function normalizeBrowserItems(
  rawItems: unknown,
  platform: BrowserAppPlatform,
  limit: number,
): AppContentItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.slice(0, limit).map((raw, idx) => {
    const rec = (raw && typeof raw === "object"
      ? raw
      : {}) as Record<string, unknown>;
    const metricsRaw =
      rec.metrics && typeof rec.metrics === "object"
        ? (rec.metrics as Record<string, unknown>)
        : undefined;
    const likes = Number(metricsRaw?.likes ?? rec.likes);
    const collects = Number(metricsRaw?.collects ?? rec.collects);
    const comments = Number(metricsRaw?.comments ?? rec.comments);
    const views = Number(metricsRaw?.views ?? rec.views);
    const metrics = {
      ...(Number.isFinite(likes) ? { likes } : {}),
      ...(Number.isFinite(collects) ? { collects } : {}),
      ...(Number.isFinite(comments) ? { comments } : {}),
      ...(Number.isFinite(views) ? { views } : {}),
    };
    return {
      id: String(rec.id ?? rec.noteId ?? `bb:${platform}:${idx}`),
      platform,
      url: String(rec.url ?? ""),
      title: String(rec.title ?? `Item ${idx + 1}`),
      ...(typeof rec.author === "string" && rec.author.trim()
        ? { author: rec.author.trim() }
        : {}),
      summary: String(rec.summary ?? rec.snippet ?? rec.content ?? "").slice(0, 600),
      ...(typeof rec.coverUrl === "string" ? { coverUrl: rec.coverUrl } : {}),
      ...(typeof rec.publishedAt === "string"
        ? { publishedAt: rec.publishedAt }
        : {}),
      ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
      ...(Array.isArray(rec.tags)
        ? { tags: rec.tags.filter((t): t is string => typeof t === "string") }
        : {}),
      source: "browser-bridge" as const,
    };
  });
}

/**
 * Unified content router (`app_content_search` & `app_content_read`):
 * 1. When local `agent-reach` CLI is installed and the target channel is `ready`
 *    (and `preferBrowser !== true`), executes fast read-only CLI extraction.
 * 2. When `agent-reach` is missing, channel is not ready, CLI fails, or deeper
 *    authenticated browser extraction is requested, seamlessly falls back to
 *    `BrowserBridgeManager`.
 * 3. If the browser encounters a login wall or CAPTCHA, immediately returns
 *    `human_handoff_required` without any bypass attempt.
 */
export class AppContentRouter {
  private readonly agentReach: AgentReachAdapter;
  private readonly browserBridge: BrowserBridgeManager;

  constructor(opts: {
    agentReach: AgentReachAdapter;
    browserBridge: BrowserBridgeManager;
  }) {
    this.agentReach = opts.agentReach;
    this.browserBridge = opts.browserBridge;
  }

  async search(input: AppContentSearchInput): Promise<AppContentSearchResult> {
    const query = input.query.trim();
    if (!query) {
      throw new Error("Search query must not be empty.");
    }
    const limit = Math.max(1, Math.min(20, Math.floor(input.limit ?? 8)));
    let fallbackReason: string | undefined;

    if (!input.preferBrowser) {
      const readiness = await this.agentReach.isPlatformReady(
        input.platform,
        input.signal,
      );
      if (readiness.ready) {
        try {
          const items = await this.agentReach.search({
            platform: input.platform,
            query,
            limit,
            signal: input.signal,
          });
          return {
            status: "ok",
            query,
            platform: input.platform,
            items,
            routing: {
              engine: "agent-reach",
              fallbackUsed: false,
            },
          };
        } catch (err) {
          fallbackReason = `agent-reach search failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        fallbackReason = !readiness.report.installed
          ? "agent-reach CLI not installed"
          : `agent-reach channel "${input.platform}" is ${readiness.report.channels[input.platform]?.status ?? "unavailable"}`;
      }
    } else {
      fallbackReason = "authenticated browser interaction explicitly requested";
    }

    const searchUrl = buildPlatformSearchUrl(input.platform, query);
    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type:
          input.platform === "xiaohongshu"
            ? "xhs_search_notes"
            : "search_platform",
        platform: input.platform,
        url: searchUrl,
        payload: { query, limit, platform: input.platform },
        createdAt: new Date().toISOString(),
      },
      input.signal,
    );

    if (resp.handoff) {
      return resp.handoff;
    }
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, input.platform);
      if (handoff) return handoff;
    }
    if (!resp.ok) {
      throw new Error(resp.error || "Browser bridge search failed.");
    }

    const rawItems =
      resp.data?.items ??
      resp.data?.notes ??
      resp.pageSnapshot?.structuredData?.items ??
      resp.pageSnapshot?.structuredData?.notes ??
      [];
    const items = normalizeBrowserItems(rawItems, input.platform, limit);

    return {
      status: "ok",
      query,
      platform: input.platform,
      items,
      routing: {
        engine: "browser-bridge",
        fallbackUsed: true,
        fallbackReason,
        bridgeMode: this.browserBridge.getMode(),
      },
    };
  }

  async read(input: AppContentReadInput): Promise<AppContentReadResult> {
    const url = input.url.trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new Error(`Invalid content URL "${url}". Expected http(s) URL.`);
    }
    const platform = input.platform ?? inferPlatformFromUrl(url);
    let fallbackReason: string | undefined;

    if (!input.preferBrowser) {
      const readiness = await this.agentReach.isPlatformReady(
        platform,
        input.signal,
      );
      if (readiness.ready) {
        try {
          return await this.agentReach.read({
            url,
            platform,
            signal: input.signal,
          });
        } catch (err) {
          fallbackReason = `agent-reach read failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        fallbackReason = !readiness.report.installed
          ? "agent-reach CLI not installed"
          : `agent-reach channel "${platform}" is ${readiness.report.channels[platform]?.status ?? "unavailable"}`;
      }
    } else {
      fallbackReason = "authenticated browser read explicitly requested";
    }

    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: "extract_page",
        platform,
        url,
        payload: { url, platform },
        createdAt: new Date().toISOString(),
      },
      input.signal,
    );

    if (resp.handoff) {
      return resp.handoff;
    }
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, platform);
      if (handoff) return handoff;
    }
    if (!resp.ok) {
      throw new Error(resp.error || "Browser bridge read failed.");
    }

    const data = resp.data ?? {};
    const title = String(data.title ?? resp.pageSnapshot?.title ?? url);
    const content = String(
      data.content ?? data.body ?? resp.pageSnapshot?.text ?? "",
    );
    const summary = String(
      data.summary ?? content.replace(/\s+/g, " ").trim().slice(0, 320),
    );

    return {
      status: "ok",
      platform,
      url: String(data.url ?? resp.pageSnapshot?.url ?? url),
      title,
      ...(typeof data.author === "string" && data.author.trim()
        ? { author: data.author.trim() }
        : {}),
      content,
      summary,
      ...(typeof data.coverUrl === "string" ? { coverUrl: data.coverUrl } : {}),
      ...(Array.isArray(data.images)
        ? { images: data.images.filter((v): v is string => typeof v === "string") }
        : {}),
      ...(data.metrics && typeof data.metrics === "object"
        ? { metrics: data.metrics as Extract<AppContentReadResult, { status: "ok" }>["metrics"] }
        : {}),
      ...(Array.isArray(data.comments)
        ? {
            comments: data.comments as Extract<AppContentReadResult, { status: "ok" }>["comments"],
          }
        : {}),
      routing: {
        engine: "browser-bridge",
        fallbackUsed: true,
        fallbackReason,
        bridgeMode: this.browserBridge.getMode(),
      },
    };
  }
}
