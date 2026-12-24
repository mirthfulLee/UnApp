import { z } from "zod/v4";
import { requestLanguage } from "./locale.ts";

const pick = (en: string, zh: string) => (requestLanguage() === "zh" ? zh : en);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REPO_PATTERN = /^[a-zA-Z0-9_.-]{1,64}\/[a-zA-Z0-9_.-]{1,100}$/;

export class GitHubMcpError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

type GitHubCommon = {
  number: number;
  title: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  updatedAt: string;
  summary: string;
  url: string;
};
export type GitHubIssue = GitHubCommon & { comments: number };
export type GitHubPr = GitHubCommon & {
  draft: boolean;
  head: string;
  base: string;
};
export type GitHubRepo = {
  fullName: string;
  description: string;
  language: string;
  stars: number;
  forks: number;
  openIssues: number;
  updatedAt: string;
  url: string;
};
export type GitHubComment = {
  id: number;
  author: string;
  body: string;
  createdAt: string;
  url: string;
};
type FetchOpts = {
  apiBase?: string;
  token?: string;
  allowedRepos?: string;
  signal?: AbortSignal;
};
type RepoListArgs = {
  repo: string;
  state?: "open" | "closed" | "all";
  limit?: number;
  mode?: "mock" | "live";
};

const mockCommentStore = new Map<string, GitHubComment[]>();
let nextMockCommentId = 9001;

export function resetMockGitHubComments() {
  mockCommentStore.clear();
  nextMockCommentId = 9001;
}

const mockCommentKey = (repo: string, issueNumber: number) =>
  `${repo.toLowerCase()}#${issueNumber}`;

function assertAllowedLiveRepo(repo: string, rawAllowlist?: string) {
  const value = (
    rawAllowlist !== undefined ? rawAllowlist : process.env.UNAPP_GITHUB_ALLOWED_REPOS
  )?.trim();
  if (!value) return;
  const allowed = value
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length && !allowed.includes(repo.toLowerCase())) {
    throw new GitHubMcpError(
      `Blocked: repository "${repo}" is not in UNAPP_GITHUB_ALLOWED_REPOS.`,
      403,
    );
  }
}

export function resolveGitHubApiBase(
  rawBase = process.env.UNAPP_GITHUB_API_BASE,
): string {
  const value = rawBase?.trim();
  if (!value) return "https://api.github.com";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new GitHubMcpError("Invalid UNAPP_GITHUB_API_BASE URL.");
  }
  const isLoopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback))
    throw new GitHubMcpError(
      "GitHub API base must use HTTPS (or loopback HTTP for local testing).",
    );
  if (parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new GitHubMcpError(
      "GitHub API base must not include credentials, query, or hash.",
    );
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

const cleanText = (raw: unknown, max = 280) =>
  typeof raw === "string"
    ? raw
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
    : "";
const safeGitHubUrl = (raw: unknown, fallback: string) => {
  if (typeof raw !== "string") return fallback;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href.slice(0, 300);
  } catch {
    /* ignore */
  }
  return fallback;
};
const isoDate = (raw: unknown) =>
  typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw)
    ? raw.slice(0, 10)
    : "2026-12-20";
const normalizeLabels = (labels?: Array<string | { name?: string }>) =>
  (labels ?? [])
    .map((l) => cleanText(typeof l === "string" ? l : (l.name ?? ""), 40))
    .filter(Boolean)
    .slice(0, 6);

const STATUS_ERRORS: Record<number, string> = {
  401: "GitHub authentication failed (401). Check GITHUB_TOKEN.",
  404: "GitHub repository or resource not found (404).",
  429: "GitHub API rate limited (429). Retry later.",
};

