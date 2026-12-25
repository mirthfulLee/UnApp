import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod/v4";
import { service, type Service } from "../src/services/contracts.ts";
import { product, type Product } from "../src/google.ts";

const VAULT_AAD = Buffer.from("unapp-session-vault-v1", "utf8");
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_VAULT_BYTES = 512 * 1024;
const SAFE_SCOPE_KEY_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

const vaultEnvelopeSchema = z.strictObject({
  v: z.literal(1),
  alg: z.literal("aes-256-gcm"),
  iv: z.string().min(8).max(64),
  tag: z.string().min(16).max(64),
  ciphertext: z.string().max(1_000_000),
});

const mcpGrantEntrySchema = z.strictObject({
  service,
  grant: z.enum(["read", "write"]),
  connected: z.literal(true),
  external: z.boolean().optional(),
  updatedAt: z.string().min(1).max(64),
});

const googleTokenEntrySchema = z.strictObject({
  token: z.string().min(1).max(8192),
  until: z.number().int().positive(),
  updatedAt: z.string().min(1).max(64),
});

const pluginSecretMapSchema = z.record(
  z.string().min(1).max(64),
  z.record(z.string().min(1).max(48), z.string().min(1).max(4096)),
);

const vaultDataSchema = z.strictObject({
  v: z.literal(1),
  mcp: z.record(z.string(), z.partialRecord(service, mcpGrantEntrySchema)),
  google: z.record(z.string(), z.partialRecord(product, googleTokenEntrySchema)),
  pluginSecrets: pluginSecretMapSchema.optional(),
});

export type VaultMcpGrant = z.infer<typeof mcpGrantEntrySchema>;
export type VaultGoogleToken = z.infer<typeof googleTokenEntrySchema>;
export type VaultData = z.infer<typeof vaultDataSchema>;

export type VaultReadResult = {
  data: VaultData;
  corrupted: boolean;
  warning?: string;
};

export type VaultSummary = {
  enabled: boolean;
  persistedMcpGrants: number;
  persistedGoogleTokens: number;
  persistedPluginSecrets: number;
  scopes: number;
  corrupted: boolean;
};

const volatilePluginSecrets = new Map<string, Record<string, Record<string, string>>>();

function volatileKey(env: NodeJS.ProcessEnv): string {
  return resolveVaultPaths(env).dir;
}

function emptyVault(): VaultData {
  return { v: 1, mcp: {}, google: {}, pluginSecrets: {} };
}

export function isVaultDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.UNAPP_VAULT_DISABLE?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function resolveVaultPaths(env: NodeJS.ProcessEnv = process.env): {
  dir: string;
  keyPath: string;
  dataPath: string;
} {
  const customDir = env.UNAPP_VAULT_DIR?.trim();
  const baseHome = env.HOME?.trim() || homedir();
  const dir = customDir ? resolve(customDir) : join(baseHome, ".config", "unapp");
  return {
    dir,
    keyPath: join(dir, "vault.key"),
    dataPath: join(dir, "vault.enc.json"),
  };
}

function assertPrivateFile(filePath: string, maxSize: number): void {
  const st = lstatSync(filePath);
  if (!st.isFile()) {
    throw new Error("vault_not_regular_file");
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error("vault_insecure_permissions");
  }
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new Error("vault_wrong_owner");
  }
  if (st.size > maxSize) {
    throw new Error("vault_file_too_large");
  }
}

