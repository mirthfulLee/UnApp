import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { StoredCustomPlugin } from "../../src/servicePluginTypes.ts";
import {
  commentIssue,
  listIssueComments,
  listIssues,
  listPrs,
  previewCommentIssue,
  searchRepos,
} from "../githubMcp.ts";
import { getGoogleTokens } from "../sessionVault.ts";
import {
  extractArticleFromHtml,
  extractJsonLdObjects,
  extractOpenGraphMeta,
  parseRssOrAtomFeed,
} from "./htmlExtract.ts";
import {
  PluginDriverError,
  assertSafeExternalUrl,
  isOfflinePluginsMode,
  resolvePluginEndpoint,
  safeFetchJson,
  safeFetchText,
} from "./httpSafe.ts";
import { searchWebRaw, type DriverContext } from "./searchDrivers.ts";

const execFileAsync = promisify(execFile);

const reqStr = (args: Record<string, unknown>, key: string, max = 500): string => {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new PluginDriverError("invalid_input", `Missing required string "${key}".`, 400);
  }
  return v.trim().slice(0, max);
};

// ---------------- Mail/Calendar: Google Workspace ----------------
export async function invokeGoogleWorkspace(
  method: string,
  _args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const tokens = getGoogleTokens("default", ctx.env);
  const connectedServices = Object.keys(tokens);
  if (method === "status") {
    return {
      configured: connectedServices.length > 0,
      connectedServices,
      endpoint: "/api/google",
      source: "google-workspace",
    };
  }
  if (!connectedServices.length) {
    throw new PluginDriverError(
      "not_configured",
      "Google Workspace is not authorized yet. Connect via /api/google OAuth first.",
      401,
    );
  }
  return {
    connectedServices,
    note: "Use /api/google for active OAuth Gmail & Calendar queries.",
    source: "google-workspace",
  };
}

// ---------------- Collaboration: Feishu / WeCom / DingTalk / Notion / Slack-Telegram / Linear ----------------

export function previewWebhookMessage(
  pluginId: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): { webhookUrl: string; title?: string; text: string } {
  const webhookUrl = ctx.secrets.webhookUrl?.trim();
  if (!webhookUrl) {
    throw new PluginDriverError(
      "not_configured",
      `Configure webhookUrl for "${pluginId}" before sending messages.`,
      400,
    );
  }
  const text = reqStr(args, "text", 2000);
  const title = typeof args.title === "string" ? args.title.trim().slice(0, 120) : undefined;
  return { webhookUrl, ...(title ? { title } : {}), text };
}