async function fetchGitHubJson(
  path: string,
  opts: FetchOpts = {},
): Promise<{ data: unknown; authenticated: boolean }> {
  const base = resolveGitHubApiBase(opts.apiBase);
  const token =
    (opts.token !== undefined ? opts.token : process.env.GITHUB_TOKEN)?.trim() ||
    undefined;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "UnApp-MCP-GitHub/1.0 (read-only)",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const timeout = AbortSignal.timeout(9000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(base + path, {
      method: "GET",
      headers,
      redirect: "error",
      credentials: "omit",
      signal,
    });
  } catch {
    throw new GitHubMcpError("Unable to reach GitHub API.");
  }
  if (!res.ok) {
    if (res.status === 403) {
      throw new GitHubMcpError(
        res.headers.get("x-ratelimit-remaining") === "0"
          ? "GitHub API rate limit exceeded (403). Configure GITHUB_TOKEN or retry later."
          : "GitHub API access forbidden (403).",
        403,
      );
    }
    throw new GitHubMcpError(
      STATUS_ERRORS[res.status] ?? `GitHub API request failed (HTTP ${res.status}).`,
      res.status,
    );
  }
  if (!res.body) throw new GitHubMcpError("Empty response body from GitHub API.");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new GitHubMcpError("GitHub API response exceeded size limit.");
    }
    chunks.push(value);
  }
  try {
    return {
      data: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      authenticated: Boolean(token),
    };
  } catch {
    throw new GitHubMcpError("Invalid JSON response from GitHub API.");
  }
}

const rawBase = {
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(["open", "closed"]).optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
  labels: z
    .array(z.union([z.string(), z.object({ name: z.string().optional() })]))
    .optional(),
  updated_at: z.string().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string().optional(),
};
const rawIssueSchema = z.object({
  ...rawBase,
  comments: z.number().int().nonnegative().optional(),
  pull_request: z.unknown().optional(),
});
const rawPrSchema = z.object({
  ...rawBase,
  draft: z.boolean().optional(),
  head: z.object({ ref: z.string().optional() }).optional(),
  base: z.object({ ref: z.string().optional() }).optional(),
});
const rawRepoSearchSchema = z.object({
  items: z.array(
    z.object({
      full_name: z.string(),
      description: z.string().nullable().optional(),
      language: z.string().nullable().optional(),
      stargazers_count: z.number().int().nonnegative().optional(),
      forks_count: z.number().int().nonnegative().optional(),
      open_issues_count: z.number().int().nonnegative().optional(),
      updated_at: z.string().optional(),
      html_url: z.string().optional(),
    }),
  ),
});

