import {say} from "./locale.ts";
import { randomBytes, createHash } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod/v4";
import {
  action,
  product,
  products,
  targets,
  redirect,
  states,
  type Product,
  type State,
  type Reply,
  type Status,
} from "../src/google.ts";
import { ServiceError, exchange, googleJson, remote, probe, read } from "./googleTools.ts";
import {
  getGoogleTokens,
  removeGoogleToken,
  saveGoogleToken,
} from "./sessionVault.ts";

const registration = z.object({
  web: z.object({
    client_id: z.string().regex(/^[\w-]+\.apps\.googleusercontent\.com$/),
    client_secret: z.string().min(1).max(1024),
    redirect_uris: z.array(z.string()).refine((v) => v.includes(redirect)),
  }),
});
function load() {
  const path = resolve(homedir(), ".config/unapp/google.json");
  if (!existsSync(path)) throw new ServiceError("missing");
  try {
    const file = lstatSync(path);
    if (
      !file.isFile() ||
      file.uid !== process.getuid?.() ||
      (file.mode & 0o077) !== 0 ||
      file.size > 32768
    )
      throw Error();
    return registration.parse(JSON.parse(readFileSync(path, "utf8"))).web;
  } catch {
    throw new ServiceError("invalid");
  }
}

type Link = {
  state?: State;
  access?: { token: string; until: number };
  check?: Record<string, boolean>;
};
type Session = {
  last: number;
  vaultKey: string;
  links: Record<Product, Link>;
  pending?: { state: string; verifier: string; until: number; service: Product };
  busy: boolean;
};
const sessions = new Map<string, Session>();
const random = () => randomBytes(32).toString("base64url");
const scope = (service: Product) => "https://www.googleapis.com/auth/" + products[service].scope;
const cookie = "unapp_google";

export function resetGoogleSessions() {
  sessions.clear();
}

function hydrateSessionFromVault(vaultKey: string): Session | undefined {
  const persisted = getGoogleTokens(vaultKey);
  const entries = Object.entries(persisted) as Array<
    [Product, { token: string; until: number } | undefined]
  >;
  if (!entries.length) return undefined;
  const links: Record<Product, Link> = { gmail: {}, calendar: {}, drive: {}, sheets: {} };
  for (const [svc, tok] of entries) {
    if (tok && tok.until > Date.now()) {
      links[svc] = { access: tok, state: "connected" };
    }
  }
  const s: Session = { last: Date.now(), vaultKey, links, busy: false };
  sessions.set(vaultKey, s);
  return s;
}

