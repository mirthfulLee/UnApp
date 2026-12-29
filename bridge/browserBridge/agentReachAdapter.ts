import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  AgentReachChannelHealth,
  AgentReachChannelStatus,
  AgentReachDoctorReport,
  AgentReachInstallGuide,
  AppContentItem,
  AppContentReadResult,
  BrowserAppPlatform,
} from "./types.ts";
import { inferPlatformFromUrl } from "./safetyGuards.ts";

const execFileAsync = promisify(execFile);

export type CliCommandResult = {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
};

export type CliCommandRunner = (
  command: string,
  args: readonly string[],
  opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<CliCommandResult>;

export type AgentReachAdapterOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSyncImpl?: (path: string) => boolean;
  runCommand?: CliCommandRunner;
  cacheTtlMs?: number;
};

export const AGENT_REACH_INSTALL_GUIDE: Readonly<AgentReachInstallGuide> =
  Object.freeze({
    summary:
      "Install open-source Agent-Reach (MIT) for fast read-only CLI extraction across Xiaohongshu, Bilibili, YouTube, Reddit, X/Twitter, Weibo, V2EX, GitHub, and RSS.",
    summaryZh:
      "安装开源 Agent-Reach（MIT 协议）即可获得小红书、B站、YouTube、Reddit、X/Twitter、微博、V2EX、GitHub 与 RSS 的高速只读快检能力；未安装时 UnApp 会自动降级到有状态浏览器桥接层。",
    commands: [
      "pip install https://github.com/Panniantong/Agent-Reach/archive/main.zip",
      "agent-reach install --env=auto",
      "agent-reach doctor",
    ],
    homepage: "https://github.com/Panniantong/Agent-Reach",
    license: "MIT",
  });

const KNOWN_DOCTOR_PLATFORMS: readonly {
  platform: BrowserAppPlatform;
  aliases: readonly RegExp[];
  requiresLogin?: boolean;
}[] = [
  {
    platform: "xiaohongshu",
    aliases: [/\bxiaohongshu\b/i, /\bxhs\b/i, /小红书/],
    requiresLogin: true,
  },
  {
    platform: "bilibili",
    aliases: [/\bbilibili\b/i, /\bb站\b/i, /哔哩哔哩/],
  },
  {
    platform: "youtube",
    aliases: [/\byoutube\b/i, /\byt\b/i],
  },
  {
    platform: "reddit",
    aliases: [/\breddit\b/i],
  },
  {
    platform: "x",
    aliases: [/\btwitter\b/i, /\bx\s*\/\s*twitter\b/i, /^x(?:\s|$|\()/i, /\bx\.com\b/i],
    requiresLogin: true,
  },
  {
    platform: "weibo",
    aliases: [/\bweibo\b/i, /微博/],
    requiresLogin: true,
  },
  {
    platform: "v2ex",
    aliases: [/\bv2ex\b/i],
  },
  {
    platform: "github",
    aliases: [/\bgithub\b/i],
  },
  {
    platform: "rss",
    aliases: [/\brss\b/i, /\batom\b/i, /\bfeed\b/i],
  },
  {
    platform: "taobao",
    aliases: [/\btaobao\b/i, /淘宝/],
    requiresLogin: true,
  },
  {
    platform: "jd",
    aliases: [/\bjd\b/i, /京东/],
    requiresLogin: true,
  },
];

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<CliCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      timeout: opts?.timeoutMs ?? 15_000,
      env: opts?.env ?? process.env,
      maxBuffer: 4 * 1024 * 1024,
      signal: opts?.signal,
    });
    return {
      ok: true,
      exitCode: 0,
      stdout: String(stdout ?? ""),
      stderr: String(stderr ?? ""),
    };
  } catch (err: unknown) {
    const e = err as {
      code?: string | number;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    return {
      ok: false,
      exitCode: typeof e.code === "number" ? e.code : 1,
      errorCode: typeof e.code === "string" ? e.code : undefined,
      stdout: String(e.stdout ?? ""),
      stderr: String(e.stderr ?? e.message ?? ""),
    };
  }
}

export function normalizeAgentReachPlatform(
  rawName: string,
): BrowserAppPlatform | null {
  const cleaned = rawName.trim();
  if (!cleaned) return null;
  for (const entry of KNOWN_DOCTOR_PLATFORMS) {
    if (entry.aliases.some((re) => re.test(cleaned))) {
      return entry.platform;
    }
  }
  return null;
}

