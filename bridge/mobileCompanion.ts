import {
  createHash,
  createHmac,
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
export const COMPANION_PROTOCOL_VERSION = "unapp-companion-v1";
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MATCH_REQUEST_TTL_MS = 120 * 1000;
export const MAX_PENDING_MATCH_REQUESTS = 5;
export const MAX_PAIRING_ATTEMPTS = 5;
export const DEFAULT_PAIRING_COOLDOWN_MS = 15_000;
export const MIN_ACCESS_KEY_LENGTH = 8;
export const MAX_ACCESS_KEY_LENGTH = 128;

const DEVICE_COOKIE_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const LAST_SEEN_PERSIST_INTERVAL_MS = 60_000;
const MAX_DEVICES = 32;
const MAX_DEVICES_FILE_BYTES = 256 * 1024;
const MAX_ACTIVE_CHALLENGES = 64;
const GLOBAL_FAILURE_WINDOW_MS = 60_000;
const HOST_TAG_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export type CompanionDevicePlatform =
  | "ios"
  | "android"
  | "mobile-web"
  | "desktop"
  | "unknown";

export type CompanionAuthMethod =
  | "pairing_code"
  | "ticket"
  | "approval_match"
  | "access_key";

export type CompanionAddressEntry = Omit<CompanionAddress, "kind"> & {
  kind: "lan" | "tailscale" | "custom";
};

const storedDeviceSchema = z.strictObject({
  id: z.string().min(4).max(64),
  name: z.string().trim().min(1).max(64),
  platform: z.enum(["ios", "android", "mobile-web", "desktop", "unknown"]),
  createdAt: z.string().min(1).max(64),
  lastSeenAt: z.string().min(1).max(64),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  authMethod: z
    .enum(["pairing_code", "ticket", "approval_match", "access_key"])
    .optional(),
});

const storedDevicesFileSchema = z.strictObject({
  v: z.literal(1),
  hostId: z.string().min(8).max(64).optional(),
  hostSecret: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  accessKeyVerifier: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  accessKeyUpdatedAt: z.string().min(1).max(64).optional(),
  devices: z.array(storedDeviceSchema).max(MAX_DEVICES),
});

type StoredCompanionFile = z.infer<typeof storedDevicesFileSchema>;
export type StoredCompanionDevice = z.infer<typeof storedDeviceSchema>;

export type PublicCompanionDevice = {
  id: string;
  name: string;
  platform: CompanionDevicePlatform;
  createdAt: string;
  lastSeenAt: string;
  authMethod?: CompanionAuthMethod;
};

export type PublicHostIdentity = {
  hostId: string;
  hostTag: string;
  desktopName: string;
  hasAccessKey: boolean;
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

export type CompanionChallengePayload = {
  ok: true;
  protocol: typeof COMPANION_PROTOCOL_VERSION;
  appName: "UnApp";
  desktopName: string;
  hostId: string;
  hostTag: string;
  challengeId: string;
  nonce: string;
  expiresAt: string;
  expiresAtMs: number;
  methods: Array<"approval_match" | "pairing_code" | "access_key">;
  hasAccessKey: boolean;
  pairingActive: boolean;
};

export type PublicPendingMatchRequest = {
  id: string;
  deviceName: string;
  platform: CompanionDevicePlatform;
  matchCode: string;
  matchCodeFormatted: string;
  sourceAddress: string;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
};

type InternalChallenge = {
  challengeId: string;
  nonce: string;
  createdAtMs: number;
  expiresAtMs: number;
  used: boolean;
};

type InternalMatchRequest = {
  id: string;
  pollToken: string;
  matchCode: string;
  matchCodeFormatted: string;
  deviceName: string;
  platform: CompanionDevicePlatform;
  sourceAddress: string;
  createdAtMs: number;
  expiresAtMs: number;
  state: "pending" | "approved" | "denied";
  approvedDevice?: PublicCompanionDevice;
  approvedToken?: string;
  approvedCookie?: string;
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
      hostId: string;
      hostTag: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 410 | 429;
      error:
        | "invalid_input"
        | "invalid_code"
        | "invalid_ticket"
        | "invalid_key"
        | "access_key_not_configured"
        | "challenge_expired"
        | "pairing_expired"
        | "pairing_locked";
      remainingAttempts?: number;
      invalidated?: boolean;
      retryAfterSec?: number;
    };

export type CompanionMatchRequestResult =
  | {
      ok: true;
      status: 200;
      requestId: string;
      pollToken: string;
      matchCode: string;
      matchCodeFormatted: string;
      expiresAt: string;
      expiresAtMs: number;
      hostId: string;
      hostTag: string;
      desktopName: string;
    }
  | {
      ok: false;
      status: 400 | 410 | 429;
      error: "invalid_input" | "challenge_expired" | "pairing_locked";
      retryAfterSec?: number;
    };

export type CompanionMatchPollResult =
  | {
      ok: true;
      status: 200;
      state: "pending";
      expiresAtMs: number;
    }
  | {
      ok: true;
      status: 200;
      state: "approved";
      cookie: string;
      device: PublicCompanionDevice;
      deviceToken: string;
      desktopName: string;
      hostId: string;
      hostTag: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 410;
      state: "denied" | "expired" | "error";
      error:
        | "invalid_input"
        | "invalid_poll_token"
        | "match_not_found"
        | "match_denied"
        | "match_expired";
    };

export type CompanionMatchDecideResult =
  | {
      ok: true;
      status: 200;
      decision: "approve" | "deny";
      requestId: string;
      device?: PublicCompanionDevice;
      pendingMatches: PublicPendingMatchRequest[];
      devices: PublicCompanionDevice[];
    }
  | {
      ok: false;
      status: 400 | 404 | 410;
      error: "invalid_input" | "match_not_found" | "match_expired";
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
  challengeTtlMs?: number;
  matchTtlMs?: number;
  maxAttempts?: number;
  cooldownMs?: number;
  discoverOpts?: DiscoverAddressesOptions;
};

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256Hex(key: string, message: string): string {
  return createHmac("sha256", key).update(message, "utf8").digest("hex");
}

export function deriveAccessKeyVerifier(hostId: string, key: string): string {
  return sha256Hex(`unapp-companion-key-v1:${hostId}:${key}`);
}

export function deriveAccessKeyProof(params: {
  verifier: string;
  challengeId: string;
  nonce: string;
  deviceName: string;
}): string {
  return hmacSha256Hex(
    params.verifier,
    `${params.challengeId}:${params.nonce}:${params.deviceName}`,
  );
}

export function deriveHostTag(hostId: string, hostSecret: string): string {
  const digest = createHash("sha256")
    .update(`unapp-host-tag-v1:${hostId}:${hostSecret}`, "utf8")
    .digest();
  let tag = "";
  for (let i = 0; i < 4; i += 1) {
    const word = digest.readUInt16BE(i * 2);
    tag += HOST_TAG_ALPHABET[word % HOST_TAG_ALPHABET.length];
  }
  return tag;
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
    ...(dev.authMethod ? { authMethod: dev.authMethod } : {}),
  };
}

function toPublicPendingMatch(
  req: InternalMatchRequest,
): PublicPendingMatchRequest {
  return {
    id: req.id,
    deviceName: req.deviceName,
    platform: req.platform,
    matchCode: req.matchCode,
    matchCodeFormatted: req.matchCodeFormatted,
    sourceAddress: req.sourceAddress,
    createdAt: new Date(req.createdAtMs).toISOString(),
    expiresAt: new Date(req.expiresAtMs).toISOString(),
    expiresAtMs: req.expiresAtMs,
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
  if (runtimeCfg)
    return join(dirname(resolve(runtimeCfg)), "companion-devices.json");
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
  if (/android/i.test(s))
    return { platform: "android", defaultName: "Android Phone" };
  if (/mobile/i.test(s))
    return { platform: "mobile-web", defaultName: "Mobile Device" };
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

function sanitizeSourceAddress(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/^::ffff:/i, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .slice(0, 64);
  return cleaned || "Remote device";
}

export function formatSixDigitCode(code: string): string {
  const digits = code.replace(/\D/g, "").slice(0, 6);
  if (digits.length !== 6) return digits;
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export function formatFourDigitMatchCode(code: string): string {
  const digits = code.replace(/\D/g, "").slice(0, 4);
  if (digits.length !== 4) return digits;
  return `${digits.slice(0, 2)} · ${digits.slice(2)}`;
}

export function extractCompanionBearerToken(
  authHeader: string | undefined,
): string | null {
  if (!authHeader) return null;
  const match = authHeader
    .trim()
    .match(/^Bearer\s+([A-Za-z0-9._~+/=-]{16,512})$/i);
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
  private readonly challengeTtlMs: number;
  private readonly matchTtlMs: number;
  private readonly maxAttempts: number;
  private readonly cooldownMs: number;
  private readonly discoverOpts?: DiscoverAddressesOptions;
  private activePairing: InternalActivePairing | null = null;
  private challenges = new Map<string, InternalChallenge>();
  private matchRequests = new Map<string, InternalMatchRequest>();
  private cooldownUntilByClient = new Map<string, number>();
  private keyFailureCountsByClient = new Map<string, number>();
  private matchReqTimestampsByClient = new Map<string, number[]>();
  private globalFailureTimestamps: number[] = [];
  private globalCooldownUntil = 0;
  private lastPersistedSeenAt = new Map<string, number>();

  constructor(opts: MobileCompanionManagerOptions = {}) {
    this.env = opts.env ?? process.env;
    this.desktopName = opts.desktopName ?? detectDesktopName(this.env);
    this.pairingTtlMs = opts.pairingTtlMs ?? PAIRING_TTL_MS;
    this.challengeTtlMs = opts.challengeTtlMs ?? CHALLENGE_TTL_MS;
    this.matchTtlMs = opts.matchTtlMs ?? MATCH_REQUEST_TTL_MS;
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

  private readStoreFile(): StoredCompanionFile {
    const filePath = this.getDevicesFilePath();
    if (!existsSync(filePath)) return { v: 1, devices: [] };
    try {
      const st = lstatSync(filePath);
      if (!st.isFile() || st.size > MAX_DEVICES_FILE_BYTES) {
        return { v: 1, devices: [] };
      }
      if (process.platform !== "win32") {
        if ((st.mode & 0o077) !== 0) return { v: 1, devices: [] };
        if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
          return { v: 1, devices: [] };
        }
      }
      const raw = JSON.parse(readFileSync(filePath, "utf8"));
      const parsed = storedDevicesFileSchema.safeParse(raw);
      return parsed.success ? parsed.data : { v: 1, devices: [] };
    } catch {
      return { v: 1, devices: [] };
    }
  }

  private writeStoreFile(store: StoredCompanionFile): void {
    const filePath = this.getDevicesFilePath();
    const dir = dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* ignore on platforms without POSIX mode bits */
    }
    const payloadObj: StoredCompanionFile = {
      v: 1,
      ...(store.hostId ? { hostId: store.hostId } : {}),
      ...(store.hostSecret ? { hostSecret: store.hostSecret } : {}),
      ...(store.accessKeyVerifier
        ? { accessKeyVerifier: store.accessKeyVerifier }
        : {}),
      ...(store.accessKeyUpdatedAt
        ? { accessKeyUpdatedAt: store.accessKeyUpdatedAt }
        : {}),
      devices: store.devices.slice(0, MAX_DEVICES),
    };
    const payload = JSON.stringify(payloadObj, null, 2) + "\n";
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

  private ensureHostStore(): StoredCompanionFile & {
    hostId: string;
    hostSecret: string;
  } {
    const store = this.readStoreFile();
    if (store.hostId && store.hostSecret) {
      return store as StoredCompanionFile & {
        hostId: string;
        hostSecret: string;
      };
    }
    const next: StoredCompanionFile & { hostId: string; hostSecret: string } = {
      ...store,
      hostId: store.hostId || `host_${randomBytes(12).toString("hex")}`,
      hostSecret: store.hostSecret || randomBytes(32).toString("hex"),
    };
    this.writeStoreFile(next);
    return next;
  }

  getHostIdentity(): PublicHostIdentity {
    const store = this.ensureHostStore();
    return {
      hostId: store.hostId,
      hostTag: deriveHostTag(store.hostId, store.hostSecret),
      desktopName: this.desktopName,
      hasAccessKey: Boolean(store.accessKeyVerifier),
    };
  }

  hasAccessKey(): boolean {
    return Boolean(this.readStoreFile().accessKeyVerifier);
  }

  setAccessKey(
    rawKey: string | null,
    opts?: { revokeAccessKeyDevices?: boolean },
  ): { ok: true; hasAccessKey: boolean; devices: PublicCompanionDevice[] } | {
    ok: false;
    error: "invalid_key_length" | "invalid_input";
  } {
    const store = this.ensureHostStore();
    const revokeExisting = opts?.revokeAccessKeyDevices !== false;
    if (rawKey === null || rawKey === "") {
      delete store.accessKeyVerifier;
      delete store.accessKeyUpdatedAt;
      if (revokeExisting) {
        const kept = store.devices.filter((d) => d.authMethod !== "access_key");
        for (const d of store.devices) {
          if (d.authMethod === "access_key") this.lastPersistedSeenAt.delete(d.id);
        }
        store.devices = kept;
      }
      this.writeStoreFile(store);
      return {
        ok: true,
        hasAccessKey: false,
        devices: store.devices.map(toPublicDevice),
      };
    }
    if (typeof rawKey !== "string" || /[\r\n\0]/.test(rawKey)) {
      return { ok: false, error: "invalid_input" };
    }
    const trimmed = rawKey.trim();
    if (
      trimmed.length < MIN_ACCESS_KEY_LENGTH ||
      trimmed.length > MAX_ACCESS_KEY_LENGTH
    ) {
      return { ok: false, error: "invalid_key_length" };
    }
    const nextVerifier = deriveAccessKeyVerifier(store.hostId, trimmed);
    const changed = store.accessKeyVerifier !== nextVerifier;
    store.accessKeyVerifier = nextVerifier;
    store.accessKeyUpdatedAt = new Date().toISOString();
    if (changed && revokeExisting) {
      const kept = store.devices.filter((d) => d.authMethod !== "access_key");
      for (const d of store.devices) {
        if (d.authMethod === "access_key") this.lastPersistedSeenAt.delete(d.id);
      }
      store.devices = kept;
    }
    this.writeStoreFile(store);
    return {
      ok: true,
      hasAccessKey: true,
      devices: store.devices.map(toPublicDevice),
    };
  }

  listDevices(): PublicCompanionDevice[] {
    return this.readStoreFile().devices.map(toPublicDevice);
  }

  discoverAddresses(
    port: number,
    externalUrl?: string,
  ): CompanionAddressEntry[] {
    const discovered: CompanionAddressEntry[] = discoverCompanionAddresses(
      port,
      this.discoverOpts,
    );
    const cleanExternal = externalUrl?.trim().replace(/\/+$/, "");
    if (!cleanExternal) return discovered;
    try {
      const parsed = new URL(cleanExternal);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const customEntry: CompanionAddressEntry = {
          id: "custom:external",
          kind: "custom",
          interfaceName: "Custom URL",
          ip: parsed.host,
          port: parsed.port
            ? Number(parsed.port)
            : parsed.protocol === "https:"
              ? 443
              : 80,
          url: cleanExternal,
        };
        return [customEntry, ...discovered];
      }
    } catch {
      /* ignore invalid externalUrl */
    }
    return discovered;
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
    externalUrl?: string;
    nowMs?: number;
  }): { pairing: PublicActivePairing; addresses: CompanionAddressEntry[] } {
    const nowMs = opts.nowMs ?? Date.now();
    const addresses = this.discoverAddresses(opts.port, opts.externalUrl);
    let chosen: CompanionAddressEntry | undefined;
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

  private pruneChallenges(nowMs: number): void {
    for (const [id, ch] of this.challenges) {
      if (ch.used || ch.expiresAtMs <= nowMs) {
        this.challenges.delete(id);
      }
    }
    while (this.challenges.size >= MAX_ACTIVE_CHALLENGES) {
      const oldestKey = this.challenges.keys().next().value;
      if (!oldestKey) break;
      this.challenges.delete(oldestKey);
    }
  }

  private pruneMatchRequests(nowMs: number): void {
    for (const [id, mr] of this.matchRequests) {
      if (mr.expiresAtMs <= nowMs) {
        this.matchRequests.delete(id);
      }
    }
  }

  private checkCooldown(
    clientKey: string,
    nowMs: number,
  ): { locked: true; retryAfterSec: number } | { locked: false } {
    if (this.globalCooldownUntil > nowMs) {
      return {
        locked: true,
        retryAfterSec: Math.max(
          1,
          Math.ceil((this.globalCooldownUntil - nowMs) / 1000),
        ),
      };
    }
    const clientUntil = this.cooldownUntilByClient.get(clientKey) ?? 0;
    if (clientUntil > nowMs) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((clientUntil - nowMs) / 1000)),
      };
    }
    if (clientUntil > 0 && clientUntil <= nowMs) {
      this.cooldownUntilByClient.delete(clientKey);
    }
    return { locked: false };
  }

  private recordGlobalFailure(nowMs: number): boolean {
    this.globalFailureTimestamps = this.globalFailureTimestamps.filter(
      (ts) => nowMs - ts < GLOBAL_FAILURE_WINDOW_MS,
    );
    this.globalFailureTimestamps.push(nowMs);
    const globalLimit = this.maxAttempts * 3;
    if (this.globalFailureTimestamps.length >= globalLimit) {
      this.globalCooldownUntil = nowMs + this.cooldownMs;
      this.globalFailureTimestamps = [];
      this.activePairing = null;
      this.challenges.clear();
      return true;
    }
    return false;
  }

  createChallenge(opts?: { nowMs?: number }): CompanionChallengePayload {
    const nowMs = opts?.nowMs ?? Date.now();
    this.pruneChallenges(nowMs);
    const identity = this.getHostIdentity();
    const challengeId = randomBytes(16).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const expiresAtMs = nowMs + this.challengeTtlMs;
    this.challenges.set(challengeId, {
      challengeId,
      nonce,
      createdAtMs: nowMs,
      expiresAtMs,
      used: false,
    });
    const methods: Array<"approval_match" | "pairing_code" | "access_key"> =
      identity.hasAccessKey
        ? ["approval_match", "pairing_code", "access_key"]
        : ["approval_match", "pairing_code"];
    return {
      ok: true,
      protocol: COMPANION_PROTOCOL_VERSION,
      appName: "UnApp",
      desktopName: identity.desktopName,
      hostId: identity.hostId,
      hostTag: identity.hostTag,
      challengeId,
      nonce,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      methods,
      hasAccessKey: identity.hasAccessKey,
      pairingActive: Boolean(this.getActivePairing(nowMs)),
    };
  }

  private issueDeviceRecord(opts: {
    deviceName?: unknown;
    userAgent?: string;
    authMethod: CompanionAuthMethod;
    nowMs: number;
  }): {
    record: StoredCompanionDevice;
    device: PublicCompanionDevice;
    deviceToken: string;
    cookie: string;
    identity: PublicHostIdentity;
  } {
    const store = this.ensureHostStore();
    const identity: PublicHostIdentity = {
      hostId: store.hostId,
      hostTag: deriveHostTag(store.hostId, store.hostSecret),
      desktopName: this.desktopName,
      hasAccessKey: Boolean(store.accessKeyVerifier),
    };
    const deviceToken = randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(deviceToken);
    const inferred = inferDeviceInfoFromUserAgent(opts.userAgent);
    const name = sanitizeDeviceName(opts.deviceName, inferred.defaultName);
    const nowIso = new Date(opts.nowMs).toISOString();
    const record: StoredCompanionDevice = {
      id: `dev_${randomBytes(8).toString("hex")}`,
      name,
      platform: inferred.platform,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      tokenHash,
      authMethod: opts.authMethod,
    };
    store.devices.unshift(record);
    this.writeStoreFile(store);
    this.lastPersistedSeenAt.set(record.id, opts.nowMs);
    return {
      record,
      device: toPublicDevice(record),
      deviceToken,
      cookie: buildCompanionSessionCookie(deviceToken),
      identity,
    };
  }

  // ==================== Method A: 4-digit Bidirectional Session Match ====================

  requestMatchApproval(input: {
    challengeId?: unknown;
    deviceName?: unknown;
    userAgent?: string;
    clientKey?: string;
    sourceAddress?: string;
    nowMs?: number;
  }): CompanionMatchRequestResult {
    const nowMs = input.nowMs ?? Date.now();
    const clientKey = input.clientKey?.trim() || "remote";
    const lock = this.checkCooldown(clientKey, nowMs);
    if (lock.locked) {
      return {
        ok: false,
        status: 429,
        error: "pairing_locked",
        retryAfterSec: lock.retryAfterSec,
      };
    }

    // Per-client match request rate limiting (prevent spamming desktop prompt)
    const recent = (this.matchReqTimestampsByClient.get(clientKey) ?? []).filter(
      (ts) => nowMs - ts < GLOBAL_FAILURE_WINDOW_MS,
    );
    if (recent.length >= this.maxAttempts) {
      this.cooldownUntilByClient.set(clientKey, nowMs + this.cooldownMs);
      return {
        ok: false,
        status: 429,
        error: "pairing_locked",
        retryAfterSec: Math.max(1, Math.ceil(this.cooldownMs / 1000)),
      };
    }

    const challengeId =
      typeof input.challengeId === "string" ? input.challengeId.trim() : "";
    if (!challengeId || challengeId.length > 128) {
      return { ok: false, status: 400, error: "invalid_input" };
    }

    this.pruneChallenges(nowMs);
    const ch = this.challenges.get(challengeId);
    if (!ch || ch.used || ch.expiresAtMs <= nowMs) {
      this.challenges.delete(challengeId);
      return { ok: false, status: 410, error: "challenge_expired" };
    }
    ch.used = true;
    this.challenges.delete(challengeId);

    recent.push(nowMs);
    this.matchReqTimestampsByClient.set(clientKey, recent);

    this.pruneMatchRequests(nowMs);
    // Keep at most MAX_PENDING_MATCH_REQUESTS pending entries (evict oldest pending)
    const pendingEntries = Array.from(this.matchRequests.values())
      .filter((r) => r.state === "pending")
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
    while (pendingEntries.length >= MAX_PENDING_MATCH_REQUESTS) {
      const oldest = pendingEntries.shift();
      if (oldest) this.matchRequests.delete(oldest.id);
    }

    const identity = this.getHostIdentity();
    const inferred = inferDeviceInfoFromUserAgent(input.userAgent);
    const deviceName = sanitizeDeviceName(input.deviceName, inferred.defaultName);
    const matchCode = String(randomInt(0, 10_000)).padStart(4, "0");
    const matchCodeFormatted = formatFourDigitMatchCode(matchCode);
    const requestId = `mreq_${randomBytes(12).toString("base64url")}`;
    const pollToken = randomBytes(24).toString("base64url");
    const expiresAtMs = nowMs + this.matchTtlMs;

    this.matchRequests.set(requestId, {
      id: requestId,
      pollToken,
      matchCode,
      matchCodeFormatted,
      deviceName,
      platform: inferred.platform,
      sourceAddress: sanitizeSourceAddress(input.sourceAddress ?? clientKey),
      createdAtMs: nowMs,
      expiresAtMs,
      state: "pending",
    });

    return {
      ok: true,
      status: 200,
      requestId,
      pollToken,
      matchCode,
      matchCodeFormatted,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      hostId: identity.hostId,
      hostTag: identity.hostTag,
      desktopName: identity.desktopName,
    };
  }

  listPendingMatchRequests(nowMs = Date.now()): PublicPendingMatchRequest[] {
    this.pruneMatchRequests(nowMs);
    return Array.from(this.matchRequests.values())
      .filter((r) => r.state === "pending" && r.expiresAtMs > nowMs)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, MAX_PENDING_MATCH_REQUESTS)
      .map(toPublicPendingMatch);
  }

  decideMatchRequest(input: {
    requestId?: unknown;
    decision?: unknown;
    nowMs?: number;
  }): CompanionMatchDecideResult {
    const nowMs = input.nowMs ?? Date.now();
    this.pruneMatchRequests(nowMs);
    const requestId =
      typeof input.requestId === "string" ? input.requestId.trim() : "";
    const decision =
      input.decision === "approve" || input.decision === "deny"
        ? input.decision
        : null;
    if (!requestId || !decision) {
      return { ok: false, status: 400, error: "invalid_input" };
    }
    const req = this.matchRequests.get(requestId);
    if (!req) {
      return { ok: false, status: 404, error: "match_not_found" };
    }
    if (req.expiresAtMs <= nowMs) {
      this.matchRequests.delete(requestId);
      return { ok: false, status: 410, error: "match_expired" };
    }
    if (req.state !== "pending") {
      return { ok: false, status: 410, error: "match_expired" };
    }

    if (decision === "deny") {
      req.state = "denied";
      return {
        ok: true,
        status: 200,
        decision: "deny",
        requestId,
        pendingMatches: this.listPendingMatchRequests(nowMs),
        devices: this.listDevices(),
      };
    }

    const issued = this.issueDeviceRecord({
      deviceName: req.deviceName,
      authMethod: "approval_match",
      nowMs,
    });
    // Preserve platform inferred from the mobile requester
    const store = this.ensureHostStore();
    const stored = store.devices.find((d) => d.id === issued.record.id);
    if (stored && stored.platform !== req.platform) {
      stored.platform = req.platform;
      this.writeStoreFile(store);
      issued.device.platform = req.platform;
    }

    req.state = "approved";
    req.approvedDevice = issued.device;
    req.approvedToken = issued.deviceToken;
    req.approvedCookie = issued.cookie;
    // Allow brief claim window even if approved close to expiry
    req.expiresAtMs = Math.max(req.expiresAtMs, nowMs + 30_000);

    return {
      ok: true,
      status: 200,
      decision: "approve",
      requestId,
      device: issued.device,
      pendingMatches: this.listPendingMatchRequests(nowMs),
      devices: this.listDevices(),
    };
  }

  pollMatchRequest(input: {
    requestId?: unknown;
    pollToken?: unknown;
    nowMs?: number;
  }): CompanionMatchPollResult {
    const nowMs = input.nowMs ?? Date.now();
    this.pruneMatchRequests(nowMs);
    const requestId =
      typeof input.requestId === "string" ? input.requestId.trim() : "";
    const pollToken =
      typeof input.pollToken === "string" ? input.pollToken.trim() : "";
    if (!requestId || !pollToken || requestId.length > 128 || pollToken.length > 256) {
      return { ok: false, status: 400, state: "error", error: "invalid_input" };
    }
    const req = this.matchRequests.get(requestId);
    if (!req) {
      return {
        ok: false,
        status: 404,
        state: "expired",
        error: "match_not_found",
      };
    }
    if (!safeEqualString(pollToken, req.pollToken)) {
      return {
        ok: false,
        status: 403,
        state: "error",
        error: "invalid_poll_token",
      };
    }
    if (req.expiresAtMs <= nowMs) {
      this.matchRequests.delete(requestId);
      return {
        ok: false,
        status: 410,
        state: "expired",
        error: "match_expired",
      };
    }
    if (req.state === "pending") {
      return {
        ok: true,
        status: 200,
        state: "pending",
        expiresAtMs: req.expiresAtMs,
      };
    }
    if (req.state === "denied") {
      this.matchRequests.delete(requestId);
      return {
        ok: false,
        status: 403,
        state: "denied",
        error: "match_denied",
      };
    }
    // Approved: one-time claim of deviceToken, then delete immediately
    const device = req.approvedDevice;
    const deviceToken = req.approvedToken;
    const cookie = req.approvedCookie;
    this.matchRequests.delete(requestId);
    if (!device || !deviceToken || !cookie) {
      return {
        ok: false,
        status: 410,
        state: "expired",
        error: "match_expired",
      };
    }
    const identity = this.getHostIdentity();
    return {
      ok: true,
      status: 200,
      state: "approved",
      cookie,
      device,
      deviceToken,
      desktopName: identity.desktopName,
      hostId: identity.hostId,
      hostTag: identity.hostTag,
    };
  }

  // ==================== Methods B & C: Code / Ticket / Access Key Proof ====================

  completePairing(input: {
    ticket?: unknown;
    code?: unknown;
    challengeId?: unknown;
    proof?: unknown;
    deviceName?: unknown;
    userAgent?: string;
    clientKey?: string;
    nowMs?: number;
  }): CompanionPairResult {
    const nowMs = input.nowMs ?? Date.now();
    const clientKey = input.clientKey?.trim() || "remote";

    const lock = this.checkCooldown(clientKey, nowMs);
    if (lock.locked) {
      return {
        ok: false,
        status: 429,
        error: "pairing_locked",
        retryAfterSec: lock.retryAfterSec,
      };
    }

    const rawTicket = typeof input.ticket === "string" ? input.ticket.trim() : "";
    const rawCode =
      typeof input.code === "string" ? input.code.replace(/[\s-]+/g, "") : "";
    const rawChallengeId =
      typeof input.challengeId === "string" ? input.challengeId.trim() : "";
    const rawProof =
      typeof input.proof === "string" ? input.proof.trim().toLowerCase() : "";

    // Method C: Remote Connection Key one-time challenge-response proof
    if (rawChallengeId || rawProof) {
      if (
        !rawChallengeId ||
        !rawProof ||
        rawChallengeId.length > 128 ||
        !/^[0-9a-f]{64}$/.test(rawProof)
      ) {
        return { ok: false, status: 400, error: "invalid_input" };
      }
      const store = this.ensureHostStore();
      if (!store.accessKeyVerifier) {
        return { ok: false, status: 403, error: "access_key_not_configured" };
      }
      this.pruneChallenges(nowMs);
      const ch = this.challenges.get(rawChallengeId);
      if (!ch || ch.used || ch.expiresAtMs <= nowMs) {
        this.challenges.delete(rawChallengeId);
        return { ok: false, status: 410, error: "challenge_expired" };
      }
      // Single-use challenge: consume immediately to prevent replay
      ch.used = true;
      this.challenges.delete(rawChallengeId);

      const rawDeviceName =
        typeof input.deviceName === "string" ? input.deviceName : "";
      const expectedProof = deriveAccessKeyProof({
        verifier: store.accessKeyVerifier,
        challengeId: ch.challengeId,
        nonce: ch.nonce,
        deviceName: rawDeviceName,
      });

      if (!safeEqualHex(rawProof, expectedProof)) {
        const prevFailures = this.keyFailureCountsByClient.get(clientKey) ?? 0;
        const nextFailures = prevFailures + 1;
        this.keyFailureCountsByClient.set(clientKey, nextFailures);
        const globalLocked = this.recordGlobalFailure(nowMs);
        if (nextFailures >= this.maxAttempts || globalLocked) {
          this.keyFailureCountsByClient.delete(clientKey);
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
          error: "invalid_key",
          remainingAttempts: Math.max(0, this.maxAttempts - nextFailures),
        };
      }

      this.keyFailureCountsByClient.delete(clientKey);
      this.cooldownUntilByClient.delete(clientKey);

      const issued = this.issueDeviceRecord({
        deviceName: input.deviceName,
        userAgent: input.userAgent,
        authMethod: "access_key",
        nowMs,
      });
      return {
        ok: true,
        status: 200,
        cookie: issued.cookie,
        device: issued.device,
        deviceToken: issued.deviceToken,
        desktopName: issued.identity.desktopName,
        hostId: issued.identity.hostId,
        hostTag: issued.identity.hostTag,
      };
    }

    // Method B: 6-digit pairing code or one-time QR ticket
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
    let authMethod: CompanionAuthMethod = "pairing_code";
    if (rawTicket) {
      authMethod = "ticket";
      matched = safeEqualString(rawTicket, active.ticket);
      if (!matched) {
        active.failedAttempts += 1;
        const globalLocked = this.recordGlobalFailure(nowMs);
        if (active.failedAttempts >= this.maxAttempts || globalLocked) {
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
        const globalLocked = this.recordGlobalFailure(nowMs);
        if (active.failedAttempts >= this.maxAttempts || globalLocked) {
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

    const issued = this.issueDeviceRecord({
      deviceName: input.deviceName,
      userAgent: input.userAgent,
      authMethod,
      nowMs,
    });

    return {
      ok: true,
      status: 200,
      cookie: issued.cookie,
      device: issued.device,
      deviceToken: issued.deviceToken,
      desktopName: issued.identity.desktopName,
      hostId: issued.identity.hostId,
      hostTag: issued.identity.hostTag,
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

    const store = this.readStoreFile();
    const devices = store.devices;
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
          this.writeStoreFile(store);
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
    const store = this.readStoreFile();
    const next = store.devices.filter((d) => d.id !== deviceId);
    const removed = next.length !== store.devices.length;
    if (removed) {
      store.devices = next;
      this.writeStoreFile(store);
      this.lastPersistedSeenAt.delete(deviceId);
    }
    return { removed, devices: next.map(toPublicDevice) };
  }

  revokeAllDevices(): PublicCompanionDevice[] {
    const store = this.readStoreFile();
    store.devices = [];
    this.writeStoreFile(store);
    this.lastPersistedSeenAt.clear();
    return [];
  }

  reset(): void {
    this.activePairing = null;
    this.challenges.clear();
    this.matchRequests.clear();
    this.cooldownUntilByClient.clear();
    this.keyFailureCountsByClient.clear();
    this.matchReqTimestampsByClient.clear();
    this.globalFailureTimestamps = [];
    this.globalCooldownUntil = 0;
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