function getSession(req: IncomingMessage, opts?: { scopeKey?: string }) {
  const cookieValue = req.headers.cookie
    ?.split(/;\s*/)
    .find((c) => c.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);
  const key = opts?.scopeKey?.trim() || cookieValue;
  if (!key) return;
  const s = sessions.get(key);
  if (!s) {
    return hydrateSessionFromVault(key);
  }
  if (Date.now() - s.last >= 600000) {
    sessions.delete(key);
    return hydrateSessionFromVault(key);
  }
  s.last = Date.now();
  return s;
}
function expire(s: Session) {
  if (s.pending && s.pending.until <= Date.now()) s.pending = undefined;
  for (const [svc, l] of Object.entries(s.links) as Array<[Product, Link]>)
    if (l.access && l.access.until <= Date.now()) {
      l.access = undefined;
      l.state = "expired";
      try {
        removeGoogleToken(s.vaultKey, svc);
      } catch {
        /* ignore vault cleanup error */
      }
    }
}
setInterval(() => {
  for (const [key, s] of sessions) {
    if (Date.now() - s.last >= 600000) sessions.delete(key);
    else expire(s);
  }
}, 30000).unref();
function list(s: Session): Status[] {
  expire(s);
  let setup: State = "ready";
  try {
    load();
  } catch (e) {
    setup = e instanceof ServiceError ? e.state : "invalid";
  }
  return product.options.map((service) => {
    const l = s.links[service];
    const state = s.pending?.service === service ? "pending" : (l.state ?? setup);
    return { service, state, configured: setup === "ready", authorized: !!l.access, check: l.check };
  });
}
function start(s: Session, service: Product) {
  const client = load();
  const state = random(),
    verifier = random();
  s.pending = { service, state, verifier, until: Date.now() + 300000 };
  s.links[service] = {};
  const params = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: "code",
    scope: scope(service),
    state,
    access_type: "online",
    include_granted_scopes: "false",
    prompt: "select_account consent",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + params;
}
export async function callback(
  req: IncomingMessage,
  res: ServerResponse,
  opts?: { scopeKey?: string },
) {
  const s = getSession(req, opts);
  const q = new URL(req.url!, redirect).searchParams;
  const pending = s?.pending;
  if (s && pending && !s.busy && pending.state === q.get("state") && q.getAll("state").length === 1) {
    s.pending = undefined;
    const { service, verifier } = pending;
    const l = s.links[service];
    s.busy = true;
    try {
      if (pending.until <= Date.now()) throw new ServiceError("expired");
      const code = q.get("code");
      if (!code || q.has("error") || code.length > 4096 || q.getAll("code").length !== 1)
        throw new ServiceError("denied");
      const { client_id, client_secret } = load();
      const raw = await googleJson(exchange, {
        method: "POST",
        body: new URLSearchParams({
          client_id,
          client_secret,
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
          grant_type: "authorization_code",
        }),
      });
      const data = z
        .object({
          access_token: z.string().min(1).max(8192),
          expires_in: z.number().int().positive(),
          scope: z.string(),
          token_type: z.literal("Bearer"),
        })
        .parse(raw);
      if (data.scope.trim() !== scope(service)) throw new ServiceError("blocked");
      await remote(service, { token: data.access_token }, AbortSignal.timeout(22000));
      l.access = {
        token: data.access_token,
        until: Date.now() + Math.min(data.expires_in * 1000, 3600000) - 30000,
      };
      l.state = "connected";
      try {
        saveGoogleToken(s.vaultKey, service, l.access);
      } catch {
        /* ignore vault IO error */
      }
    } catch (e) {
      l.state = e instanceof ServiceError ? e.state : "failure";
    } finally {
      s.busy = false;
    }
  }
  // Never reflect authorization parameters into assets, client code or logs.
  res.writeHead(303, {
    Location: "/#google",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end();
}
export async function google(
  req: IncomingMessage,
  res: ServerResponse,
  data: unknown,
  signal: AbortSignal,
  opts?: { scopeKey?: string },
): Promise<Reply> {
  const parsed = action.safeParse(data);
  if (!parsed.success) return { list: [], message: say("请求参数无效") };
  const a = parsed.data;
  let s = getSession(req, opts);
  if (!s) {
    if (sessions.size >= 48) return { list: [], message: say("连接数已满") };
    const id = opts?.scopeKey?.trim() || random();
    s = {
      last: Date.now(),
      vaultKey: id,
      links: { gmail: {}, calendar: {}, drive: {}, sheets: {} },
      busy: false,
    };
    sessions.set(id, s);
    if (!opts?.scopeKey?.trim()) {
      res.setHeader("Set-Cookie", cookie + "=" + id + "; HttpOnly; SameSite=Lax; Path=/api/google");
    }
  }
  expire(s);
  if (a.op === "status") return { list: list(s) };
  if (s.busy) return { list: list(s), message: say("请等当前请求完成") };
  const service = "service" in a ? a.service : targets[a.op];
  const l = s.links[service];
  s.busy = true;
  try {
    switch (a.op) {
      case "probe": {
        l.check = await probe(service);
        l.state = Object.values(l.check).every(Boolean)
          ? l.access
            ? "connected"
            : undefined
          : "unreachable";
        return { list: list(s) };
      }
      case "login": {
        const login = start(s, service);
        return { list: list(s), login };
      }
      case "disconnect": {
        if (s.pending?.service === service) s.pending = undefined;
        s.links[service] = {};
        try {
          removeGoogleToken(s.vaultKey, service);
        } catch {
          /* ignore vault IO error */
        }
        return { list: list(s) };
      }
      default: {
        if (!l.access) return { list: list(s), message: say("请先授权此服务") };
        const grid = await read(a, { token: l.access.token }, signal);
        l.state = "connected";
        return { list: list(s), grid };
      }
    }
  } catch (e) {
    l.state = e instanceof ServiceError ? e.state : "failure";
    if (l.state === "expired") {
      l.access = undefined;
      try {
        removeGoogleToken(s.vaultKey, service);
      } catch {
        /* ignore vault IO error */
      }
    }
    return { list: list(s), message: states[l.state] };
  } finally {
    s.busy = false;
  }
}
