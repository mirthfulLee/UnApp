import { z } from "zod/v4";

export const CONTROL_MARKUP_RE = /[\p{Cc}\p{Cf}<>]/u;

export const wordSet = (words: string): ReadonlySet<string> =>
  new Set(words.trim().split(/\s+/));

export const isPrototypeKey = (key: string): boolean =>
  key === "__proto__" ||
  key === "constructor" ||
  key === "prototype" ||
  key in Object.prototype;

export const isPlainRecord = (raw: unknown): raw is Record<string, unknown> =>
  Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);

export const stripControlMarkup = (raw: string, maxLen?: number): string => {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}<>]/gu, "").trim();
  return maxLen !== undefined ? cleaned.slice(0, maxLen) : cleaned;
};

export const safeIdSchema = (max: number, pattern = /^[a-z][a-zA-Z0-9_.:-]*$/) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(pattern)
    .refine((x) => !isPrototypeKey(x), "Unsafe identifier");

export const safeTextSchema = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !CONTROL_MARKUP_RE.test(v), "Control characters or markup forbidden");

export const FORBIDDEN_VIEW_DATA_KEYS = wordSet(
  "rows data items invites events routes road results repos web trip matches payload snapshot datasets records",
);
export const FORBIDDEN_PERMISSION_KEYS = wordSet(
  "grant granted grants permissions token bearer allowWrite bypassReadKey autoApprove bypassConsent writeAccess confirmToken writeToken apiKey api_key githubToken authToken auth_token antigravityAuthToken",
);
export const FORBIDDEN_WRITE_KEYS = wordSet(
  "write mutate saveRow insert deleteRow commit append_note create_draft comment_issue write_preview writeConfirm",
);

export type ForbiddenKeyRule = {
  keys: ReadonlySet<string>;
  message: (context: string, key: string) => string;
};

export type WalkGuardOptions = {
  context: string;
  maxDepth?: number;
  rejectExecutable?: boolean;
  forbidden?: readonly ForbiddenKeyRule[];
  checkString?: (value: string, context: string) => void;
  allowFieldMap?: boolean;
  validateFieldMapValues?: boolean;
  makeError?: (message: string) => Error;
  protoMessage?: (context: string, key: string) => string;
};

export function walkSafePayload(raw: unknown, opts: WalkGuardOptions, depth = 0): void {
  const err = (msg: string) => (opts.makeError ? opts.makeError(msg) : Error(msg));
  if (depth > (opts.maxDepth ?? 16)) throw err(`${opts.context}: nesting limit exceeded`);
  if (raw === null || raw === undefined) return;
  if (opts.rejectExecutable && (typeof raw === "function" || typeof raw === "symbol")) {
    throw err(`${opts.context}: executable values are forbidden`);
  }
  if (typeof raw === "string") {
    opts.checkString?.(raw, opts.context);
    return;
  }
  if (typeof raw !== "object") return;
  if (Array.isArray(raw)) {
    for (const item of raw) walkSafePayload(item, opts, depth + 1);
    return;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (isPrototypeKey(key)) {
      throw err(
        opts.protoMessage
          ? opts.protoMessage(opts.context, key)
          : `${opts.context}: unsafe key "${key}"`,
      );
    }
    if (opts.allowFieldMap && key === "fieldMap") {
      const fm = obj[key];
      if (fm !== undefined) {
        if (!isPlainRecord(fm))
          throw err(`${opts.context}: fieldMap must be a plain object`);
        for (const fk of Object.getOwnPropertyNames(fm)) {
          if (isPrototypeKey(fk))
            throw err(`${opts.context}: unsafe fieldMap key "${fk}"`);
          const fv = fm[fk];
          if (
            opts.validateFieldMapValues &&
            (typeof fv !== "string" || isPrototypeKey(fv))
          ) {
            throw err(`${opts.context}: unsafe fieldMap value for "${fk}"`);
          }
          walkSafePayload(
            fv,
            { ...opts, context: `${opts.context}.fieldMap` },
            depth + 1,
          );
        }
      }
      continue;
    }
    for (const rule of opts.forbidden ?? []) {
      if (rule.keys.has(key)) throw err(rule.message(opts.context, key));
    }
    walkSafePayload(obj[key], { ...opts, context: `${opts.context}.${key}` }, depth + 1);
  }
}

export const PURE_VIEW_FORBIDDEN_RULES: readonly ForbiddenKeyRule[] = [
  {
    keys: FORBIDDEN_VIEW_DATA_KEYS,
    message: (c, k) => `${c}: embedded business data key "${k}" is forbidden`,
  },
  {
    keys: FORBIDDEN_PERMISSION_KEYS,
    message: (c, k) => `${c}: capability/permission key "${k}" is forbidden`,
  },
  {
    keys: FORBIDDEN_WRITE_KEYS,
    message: (c, k) => `${c}: direct write directive "${k}" is forbidden`,
  },
];

export function stripForbiddenKeys(
  raw: unknown,
  forbidden: ReadonlySet<string>,
  depth = 0,
): unknown {
  if (depth > 20 || raw === null || typeof raw !== "object") return raw;
  if (Array.isArray(raw))
    return raw.map((item) => stripForbiddenKeys(item, forbidden, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPrototypeKey(k) && !forbidden.has(k))
      out[k] = stripForbiddenKeys(v, forbidden, depth + 1);
  }
  return out;
}
