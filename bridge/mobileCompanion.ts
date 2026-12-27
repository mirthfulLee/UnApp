import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { homedir, hostname as osHostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod/v4";
import {
  discoverCompanionAddresses,
  type CompanionAddress,
  type DiscoverAddressesOptions,
} from "./crossPlatformEnv.ts";
import { renderQrSvg } from "./qrSvg.ts";

export const COMPANION_COOKIE_NAME = "unapp_companion_device";
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const MAX_PAIRING_ATTEMPTS = 5;
export const DEFAULT_PAIRING_COOLDOWN_MS = 15_000;
const DEVICE_COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const LAST_SEEN_PERSIST_INTERVAL_MS = 60_000;
const MAX_DEVICES = 32;
const MAX_DEVICES_FILE_BYTES = 256 * 1024;

export type CompanionDevicePlatform =
  | "ios"
  | "android"
  | "mobile-web"
  | "desktop"
  | "unknown";

const storedDeviceSchema = z.strictObject({
  id: z.string().min(4).max(64),
  name: z.string().trim().min(1).max(64),
  platform: z.enum(["ios", "android", "mobile-web", "desktop", "unknown"]),
  createdAt: z.string().min(1).max(64),
  lastSeenAt: z.string().min(1).max(64),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
});

const storedDevicesFileSchema = z.strictObject({
  v: z.literal(1),
  devices: z.array(storedDeviceSchema).max(MAX_DEVICES),
});

export type StoredCompanionDevice = z.infer<typeof storedDeviceSchema>;

export type PublicCompanionDevice = {
  id: string;
  name: string;
  platform: CompanionDevicePlatform;
  createdAt: string;
  lastSeenAt: string;
};

export type PublicActivePairing = {
  id: string;
  code: string;
  codeFormatted: string;
  expiresAt: string;
  expiresAtMs: number;
  ttlMs: number;
  pairUrl: string;
  qrSvg: string;
  selectedAddressId: string | null;
};

type InternalActivePairing = {
  id: string;
  code: string;
  codeFormatted: string;
  ticket: string;
  createdAtMs: number;
  expiresAtMs: number;
  used: boolean;
  failedAttempts: number;
  selectedAddressId: string | null;
  pairUrl: string;
  qrSvg: string;
};

export type CompanionPairResult =
  | {
      ok: true;
      status: 200;
      cookie: string;
      device: PublicCompanionDevice;
      deviceToken: string;
      desktopName: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 410 | 429;
      error:
        | "invalid_input"
        | "invalid_code"
        | "invalid_ticket"
        | "pairing_expired"
        | "pairing_locked";
      remainingAttempts?: number;
      invalidated?: boolean;
      retryAfterSec?: number;
    };

export type CompanionAuthResult =
  | {
      authenticated: true;
      via: "cookie" | "bearer";
      device: PublicCompanionDevice;
    }
  | {
      authenticated: false;
      via: null;
      device: null;
    };

export type MobileCompanionManagerOptions = {
  env?: NodeJS.ProcessEnv;
  desktopName?: string;
  pairingTtlMs?: number;
  maxAttempts?: number;
  cooldownMs?: number;
  discoverOpts?: DiscoverAddressesOptions;
};

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqualString(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = createHash("sha256").update(a, "utf8").digest();
  const bufB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(bufA, bufB);
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length !== 64) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function toPublicDevice(dev: StoredCompanionDevice): PublicCompanionDevice {
  return {
    id: dev.id,
    name: dev.name,
    platform: dev.platform,
    createdAt: dev.createdAt,
    lastSeenAt: dev.lastSeenAt,
  };
}

export function resolveCompanionDevicesPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.UNAPP_COMPANION_DEVICES_FILE?.trim();
  if (explicit) return resolve(explicit);
  const vaultDir = env.UNAPP_VAULT_DIR?.trim();
  if (vaultDir) return join(resolve(vaultDir), "companion-devices.json");
  const runtimeCfg = env.UNAPP_RUNTIME_CONFIG?.trim();
  if (runtimeCfg) return join(dirname(resolve(runtimeCfg)), "companion-devices.json");
  return join(homedir(), ".config", "unapp", "companion-devices.json");
}

function detectDesktopName(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.UNAPP_DESKTOP_NAME?.trim();
  if (override) return override.slice(0, 64);
  const raw = osHostname().replace(/\.local$/i, "").trim();
  return (raw || "Desktop UnApp").slice(0, 64);
}

