import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { readResponseText } from "../http.ts";

export const DEFAULT_PLUGIN_TIMEOUT_MS = 8_000;
export const DEFAULT_PLUGIN_MAX_BYTES = 512 * 1024;

export type PluginErrorCode =
  | "invalid_input"
  | "plugin_not_found"
  | "plugin_disabled"
  | "platform_unsupported"
  | "not_configured"
  | "ssrf_blocked"
  | "payment_blocked"
  | "confirmation_required"
  | "confirmation_expired"
  | "upstream_failed"
  | "timeout"
  | "payload_too_large";

export class PluginDriverError extends Error {
  readonly code: PluginErrorCode;
  readonly status: number;

  constructor(code: PluginErrorCode, message: string, status = 400) {
    super(message);
    this.name = "PluginDriverError";
    this.code = code;
    this.status = status;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) {
    if (ip === "::" || ip === "::1") return true;
    const mappedV4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedV4) return isPrivateIpv4(mappedV4[1]);
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true; // fe80::/10 link-local
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true; // fc00::/7 ULA
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true; // multicast
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(ip)) return true;
    return false;
  }
  return true;
}

export function getTestBaseUrl(env: NodeJS.ProcessEnv = process.env): URL | null {
  const raw = env.UNAPP_PLUGIN_TEST_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isOfflinePluginsMode(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.UNAPP_OFFLINE_PLUGINS?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function resolvePluginEndpoint(
  defaultUrl: string,
  testPathWithQuery: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const testBase = getTestBaseUrl(env);
  if (testBase) {
    const base = testBase.origin + testBase.pathname.replace(/\/+$/, "");
    const suffix = testPathWithQuery.startsWith("/")
      ? testPathWithQuery
      : `/${testPathWithQuery}`;
    return `${base}${suffix}`;
  }
  return defaultUrl;
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  opts: {
    env?: NodeJS.ProcessEnv;
    requireHttps?: boolean;
    skipDnsCheck?: boolean;
  } = {},
): Promise<URL> {
  const env = opts.env ?? process.env;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\0\r\n]/.test(trimmed)) {
    throw new PluginDriverError("ssrf_blocked", "Blocked: malformed or unsafe URL.", 403);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PluginDriverError("ssrf_blocked", "Blocked: invalid URL syntax.", 403);
  }
  if (parsed.username || parsed.password) {
    throw new PluginDriverError(
      "ssrf_blocked",
      "Blocked: URL must not embed credentials.",
      403,
    );
  }

  // Allow explicit loopback mock origin ONLY when UNAPP_PLUGIN_TEST_BASE_URL is configured
  const testBase = getTestBaseUrl(env);
  if (testBase && parsed.origin === testBase.origin) {
    return parsed;
  }

  if (opts.requireHttps) {
    if (parsed.protocol !== "https:") {
      throw new PluginDriverError(
        "ssrf_blocked",
        "Blocked: external service URL must use https://.",
        403,
      );
    }
  } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new PluginDriverError(
      "ssrf_blocked",
      "Blocked: only http:// and https:// protocols are permitted.",
      403,
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    throw new PluginDriverError(
      "ssrf_blocked",
      `Blocked: host "${host}" is restricted by SSRF protection.`,
      403,
    );
  }

  if (isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new PluginDriverError(
        "ssrf_blocked",
        `Blocked: IP "${host}" is private, loopback, or link-local.`,
        403,
      );
    }
    return parsed;
  }

  if (!opts.skipDnsCheck) {
    let records: Array<{ address: string }>;
    try {
      records = await lookup(host, { all: true });
    } catch {
      throw new PluginDriverError(
        "upstream_failed",
        `Unable to resolve hostname "${host}".`,
        502,
      );
    }
    if (!records.length) {
      throw new PluginDriverError(
        "upstream_failed",
        `DNS resolution returned no addresses for "${host}".`,
        502,
      );
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        throw new PluginDriverError(
          "ssrf_blocked",
          `Blocked: hostname "${host}" resolved to restricted address.`,
          403,
        );
      }
    }
  }

  return parsed;
}

export async function safeFetchText(
  rawUrl: string,
  opts: {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    maxBytes?: number;
    requireHttps?: boolean;
    maxRedirects?: number;
  } = {},
): Promise<{ text: string; status: number; contentType: string; finalUrl: string }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_PLUGIN_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? 2;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safeUrl = await assertSafeExternalUrl(currentUrl, {
      env: opts.env,
      requireHttps: opts.requireHttps,
    });
    let res: Response;
    try {
      res = await fetch(safeUrl.href, {
        method: opts.method ?? "GET",
        headers: {
          "User-Agent": "UnApp-ServicePlugin/1.0 (controlled read-only)",
          ...(opts.headers ?? {}),
        },
        body: opts.body,
        redirect: "manual",
        credentials: "omit",
        signal,
      });
    } catch (err) {
      if (signal.aborted) {
        throw new PluginDriverError("timeout", "Upstream service request timed out.", 504);
      }
      throw new PluginDriverError(
        "upstream_failed",
        err instanceof Error ? err.message.slice(0, 160) : "Upstream fetch failed.",
        502,
      );
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc || hop === maxRedirects) {
        throw new PluginDriverError(
          "ssrf_blocked",
          "Blocked: excessive or invalid redirect from upstream.",
          403,
        );
      }
      currentUrl = new URL(loc, safeUrl).href;
      continue;
    }

    if (!res.ok) {
      throw new PluginDriverError(
        "upstream_failed",
        `Upstream returned HTTP ${res.status}.`,
        res.status >= 400 && res.status < 500 ? res.status : 502,
      );
    }

    try {
      const text = await readResponseText(res, maxBytes, "payload_too_large");
      return {
        text,
        status: res.status,
        contentType: res.headers.get("content-type") ?? "",
        finalUrl: safeUrl.href,
      };
    } catch (err) {
      if (err instanceof Error && err.message === "payload_too_large") {
        throw new PluginDriverError(
          "payload_too_large",
          `Upstream response exceeded ${Math.round(maxBytes / 1024)} KB limit.`,
          413,
        );
      }
      if (signal.aborted) {
        throw new PluginDriverError("timeout", "Upstream response stream timed out.", 504);
      }
      throw new PluginDriverError("upstream_failed", "Failed reading upstream body.", 502);
    }
  }
  throw new PluginDriverError("ssrf_blocked", "Blocked: redirect limit exceeded.", 403);
}

export async function safeFetchJson<T = unknown>(
  rawUrl: string,
  opts: Parameters<typeof safeFetchText>[1] = {},
): Promise<{ data: T; status: number; finalUrl: string }> {
  const res = await safeFetchText(rawUrl, {
    ...opts,
    headers: {
      Accept: "application/json, text/plain;q=0.8",
      ...(opts.headers ?? {}),
    },
  });
  try {
    return {
      data: JSON.parse(res.text) as T,
      status: res.status,
      finalUrl: res.finalUrl,
    };
  } catch {
    throw new PluginDriverError(
      "upstream_failed",
      "Upstream returned invalid JSON.",
      502,
    );
  }
}