export async function invokeFeishu(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "send_webhook") {
    const { webhookUrl, title, text } = previewWebhookMessage("feishu", args, ctx);
    await assertSafeExternalUrl(webhookUrl, { env: ctx.env, requireHttps: true });
    if (isOfflinePluginsMode(ctx.env)) {
      return { sent: true, pluginId: "feishu", title, textLength: text.length, offline: true };
    }
    const payload = title
      ? {
          msg_type: "post",
          content: {
            post: {
              zh_cn: {
                title,
                content: [[{ tag: "text", text }]],
              },
            },
          },
        }
      : { msg_type: "text", content: { text } };
    const { data } = await safeFetchJson<Record<string, unknown>>(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return { sent: true, pluginId: "feishu", response: data };
  }

  if (method === "search" || method === "detail") {
    const mcpUrl = typeof ctx.prefs.mcpUrl === "string" ? ctx.prefs.mcpUrl.trim() : "";
    if (!mcpUrl) {
      throw new PluginDriverError(
        "not_configured",
        "Configure Feishu read-only HTTPS MCP URL to run search/detail.",
        400,
      );
    }
    await assertSafeExternalUrl(mcpUrl, { env: ctx.env, requireHttps: true });
    const bearer = ctx.secrets.mcpToken?.trim();
    const { data } = await safeFetchJson<unknown>(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ method, params: args }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return { source: "feishu-mcp", data };
  }

  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on feishu.`, 400);
}

export async function invokeWecomDingtalk(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method !== "send_webhook") {
    throw new PluginDriverError(
      "invalid_input",
      `Unsupported method "${method}" on wecom-dingtalk.`,
      400,
    );
  }
  const { webhookUrl, text } = previewWebhookMessage("wecom-dingtalk", args, ctx);
  await assertSafeExternalUrl(webhookUrl, { env: ctx.env, requireHttps: true });
  if (isOfflinePluginsMode(ctx.env)) {
    return { sent: true, pluginId: "wecom-dingtalk", textLength: text.length, offline: true };
  }
  const payload = { msgtype: "text", text: { content: text } };
  const { data } = await safeFetchJson<Record<string, unknown>>(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: ctx.signal,
    env: ctx.env,
    requireHttps: true,
  });
  return { sent: true, pluginId: "wecom-dingtalk", response: data };
}

export async function invokeNotion(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const token = ctx.secrets.apiKey?.trim() || ctx.secrets.bearerToken?.trim();
  if (!token) {
    throw new PluginDriverError(
      "not_configured",
      "Configure Notion Integration Token before invoking Notion.",
      400,
    );
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    "Notion-Version": "2022-06-28",
    "Content-Type": "application/json",
  };

  if (method === "search") {
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 200) : "";
    const limit =
      typeof args.limit === "number" ? Math.min(20, Math.max(1, Math.trunc(args.limit))) : 10;
    const url = resolvePluginEndpoint(
      "https://api.notion.com/v1/search",
      "/notion/search",
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      results?: Array<{
        id: string;
        object: string;
        url?: string;
        last_edited_time?: string;
        properties?: Record<string, { title?: Array<{ plain_text?: string }> }>;
      }>;
    }>(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query, page_size: limit }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    const items = (data.results ?? []).map((r) => {
      let title = r.id;
      for (const prop of Object.values(r.properties ?? {})) {
        if (Array.isArray(prop?.title) && prop.title.length > 0) {
          title = prop.title.map((t) => t.plain_text ?? "").join("").trim() || r.id;
          break;
        }
      }
      return {
        id: r.id,
        object: r.object,
        title: title.slice(0, 180),
        url: r.url ?? "",
        updatedAt: r.last_edited_time ?? "",
        source: "notion",
      };
    });
    return { query, items, source: "notion" };
  }

  if (method === "detail") {
    const pageId = reqStr(args, "pageId", 80).replace(/[^a-zA-Z0-9-]/g, "");
    if (!pageId) throw new PluginDriverError("invalid_input", "Invalid Notion pageId.", 400);
    const url = resolvePluginEndpoint(
      `https://api.notion.com/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=40`,
      `/notion/blocks?id=${encodeURIComponent(pageId)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      results?: Array<Record<string, unknown>>;
    }>(url, { headers, signal: ctx.signal, env: ctx.env, requireHttps: true });
    const paragraphs: string[] = [];
    for (const block of data.results ?? []) {
      const bType = typeof block.type === "string" ? block.type : "";
      const body = block[bType] as { rich_text?: Array<{ plain_text?: string }> } | undefined;
      if (Array.isArray(body?.rich_text)) {
        const text = body.rich_text.map((r) => r.plain_text ?? "").join("").trim();
        if (text) paragraphs.push(text.slice(0, 800));
      }
    }
    return { pageId, paragraphs, source: "notion" };
  }

  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on notion.`, 400);
}