export function inferDeviceInfoFromUserAgent(ua?: string): {
  platform: CompanionDevicePlatform;
  defaultName: string;
} {
  const s = (ua ?? "").trim();
  if (/iphone/i.test(s)) return { platform: "ios", defaultName: "iPhone" };
  if (/ipad/i.test(s)) return { platform: "ios", defaultName: "iPad" };
  if (/android/i.test(s)) return { platform: "android", defaultName: "Android Phone" };
  if (/mobile/i.test(s)) return { platform: "mobile-web", defaultName: "Mobile Device" };
  if (/macintosh|windows|linux/i.test(s)) {
    return { platform: "desktop", defaultName: "Companion Browser" };
  }
  return { platform: "unknown", defaultName: "Mobile Device" };
}

function sanitizeDeviceName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 64);
  return cleaned || fallback;
}

export function formatSixDigitCode(code: string): string {
  const digits = code.replace(/\D/g, "").slice(0, 6);
  if (digits.length !== 6) return digits;
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export function extractCompanionBearerToken(
  authHeader: string | undefined,
): string | null {
  if (!authHeader) return null;
  const match = authHeader.trim().match(/^Bearer\s+([A-Za-z0-9._~+/=-]{16,512})$/i);
  return match ? match[1] : null;
}

export function extractCompanionCookieToken(
  cookieHeader: string | undefined,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(/;\s*/)) {
    if (part.startsWith(COMPANION_COOKIE_NAME + "=")) {
      const value = part.slice(COMPANION_COOKIE_NAME.length + 1).trim();
      if (value.length >= 16 && value.length <= 512) return value;
    }
  }
  return null;
}

export function buildCompanionSessionCookie(deviceToken: string): string {
  return `${COMPANION_COOKIE_NAME}=${deviceToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}`;
}