const MOCK_ISSUES = [
  "142|open|lin-chen|security,priority:high,mcp|6|2026-12-20|Enforce symlink-escape and sensitive-file guards in local-files MCP|支持 local-files MCP 符号链接逃逸拦截与只读摘录|Use realpath verification to block .. traversal, symlink escapes, and .env/*.key/.git reads.|通过 realpath 校验拦截 .. 路径穿越、symlink 越界以及 .env/*.key/.git 敏感文件读取。",
  "138|open|zhou-lan|streaming,ux,priority:high|4|2026-12-19|Protect active filters and form drafts during streaming Op Patch growth|流式 Op Patch 生长期间保护用户正在编辑的筛选与表单草稿|Track dirty fields via DirtyStateTracker so incoming stream ops never clobber user input.|使用 DirtyStateTracker 记录用户字段，确保流式补丁不回滚或覆盖草稿。",
  "131|open|xia-qing|core,storage|3|2026-12-18|Verify SQLite persistence and Pins under ?extensions=none pure Core mode|?extensions=none 纯净 Core 模式下验证 SQLite 持久化与 Pin|Keep classic archetypes, Pins, and SQLite reads/writes working with zero extensions loaded.|在不加载 Soul 与 Multi-PA 扩展时，保持经典骨架、Pin 与 SQLite 读写完整可用。",
  "124|closed|alex-wu|navigation,done|5|2026-12-17|Wire on-demand dynamic comparison slot into Explore compare modal and view|经典骨架 Explore 多选对比抽屉接入按需动态分析槽位|Hydrate instant W2 Dataset comparison and stream isolated analysis with clean abort on close.|对比弹窗即时读取本地 W2 Dataset，并可按需触发隔离流式分析，关闭即中止。",
];
const MOCK_PRS = [
  "209|open|0|lin-chen|mcp,priority:high|feat/w6-mcp-connectors|2026-12-20|feat(mcp): add controlled read-only local-files and github connectors|feat(mcp): 新增受控只读 local-files 与 github 连接器|Integrate with MCP Host grants, hydrate classic archetypes via W2 Datasets, and clear on revoke.|接入 MCP Host 授权/撤销体系，结果经 W2 Dataset 注水到经典骨架，撤销立即清空。",
  "205|open|1|zhou-lan|showcase,ux|feat/w6-showcase|2026-12-20|feat(showcase): lazy-loaded 1-minute zero-config paradigm tour|feat(showcase): 1 分钟零配置范式展示闭环（懒加载）|Keep the blank intent-first home clean while exposing a lazy-loaded 5-pillar tour.|保持空白意图首页克制，通过命令面板与顶部入口懒加载五大范式体验。",
  "198|closed|0|xia-qing|navigation,merged|feat/w5-navigation|2026-12-19|feat(navigation): declarative multi-view navigation and controlled overlays|feat(navigation): 声明式多视图导航与受控抽屉/弹窗|Support breadcrumb back with view state restoration, cross-app jumps, and dynamic sub-surfaces.|支持面包屑返回恢复视图状态、跨应用跳转以及按需局部流式子视图。",
  "192|open|0|alex-wu|docs|docs/w6-open-source|2026-12-20|docs: open-source bilingual README and MCP connector guides|docs: 开源级双语 README 与 MCP 连接器指南|Refresh English and Chinese docs with Mermaid architecture diagram and zero dead links.|统一英中双语文档与 Mermaid 架构图，零死链且移除全部旧 CopilotKit 说明。",
];
const MOCK_REPOS = [
  "unapp-dev/unapp|4280|312|14|2026-12-20|MIT-licensed intent-first malleable UI runtime with classic archetypes, datasets, streaming ops, and MCP.|MIT 许可的意图驱动可塑性 UI 运行时：经典骨架 + 数据视图分离 + 流式 Op Patch + 受控 MCP",
  "ag-ui-protocol/ag-ui|8910|640|37|2026-12-19|Lightweight Agent-User interaction protocol and streaming state subscription spec.|轻量级 Agent-User 交互协议与流式状态订阅规范",
  "modelcontextprotocol/typescript-sdk|11420|1290|82|2026-12-18|Official TypeScript SDK for Model Context Protocol (stdio and Streamable HTTP).|Model Context Protocol 官方 TypeScript SDK（stdio 与 Streamable HTTP）",
];

function parseRepoArgs(args: RepoListArgs) {
  const repo = args.repo.trim();
  if (!REPO_PATTERN.test(repo))
    throw new GitHubMcpError("Invalid repository format. Expected owner/name.");
  return {
    repo,
    state: args.state ?? "open",
    limit: Math.min(30, Math.max(1, args.limit ?? 10)),
    mode: args.mode ?? "mock",
  };
}

const mapCommon = (
  i: z.infer<typeof rawIssueSchema> | z.infer<typeof rawPrSchema>,
  repo: string,
  segment: "issues" | "pull",
): GitHubCommon => ({
  number: i.number,
  title: cleanText(i.title, 180) || `#${i.number}`,
  state: i.state === "closed" ? "closed" : "open",
  author: cleanText(i.user?.login ?? "unknown", 60) || "unknown",
  labels: normalizeLabels(i.labels),
  updatedAt: isoDate(i.updated_at),
  summary: cleanText(i.body ?? "", 240) || cleanText(i.title, 180),
  url: safeGitHubUrl(i.html_url, `https://github.com/${repo}/${segment}/${i.number}`),
});

