import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { containsHardBlockedSensitivePath } from "../executionPolicy.ts";
import type { AgentReachAdapter } from "./agentReachAdapter.ts";
import type { BrowserBridgeManager } from "./browserBridgeManager.ts";
import {
  buildActionConfirmationRequired,
  ConfirmationTokenStore,
  detectHumanHandoff,
} from "./safetyGuards.ts";
import type {
  XiaohongshuComment,
  XiaohongshuDraftPreview,
  XiaohongshuNoteActionResult,
  XiaohongshuNoteDraftInput,
  XiaohongshuNoteItem,
  XiaohongshuSearchResult,
} from "./types.ts";

export const XHS_CREATOR_PUBLISH_URL =
  "https://creator.xiaohongshu.com/publish/publish";

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".heic",
]);

const WARNING_COMMENT_RE =
  /避坑|排雷|踩雷|别买|智商税|劝退|翻车|不推荐|很差|差评|虚假|假货|割韭菜|后悔|慎入|雷区/;

function normalizeComments(raw: unknown): XiaohongshuComment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry): XiaohongshuComment | null => {
      if (!entry || typeof entry !== "object") return null;
      const rec = entry as Record<string, unknown>;
      const content = String(rec.content ?? rec.text ?? "").trim();
      if (!content) return null;
      const likes = Number(rec.likes ?? rec.likeCount);
      return {
        author: String(rec.author ?? rec.user ?? "匿名用户").trim() || "匿名用户",
        content,
        ...(Number.isFinite(likes) ? { likes } : {}),
        isWarning:
          typeof rec.isWarning === "boolean"
            ? rec.isWarning
            : WARNING_COMMENT_RE.test(content),
      };
    })
    .filter((c): c is XiaohongshuComment => c !== null);
}

function normalizeXhsNote(raw: unknown, idx: number): XiaohongshuNoteItem {
  const rec = (raw && typeof raw === "object"
    ? raw
    : {}) as Record<string, unknown>;
  const metricsRec =
    rec.metrics && typeof rec.metrics === "object"
      ? (rec.metrics as Record<string, unknown>)
      : {};
  const likes = Number(metricsRec.likes ?? rec.likes ?? rec.likedCount ?? 0);
  const collects = Number(
    metricsRec.collects ?? rec.collects ?? rec.collectedCount ?? 0,
  );
  const comments = Number(
    metricsRec.comments ?? rec.comments ?? rec.commentCount ?? 0,
  );
  const noteId = String(rec.noteId ?? rec.id ?? `xhs-${idx}`);
  const url =
    typeof rec.url === "string" && rec.url.trim()
      ? rec.url.trim()
      : `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`;

  return {
    noteId,
    title: String(rec.title ?? "").trim() || `小红书笔记 ${idx + 1}`,
    author: String(rec.author ?? rec.nickname ?? "未知作者").trim() || "未知作者",
    ...(typeof rec.authorId === "string" ? { authorId: rec.authorId } : {}),
    summary: String(rec.summary ?? rec.desc ?? rec.content ?? "")
      .trim()
      .slice(0, 600),
    ...(typeof rec.content === "string" ? { content: rec.content } : {}),
    ...(typeof rec.coverUrl === "string" || typeof rec.cover === "string"
      ? { coverUrl: String(rec.coverUrl ?? rec.cover) }
      : {}),
    ...(Array.isArray(rec.images)
      ? { images: rec.images.filter((v): v is string => typeof v === "string") }
      : {}),
    metrics: {
      likes: Number.isFinite(likes) ? likes : 0,
      collects: Number.isFinite(collects) ? collects : 0,
      comments: Number.isFinite(comments) ? comments : 0,
    },
    hotComments: normalizeComments(rec.hotComments ?? rec.commentsList),
    ...(Array.isArray(rec.tags)
      ? { tags: rec.tags.filter((t): t is string => typeof t === "string") }
      : {}),
    url,
  };
}

