import tls from "node:tls";
import {
  IMAP_PRESETS,
  type MailMessageDetail,
  type MailMessageSummary,
} from "../../src/servicePluginTypes.ts";
import { PluginDriverError, isOfflinePluginsMode, isPrivateOrBlockedIp } from "./httpSafe.ts";
import type { DriverContext } from "./searchDrivers.ts";
import { isIP } from "node:net";

const MAX_IMAP_RESPONSE_BYTES = 512 * 1024;
const IMAP_TIMEOUT_MS = 8_000;

function decodeQuotedPrintable(input: string, charset = "utf-8"): string {
  const unfolded = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    if (unfolded[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff);
    }
  }
  try {
    return new TextDecoder(charset, { fatal: false }).decode(new Uint8Array(bytes));
  } catch {
    return Buffer.from(bytes).toString("utf8");
  }
}

export function decodeMimeHeader(raw: string): string {
  if (!raw) return "";
  const unfolded = raw.replace(/\r?\n[ \t]+/g, " ").trim();
  return unfolded.replace(
    /=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi,
    (_, rawCharset: string, encoding: string, payload: string) => {
      const charset = rawCharset.trim().toLowerCase();
      try {
        if (encoding.toUpperCase() === "B") {
          const buf = Buffer.from(payload, "base64");
          return new TextDecoder(charset, { fatal: false }).decode(buf);
        }
        return decodeQuotedPrintable(payload.replace(/_/g, " "), charset);
      } catch {
        return payload;
      }
    },
  );
}

function escapeImapString(val: string): string {
  if (/[\r\n\0]/.test(val)) {
    throw new PluginDriverError("invalid_input", "IMAP credential contains illegal characters.", 400);
  }
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function resolveImapConnectionConfig(ctx: DriverContext): {
  host: string;
  port: number;
  user: string;
  password: string;
  allowInsecureTestTls: boolean;
} {
  const presetKey =
    typeof ctx.prefs.imapPreset === "string" && ctx.prefs.imapPreset in IMAP_PRESETS
      ? (ctx.prefs.imapPreset as keyof typeof IMAP_PRESETS)
      : "custom";
  const preset = IMAP_PRESETS[presetKey];
  const host = (
    typeof ctx.prefs.imapHost === "string" && ctx.prefs.imapHost.trim()
      ? ctx.prefs.imapHost.trim()
      : preset.host
  ).toLowerCase();
  const port =
    typeof ctx.prefs.imapPort === "number" &&
    Number.isInteger(ctx.prefs.imapPort) &&
    ctx.prefs.imapPort >= 1 &&
    ctx.prefs.imapPort <= 65535
      ? ctx.prefs.imapPort
      : preset.port;
  const user = typeof ctx.prefs.imapUser === "string" ? ctx.prefs.imapUser.trim() : "";
  const password = ctx.secrets.password?.trim() || "";

  if (!host || !user || !password) {
    throw new PluginDriverError(
      "not_configured",
      "IMAP requires host (or preset), email username, and app password/authorization code.",
      400,
    );
  }

  const testHost = ctx.env.UNAPP_IMAP_TEST_HOST?.trim().toLowerCase();
  const isAllowedTestHost = Boolean(testHost && host === testHost);
  if (!isAllowedTestHost) {
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      (isIP(host) && isPrivateOrBlockedIp(host))
    ) {
      throw new PluginDriverError(
        "ssrf_blocked",
        `Blocked: IMAP host "${host}" is restricted.`,
        403,
      );
    }
  }

  return {
    host,
    port,
    user,
    password,
    allowInsecureTestTls:
      isAllowedTestHost && ctx.env.UNAPP_IMAP_ALLOW_INSECURE_TEST_TLS === "1",
  };
}

class ReadOnlyImapClient {
  private socket: tls.TLSSocket | null = null;
  private buffer = "";
  private tagCounter = 0;
  private waiters: Array<{
    predicate: (buf: string) => boolean;
    resolve: (chunk: string) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  async connect(opts: {
    host: string;
    port: number;
    rejectUnauthorized: boolean;
    signal: AbortSignal;
  }): Promise<string> {
    if (opts.signal.aborted) {
      throw new PluginDriverError("timeout", "IMAP connection aborted.", 504);
    }
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
        reject(new PluginDriverError("timeout", "IMAP TLS connect timed out.", 504));
      }, IMAP_TIMEOUT_MS);

      const sock = tls.connect({
        host: opts.host,
        port: opts.port,
        servername: isIP(opts.host) ? undefined : opts.host,
        rejectUnauthorized: opts.rejectUnauthorized,
      });
      this.socket = sock;
      sock.setEncoding("utf8");