export async function listIssues(args: RepoListArgs, opts: FetchOpts = {}) {
  const { repo, state, limit, mode } = parseRepoArgs(args);
  if (mode === "mock") {
    const items: GitHubIssue[] = MOCK_ISSUES.map((row) => {
      const [num, st, author, labels, comments, updatedAt, en, zh, sEn, sZh] =
        row.split("|");
      const issueNum = Number(num);
      const extraComments = mockCommentStore.get(mockCommentKey(repo, issueNum))?.length ?? 0;
      return {
        number: issueNum,
        title: pick(en, zh),
        state: st as "open" | "closed",
        author,
        labels: labels.split(","),
        comments: Number(comments) + extraComments,
        updatedAt,
        summary: pick(sEn, sZh),
        url: `https://github.com/${repo}/issues/${num}`,
      };
    })
      .filter((i) => state === "all" || i.state === state)
      .slice(0, limit);
    return { repo, mode: "mock" as const, authenticated: false, items };
  }
  const [owner, name] = repo.split("/");
  const { data, authenticated } = await fetchGitHubJson(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues?state=${state}&per_page=${Math.min(50, limit * 2)}`,
    opts,
  );
  const parsed = z.array(rawIssueSchema).safeParse(data);
  if (!parsed.success)
    throw new GitHubMcpError("GitHub API returned an unexpected issues payload.");
  const items: GitHubIssue[] = parsed.data
    .filter((i) => !i.pull_request)
    .slice(0, limit)
    .map((i) => ({
      ...mapCommon(i, repo, "issues"),
      comments: i.comments ?? 0,
    }));
  return { repo, mode: "live" as const, authenticated, items };
}

export async function listPrs(args: RepoListArgs, opts: FetchOpts = {}) {
  const { repo, state, limit, mode } = parseRepoArgs(args);
  if (mode === "mock") {
    const items: GitHubPr[] = MOCK_PRS.map((row) => {
      const [num, st, draft, author, labels, head, updatedAt, en, zh, sEn, sZh] =
        row.split("|");
      return {
        number: Number(num),
        title: pick(en, zh),
        state: st as "open" | "closed",
        draft: draft === "1",
        author,
        labels: labels.split(","),
        head,
        base: "main",
        updatedAt,
        summary: pick(sEn, sZh),
        url: `https://github.com/${repo}/pull/${num}`,
      };
    })
      .filter((i) => state === "all" || i.state === state)
      .slice(0, limit);
    return { repo, mode: "mock" as const, authenticated: false, items };
  }
  const [owner, name] = repo.split("/");
  const { data, authenticated } = await fetchGitHubJson(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=${state}&per_page=${limit}`,
    opts,
  );
  const parsed = z.array(rawPrSchema).safeParse(data);
  if (!parsed.success)
    throw new GitHubMcpError("GitHub API returned an unexpected pull requests payload.");
  const items: GitHubPr[] = parsed.data.slice(0, limit).map((i) => ({
    ...mapCommon(i, repo, "pull"),
    draft: Boolean(i.draft),
    head: cleanText(i.head?.ref ?? "", 80),
    base: cleanText(i.base?.ref ?? "main", 80) || "main",
  }));
  return { repo, mode: "live" as const, authenticated, items };
}

export async function searchRepos(
  args: { query: string; limit?: number; mode?: "mock" | "live" },
  opts: FetchOpts = {},
) {
  const query = args.query.trim();
  if (!query) throw new GitHubMcpError("Search query is required.");
  const limit = Math.min(20, Math.max(1, args.limit ?? 8));
  if ((args.mode ?? "mock") === "mock") {
    const all: GitHubRepo[] = MOCK_REPOS.map((row) => {
      const [fullName, stars, forks, openIssues, updatedAt, en, zh] = row.split("|");
      return {
        fullName,
        description: pick(en, zh),
        language: "TypeScript",
        stars: Number(stars),
        forks: Number(forks),
        openIssues: Number(openIssues),
        updatedAt,
        url: `https://github.com/${fullName}`,
      };
    });
    const q = query.toLowerCase();
    const filtered = all.filter((r) =>
      `${r.fullName} ${r.description} ${r.language}`.toLowerCase().includes(q),
    );
    return {
      query,
      mode: "mock" as const,
      authenticated: false,
      items: (filtered.length ? filtered : all).slice(0, limit),
    };
  }
  const { data, authenticated } = await fetchGitHubJson(
    `/search/repositories?q=${encodeURIComponent(query)}&per_page=${limit}&sort=stars`,
    opts,
  );
  const parsed = rawRepoSearchSchema.safeParse(data);
  if (!parsed.success)
    throw new GitHubMcpError("GitHub API returned an unexpected search payload.");
  const items: GitHubRepo[] = parsed.data.items.slice(0, limit).map((i) => ({
    fullName: cleanText(i.full_name, 120),
    description: cleanText(i.description ?? "", 240),
    language: cleanText(i.language ?? "Unknown", 40) || "Unknown",
    stars: i.stargazers_count ?? 0,
    forks: i.forks_count ?? 0,
    openIssues: i.open_issues_count ?? 0,
    updatedAt: isoDate(i.updated_at),
    url: safeGitHubUrl(i.html_url, `https://github.com/${i.full_name}`),
  }));
  return { query, mode: "live" as const, authenticated, items };
}

const rawCommentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
  created_at: z.string().optional(),
  html_url: z.string().optional(),
});

function validateCommentInput(args: {
  repo: string;
  issueNumber: number;
  body: string;
  mode?: "mock" | "live";
}) {
  const repo = args.repo.trim();
  if (!REPO_PATTERN.test(repo)) {
    throw new GitHubMcpError("Invalid repository format. Expected owner/name.");
  }
  if (
    !Number.isInteger(args.issueNumber) ||
    args.issueNumber < 1 ||
    args.issueNumber > 1_000_000
  ) {
    throw new GitHubMcpError("Invalid issue or PR number.");
  }
  const body = args.body.trim();
  if (!body) throw new GitHubMcpError("Comment body cannot be empty.");
  if (body.includes("\0") || body.length > 4000) {
    throw new GitHubMcpError("Comment body contains invalid characters or exceeds 4000 chars.");
  }
  const mode = args.mode ?? "mock";
  return { repo, issueNumber: args.issueNumber, body, mode };
}

export async function listIssueComments(
  args: {
    repo: string;
    issueNumber: number;
    limit?: number;
    mode?: "mock" | "live";
  },
  opts: FetchOpts = {},
) {
  const repo = args.repo.trim();
  if (!REPO_PATTERN.test(repo)) {
    throw new GitHubMcpError("Invalid repository format. Expected owner/name.");
  }
  if (
    !Number.isInteger(args.issueNumber) ||
    args.issueNumber < 1 ||
    args.issueNumber > 1_000_000
  ) {
    throw new GitHubMcpError("Invalid issue or PR number.");
  }
  const limit = Math.min(30, Math.max(1, args.limit ?? 15));
  const mode = args.mode ?? "mock";
  if (mode === "mock") {
    const items = (mockCommentStore.get(mockCommentKey(repo, args.issueNumber)) ?? []).slice(
      -limit,
    );
    return {
      repo,
      issueNumber: args.issueNumber,
      mode: "mock" as const,
      authenticated: false,
      items,
    };
  }
  const [owner, name] = repo.split("/");
  const { data, authenticated } = await fetchGitHubJson(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${args.issueNumber}/comments?per_page=${limit}`,
    opts,
  );
  const parsed = z.array(rawCommentSchema).safeParse(data);
  if (!parsed.success) {
    throw new GitHubMcpError("GitHub API returned an unexpected comments payload.");
  }
  const items: GitHubComment[] = parsed.data.slice(0, limit).map((c) => ({
    id: c.id,
    author: cleanText(c.user?.login ?? "unknown", 60) || "unknown",
    body: (c.body ?? "").trim().slice(0, 4000),
    createdAt: isoDate(c.created_at),
    url: safeGitHubUrl(
      c.html_url,
      `https://github.com/${repo}/issues/${args.issueNumber}#issuecomment-${c.id}`,
    ),
  }));
  return {
    repo,
    issueNumber: args.issueNumber,
    mode: "live" as const,
    authenticated,
    items,
  };
}

