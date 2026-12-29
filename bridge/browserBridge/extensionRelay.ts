import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { assertNotPaymentAction } from "./safetyGuards.ts";
import type {
  BrowserBridgeCommand,
  BrowserBridgeCommandResponse,
  BrowserBridgeExecutor,
  ExtensionSessionInfo,
} from "./types.ts";

export type ExtensionRelayOptions = {
  host?: string;
  port?: number;
  pairingToken?: string;
  maxBodyBytes?: number;
};

type PendingCommandEntry = {
  command: BrowserBridgeCommand;
  resolve: (res: BrowserBridgeCommandResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type PollWaiter = {
  sessionId: string;
  resolve: (cmd: BrowserBridgeCommand | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

function generatePairingToken(): string {
  return `unapp_bb_${randomBytes(24).toString("hex")}`;
}

function isAllowedExtensionOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // MV3 background service worker or non-browser local client
  const lower = origin.trim().toLowerCase();
  return (
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("edge-extension://") ||
    lower.startsWith("moz-extension://")
  );
}

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return (
    addr === "127.0.0.1" ||
    addr === "::1" ||
    addr === "::ffff:127.0.0.1"
  );
}

function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1].trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Payload exceeds maximum allowed size.");
    }
    chunks.push(buf);
  }
  if (total === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object body.");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  origin?: string,
): void {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin && isAllowedExtensionOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(body));
}

/**
 * Local `127.0.0.1` HTTP long-poll relay server for the UnApp Chrome/Edge MV3
 * companion extension (Mode A).
 *
 * Security invariants:
 * - Strictly binds to `127.0.0.1` (never 0.0.0.0).
 * - Requires cryptographically random `Authorization: Bearer <token>` on every endpoint.
 * - Rejects arbitrary web page `Origin` headers (only allows browser extension origins).
 * - Runs `assertNotPaymentAction` before enqueueing any command to the extension.
 */
export class ExtensionRelayServer implements BrowserBridgeExecutor {
  readonly mode = "extension" as const;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly maxBodyBytes: number;
  private pairingToken: string;
  private server: Server | null = null;
  private boundPort: number | null = null;
  private readonly sessions = new Map<string, ExtensionSessionInfo>();
  private readonly queuedCommands: BrowserBridgeCommand[] = [];
  private readonly pendingResponses = new Map<string, PendingCommandEntry>();
  private readonly pollWaiters: PollWaiter[] = [];

  constructor(opts: ExtensionRelayOptions = {}) {
    const requestedHost = (opts.host ?? "127.0.0.1").trim();
    if (requestedHost !== "127.0.0.1" && requestedHost !== "localhost") {
      throw new Error(
        `ExtensionRelayServer must bind strictly to loopback 127.0.0.1 (got "${requestedHost}").`,
      );
    }
    this.host = "127.0.0.1";
    this.requestedPort = opts.port ?? 0;
    this.pairingToken = opts.pairingToken?.trim() || generatePairingToken();
    this.maxBodyBytes = opts.maxBodyBytes ?? 2 * 1024 * 1024;
  }

  get token(): string {
    return this.pairingToken;
  }

  rotateToken(): string {
    this.pairingToken = generatePairingToken();
    return this.pairingToken;
  }

  get url(): string | null {
    if (this.boundPort === null) return null;
    return `http://${this.host}:${this.boundPort}`;
  }

  get port(): number | null {
    return this.boundPort;
  }

  listSessions(): ExtensionSessionInfo[] {
    return Array.from(this.sessions.values());
  }