      const onAbort = () => {
        clearTimeout(timer);
        this.close();
        reject(new PluginDriverError("timeout", "IMAP request aborted.", 504));
      };
      opts.signal.addEventListener("abort", onAbort, { once: true });

      sock.on("error", (err) => {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", onAbort);
        this.failWaiters(
          new PluginDriverError("upstream_failed", `IMAP TLS error: ${err.message.slice(0, 120)}`, 502),
        );
        reject(
          new PluginDriverError("upstream_failed", `IMAP TLS error: ${err.message.slice(0, 120)}`, 502),
        );
      });

      sock.on("data", (chunk: string) => {
        this.buffer += chunk;
        if (Buffer.byteLength(this.buffer, "utf8") > MAX_IMAP_RESPONSE_BYTES) {
          this.close();
          this.failWaiters(
            new PluginDriverError("payload_too_large", "IMAP response exceeded 512 KB.", 413),
          );
          return;
        }
        this.flushWaiters();
      });

      sock.once("secureConnect", () => {
        this.waitFor((buf) => /\r?\n/.test(buf))
          .then((greeting) => {
            clearTimeout(timer);
            opts.signal.removeEventListener("abort", onAbort);
            const firstLine = greeting.split(/\r?\n/)[0] ?? "";
            if (!firstLine.startsWith("* OK") && !firstLine.startsWith("* PREAUTH")) {
              reject(new PluginDriverError("upstream_failed", "Unexpected IMAP greeting.", 502));
              return;
            }
            resolve(firstLine);
          })
          .catch((err) => {
            clearTimeout(timer);
            opts.signal.removeEventListener("abort", onAbort);
            reject(err);
          });
      });
    });
  }

  private waitFor(predicate: (buf: string) => boolean): Promise<string> {
    if (predicate(this.buffer)) {
      const out = this.buffer;
      this.buffer = "";
      return Promise.resolve(out);
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new PluginDriverError("timeout", "IMAP command timed out.", 504));
      }, IMAP_TIMEOUT_MS);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  private flushWaiters() {
    for (let i = 0; i < this.waiters.length; ) {
      const w = this.waiters[i];
      if (w.predicate(this.buffer)) {
        clearTimeout(w.timer);
        this.waiters.splice(i, 1);
        const out = this.buffer;
        this.buffer = "";
        w.resolve(out);
      } else {
        i += 1;
      }
    }
  }

  private failWaiters(err: Error) {
    const list = this.waiters.splice(0);
    for (const w of list) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  /**
   * Issues a strictly allowlisted read-only IMAP command.
   * NEVER permits SELECT, STORE, EXPUNGE, DELETE, APPEND, COPY, MOVE, or CREATE.
   */
  async command(cmd: string): Promise<string> {
    const verb = cmd.trim().split(/\s+/)[0]?.toUpperCase();
    const allowedVerbs = new Set(["LOGIN", "EXAMINE", "FETCH", "UID", "LOGOUT", "NOOP"]);
    if (!verb || !allowedVerbs.has(verb)) {
      throw new PluginDriverError(
        "invalid_input",
        `Blocked non-read-only IMAP verb "${verb ?? ""}".`,
        403,
      );
    }
    if (verb === "UID" && !/^UID\s+FETCH\b/i.test(cmd.trim())) {
      throw new PluginDriverError("invalid_input", "Blocked non-read-only IMAP UID command.", 403);
    }
    if (!this.socket || this.socket.destroyed) {
      throw new PluginDriverError("upstream_failed", "IMAP socket is closed.", 502);
    }
    const tag = `U${++this.tagCounter}`;
    const taggedRe = new RegExp(`(?:^|\\r?\\n)${tag}\\s+(OK|NO|BAD)[^\\r\\n]*\\r?\\n`, "i");
    this.socket.write(`${tag} ${cmd}\r\n`);
    const response = await this.waitFor((buf) => taggedRe.test(buf));
    const statusMatch = response.match(new RegExp(`(?:^|\\r?\\n)${tag}\\s+(OK|NO|BAD)\\s*([^\\r\\n]*)`, "i"));
    const status = statusMatch?.[1]?.toUpperCase();
    if (status !== "OK") {
      throw new PluginDriverError(
        "upstream_failed",
        `IMAP ${verb} failed (${status ?? "ERR"}): ${(statusMatch?.[2] ?? "").slice(0, 120)}`,
        status === "NO" && verb === "LOGIN" ? 401 : 502,
      );
    }
    return response;
  }

  close() {
    this.failWaiters(new PluginDriverError("upstream_failed", "IMAP connection closed.", 502));
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
  }
}