export function clearCompanionSessionCookie(): string {
  return `${COMPANION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export class MobileCompanionManager {
  private readonly env: NodeJS.ProcessEnv;
  private readonly desktopName: string;
  private readonly pairingTtlMs: number;
  private readonly maxAttempts: number;
  private readonly cooldownMs: number;
  private readonly discoverOpts?: DiscoverAddressesOptions;
  private activePairing: InternalActivePairing | null = null;
  private cooldownUntilByClient = new Map<string, number>();
  private lastPersistedSeenAt = new Map<string, number>();

  constructor(opts: MobileCompanionManagerOptions = {}) {
    this.env = opts.env ?? process.env;
    this.desktopName = opts.desktopName ?? detectDesktopName(this.env);
    this.pairingTtlMs = opts.pairingTtlMs ?? PAIRING_TTL_MS;
    this.maxAttempts = opts.maxAttempts ?? MAX_PAIRING_ATTEMPTS;
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_PAIRING_COOLDOWN_MS;
    this.discoverOpts = opts.discoverOpts;
  }

  getDesktopName(): string {
    return this.desktopName;
  }

  getDevicesFilePath(): string {
    return resolveCompanionDevicesPath(this.env);
  }

  private readStoredDevices(): StoredCompanionDevice[] {
    const filePath = this.getDevicesFilePath();
    if (!existsSync(filePath)) return [];
    try {
      const st = lstatSync(filePath);
      if (!st.isFile() || st.size > MAX_DEVICES_FILE_BYTES) return [];
      if (process.platform !== "win32") {
        if ((st.mode & 0o077) !== 0) return [];
        if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
          return [];
        }
      }
      const raw = JSON.parse(readFileSync(filePath, "utf8"));
      const parsed = storedDevicesFileSchema.safeParse(raw);
      return parsed.success ? parsed.data.devices : [];
    } catch {
      return [];
    }
  }

  private writeStoredDevices(devices: StoredCompanionDevice[]): void {
    const filePath = this.getDevicesFilePath();
    const dir = dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* ignore on platforms without POSIX mode bits */
    }
    const payload =
      JSON.stringify({ v: 1 as const, devices: devices.slice(0, MAX_DEVICES) }, null, 2) +
      "\n";
    const tmpPath = join(
      dir,
      `.companion-devices.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );
    writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      /* ignore */
    }
    renameSync(tmpPath, filePath);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      /* ignore */
    }
  }

  listDevices(): PublicCompanionDevice[] {
    return this.readStoredDevices().map(toPublicDevice);
  }

  discoverAddresses(port: number): CompanionAddress[] {
    return discoverCompanionAddresses(port, this.discoverOpts);
  }

  getActivePairing(nowMs = Date.now()): PublicActivePairing | null {
    if (!this.activePairing) return null;
    if (this.activePairing.used || this.activePairing.expiresAtMs <= nowMs) {
      this.activePairing = null;
      return null;
    }
    const p = this.activePairing;
    return {
      id: p.id,
      code: p.code,
      codeFormatted: p.codeFormatted,
      expiresAt: new Date(p.expiresAtMs).toISOString(),
      expiresAtMs: p.expiresAtMs,
      ttlMs: Math.max(0, p.expiresAtMs - nowMs),
      pairUrl: p.pairUrl,
      qrSvg: p.qrSvg,
      selectedAddressId: p.selectedAddressId,
    };
  }

  createPairing(opts: {
    port: number;
    addressId?: string;
    baseUrl?: string;
    nowMs?: number;
  }): { pairing: PublicActivePairing; addresses: CompanionAddress[] } {
    const nowMs = opts.nowMs ?? Date.now();
    const addresses = this.discoverAddresses(opts.port);
    let chosen: CompanionAddress | undefined;
    if (opts.addressId) {
      chosen = addresses.find((a) => a.id === opts.addressId);
    }
    if (!chosen) {
      chosen = addresses[0];
    }

    const baseUrl = (
      opts.baseUrl?.trim() ||
      chosen?.url ||
      `http://127.0.0.1:${opts.port}`
    ).replace(/\/+$/, "");

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const codeFormatted = formatSixDigitCode(code);
    const ticket = randomBytes(24).toString("base64url");
    const pairUrl = `${baseUrl}/?pair=${encodeURIComponent(ticket)}`;
    const qrSvg = renderQrSvg(pairUrl, {
      label: "UnApp mobile pairing QR code",
    });
    const expiresAtMs = nowMs + this.pairingTtlMs;

    this.activePairing = {
      id: randomUUID(),
      code,
      codeFormatted,
      ticket,
      createdAtMs: nowMs,
      expiresAtMs,
      used: false,
      failedAttempts: 0,
      selectedAddressId: chosen?.id ?? null,
      pairUrl,
      qrSvg,
    };

    return {
      pairing: this.getActivePairing(nowMs)!,
      addresses,
    };
  }

  clearActivePairing(): void {
    this.activePairing = null;
  }

  completePairing(input: {
    ticket?: unknown;
    code?: unknown;
    deviceName?: unknown;
    userAgent?: string;
    clientKey?: string;
    nowMs?: number;
  }): CompanionPairResult {
    const nowMs = input.nowMs ?? Date.now();
    const clientKey = input.clientKey?.trim() || "remote";

    const cooldownUntil = this.cooldownUntilByClient.get(clientKey) ?? 0;
    if (cooldownUntil > nowMs) {
      const retryAfterSec = Math.max(1, Math.ceil((cooldownUntil - nowMs) / 1000));
      return {
        ok: false,
        status: 429,
        error: "pairing_locked",
        retryAfterSec,
      };
    }
    if (cooldownUntil > 0 && cooldownUntil <= nowMs) {
      this.cooldownUntilByClient.delete(clientKey);
    }

    const rawTicket = typeof input.ticket === "string" ? input.ticket.trim() : "";
    const rawCode = typeof input.code === "string" ? input.code.replace(/[\s-]+/g, "") : "";
    if (!rawTicket && !rawCode) {
      return { ok: false, status: 400, error: "invalid_input" };
    }
    if (rawTicket.length > 256 || rawCode.length > 32) {
      return { ok: false, status: 400, error: "invalid_input" };
    }

    const active = this.activePairing;
    if (!active || active.used || active.expiresAtMs <= nowMs) {
      this.activePairing = null;
      return { ok: false, status: 410, error: "pairing_expired" };
    }

    let matched = false;
    if (rawTicket) {
      matched = safeEqualString(rawTicket, active.ticket);
      if (!matched) {
        active.failedAttempts += 1;
        if (active.failedAttempts >= this.maxAttempts) {
          this.activePairing = null;
          this.cooldownUntilByClient.set(clientKey, nowMs + this.cooldownMs);
          return {
            ok: false,
            status: 429,
            error: "pairing_locked",
            invalidated: true,
            retryAfterSec: Math.max(1, Math.ceil(this.cooldownMs / 1000)),
          };
        }
        return {
          ok: false,
          status: 401,
          error: "invalid_ticket",
          remainingAttempts: Math.max(0, this.maxAttempts - active.failedAttempts),
        };
      }
    } else {
      if (!/^\d{6}$/.test(rawCode)) {
        return { ok: false, status: 400, error: "invalid_input" };
      }
      matched = safeEqualString(rawCode, active.code);
      if (!matched) {
        active.failedAttempts += 1;
        if (active.failedAttempts >= this.maxAttempts) {
          // Immediately invalidate pairing code & enforce short cooldown
          this.activePairing = null;
          this.cooldownUntilByClient.set(clientKey, nowMs + this.cooldownMs);
          return {
            ok: false,
            status: 429,
            error: "pairing_locked",
            invalidated: true,
            retryAfterSec: Math.max(1, Math.ceil(this.cooldownMs / 1000)),
          };
        }
        return {
          ok: false,
          status: 401,
          error: "invalid_code",
          remainingAttempts: Math.max(0, this.maxAttempts - active.failedAttempts),
        };
      }
    }

    // Consume one-time pairing immediately
    active.used = true;
    this.activePairing = null;
    this.cooldownUntilByClient.delete(clientKey);

    const deviceToken = randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(deviceToken);
    const inferred = inferDeviceInfoFromUserAgent(input.userAgent);
    const name = sanitizeDeviceName(input.deviceName, inferred.defaultName);
    const nowIso = new Date(nowMs).toISOString();
    const record: StoredCompanionDevice = {
      id: `dev_${randomBytes(8).toString("hex")}`,
      name,
      platform: inferred.platform,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      tokenHash,
    };

    const existing = this.readStoredDevices();
    existing.unshift(record);
    this.writeStoredDevices(existing);
    this.lastPersistedSeenAt.set(record.id, nowMs);

    return {
      ok: true,
      status: 200,
      cookie: buildCompanionSessionCookie(deviceToken),
      device: toPublicDevice(record),
      deviceToken,
      desktopName: this.desktopName,
    };
  }

  authenticateRequest(
    req: Pick<IncomingMessage, "headers">,
    opts: { nowMs?: number; touch?: boolean } = {},
  ): CompanionAuthResult {
    const nowMs = opts.nowMs ?? Date.now();
    const bearer = extractCompanionBearerToken(req.headers.authorization);
    const cookie = extractCompanionCookieToken(req.headers.cookie);
    const candidates: Array<{ token: string; via: "bearer" | "cookie" }> = [];
    if (bearer) candidates.push({ token: bearer, via: "bearer" });
    if (cookie) candidates.push({ token: cookie, via: "cookie" });
    if (candidates.length === 0) {
      return { authenticated: false, via: null, device: null };
    }

    const devices = this.readStoredDevices();
    for (const candidate of candidates) {
      const candidateHash = sha256Hex(candidate.token);
      const idx = devices.findIndex((d) => safeEqualHex(d.tokenHash, candidateHash));
      if (idx === -1) continue;

      const matched = devices[idx];
      const lastPersisted = this.lastPersistedSeenAt.get(matched.id) ?? 0;
      if (opts.touch || nowMs - lastPersisted >= LAST_SEEN_PERSIST_INTERVAL_MS) {
        matched.lastSeenAt = new Date(nowMs).toISOString();
        this.lastPersistedSeenAt.set(matched.id, nowMs);
        try {
          this.writeStoredDevices(devices);
        } catch {
          /* ignore non-fatal lastSeen write error */
        }
      }
      return {
        authenticated: true,
        via: candidate.via,
        device: toPublicDevice(matched),
      };
    }

    return { authenticated: false, via: null, device: null };
  }

  revokeDevice(deviceId: string): { removed: boolean; devices: PublicCompanionDevice[] } {
    const existing = this.readStoredDevices();
    const next = existing.filter((d) => d.id !== deviceId);
    const removed = next.length !== existing.length;
    if (removed) {
      this.writeStoredDevices(next);
      this.lastPersistedSeenAt.delete(deviceId);
    }
    return { removed, devices: next.map(toPublicDevice) };
  }

  revokeAllDevices(): PublicCompanionDevice[] {
    this.writeStoredDevices([]);
    this.lastPersistedSeenAt.clear();
    return [];
  }

  reset(): void {
    this.activePairing = null;
    this.cooldownUntilByClient.clear();
    this.lastPersistedSeenAt.clear();
  }
}

