import {
  DEFAULT_PLUGIN_MAX_BYTES,
  DEFAULT_PLUGIN_TIMEOUT_MS,
  assertSafeExternalUrl,
} from "../pluginDrivers/httpSafe.ts";
import { readResponseText } from "../http.ts";
import {
  ImConnectorError,
  type HttpTransport,
  type HttpTransportRequest,
  type HttpTransportResponse,
} from "./types.ts";

export interface SafeTransportOptions {
  env?: NodeJS.ProcessEnv;
  requireHttps?: boolean;
  maxBytes?: number;
  defaultTimeoutMs?: number;
}

/**
 * Default SSRF-protected HTTPS JSON transport for IM connectors.
 * Enforces URL safety, redirects disabled, bounded payload reads, and timeouts.
 */
export function createSafeHttpTransport(
  opts: SafeTransportOptions = {},
): HttpTransport {
  const env = opts.env ?? process.env;
  const requireHttps = opts.requireHttps ?? true;
  const maxBytes = opts.maxBytes ?? DEFAULT_PLUGIN_MAX_BYTES;
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;

  return async function safeTransport<T = unknown>(
    req: HttpTransportRequest,
  ): Promise<HttpTransportResponse<T>> {
    const safeUrl = await assertSafeExternalUrl(req.url, {
      env,
      requireHttps,
    });
    const timeoutSignal = AbortSignal.timeout(req.timeoutMs ?? defaultTimeoutMs);
    const signal = req.signal
      ? AbortSignal.any([req.signal, timeoutSignal])
      : timeoutSignal;

    let res: Response;
    try {
      res = await fetch(safeUrl.href, {
        method: req.method ?? "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "UnApp-ImConnector/1.0",
          ...(req.headers ?? {}),
        },
        body: req.body,
        redirect: "error",
        credentials: "omit",
        signal,
      });
    } catch (err) {
      throw new ImConnectorError(
        "upstream_failed",
        err instanceof Error
          ? `IM transport request failed: ${err.message.slice(0, 180)}`
          : "IM transport request failed.",
        502,
      );
    }

    const text = await readResponseText(res, maxBytes, "payload_too_large");
    let data: unknown = {};
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { rawText: text.slice(0, 500) };
      }
    }

    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    return {
      status: res.status,
      ok: res.ok,
      data: data as T,
      text,
      headers,
    };
  };
}