function classifyStatusFromText(raw: string): AgentReachChannelStatus {
  const s = raw.trim();
  if (
    /[⚠️🟡⏳]/.test(s) ||
    /\b(?:warn(?:ing)?|not[-_\s]+configured|not[-_\s]+ready|unconfigured|needs?[-_\s]+(?:auth|cookie|login|setup)|cookie[-_\s]+missing|missing[-_\s]+cookie|partial|optional)\b/i.test(
      s,
    ) ||
    /未配置|未登录|需登录|需要\s*cookie|缺少\s*cookie|待配置|部分可用/.test(s)
  ) {
    return "not_configured";
  }
  if (
    /[❌✖🔴]/.test(s) ||
    /\b(?:fail(?:ed)?|error|broken|unavailable|not[-_\s]+installed|missing)\b/i.test(
      s,
    ) ||
    /不可用|未安装|失败|错误/.test(s)
  ) {
    return "unavailable";
  }
  if (
    /[✅✔🟢]/.test(s) ||
    /\b(?:ok|ready|available|healthy|connected|configured|installed|pass(?:ed)?|working)\b/i.test(
      s,
    ) ||
    /已就绪|可用|正常|已配置/.test(s)
  ) {
    return "ready";
  }
  return "not_configured";
}

/**
 * Parses `agent-reach doctor` stdout (either structured JSON or human-readable
 * emoji/table/colon CLI output) into normalized per-platform health records.
 */
export function parseAgentReachDoctorOutput(
  output: string,
): Record<string, AgentReachChannelHealth> {
  const channels: Record<string, AgentReachChannelHealth> = {};
  const trimmed = output.trim();
  if (!trimmed) return channels;

  // Attempt JSON parsing first (supports future/custom `--json` outputs)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).channels)
          ? ((parsed as Record<string, unknown>).channels as unknown[])
          : parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).channels && typeof (parsed as Record<string, unknown>).channels === "object"
            ? Object.entries(
                (parsed as Record<string, unknown>).channels as Record<string, unknown>,
              ).map(([name, val]) =>
                typeof val === "object" && val !== null
                  ? { name, ...(val as Record<string, unknown>) }
                  : { name, status: String(val) },
              )
            : [];

      for (const entry of list) {
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const rawName = String(
          rec.platform ?? rec.channel ?? rec.name ?? "",
        ).trim();
        if (!rawName) continue;
        const normalized = normalizeAgentReachPlatform(rawName) ?? rawName.toLowerCase();
        const rawStatus = String(
          rec.status ?? (rec.ready === true ? "ready" : rec.ok === true ? "ready" : "unavailable"),
        );
        const detail = typeof rec.detail === "string"
          ? rec.detail
          : typeof rec.message === "string"
            ? rec.message
            : undefined;
        channels[normalized] = {
          platform: normalized,
          rawName,
          status: classifyStatusFromText(`${rawStatus} ${detail ?? ""}`),
          ...(detail ? { detail } : {}),
          ...(typeof rec.authHint === "string" ? { authHint: rec.authHint } : {}),
        };
      }
      if (Object.keys(channels).length > 0) {
        return channels;
      }
    } catch {
      // Fall through to text parser
    }
  }

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[-=─━+]+$/.test(line)) continue;
    // Strip ANSI escape codes if any
    const clean = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
    if (!clean) continue;

    for (const known of KNOWN_DOCTOR_PLATFORMS) {
      // Look for line mentioning this platform before or after status indicator
      const matchedAlias = known.aliases.some((re) => re.test(clean));
      if (!matchedAlias) continue;

      // Avoid matching generic summary lines like "Install guide for xiaohongshu, bilibili..."
      const platformMatchesCount = KNOWN_DOCTOR_PLATFORMS.filter((p) =>
        p.aliases.some((re) => re.test(clean)),
      ).length;
      if (platformMatchesCount > 2) continue;

      const status = classifyStatusFromText(clean);
      const detailMatch = clean.split(/[:：—–-]\s*/).slice(1).join(" - ").trim();
      const authHint =
        status !== "ready" &&
        (/cookie|login|token|auth|登录|扫码/i.test(clean) || known.requiresLogin)
          ? "Configure cookies/auth in Agent-Reach or let UnApp automatically fall back to Authenticated Browser Bridge."
          : undefined;

      channels[known.platform] = {
        platform: known.platform,
        rawName: known.platform,
        status,
        detail: detailMatch || clean,
        ...(known.requiresLogin ? { requiresLogin: true } : {}),
        ...(authHint ? { authHint } : {}),
      };
    }
  }

  return channels;
}

function assertSafeExternalHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}".`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  ) {
    throw new Error("Blocked: loopback/local host URLs are not allowed for external content reads.");
  }
  return parsed;
}

function parseSearchOutputItems(
  rawStdout: string,
  platform: BrowserAppPlatform,
  limit: number,
): AppContentItem[] {
  const trimmed = rawStdout.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
          ? ((parsed as Record<string, unknown>).items ??
            (parsed as Record<string, unknown>).results ??
            (parsed as Record<string, unknown>).notes ??
            (parsed as Record<string, unknown>).data ??
            [])
          : [];
      if (Array.isArray(arr)) {
        return arr.slice(0, limit).map((item, idx) => {
          const rec = (item && typeof item === "object"
            ? item
            : {}) as Record<string, unknown>;
          const url = String(rec.url ?? rec.link ?? "").trim();
          const title = String(rec.title ?? rec.name ?? `Result ${idx + 1}`).trim();
          const summary = String(
            rec.summary ?? rec.snippet ?? rec.description ?? rec.content ?? "",
          )
            .trim()
            .slice(0, 600);
          const likes = Number(rec.likes ?? rec.like_count ?? (rec.metrics as Record<string, unknown> | undefined)?.likes);
          const collects = Number(rec.collects ?? rec.collect_count ?? (rec.metrics as Record<string, unknown> | undefined)?.collects);
          const comments = Number(rec.comments ?? rec.comment_count ?? (rec.metrics as Record<string, unknown> | undefined)?.comments);
          const views = Number(rec.views ?? rec.view_count ?? (rec.metrics as Record<string, unknown> | undefined)?.views);
          const metrics = {
            ...(Number.isFinite(likes) ? { likes } : {}),
            ...(Number.isFinite(collects) ? { collects } : {}),
            ...(Number.isFinite(comments) ? { comments } : {}),
            ...(Number.isFinite(views) ? { views } : {}),
          };
          return {
            id: String(rec.id ?? rec.noteId ?? `ar:${platform}:${idx}`),
            platform,
            url,
            title,
            ...(typeof rec.author === "string" && rec.author.trim()
              ? { author: rec.author.trim() }
              : {}),
            summary,
            ...(typeof rec.coverUrl === "string" || typeof rec.cover === "string"
              ? { coverUrl: String(rec.coverUrl ?? rec.cover) }
              : {}),
            ...(typeof rec.publishedAt === "string"
              ? { publishedAt: rec.publishedAt }
              : {}),
            ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
            source: "agent-reach" as const,
          };
        });
      }
    } catch {
      // Fallback to text/markdown parsing
    }
  }

  // Parse markdown bullet / numbered lines like "1. [Title](https://...) - summary"
  const items: AppContentItem[] = [];
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length && items.length < limit; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const mdMatch = /\[([^\]]{2,200})\]\((https?:\/\/[^\s)]+)\)(?:\s*[-–—:]\s*(.*))?/.exec(
      line,
    );
    if (mdMatch) {
      items.push({
        id: `ar:${platform}:${items.length}`,
        platform,
        title: mdMatch[1].trim(),
        url: mdMatch[2].trim(),
        summary: (mdMatch[3] ?? "").trim(),
        source: "agent-reach",
      });
      continue;
    }
    const urlMatch = /(https?:\/\/\S+)/.exec(line);
    if (urlMatch) {
      const url = urlMatch[1].replace(/[),.;]+$/, "");
      const title =
        line
          .replace(urlMatch[0], "")
          .replace(/^[\d.\-*•\s]+/, "")
          .trim() || url;
      items.push({
        id: `ar:${platform}:${items.length}`,
        platform,
        title,
        url,
        summary: title,
        source: "agent-reach",
      });
    }
  }
  return items;
}

export class AgentReachAdapter {
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly existsFn: (path: string) => boolean;
  private readonly runCmd: CliCommandRunner;
  private readonly cacheTtlMs: number;
  private cachedDoctor: { report: AgentReachDoctorReport; expiresAt: number } | null =
    null;

  constructor(opts: AgentReachAdapterOptions = {}) {
    this.env = opts.env ?? process.env;
    this.platform = opts.platform ?? process.platform;
    this.existsFn = opts.existsSyncImpl ?? existsSync;
    this.runCmd = opts.runCommand ?? defaultRunCommand;
    this.cacheTtlMs = opts.cacheTtlMs ?? 60_000;
  }