  async start(): Promise<{ url: string; port: number; pairingToken: string }> {
    if (this.server && this.boundPort !== null) {
      return {
        url: `http://${this.host}:${this.boundPort}`,
        port: this.boundPort,
        pairingToken: this.pairingToken,
      };
    }

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(this.requestedPort, this.host, () => {
        srv.off("error", reject);
        resolve();
      });
    });

    const address = srv.address() as AddressInfo | null;
    if (!address || typeof address.port !== "number") {
      srv.close();
      throw new Error("Failed to determine bound port for ExtensionRelayServer.");
    }
    this.server = srv;
    this.boundPort = address.port;
    return {
      url: `http://${this.host}:${this.boundPort}`,
      port: this.boundPort,
      pairingToken: this.pairingToken,
    };
  }

  async stop(): Promise<void> {
    for (const waiter of this.pollWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    for (const [id, entry] of this.pendingResponses.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("ExtensionRelayServer stopped."));
      this.pendingResponses.delete(id);
    }
    this.queuedCommands.length = 0;
    this.sessions.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  async executeCommand(
    command: BrowserBridgeCommand,
    signal?: AbortSignal,
    timeoutMs = 20_000,
  ): Promise<BrowserBridgeCommandResponse> {
    // Defense-in-depth payment redline check right at transport layer
    assertNotPaymentAction({
      action: command.type,
      url: command.url,
      payload: command.payload,
      isMutating:
        command.type !== "ping" &&
        command.type !== "list_tabs" &&
        command.type !== "extract_page" &&
        command.type !== "xhs_search_notes" &&
        command.type !== "ecommerce_extract_product",
    });

    if (signal?.aborted) {
      throw new Error("Browser bridge command aborted.");
    }

    const cmdWithId: BrowserBridgeCommand = {
      ...command,
      id: command.id || randomUUID(),
      createdAt: command.createdAt || new Date().toISOString(),
    };

    return new Promise<BrowserBridgeCommandResponse>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pendingResponses.get(cmdWithId.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pendingResponses.delete(cmdWithId.id);
        reject(new Error("Browser bridge command aborted."));
      };

      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        this.pendingResponses.delete(cmdWithId.id);
        reject(
          new Error(
            `Timed out waiting for Chrome/Edge companion extension response (${cmdWithId.type}). Ensure the UnApp Browser Bridge extension is connected.`,
          ),
        );
      }, timeoutMs);

      signal?.addEventListener("abort", onAbort, { once: true });

      this.pendingResponses.set(cmdWithId.id, {
        command: cmdWithId,
        resolve: (res) => {
          signal?.removeEventListener("abort", onAbort);
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          clearTimeout(timer);
          reject(err);
        },
        timer,
      });

      const waiter = this.pollWaiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(cmdWithId);
      } else {
        this.queuedCommands.push(cmdWithId);
      }
    });
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const origin =
      typeof req.headers.origin === "string" ? req.headers.origin : undefined;

    if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { ok: false, error: "Loopback access only." });
      return;
    }

    if (!isAllowedExtensionOrigin(origin)) {
      sendJson(res, 403, {
        ok: false,
        error: "Forbidden origin. Only the UnApp browser extension may connect.",
      });
      return;
    }

    if (req.method === "OPTIONS") {
      sendJson(res, 204, {}, origin);
      return;
    }

    if (!verifyBearerToken(req.headers.authorization, this.pairingToken)) {
      sendJson(
        res,
        401,
        { ok: false, error: "Unauthorized: invalid or missing pairing Bearer token." },
        origin,
      );
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://${this.host}:${this.boundPort ?? 0}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/health") {
        sendJson(
          res,
          200,
          {
            ok: true,
            protocolVersion: 1,
            mode: "extension",
            sessions: this.listSessions(),
            queuedCount: this.queuedCommands.length,
          },
          origin,
        );
        return;
      }

      if (req.method === "POST" && pathname === "/extension/register") {
        const body = await readJsonBody(req, this.maxBodyBytes);
        const sessionId =
          typeof body.sessionId === "string" && body.sessionId.trim()
            ? body.sessionId.trim().slice(0, 80)
            : randomUUID();
        const now = new Date().toISOString();
        const existing = this.sessions.get(sessionId);
        const session: ExtensionSessionInfo = {
          sessionId,
          browserName:
            typeof body.browserName === "string" ? body.browserName.slice(0, 60) : undefined,
          extensionVersion:
            typeof body.extensionVersion === "string"
              ? body.extensionVersion.slice(0, 32)
              : undefined,
          connectedAt: existing?.connectedAt ?? now,
          lastSeenAt: now,
          activeTabs: Array.isArray(body.activeTabs)
            ? (body.activeTabs.slice(0, 40) as ExtensionSessionInfo["activeTabs"])
            : existing?.activeTabs,
        };
        this.sessions.set(sessionId, session);
        sendJson(res, 200, { ok: true, session }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/extension/heartbeat") {
        const body = await readJsonBody(req, this.maxBodyBytes);
        const sessionId =
          typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const existing = sessionId ? this.sessions.get(sessionId) : undefined;
        if (existing) {
          existing.lastSeenAt = new Date().toISOString();
          if (Array.isArray(body.activeTabs)) {
            existing.activeTabs = body.activeTabs.slice(
              0,
              40,
            ) as ExtensionSessionInfo["activeTabs"];
          }
        }
        sendJson(res, 200, { ok: true, connected: Boolean(existing) }, origin);
        return;
      }

      if (req.method === "GET" && pathname === "/extension/poll") {
        const sessionId =
          reqUrl.searchParams.get("sessionId")?.trim() || "default";
        const timeoutMs = Math.max(
          50,
          Math.min(25_000, Number(reqUrl.searchParams.get("timeoutMs") ?? 5000) || 5000),
        );
        const existing = this.sessions.get(sessionId);
        if (existing) {
          existing.lastSeenAt = new Date().toISOString();
        }

        const immediate = this.queuedCommands.shift();
        if (immediate) {
          sendJson(res, 200, { ok: true, command: immediate }, origin);
          return;
        }

        const cmd = await new Promise<BrowserBridgeCommand | null>((resolve) => {
          const waiter: PollWaiter = {
            sessionId,
            resolve,
            timer: setTimeout(() => {
              const idx = this.pollWaiters.indexOf(waiter);
              if (idx >= 0) this.pollWaiters.splice(idx, 1);
              resolve(null);
            }, timeoutMs),
          };
          this.pollWaiters.push(waiter);
          req.once("close", () => {
            const idx = this.pollWaiters.indexOf(waiter);
            if (idx >= 0) {
              this.pollWaiters.splice(idx, 1);
              clearTimeout(waiter.timer);
              resolve(null);
            }
          });
        });

        sendJson(res, 200, { ok: true, command: cmd }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/extension/result") {
        const body = await readJsonBody(req, this.maxBodyBytes);
        const id = typeof body.id === "string" ? body.id.trim() : "";
        if (!id) {
          sendJson(res, 400, { ok: false, error: "Missing command id." }, origin);
          return;
        }
        const pending = this.pendingResponses.get(id);
        if (!pending) {
          sendJson(
            res,
            404,
            { ok: false, error: "No pending command matches this id." },
            origin,
          );
          return;
        }
        this.pendingResponses.delete(id);
        const response: BrowserBridgeCommandResponse = {
          id,
          ok: Boolean(body.ok),
          ...(body.data && typeof body.data === "object"
            ? { data: body.data as Record<string, unknown> }
            : {}),
          ...(body.pageSnapshot && typeof body.pageSnapshot === "object"
            ? { pageSnapshot: body.pageSnapshot as BrowserBridgeCommandResponse["pageSnapshot"] }
            : {}),
          ...(body.handoff && typeof body.handoff === "object"
            ? { handoff: body.handoff as BrowserBridgeCommandResponse["handoff"] }
            : {}),
          ...(typeof body.error === "string" ? { error: body.error } : {}),
          completedAt: new Date().toISOString(),
        };
        pending.resolve(response);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      sendJson(res, 404, { ok: false, error: "Not found." }, origin);
    } catch (err) {
      sendJson(
        res,
        400,
        {
          ok: false,
          error: err instanceof Error ? err.message : "Bad request.",
        },
        origin,
      );
    }
  }
}