function sanitizeImagePaths(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return [];
  const cleaned: string[] = [];
  for (const raw of paths.slice(0, 18)) {
    const p = raw.trim();
    if (!p) continue;
    if (/[\0\r\n]/.test(p)) {
      throw new Error(`Invalid image path "${p}".`);
    }
    if (containsHardBlockedSensitivePath(p)) {
      throw new Error(
        `Blocked: image path "${p}" references a restricted/sensitive directory.`,
      );
    }
    const ext = extname(p).toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(
        `Unsupported Xiaohongshu image format "${ext || "(none)"}". Allowed: png, jpg, jpeg, webp, heic.`,
      );
    }
    cleaned.push(p);
  }
  return cleaned;
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tags) {
    const clean = t.trim().replace(/^#+/, "");
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export class XiaohongshuWorkflow {
  private readonly browserBridge: BrowserBridgeManager;
  private readonly agentReach?: AgentReachAdapter;
  private readonly confirmations: ConfirmationTokenStore;

  constructor(opts: {
    browserBridge: BrowserBridgeManager;
    agentReach?: AgentReachAdapter;
    confirmations?: ConfirmationTokenStore;
  }) {
    this.browserBridge = opts.browserBridge;
    this.agentReach = opts.agentReach;
    this.confirmations = opts.confirmations ?? new ConfirmationTokenStore();
  }

  /**
   * Authenticated Xiaohongshu keyword search extracting title, author, summary,
   * cover image, likes/collects/comments metrics, and hot/warning comments.
   * Uses Agent-Reach fast read when ready and `preferBrowser !== true`, falling
   * back automatically to `BrowserBridgeManager`.
   */
  async searchNotes(opts: {
    query: string;
    limit?: number;
    preferBrowser?: boolean;
    signal?: AbortSignal;
  }): Promise<XiaohongshuSearchResult> {
    const query = opts.query.trim();
    if (!query) {
      throw new Error("Xiaohongshu search query must not be empty.");
    }
    const limit = Math.max(1, Math.min(20, Math.floor(opts.limit ?? 8)));
    let fallbackReason: string | undefined;

    if (this.agentReach && !opts.preferBrowser) {
      const readiness = await this.agentReach.isPlatformReady(
        "xiaohongshu",
        opts.signal,
      );
      if (readiness.ready) {
        try {
          const items = await this.agentReach.search({
            platform: "xiaohongshu",
            query,
            limit,
            signal: opts.signal,
          });
          return {
            status: "ok",
            query,
            notes: items.map((item, idx) =>
              normalizeXhsNote(
                {
                  noteId: item.id,
                  title: item.title,
                  author: item.author,
                  summary: item.summary,
                  coverUrl: item.coverUrl,
                  metrics: item.metrics,
                  tags: item.tags,
                  url: item.url,
                },
                idx,
              ),
            ),
            routing: {
              engine: "agent-reach",
              fallbackUsed: false,
            },
          };
        } catch (err) {
          fallbackReason = `agent-reach xiaohongshu failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        fallbackReason = !readiness.report.installed
          ? "agent-reach CLI not installed"
          : "agent-reach xiaohongshu channel not ready";
      }
    }

    const searchUrl = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(query)}`;
    const resp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: "xhs_search_notes",
        platform: "xiaohongshu",
        url: searchUrl,
        payload: { query, limit },
        createdAt: new Date().toISOString(),
      },
      opts.signal,
    );

    if (resp.handoff) return resp.handoff;
    if (resp.pageSnapshot) {
      const handoff = detectHumanHandoff(resp.pageSnapshot, "xiaohongshu");
      if (handoff) return handoff;
    }
    if (!resp.ok) {
      throw new Error(resp.error || "Xiaohongshu authenticated search failed.");
    }

    const rawNotes =
      resp.data?.notes ??
      resp.data?.items ??
      resp.pageSnapshot?.structuredData?.notes ??
      [];
    const notes = Array.isArray(rawNotes)
      ? rawNotes.slice(0, limit).map((n, idx) => normalizeXhsNote(n, idx))
      : [];

    return {
      status: "ok",
      query,
      notes,
      routing: {
        engine: "browser-bridge",
        fallbackUsed: Boolean(this.agentReach && !opts.preferBrowser),
        fallbackReason,
        bridgeMode: this.browserBridge.getMode(),
      },
    };
  }

  /**
   * Prepares a Xiaohongshu Creator Center (`creator.xiaohongshu.com`)图文 note.
   *
   * Safety invariants:
   * - Defaults strictly to `mode: "draft"` (pre-fills title, body, tags, local
   *   images, saves/keeps draft, NEVER clicks Publish).
   * - Any `mode: "publish"` request MUST supply BOTH `confirmed: true` AND a
   *   valid, unexpired, single-use `confirmationToken` whose SHA-256 payload
   *   fingerprint matches this exact draft. Otherwise it is intercepted and
   *   returns `{ status: "requires_confirmation", card: ActionConfirmCard }`!
   */
  async prepareOrPublishNote(
    input: XiaohongshuNoteDraftInput,
    signal?: AbortSignal,
  ): Promise<XiaohongshuNoteActionResult> {
    const title = input.title.trim();
    const body = input.body.trim();
    if (!title) {
      throw new Error("Xiaohongshu note title is required.");
    }
    if (title.length > 100) {
      throw new Error("Xiaohongshu note title must be 100 characters or fewer.");
    }
    if (!body) {
      throw new Error("Xiaohongshu note body is required.");
    }
    const tags = normalizeTags(input.tags);
    const imagePaths = sanitizeImagePaths(input.imagePaths);
    const mode = input.mode ?? "draft";
    const visibility = input.visibility ?? "public";

    const canonicalPayload = {
      title,
      body,
      tags,
      imagePaths,
      visibility,
    };

    const basePreview: XiaohongshuDraftPreview = {
      platform: "xiaohongshu",
      creatorUrl: XHS_CREATOR_PUBLISH_URL,
      title,
      body,
      tags,
      imagePaths,
      visibility,
      characterCount: title.length + body.length,
      draftSaved: false,
      editable: true,
    };

    // HARD GATE: Publish requires explicit confirmed=true + valid matching confirmationToken
    if (mode === "publish") {
      const tokenCheck =
        input.confirmed === true
          ? this.confirmations.verifyAndConsume({
              token: input.confirmationToken,
              actionKind: "xiaohongshu.publish_note",
              platform: "xiaohongshu",
              payload: canonicalPayload,
            })
          : {
              ok: false as const,
              reason:
                "Explicit user confirmation (confirmed: true + confirmationToken) is required before publishing.",
            };

      if (!tokenCheck.ok) {
        const issued = this.confirmations.issue({
          actionKind: "xiaohongshu.publish_note",
          platform: "xiaohongshu",
          payload: canonicalPayload,
        });
        return buildActionConfirmationRequired({
          actionKind: "xiaohongshu.publish_note",
          platform: "xiaohongshu",
          confirmationToken: issued.token,
          expiresAt: issued.expiresAt,
          preview: { ...basePreview },
          title: "Confirm Xiaohongshu Publish",
          titleZh: "确认发布小红书笔记",
          confirmLabel: "确认发布笔记",
          cancelLabel: "仅保留草稿",
          fields: [
            { label: "平台 / Platform", value: "小红书创作者中心 (creator.xiaohongshu.com)" },
            { label: "标题 / Title", value: title },
            { label: "正文摘要 / Body", value: body.slice(0, 140) + (body.length > 140 ? "…" : "") },
            { label: "话题标签 / Tags", value: tags.length ? tags.map((t) => `#${t}`).join(" ") : "无" },
            { label: "图片数量 / Images", value: `${imagePaths.length} 张` },
            { label: "可见范围 / Visibility", value: visibility === "private" ? "仅自己可见" : "公开可见" },
          ],
          message: `Publish intercepted: ${tokenCheck.reason} Render ActionConfirmCard and re-invoke with confirmed: true and this confirmationToken after user approval.`,
          messageZh: `已拦截未确认的发布动作（${tokenCheck.reason}）。请先通过 ActionConfirmCard 向用户展示草稿预览，待用户明确点击确认后再携带 confirmationToken 与 confirmed: true 提交发布。`,
        });
      }

      // Valid confirmation verified and consumed -> execute Creator Center publish
      const pubResp = await this.browserBridge.execute(
        {
          id: randomUUID(),
          type: "xhs_click_publish",
          platform: "xiaohongshu",
          url: XHS_CREATOR_PUBLISH_URL,
          payload: {
            ...canonicalPayload,
            confirmedByUser: true,
          },
          createdAt: new Date().toISOString(),
        },
        signal,
      );

      if (pubResp.handoff) return pubResp.handoff;
      if (pubResp.pageSnapshot) {
        const handoff = detectHumanHandoff(pubResp.pageSnapshot, "xiaohongshu");
        if (handoff) return handoff;
      }
      if (!pubResp.ok) {
        throw new Error(pubResp.error || "Xiaohongshu Creator Center publish failed.");
      }

      return {
        status: "published",
        noteUrl:
          typeof pubResp.data?.noteUrl === "string"
            ? pubResp.data.noteUrl
            : undefined,
        preview: { ...basePreview, draftSaved: true },
        message: "Xiaohongshu note published after explicit user confirmation.",
        messageZh: "已根据您的明确确认完成小红书笔记发布。",
      };
    }

    // Default safe path: mode === "draft" -> fill Creator Center form and save/keep as draft only
    const draftResp = await this.browserBridge.execute(
      {
        id: randomUUID(),
        type: "xhs_fill_draft",
        platform: "xiaohongshu",
        url: XHS_CREATOR_PUBLISH_URL,
        payload: {
          ...canonicalPayload,
          saveAsDraft: true,
          neverClickPublish: true,
        },
        createdAt: new Date().toISOString(),
      },
      signal,
    );

    if (draftResp.handoff) return draftResp.handoff;
    if (draftResp.pageSnapshot) {
      const handoff = detectHumanHandoff(draftResp.pageSnapshot, "xiaohongshu");
      if (handoff) return handoff;
    }
    if (!draftResp.ok) {
      throw new Error(draftResp.error || "Failed to fill Xiaohongshu Creator Center draft.");
    }

    const issued = this.confirmations.issue({
      actionKind: "xiaohongshu.publish_note",
      platform: "xiaohongshu",
      payload: canonicalPayload,
    });

    const preview: XiaohongshuDraftPreview = {
      ...basePreview,
      draftSaved: true,
    };

    return {
      status: "draft_saved",
      preview,
      confirmationToken: issued.token,
      expiresAt: issued.expiresAt,
      message:
        "Xiaohongshu draft pre-filled in Creator Center (NOT published). Review the editable draft preview; explicit user confirmation is required before publishing.",
      messageZh:
        "已在小红书创作者中心完成图文草稿预填与保存（未发布）。请审阅可编辑草稿预览，如需正式发布需由您显式确认。",
    };
  }
}