  /**
   * Probes local machine for the `agent-reach` CLI executable without throwing.
   */
  async detectBinary(signal?: AbortSignal): Promise<string | null> {
    const envBin = this.env.UNAPP_AGENT_REACH_BIN?.trim();
    if (envBin && this.existsFn(envBin)) {
      return envBin;
    }

    const locator = this.platform === "win32" ? "where" : "which";
    const located = await this.runCmd(locator, ["agent-reach"], {
      timeoutMs: 3000,
      env: this.env,
      signal,
    });
    if (located.ok) {
      const firstLine = located.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      if (firstLine) return firstLine;
    }

    const home = this.env.HOME?.trim() || this.env.USERPROFILE?.trim() || homedir();
    const candidates =
      this.platform === "win32"
        ? [
            join(home, ".local", "bin", "agent-reach.exe"),
            join(home, "AppData", "Local", "Programs", "Python", "Scripts", "agent-reach.exe"),
            join(home, ".uv", "tools", "agent-reach", "Scripts", "agent-reach.exe"),
          ]
        : [
            join(home, ".local", "bin", "agent-reach"),
            "/opt/homebrew/bin/agent-reach",
            "/usr/local/bin/agent-reach",
            join(home, ".uv", "tools", "agent-reach", "bin", "agent-reach"),
          ];

    for (const candidate of candidates) {
      if (this.existsFn(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Runs `agent-reach --version` & `agent-reach doctor` to build a structured
   * health report. If `agent-reach` is not installed, gracefully returns
   * `installed: false` along with a one-click install guide instead of crashing.
   */
  async doctor(opts?: {
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }): Promise<AgentReachDoctorReport> {
    if (
      !opts?.forceRefresh &&
      this.cachedDoctor &&
      Date.now() < this.cachedDoctor.expiresAt
    ) {
      return this.cachedDoctor.report;
    }

    const checkedAt = new Date().toISOString();
    const binaryPath = await this.detectBinary(opts?.signal);
    if (!binaryPath) {
      const unavailableChannels: Record<string, AgentReachChannelHealth> = {};
      for (const entry of KNOWN_DOCTOR_PLATFORMS) {
        unavailableChannels[entry.platform] = {
          platform: entry.platform,
          rawName: entry.platform,
          status: "unavailable",
          detail: "agent-reach CLI is not installed on this machine.",
        };
      }
      const report: AgentReachDoctorReport = {
        installed: false,
        checkedAt,
        channels: unavailableChannels,
        readyPlatforms: [],
        installGuide: {
          ...AGENT_REACH_INSTALL_GUIDE,
          commands: [...AGENT_REACH_INSTALL_GUIDE.commands],
        },
      };
      this.cachedDoctor = { report, expiresAt: Date.now() + this.cacheTtlMs };
      return report;
    }

    const [versionRes, doctorRes] = await Promise.all([
      this.runCmd(binaryPath, ["--version"], {
        timeoutMs: 5000,
        env: this.env,
        signal: opts?.signal,
      }),
      this.runCmd(binaryPath, ["doctor"], {
        timeoutMs: 12_000,
        env: this.env,
        signal: opts?.signal,
      }),
    ]);

    const versionRaw = (versionRes.stdout || versionRes.stderr).trim();
    const versionMatch = /(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/.exec(versionRaw);
    const version = versionMatch ? versionMatch[1] : versionRaw || undefined;

    const combinedDoctorOutput = [doctorRes.stdout, doctorRes.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    const channels = parseAgentReachDoctorOutput(combinedDoctorOutput);
    const readyPlatforms = Object.values(channels)
      .filter((ch) => ch.status === "ready")
      .map((ch) => ch.platform as BrowserAppPlatform);

    const report: AgentReachDoctorReport = {
      installed: true,
      binaryPath,
      version,
      checkedAt,
      channels,
      readyPlatforms,
      installGuide: {
        ...AGENT_REACH_INSTALL_GUIDE,
        commands: [...AGENT_REACH_INSTALL_GUIDE.commands],
      },
      rawOutput: combinedDoctorOutput.slice(0, 8000),
      ...(!doctorRes.ok && Object.keys(channels).length === 0
        ? { error: doctorRes.stderr.trim() || "agent-reach doctor returned a non-zero exit code." }
        : {}),
    };
    this.cachedDoctor = { report, expiresAt: Date.now() + this.cacheTtlMs };
    return report;
  }

  async isPlatformReady(
    platform: BrowserAppPlatform,
    signal?: AbortSignal,
  ): Promise<{ ready: boolean; report: AgentReachDoctorReport }> {
    const report = await this.doctor({ signal });
    if (!report.installed) return { ready: false, report };
    const ch = report.channels[platform];
    return { ready: ch?.status === "ready", report };
  }

  /**
   * Fast read-only search via `agent-reach search`.
   * Throws only on execution failure so callers (`ContentRouter`) can cleanly
   * fall back to the Authenticated Browser Bridge.
   */
  async search(opts: {
    platform: BrowserAppPlatform;
    query: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<AppContentItem[]> {
    const query = opts.query.trim();
    if (!query || /[\0\r\n]/.test(query)) {
      throw new Error("Invalid search query.");
    }
    const limit = Math.max(1, Math.min(20, Math.floor(opts.limit ?? 8)));
    const report = await this.doctor({ signal: opts.signal });
    if (!report.installed || !report.binaryPath) {
      throw new Error("agent-reach is not installed.");
    }

    const args = [
      "search",
      "--platform",
      opts.platform,
      "--limit",
      String(limit),
      "--format",
      "json",
      query,
    ];
    const res = await this.runCmd(report.binaryPath, args, {
      timeoutMs: 20_000,
      env: this.env,
      signal: opts.signal,
    });
    if (!res.ok) {
      throw new Error(
        res.stderr.trim() || res.stdout.trim() || `agent-reach search failed (exit ${res.exitCode})`,
      );
    }
    return parseSearchOutputItems(res.stdout, opts.platform, limit);
  }

  /**
   * Fast read-only single URL extraction via `agent-reach read <url>`.
   */
  async read(opts: {
    url: string;
    platform?: BrowserAppPlatform;
    signal?: AbortSignal;
  }): Promise<Extract<AppContentReadResult, { status: "ok" }>> {
    const parsedUrl = assertSafeExternalHttpUrl(opts.url);
    const platform = opts.platform ?? inferPlatformFromUrl(parsedUrl.toString());
    const report = await this.doctor({ signal: opts.signal });
    if (!report.installed || !report.binaryPath) {
      throw new Error("agent-reach is not installed.");
    }

    const res = await this.runCmd(
      report.binaryPath,
      ["read", "--format", "json", parsedUrl.toString()],
      {
        timeoutMs: 20_000,
        env: this.env,
        signal: opts.signal,
      },
    );
    if (!res.ok) {
      throw new Error(
        res.stderr.trim() || res.stdout.trim() || `agent-reach read failed (exit ${res.exitCode})`,
      );
    }

    const raw = res.stdout.trim();
    if (raw.startsWith("{")) {
      try {
        const json = JSON.parse(raw) as Record<string, unknown>;
        const content = String(json.content ?? json.body ?? json.text ?? "").trim();
        const title = String(json.title ?? parsedUrl.hostname).trim();
        const summary = String(json.summary ?? content.slice(0, 320)).trim();
        return {
          status: "ok",
          platform,
          url: parsedUrl.toString(),
          title,
          ...(typeof json.author === "string" && json.author.trim()
            ? { author: json.author.trim() }
            : {}),
          content,
          summary,
          ...(typeof json.coverUrl === "string"
            ? { coverUrl: json.coverUrl }
            : {}),
          ...(Array.isArray(json.images)
            ? { images: json.images.filter((v): v is string => typeof v === "string") }
            : {}),
          ...(json.metrics && typeof json.metrics === "object"
            ? { metrics: json.metrics as Extract<AppContentReadResult, { status: "ok" }>["metrics"] }
            : {}),
          ...(Array.isArray(json.comments)
            ? {
                comments: json.comments
                  .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
                  .map((c) => ({
                    ...(typeof c.author === "string" ? { author: c.author } : {}),
                    content: String(c.content ?? c.text ?? ""),
                    ...(typeof c.likes === "number" ? { likes: c.likes } : {}),
                  }))
                  .filter((c) => c.content.trim().length > 0),
              }
            : {}),
          routing: {
            engine: "agent-reach",
            fallbackUsed: false,
          },
        };
      } catch {
        // Fall through to plain text/markdown handling
      }
    }

    const headingMatch = /^#\s+(.+)$/m.exec(raw);
    const title = headingMatch ? headingMatch[1].trim() : parsedUrl.hostname;
    return {
      status: "ok",
      platform,
      url: parsedUrl.toString(),
      title,
      content: raw,
      summary: raw.replace(/\s+/g, " ").trim().slice(0, 320),
      routing: {
        engine: "agent-reach",
        fallbackUsed: false,
      },
    };
  }
}