function atomicWritePrivate(
  dir: string,
  targetPath: string,
  content: Buffer | string,
): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore chmod failure on special filesystems */
  }
  const tmpPath = join(
    dir,
    `.vault.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  writeFileSync(tmpPath, content, { mode: 0o600 });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, targetPath);
  chmodSync(targetPath, 0o600);
}

function readExistingKey(keyPath: string): Buffer | null {
  if (!existsSync(keyPath)) return null;
  assertPrivateFile(keyPath, 256);
  const raw = readFileSync(keyPath, "utf8").trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.length === KEY_BYTES) return buf;
  throw new Error("vault_invalid_key_format");
}

function ensureKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const { dir, keyPath } = resolveVaultPaths(env);
  const existing = readExistingKey(keyPath);
  if (existing) return existing;
  const generated = randomBytes(KEY_BYTES);
  atomicWritePrivate(dir, keyPath, generated.toString("hex") + "\n");
  return generated;
}

export function encryptVaultPayload(data: VaultData, key: Buffer): string {
  if (key.length !== KEY_BYTES) {
    throw new Error("vault_invalid_key_length");
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(VAULT_AAD);
  const plaintext = Buffer.from(JSON.stringify(data), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope = {
    v: 1 as const,
    alg: "aes-256-gcm" as const,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
  return JSON.stringify(envelope, null, 2) + "\n";
}

export function decryptVaultPayload(rawText: string, key: Buffer): VaultData {
  if (key.length !== KEY_BYTES) {
    throw new Error("vault_invalid_key_length");
  }
  const parsedJson = JSON.parse(rawText);
  const env = vaultEnvelopeSchema.parse(parsedJson);
  const iv = Buffer.from(env.iv, "base64");
  const tag = Buffer.from(env.tag, "base64");
  const ciphertext = Buffer.from(env.ciphertext, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("vault_invalid_envelope");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
  return vaultDataSchema.parse(JSON.parse(plaintext));
}

function normalizeScopeKey(scopeKey: string): string {
  const trimmed = scopeKey.trim();
  if (!SAFE_SCOPE_KEY_RE.test(trimmed)) {
    throw new Error("vault_invalid_scope_key");
  }
  return trimmed;
}

let lastVaultWarning: string | undefined;

export function getLastVaultWarning(): string | undefined {
  return lastVaultWarning;
}

export function readVault(env: NodeJS.ProcessEnv = process.env): VaultReadResult {
  if (isVaultDisabled(env)) {
    lastVaultWarning = undefined;
    return { data: emptyVault(), corrupted: false };
  }
  const { keyPath, dataPath } = resolveVaultPaths(env);
  if (!existsSync(dataPath)) {
    lastVaultWarning = undefined;
    return { data: emptyVault(), corrupted: false };
  }
  try {
    const key = readExistingKey(keyPath);
    if (!key) {
      throw new Error("vault_missing_key");
    }
    assertPrivateFile(dataPath, MAX_VAULT_BYTES);
    const raw = readFileSync(dataPath, "utf8");
    const data = decryptVaultPayload(raw, key);
    lastVaultWarning = undefined;
    return { data, corrupted: false };
  } catch (err) {
    const reason =
      err instanceof Error && /^vault_[a-z_]+$/.test(err.message)
        ? err.message
        : "vault_decrypt_failed";
    lastVaultWarning = reason;
    console.warn(`[unapp:vault] fail-closed fallback to empty state (${reason})`);
    return { data: emptyVault(), corrupted: true, warning: reason };
  }
}

export function writeVault(
  data: VaultData,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isVaultDisabled(env)) return false;
  const checked = vaultDataSchema.parse(data);
  const { dir, dataPath } = resolveVaultPaths(env);
  const key = ensureKey(env);
  const encoded = encryptVaultPayload(checked, key);
  atomicWritePrivate(dir, dataPath, encoded);
  lastVaultWarning = undefined;
  return true;
}

export function saveMcpGrant(
  scopeKey: string,
  serviceId: Service,
  grant: "read" | "write",
  external?: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isVaultDisabled(env)) return false;
  const scope = normalizeScopeKey(scopeKey);
  const { data } = readVault(env);
  const currentScope = { ...(data.mcp[scope] ?? {}) };
  currentScope[serviceId] = {
    service: serviceId,
    grant,
    connected: true,
    ...(external ? { external: true } : {}),
    updatedAt: new Date().toISOString(),
  };
  data.mcp[scope] = currentScope;
  return writeVault(data, env);
}

export function removeMcpGrant(
  scopeKey: string,
  serviceId: Service,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isVaultDisabled(env)) return false;
  const scope = normalizeScopeKey(scopeKey);
  const { data, corrupted } = readVault(env);
  if (corrupted) return false;
  const currentScope = data.mcp[scope];
  if (!currentScope || !(serviceId in currentScope)) return false;
  delete currentScope[serviceId];
  if (Object.keys(currentScope).length === 0) {
    delete data.mcp[scope];
  }
  return writeVault(data, env);
}

export function getMcpGrants(
  scopeKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Partial<Record<Service, VaultMcpGrant>> {
  if (isVaultDisabled(env)) return {};
  let scope: string;
  try {
    scope = normalizeScopeKey(scopeKey);
  } catch {
    return {};
  }
  const { data } = readVault(env);
  return { ...(data.mcp[scope] ?? {}) };
}

export function saveGoogleToken(
  scopeKey: string,
  serviceId: Product,
  access: { token: string; until: number },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isVaultDisabled(env)) return false;
  const scope = normalizeScopeKey(scopeKey);
  if (!access.token || access.until <= Date.now()) return false;
  const { data } = readVault(env);
  const currentScope = { ...(data.google[scope] ?? {}) };
  currentScope[serviceId] = {
    token: access.token,
    until: Math.floor(access.until),
    updatedAt: new Date().toISOString(),
  };
  data.google[scope] = currentScope;
  return writeVault(data, env);
}

export function removeGoogleToken(
  scopeKey: string,
  serviceId: Product,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isVaultDisabled(env)) return false;
  const scope = normalizeScopeKey(scopeKey);
  const { data, corrupted } = readVault(env);
  if (corrupted) return false;
  const currentScope = data.google[scope];
  if (!currentScope || !(serviceId in currentScope)) return false;
  delete currentScope[serviceId];
  if (Object.keys(currentScope).length === 0) {
    delete data.google[scope];
  }
  return writeVault(data, env);
}

export function getGoogleTokens(
  scopeKey: string,
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): Partial<Record<Product, { token: string; until: number }>> {
  if (isVaultDisabled(env)) return {};
  let scope: string;
  try {
    scope = normalizeScopeKey(scopeKey);
  } catch {
    return {};
  }
  const { data } = readVault(env);
  const currentScope = data.google[scope];
  if (!currentScope) return {};
  const out: Partial<Record<Product, { token: string; until: number }>> = {};
  let pruned = false;
  for (const [k, entry] of Object.entries(currentScope) as Array<
    [Product, VaultGoogleToken | undefined]
  >) {
    if (!entry) continue;
    if (entry.until <= nowMs) {
      delete currentScope[k];
      pruned = true;
      continue;
    }
    out[k] = { token: entry.token, until: entry.until };
  }
  if (pruned) {
    if (Object.keys(currentScope).length === 0) delete data.google[scope];
    try {
      writeVault(data, env);
    } catch {
      /* ignore cleanup write error */
    }
  }
  return out;
}

export function savePluginSecrets(
  pluginId: string,
  secrets: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const id = normalizeScopeKey(pluginId);
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) {
    const key = k.trim();
    const val = v.trim();
    if (!key || key.length > 48 || !val || val.length > 4096 || /[\0\r\n]/.test(val)) {
      continue;
    }
    cleaned[key] = val;
  }
  if (Object.keys(cleaned).length === 0) return false;
  if (isVaultDisabled(env)) {
    const vk = volatileKey(env);
    const bucket = volatilePluginSecrets.get(vk) ?? {};
    bucket[id] = { ...(bucket[id] ?? {}), ...cleaned };
    volatilePluginSecrets.set(vk, bucket);
    return true;
  }
  const { data } = readVault(env);
  const map = { ...(data.pluginSecrets ?? {}) };
  map[id] = { ...(map[id] ?? {}), ...cleaned };
  data.pluginSecrets = map;
  return writeVault(data, env);
}

export function getPluginSecrets(
  pluginId: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  let id: string;
  try {
    id = normalizeScopeKey(pluginId);
  } catch {
    return {};
  }
  if (isVaultDisabled(env)) {
    const bucket = volatilePluginSecrets.get(volatileKey(env));
    return { ...(bucket?.[id] ?? {}) };
  }
  const { data } = readVault(env);
  return { ...(data.pluginSecrets?.[id] ?? {}) };
}

export function getAllPluginSecrets(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, Record<string, string>> {
  if (isVaultDisabled(env)) {
    const bucket = volatilePluginSecrets.get(volatileKey(env)) ?? {};
    const out: Record<string, Record<string, string>> = {};
    for (const [k, v] of Object.entries(bucket)) out[k] = { ...v };
    return out;
  }
  const { data } = readVault(env);
  const out: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(data.pluginSecrets ?? {})) {
    out[k] = { ...v };
  }
  return out;
}

export function removePluginSecrets(
  pluginId: string,
  fieldNames?: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  let id: string;
  try {
    id = normalizeScopeKey(pluginId);
  } catch {
    return false;
  }
  if (isVaultDisabled(env)) {
    const vk = volatileKey(env);
    const bucket = volatilePluginSecrets.get(vk);
    if (!bucket || !bucket[id]) return false;
    if (!fieldNames || fieldNames.length === 0) {
      delete bucket[id];
    } else {
      for (const f of fieldNames) delete bucket[id][f];
      if (Object.keys(bucket[id]).length === 0) delete bucket[id];
    }
    if (Object.keys(bucket).length === 0) volatilePluginSecrets.delete(vk);
    return true;
  }
  const { data, corrupted } = readVault(env);
  if (corrupted || !data.pluginSecrets?.[id]) return false;
  if (!fieldNames || fieldNames.length === 0) {
    delete data.pluginSecrets[id];
  } else {
    for (const f of fieldNames) delete data.pluginSecrets[id][f];
    if (Object.keys(data.pluginSecrets[id]).length === 0) {
      delete data.pluginSecrets[id];
    }
  }
  return writeVault(data, env);
}

export function clearVault(env: NodeJS.ProcessEnv = process.env): void {
  volatilePluginSecrets.delete(volatileKey(env));
  if (isVaultDisabled(env)) return;
  const { dataPath } = resolveVaultPaths(env);
  if (existsSync(dataPath)) {
    try {
      unlinkSync(dataPath);
    } catch {
      writeVault(emptyVault(), env);
    }
  }
  lastVaultWarning = undefined;
}

export function getVaultSummary(env: NodeJS.ProcessEnv = process.env): VaultSummary {
  if (isVaultDisabled(env)) {
    return {
      enabled: false,
      persistedMcpGrants: 0,
      persistedGoogleTokens: 0,
      persistedPluginSecrets: 0,
      scopes: 0,
      corrupted: false,
    };
  }
  const { data, corrupted } = readVault(env);
  const now = Date.now();
  let mcpCount = 0;
  let googleCount = 0;
  let pluginSecretCount = 0;
  const scopeSet = new Set<string>();
  for (const [scope, entries] of Object.entries(data.mcp)) {
    const count = Object.keys(entries).length;
    if (count > 0) {
      scopeSet.add(scope);
      mcpCount += count;
    }
  }
  for (const [scope, entries] of Object.entries(data.google)) {
    let valid = 0;
    for (const entry of Object.values(entries)) {
      if (entry && entry.until > now) valid++;
    }
    if (valid > 0) {
      scopeSet.add(scope);
      googleCount += valid;
    }
  }
  for (const entries of Object.values(data.pluginSecrets ?? {})) {
    pluginSecretCount += Object.keys(entries).length;
  }
  return {
    enabled: true,
    persistedMcpGrants: mcpCount,
    persistedGoogleTokens: googleCount,
    persistedPluginSecrets: pluginSecretCount,
    scopes: scopeSet.size,
    corrupted,
  };
}