export async function invokeSlackTelegram(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const provider = ctx.prefs.platform === "telegram" ? "telegram" : "slack";
  if (method === "list_messages") {
    const botToken = ctx.secrets.botToken?.trim();
    if (!botToken) {
      throw new PluginDriverError(
        "not_configured",
        "Configure Bot Token to read Slack/Telegram messages.",
        400,
      );
    }
    if (provider === "telegram") {
      const url = resolvePluginEndpoint(
        `https://api.telegram.org/bot${encodeURIComponent(botToken)}/getUpdates?limit=15`,
        "/telegram/updates",
        ctx.env,
      );
      const { data } = await safeFetchJson<{
        result?: Array<{
          update_id: number;
          message?: { message_id: number; text?: string; date?: number; from?: { username?: string } };
        }>;
      }>(url, { signal: ctx.signal, env: ctx.env, requireHttps: true });
      return {
        platform: "telegram",
        items: (data.result ?? [])
          .filter((u) => u.message?.text)
          .map((u) => ({
            id: String(u.message!.message_id),
            author: u.message!.from?.username ?? "user",
            text: (u.message!.text ?? "").slice(0, 500),
            date: u.message!.date ? new Date(u.message!.date * 1000).toISOString() : "",
          })),
        source: "slack-telegram",
      };
    }
    const channel = reqStr(args, "channel", 64);
    const url = resolvePluginEndpoint(
      `https://slack.com/api/conversations.history?channel=${encodeURIComponent(channel)}&limit=15`,
      `/slack/history?channel=${encodeURIComponent(channel)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      ok?: boolean;
      messages?: Array<{ ts?: string; user?: string; text?: string }>;
    }>(url, {
      headers: { Authorization: `Bearer ${botToken}` },
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return {
      platform: "slack",
      channel,
      items: (data.messages ?? []).map((m) => ({
        id: m.ts ?? "",
        author: m.user ?? "member",
        text: (m.text ?? "").slice(0, 500),
      })),
      source: "slack-telegram",
    };
  }

  if (method === "send_webhook") {
    const { webhookUrl, text } = previewWebhookMessage("slack-telegram", args, ctx);
    await assertSafeExternalUrl(webhookUrl, { env: ctx.env, requireHttps: true });
    const { text: bodyText } = await safeFetchText(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return { sent: true, pluginId: "slack-telegram", response: bodyText.slice(0, 200) };
  }

  throw new PluginDriverError(
    "invalid_input",
    `Unsupported method "${method}" on slack-telegram.`,
    400,
  );
}

export async function invokeLinear(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const apiKey = ctx.secrets.apiKey?.trim();
  if (!apiKey) {
    throw new PluginDriverError(
      "not_configured",
      "Configure Linear Personal API Key before invoking Linear.",
      400,
    );
  }
  const url = resolvePluginEndpoint(
    "https://api.linear.app/graphql",
    "/linear/graphql",
    ctx.env,
  );
  if (method === "search") {
    const limit =
      typeof args.limit === "number" ? Math.min(25, Math.max(1, Math.trunc(args.limit))) : 15;
    const query = `query($first: Int) { issues(first: $first) { nodes { id identifier title priority state { name } assignee { name } url updatedAt } } }`;
    const { data } = await safeFetchJson<{
      data?: { issues?: { nodes?: Array<Record<string, unknown>> } };
    }>(url, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables: { first: limit } }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return {
      items: data.data?.issues?.nodes ?? [],
      source: "linear",
    };
  }
  if (method === "detail") {
    const id = reqStr(args, "id", 80);
    const query = `query($id: String!) { issue(id: $id) { id identifier title description priority state { name } assignee { name } url updatedAt } }`;
    const { data } = await safeFetchJson<{
      data?: { issue?: Record<string, unknown> };
    }>(url, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables: { id } }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return { issue: data.data?.issue ?? null, source: "linear" };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on linear.`, 400);
}

// ---------------- Media & Culture: Bilibili / YouTube / Douban ----------------

export async function invokeBilibili(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 160);
    const limit =
      typeof args.limit === "number" ? Math.min(15, Math.max(1, Math.trunc(args.limit))) : 8;
    const items = await searchWebRaw(`site:bilibili.com/video ${query}`, limit, ctx, "bilibili");
    return { query, items, source: "bilibili" };
  }
  if (method === "detail") {
    const bvid = typeof args.bvid === "string" ? args.bvid.trim() : "";
    if (/^BV[0-9A-Za-z]{8,14}$/.test(bvid)) {
      const url = resolvePluginEndpoint(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
        `/bilibili/view?bvid=${encodeURIComponent(bvid)}`,
        ctx.env,
      );
      const { data } = await safeFetchJson<{
        data?: {
          bvid?: string;
          title?: string;
          desc?: string;
          pic?: string;
          duration?: number;
          owner?: { name?: string };
          stat?: { view?: number; like?: number; coin?: number };
        };
      }>(url, { signal: ctx.signal, env: ctx.env });
      const d = data.data;
      if (d) {
        return {
          bvid: d.bvid ?? bvid,
          title: d.title ?? bvid,
          description: (d.desc ?? "").slice(0, 600),
          author: d.owner?.name ?? "",
          thumbnail: d.pic ?? "",
          durationSeconds: d.duration ?? 0,
          stats: d.stat ?? {},
          url: `https://www.bilibili.com/video/${d.bvid ?? bvid}`,
          source: "bilibili",
        };
      }
    }
    const url = reqStr(args, "url", 1024);
    const res = await safeFetchText(url, { signal: ctx.signal, env: ctx.env });
    const meta = extractOpenGraphMeta(res.text);
    return {
      url: res.finalUrl,
      title: meta["og:title"] || meta.title || res.finalUrl,
      description: meta["og:description"] || meta.description || "",
      thumbnail: meta["og:image"] || "",
      source: "bilibili",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on bilibili.`, 400);
}

export async function invokeYoutube(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 160);
    const limit =
      typeof args.limit === "number" ? Math.min(15, Math.max(1, Math.trunc(args.limit))) : 8;
    const items = await searchWebRaw(`site:youtube.com/watch ${query}`, limit, ctx, "youtube");
    return { query, items, source: "youtube" };
  }
  if (method === "detail") {
    const videoUrl = reqStr(args, "url", 512);
    const oembedUrl = resolvePluginEndpoint(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
      `/youtube/oembed?url=${encodeURIComponent(videoUrl)}`,
      ctx.env,
    );
    const { data } = await safeFetchJson<{
      title?: string;
      author_name?: string;
      author_url?: string;
      thumbnail_url?: string;
      provider_name?: string;
    }>(oembedUrl, { signal: ctx.signal, env: ctx.env });
    return {
      url: videoUrl,
      title: data.title ?? videoUrl,
      author: data.author_name ?? "",
      authorUrl: data.author_url ?? "",
      thumbnail: data.thumbnail_url ?? "",
      source: "youtube",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on youtube.`, 400);
}