function parseHeadersBlock(rawHeaders: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = decodeMimeHeader(line.slice(idx + 1).trim());
    if (key && !(key in headers)) headers[key] = val;
  }
  return headers;
}

function parseFetchHeaderBlocks(rawResponse: string): MailMessageSummary[] {
  const out: MailMessageSummary[] = [];
  const fetchRe = /\*\s+(\d+)\s+FETCH\s+\(([\s\S]*?)(?=\r?\n\*\s+\d+\s+FETCH|\r?\nU\d+\s+OK)/gi;
  let m: RegExpExecArray | null;
  while ((m = fetchRe.exec(rawResponse)) !== null) {
    const seq = m[1];
    const block = m[2];
    const uidMatch = block.match(/\bUID\s+(\d+)/i);
    const uid = uidMatch ? Number(uidMatch[1]) : Number(seq);
    const literalMatch = block.match(/\{\d+\}\r?\n([\s\S]*)/);
    const headerText = literalMatch ? literalMatch[1].replace(/\)\s*$/, "") : block;
    const headers = parseHeadersBlock(headerText);
    out.push({
      id: String(uid),
      uid,
      subject: (headers.subject || "(No Subject)").slice(0, 200),
      from: (headers.from || "unknown").slice(0, 140),
      date: (headers.date || "").slice(0, 64),
      source: "imap-mail",
    });
  }
  return out.reverse();
}