export function previewCommentIssue(
  args: {
    repo: string;
    issueNumber: number;
    body: string;
    mode?: "mock" | "live";
  },
  opts: FetchOpts = {},
) {
  const { repo, issueNumber, body, mode } = validateCommentInput(args);
  const token =
    (opts.token !== undefined ? opts.token : process.env.GITHUB_TOKEN)?.trim() ||
    undefined;
  if (mode === "live") {
    if (!token) {
      throw new GitHubMcpError(
        "Live GitHub comments require GITHUB_TOKEN to be configured on the host.",
        401,
      );
    }
    assertAllowedLiveRepo(repo, opts.allowedRepos);
  }
  return {
    repo,
    issueNumber,
    mode,
    authenticated: mode === "live" && Boolean(token),
    bodyPreview: body.slice(0, 2000),
    bytes: Buffer.byteLength(body, "utf8"),
  };
}

export async function commentIssue(
  args: {
    repo: string;
    issueNumber: number;
    body: string;
    mode?: "mock" | "live";
  },
  opts: FetchOpts = {},
) {
  const { repo, issueNumber, body, mode } = validateCommentInput(args);
  if (mode === "mock") {
    const key = mockCommentKey(repo, issueNumber);
    const list = mockCommentStore.get(key) ?? [];
    const commentId = nextMockCommentId++;
    const createdAt = new Date().toISOString();
    const entry: GitHubComment = {
      id: commentId,
      author: "local-user",
      body,
      createdAt,
      url: `https://github.com/${repo}/issues/${issueNumber}#issuecomment-${commentId}`,
    };
    list.push(entry);
    mockCommentStore.set(key, list);
    return {
      status: "commented" as const,
      mode: "mock" as const,
      repo,
      issueNumber,
      commentId,
      author: entry.author,
      body: entry.body,
      createdAt,
      url: entry.url,
      totalComments: list.length,
    };
  }
  const token =
    (opts.token !== undefined ? opts.token : process.env.GITHUB_TOKEN)?.trim() ||
    undefined;
  if (!token) {
    throw new GitHubMcpError(
      "Live GitHub comments require GITHUB_TOKEN to be configured on the host.",
      401,
    );
  }
  assertAllowedLiveRepo(repo, opts.allowedRepos);
  const base = resolveGitHubApiBase(opts.apiBase);
  const [owner, name] = repo.split("/");
  const timeout = AbortSignal.timeout(9000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(
      `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "UnApp-MCP-GitHub/1.0 (controlled-write)",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ body }),
        redirect: "error",
        credentials: "omit",
        signal,
      },
    );
  } catch {
    throw new GitHubMcpError("Unable to reach GitHub API.");
  }
  if (!res.ok) {
    if (res.status === 403) {
      throw new GitHubMcpError(
        res.headers.get("x-ratelimit-remaining") === "0"
          ? "GitHub API rate limit exceeded (403). Retry later."
          : "GitHub API access forbidden (403).",
        403,
      );
    }
    throw new GitHubMcpError(
      STATUS_ERRORS[res.status] ?? `GitHub API comment failed (HTTP ${res.status}).`,
      res.status,
    );
  }
  const raw = await res.json().catch(() => {
    throw new GitHubMcpError("Invalid JSON response from GitHub API.");
  });
  const parsed = rawCommentSchema.safeParse(raw);
  if (!parsed.success) {
    throw new GitHubMcpError("GitHub API returned an unexpected comment response.");
  }
  const c = parsed.data;
  return {
    status: "commented" as const,
    mode: "live" as const,
    repo,
    issueNumber,
    commentId: c.id,
    author: cleanText(c.user?.login ?? "authenticated-user", 60) || "authenticated-user",
    body: (c.body ?? body).trim().slice(0, 4000),
    createdAt: c.created_at ? c.created_at.slice(0, 32) : new Date().toISOString(),
    url: safeGitHubUrl(
      c.html_url,
      `https://github.com/${repo}/issues/${issueNumber}#issuecomment-${c.id}`,
    ),
    totalComments: 1,
  };
}
