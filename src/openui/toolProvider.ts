import { invokeZeroTokenPlugin } from "../pluginClient.ts";

export type OpenUIToolFn = (args: Record<string, unknown>) => Promise<unknown>;

/**
 * Builds the safe, strictly read-only `toolProvider` passed to OpenUI `<Renderer>`
 * so `Query(...)` programs (including pinned tasks on reopen) can fetch/refresh live
 * plugin data with zero LLM tokens.
 */
export function createUnAppToolProvider(): Record<string, OpenUIToolFn> {
  return {
    async weather(args) {
      const location = String(args.location ?? args.city ?? "").trim();
      if (!location) return { location: "", summary: "", days: [] };
      const days =
        typeof args.days === "number" && Number.isFinite(args.days)
          ? Math.max(1, Math.min(7, Math.round(args.days)))
          : 3;
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "weather",
        "forecast",
        { location, days },
      );
      if (!res.ok) throw new Error(res.error || "Weather unavailable");
      return res.data;
    },

    async web_search(args) {
      const query = String(args.query ?? args.q ?? "").trim();
      if (!query) return { query: "", items: [] };
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(12, Math.round(args.limit)))
          : 6;
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "web-search",
        "search",
        { query, limit },
      );
      if (!res.ok) throw new Error(res.error || "Web search unavailable");
      return res.data;
    },

    async github(args) {
      const query = String(args.query ?? args.q ?? "").trim();
      const repo = String(args.repo ?? "").trim();
      const kind = String(args.kind ?? "repos").trim();
      const method =
        kind === "issues"
          ? "list_issues"
          : kind === "prs"
            ? "list_prs"
            : "search_repos";
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "github",
        method,
        {
          ...(query ? { query } : {}),
          ...(repo ? { repo } : {}),
        },
      );
      if (!res.ok) throw new Error(res.error || "GitHub lookup unavailable");
      return res.data;
    },

    async local_files(args) {
      const query = String(args.query ?? "").trim();
      const path = String(args.path ?? "").trim();
      const res = await invokeZeroTokenPlugin<Record<string, unknown>>(
        "local-files",
        "list_files",
        {
          ...(query ? { query } : {}),
          ...(path ? { path } : {}),
        },
      );
      if (!res.ok) throw new Error(res.error || "Local files lookup unavailable");
      return res.data;
    },
  };
}