export async function invokeDouban(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (method === "search") {
    const query = reqStr(args, "query", 160);
    const category =
      args.category === "book" ? "book.douban.com" : args.category === "music" ? "music.douban.com" : "movie.douban.com";
    const limit =
      typeof args.limit === "number" ? Math.min(15, Math.max(1, Math.trunc(args.limit))) : 8;
    const items = await searchWebRaw(`site:${category} ${query}`, limit, ctx, "douban");
    return { query, category, items, source: "douban" };
  }
  if (method === "detail") {
    const url = reqStr(args, "url", 1024);
    const res = await safeFetchText(url, { signal: ctx.signal, env: ctx.env });
    const meta = extractOpenGraphMeta(res.text);
    const lds = extractJsonLdObjects(res.text);
    const ld = lds[0];
    const agg = ld?.aggregateRating as { ratingValue?: unknown; ratingCount?: unknown } | undefined;
    return {
      url: res.finalUrl,
      title: (typeof ld?.name === "string" ? ld.name : "") || meta["og:title"] || res.finalUrl,
      description:
        (typeof ld?.description === "string" ? ld.description : "") ||
        meta["og:description"] ||
        meta.description ||
        "",
      image: meta["og:image"] || "",
      ...(agg?.ratingValue !== undefined ? { rating: Number(agg.ratingValue) } : {}),
      ...(agg?.ratingCount !== undefined ? { ratingCount: Number(agg.ratingCount) } : {}),
      source: "douban",
    };
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on douban.`, 400);
}

// ---------------- Developer: GitHub (with local `gh auth token` reuse) ----------------

export async function resolveLocalGhCliToken(
  signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const override = env.UNAPP_TEST_GH_TOKEN?.trim();
  if (override) return override;
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token"], {
      timeout: 3_000,
      maxBuffer: 16 * 1024,
      signal,
    });
    const tok = stdout.trim();
    return tok && !/[\r\n\0]/.test(tok) ? tok : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveGitHubPluginToken(
  ctx: DriverContext,
): Promise<{ token?: string; tokenSource: "vault" | "gh-cli" | "env" | "none" }> {
  const vaultTok = ctx.secrets.token?.trim() || ctx.secrets.apiKey?.trim();
  if (vaultTok) return { token: vaultTok, tokenSource: "vault" };
  if (ctx.prefs.useLocalGhCli === true) {
    const ghTok = await resolveLocalGhCliToken(ctx.signal, ctx.env);
    if (ghTok) return { token: ghTok, tokenSource: "gh-cli" };
  }
  const envTok = ctx.env.GITHUB_TOKEN?.trim();
  if (envTok) return { token: envTok, tokenSource: "env" };
  return { tokenSource: "none" };
}

export async function invokeGitHubPlugin(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  const mode =
    isOfflinePluginsMode(ctx.env) || args.mode === "mock" ? "mock" : "live";
  const { token, tokenSource } = await resolveGitHubPluginToken(ctx);
  const apiBase = ctx.env.UNAPP_GITHUB_API_BASE ?? ctx.env.UNAPP_PLUGIN_TEST_BASE_URL;
  const fetchOpts = { apiBase, token, signal: ctx.signal };

  if (method === "search" || method === "search_repos") {
    const query = reqStr(args, "query", 160);
    const limit = typeof args.limit === "number" ? args.limit : 8;
    const res = await searchRepos({ query, limit, mode }, fetchOpts);
    return { ...res, tokenSource };
  }
  if (method === "list_issues") {
    const repo = reqStr(args, "repo", 160);
    const state =
      args.state === "closed" || args.state === "all" ? args.state : "open";
    const limit = typeof args.limit === "number" ? args.limit : 10;
    const res = await listIssues({ repo, state, limit, mode }, fetchOpts);
    return { ...res, tokenSource };
  }
  if (method === "list_prs") {
    const repo = reqStr(args, "repo", 160);
    const state =
      args.state === "closed" || args.state === "all" ? args.state : "open";
    const limit = typeof args.limit === "number" ? args.limit : 10;
    const res = await listPrs({ repo, state, limit, mode }, fetchOpts);
    return { ...res, tokenSource };
  }
  if (method === "detail" || method === "list_issue_comments") {
    const repo = reqStr(args, "repo", 160);
    const issueNumber = Number(args.issueNumber);
    const res = await listIssueComments({ repo, issueNumber, mode }, fetchOpts);
    return { ...res, tokenSource };
  }
  if (method === "comment_issue") {
    const repo = reqStr(args, "repo", 160);
    const issueNumber = Number(args.issueNumber);
    const body = reqStr(args, "body", 4000);
    return await commentIssue({ repo, issueNumber, body, mode }, fetchOpts);
  }
  throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on github.`, 400);
}