// ==================== Dynamic Companion HTTP Listener ====================

const companionRequestSet = new WeakSet<IncomingMessage>();

export function markCompanionListenerRequest(req: IncomingMessage): void {
  companionRequestSet.add(req);
}

export function isCompanionListenerRequest(req: IncomingMessage): boolean {
  return companionRequestSet.has(req);
}

export type CompanionListenerStatus = {
  listening: boolean;
  requestedPort: number;
  actualPort: number | null;
  bindHost: string;
  error: string | null;
};

export class DynamicCompanionServer {
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private requestedPort: number;
  private actualPort: number | null = null;
  private lastError: string | null = null;
  private readonly bindHost: string;
  private readonly handler: (req: IncomingMessage, res: ServerResponse) => void;

  constructor(opts: {
    initialPort?: number;
    bindHost?: string;
    handler: (req: IncomingMessage, res: ServerResponse) => void;
  }) {
    this.requestedPort = opts.initialPort ?? 4218;
    this.bindHost = opts.bindHost ?? "0.0.0.0";
    this.handler = opts.handler;
  }

  getStatus(): CompanionListenerStatus {
    return {
      listening: Boolean(this.server && this.server.listening),
      requestedPort: this.requestedPort,
      actualPort: this.actualPort,
      bindHost: this.bindHost,
      error: this.lastError,
    };
  }