export async function invokeImapMail(
  method: string,
  args: Record<string, unknown>,
  ctx: DriverContext,
): Promise<unknown> {
  if (isOfflinePluginsMode(ctx.env)) {
    if (method === "test_connection") {
      return { ok: true, mailbox: "INBOX", readOnly: true, exists: 3, source: "imap-offline" };
    }
    if (method === "list_messages") {
      return {
        mailbox: "INBOX",
        readOnly: true,
        items: [
          {
            id: "101",
            uid: 101,
            subject: "周四产品评审议程与准备材料",
            from: "Lin <lin@example.org>",
            date: "2026-12-26 09:15",
            snippet: "请提前查看最新界面交互原型与上线检查清单，会议室 A302 见。",
            source: "imap-offline",
          },
          {
            id: "102",
            uid: 102,
            subject: "您的酒店预订已确认 · 上海外滩悦享酒店",
            from: "Booking Notice <stay@example.org>",
            date: "2026-12-25 18:40",
            snippet: "入住日期：12月28日，含双早及免费延迟退房至 14:00。",
            source: "imap-offline",
          },
          {
            id: "103",
            uid: 103,
            subject: "12 月账单与消费汇总已生成",
            from: "Billing <billing@example.org>",
            date: "2026-12-24 11:05",
            snippet: "本月账单已完成结算，可在附件或正文查看分类明细。",
            source: "imap-offline",
          },
        ],
      };
    }
    if (method === "read_message" || method === "detail") {
      const id = String(args.uid ?? args.id ?? "101");
      const bodies: Record<string, { subject: string; from: string; to: string; date: string; bodyText: string }> = {
        "101": {
          subject: "周四产品评审议程与准备材料",
          from: "Lin <lin@example.org>",
          to: "me@example.org",
          date: "2026-12-26 09:15",
          bodyText:
            "大家好：\n\n周四下午 14:00 在 A302 会议室进行产品体验评审，主要议程如下：\n1. 商品导购多级详情与比价体验走查；\n2. 地图店铺详情、目的地天气与同图路线切换演示；\n3. 移动端 390px 屏幕适配与性能指标复核。\n\n请大家会前过一遍演示清单，有问题随时回复。",
        },
        "102": {
          subject: "您的酒店预订已确认 · 上海外滩悦享酒店",
          from: "Booking Notice <stay@example.org>",
          to: "me@example.org",
          date: "2026-12-25 18:40",
          bodyText:
            "尊敬的旅客：\n\n您的预订已确认：\n- 酒店：上海外滩悦享酒店（黄浦区中山东一路 18 号）\n- 入住：2026-12-28 14:00 后\n- 退房：2026-12-30 14:00 前（已享延迟退房）\n- 礼遇：含双人自助早餐与欢迎饮品\n\n祝您旅途愉快！",
        },
        "103": {
          subject: "12 月账单与消费汇总已生成",
          from: "Billing <billing@example.org>",
          to: "me@example.org",
          date: "2026-12-24 11:05",
          bodyText:
            "您好：\n\n您的 12 月消费汇总已生成：\n- 餐饮与日常：¥1,420\n- 交通与出行：¥680\n- 数码与办公：¥1,299\n\n如需核对单笔明细，请登录账单中心查看。",
        },
      };
      const hit = bodies[id] ?? bodies["101"];
      return {
        id,
        uid: Number(id) || 101,
        subject: hit.subject,
        from: hit.from,
        to: hit.to,
        date: hit.date,
        bodyText: hit.bodyText,
        truncated: false,
        source: "imap-offline",
      };
    }
  }

  const cfg = resolveImapConnectionConfig(ctx);
  const client = new ReadOnlyImapClient();
  try {
    await client.connect({
      host: cfg.host,
      port: cfg.port,
      rejectUnauthorized: !cfg.allowInsecureTestTls,
      signal: ctx.signal,
    });
    await client.command(`LOGIN ${escapeImapString(cfg.user)} ${escapeImapString(cfg.password)}`);
    // Strictly read-only EXAMINE INBOX — NEVER mutates \Seen flags or deletes messages!
    const examineRes = await client.command("EXAMINE INBOX");
    const existsMatch = examineRes.match(/\*\s+(\d+)\s+EXISTS/i);
    const totalExists = existsMatch ? Number(existsMatch[1]) : 0;

    if (method === "test_connection") {
      await client.command("LOGOUT").catch(() => {});
      return {
        ok: true,
        host: cfg.host,
        port: cfg.port,
        mailbox: "INBOX",
        readOnly: true,
        exists: totalExists,
        source: "imap-mail",
      };
    }

    if (method === "list_messages") {
      const limit =
        typeof args.limit === "number"
          ? Math.min(25, Math.max(1, Math.trunc(args.limit)))
          : 10;
      if (totalExists === 0) {
        await client.command("LOGOUT").catch(() => {});
        return { mailbox: "INBOX", readOnly: true, total: 0, items: [], source: "imap-mail" };
      }
      const startSeq = Math.max(1, totalExists - limit + 1);
      const fetchRes = await client.command(
        `FETCH ${startSeq}:${totalExists} (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE)])`,
      );
      await client.command("LOGOUT").catch(() => {});
      const items = parseFetchHeaderBlocks(fetchRes);
      return {
        mailbox: "INBOX",
        readOnly: true,
        total: totalExists,
        items,
        source: "imap-mail",
      };
    }

    if (method === "read_message" || method === "detail") {
      const rawUid = args.uid ?? args.id;
      const uid = typeof rawUid === "number" ? Math.trunc(rawUid) : Number(String(rawUid ?? ""));
      if (!Number.isInteger(uid) || uid <= 0 || uid > 2_000_000_000) {
        throw new PluginDriverError("invalid_input", "read_message requires a positive numeric uid/id.", 400);
      }
      const fetchRes = await client.command(
        `UID FETCH ${uid} (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO DATE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT])`,
      );
      await client.command("LOGOUT").catch(() => {});

      const literals: string[] = [];
      const litRe = /\{(\d+)\}\r?\n/g;
      let match: RegExpExecArray | null;
      while ((match = litRe.exec(fetchRes)) !== null) {
        const byteLen = Number(match[1]);
        const startPos = match.index + match[0].length;
        const slice = Buffer.from(fetchRes.slice(startPos), "utf8")
          .subarray(0, byteLen)
          .toString("utf8");
        literals.push(slice);
      }
      const headers = parseHeadersBlock(literals[0] ?? "");
      let rawBody = literals[1] ?? "";
      const cte = (headers["content-transfer-encoding"] ?? "").toLowerCase();
      if (cte.includes("base64")) {
        try {
          rawBody = Buffer.from(rawBody.replace(/\s+/g, ""), "base64").toString("utf8");
        } catch {
          /* keep raw */
        }
      } else if (cte.includes("quoted-printable")) {
        rawBody = decodeQuotedPrintable(rawBody);
      }
      const maxChars = 4000;
      const cleanBody = rawBody.replace(/<[^>]+>/g, " ").replace(/\r\n/g, "\n").trim();
      const truncated = cleanBody.length > maxChars;
      const detail: MailMessageDetail = {
        id: String(uid),
        uid,
        subject: (headers.subject || "(No Subject)").slice(0, 200),
        from: (headers.from || "unknown").slice(0, 140),
        ...(headers.to ? { to: headers.to.slice(0, 140) } : {}),
        date: (headers.date || "").slice(0, 64),
        bodyText: cleanBody.slice(0, maxChars),
        truncated,
        source: "imap-mail",
      };
      return detail;
    }

    throw new PluginDriverError("invalid_input", `Unsupported method "${method}" on imap-mail.`, 400);
  } finally {
    client.close();
  }
}