export async function previewGitHubComment(
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<Record<string, unknown>> {
  const mode =
    isOfflinePluginsMode(ctx.env) || args.mode === "mock" ? "mock" : "live";
  const { token, tokenSource } = await resolveGitHubPluginToken(ctx);
  const repo = reqStr(args, "repo", 160);
  const issueNumber = Number(args.issueNumber);
  const body = reqStr(args, "body", 4000);
  const preview = previewCommentIssue({ repo, issueNumber, body, mode }, { token });
  return { ...preview, tokenSource };
}

// ---------------- Custom User Plugins ----------------

export async function invokeCustomPlugin(
  plugin: StoredCustomPlugin,
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  await assertSafeExternalUrl(plugin.endpointUrl, {
    env: ctx.env,
    requireHttps: true,
  });
  const bearer = ctx.secrets.bearerToken?.trim();
  const headers: Record<string, string> = bearer
    ? { Authorization: `Bearer ${bearer}` }
    : {};

  if (plugin.kind === "rss") {
    if (method === "read_article" || method === "detail") {
      const targetUrl = reqStr(args, "url", 1024);
      const res = await safeFetchText(targetUrl, { signal: ctx.signal, env: ctx.env });
      return extractArticleFromHtml(res.text, res.finalUrl);
    }
    const res = await safeFetchText(plugin.endpointUrl, {
      headers,
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    const items = parseRssOrAtomFeed(res.text, plugin.id);
    return { pluginId: plugin.id, items };
  }

  if (plugin.kind === "mcp") {
    const { data } = await safeFetchJson<unknown>(plugin.endpointUrl, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: method === "search" ? "tools/list" : "tools/call",
        params: args,
      }),
      signal: ctx.signal,
      env: ctx.env,
      requireHttps: true,
    });
    return { pluginId: plugin.id, kind: "mcp", data };
  }

  // Default: HTTPS read-only JSON endpoint (append optional query string)
  const target = new URL(plugin.endpointUrl);
  if (typeof args.query === "string" && args.query.trim()) {
    target.searchParams.set("q", args.query.trim().slice(0, 200));
  }
  const { data } = await safeFetchJson<unknown>(target.href, {
    headers,
    signal: ctx.signal,
    env: ctx.env,
    requireHttps: true,
  });
  return { pluginId: plugin.id, kind: "json", data };
}