  async start(port: number): Promise<CompanionListenerStatus> {
    if (
      this.server?.listening &&
      this.requestedPort === port &&
      this.actualPort !== null
    ) {
      return this.getStatus();
    }
    await this.stop();

    this.requestedPort = port;
    this.lastError = null;

    const srv = createServer((req, res) => {
      markCompanionListenerRequest(req);
      this.handler(req, res);
    });

    srv.on("connection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.once("close", () => {
        this.sockets.delete(socket);
      });
    });

    try {
      await new Promise<void>((resolveListen, rejectListen) => {
        const onError = (err: NodeJS.ErrnoException) => {
          srv.off("listening", onListening);
          rejectListen(err);
        };
        const onListening = () => {
          srv.off("error", onError);
          resolveListen();
        };
        srv.once("error", onError);
        srv.once("listening", onListening);
        srv.listen(port, this.bindHost);
      });
    } catch (err) {
      try {
        srv.close();
      } catch {
        /* ignore */
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      this.lastError =
        code === "EADDRINUSE"
          ? `Port ${port} is already in use. Please choose another port.`
          : code === "EACCES"
            ? `Permission denied for port ${port}. Choose a port between 1024 and 65535.`
            : err instanceof Error
              ? err.message
              : "Failed to start mobile companion listener.";
      this.server = null;
      this.actualPort = null;
      throw Object.assign(new Error(this.lastError), {
        code: code === "EADDRINUSE" ? "port_in_use" : "bind_failed",
      });
    }

    const addr = srv.address() as AddressInfo | null;
    this.server = srv;
    this.actualPort = addr?.port ?? port;
    return this.getStatus();
  }

  async stop(): Promise<CompanionListenerStatus> {
    const srv = this.server;
    this.server = null;
    this.actualPort = null;
    this.lastError = null;
    if (!srv) return this.getStatus();

    for (const sock of this.sockets) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();

    try {
      (srv as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    } catch {
      /* ignore */
    }

    await new Promise<void>((resolveClose) => {
      const timer = setTimeout(resolveClose, 1500);
      timer.unref?.();
      try {
        srv.close(() => {
          clearTimeout(timer);
          resolveClose();
        });
      } catch {
        clearTimeout(timer);
        resolveClose();
      }
    });

    return this.getStatus();
  }
}

export function isValidCompanionPort(
  port: unknown,
  opts?: { allowZero?: boolean; primaryPort?: number | null },
): port is number {
  if (typeof port !== "number" || !Number.isInteger(port)) return false;
  if (port === 0 && opts?.allowZero) return true;
  if (port < 1024 || port > 65535) return false;
  if (opts?.primaryPort && port === opts.primaryPort) return false;
  return true;
}
