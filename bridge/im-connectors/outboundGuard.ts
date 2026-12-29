import { createHash, randomUUID } from "node:crypto";
import type { ApprovalField } from "../taskRunner.ts";
import {
  ImConnectorError,
  type ActionConfirmCardPayload,
  type ImPlatform,
  type OutboundConfirmationInput,
  type OutboundConfirmationReceipt,
  type RecipientCandidate,
} from "./types.ts";

const DEFAULT_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_CONFIRMATIONS = 512;

interface PendingConfirmationRecord {
  token: string;
  platform: ImPlatform;
  action: string;
  recipientId: string;
  recipientDisplayName: string;
  channelOrThreadName: string;
  targetFingerprint: string;
  draftContent: string;
  subject?: string;
  expiresAtMs: number;
}

export interface OutboundConfirmationGateOptions {
  ttlMs?: number;
  /**
   * When true, even `confirmed: true` MUST be accompanied by a valid issued `confirmationToken`.
   * Defaults to false so both two-phase `confirmationToken` and trusted `confirmed: true`
   * (after `ActionConfirmCard` approval) work cleanly while still enforcing recipient validation.
   */
  strictTokenRequired?: boolean;
  now?: () => number;
}

export type GateCheckOutcome =
  | {
      allowed: false;
      receipt: OutboundConfirmationReceipt;
    }
  | {
      allowed: true;
      verifiedRecipientId: string;
      verifiedRecipientDisplayName: string;
      verifiedChannelOrThreadName: string;
      finalDraftContent: string;
      finalSubject?: string;
      confirmationMethod: "token" | "explicit_confirmed";
    };

function sanitizeSingleLine(raw: string | undefined, maxLen = 240): string {
  return (raw ?? "")
    .replace(/[\0\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function sanitizeMultiline(raw: string | undefined, maxLen = 12_000): string {
  return (raw ?? "").replace(/\0/g, "").trim().slice(0, maxLen);
}

function computeTargetFingerprint(
  platform: ImPlatform,
  action: string,
  recipientId: string,
  channelOrThreadName: string,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        platform,
        action.trim().toLowerCase(),
        recipientId.trim(),
        channelOrThreadName.trim(),
      ]),
    )
    .digest("hex");
}

function platformDisplayLabel(platform: ImPlatform): string {
  switch (platform) {
    case "feishu":
      return "Feishu / 飞书";
    case "slack":
      return "Slack";
    case "telegram":
      return "Telegram";
    case "imessage":
      return "iMessage / 信息";
    case "apple_mail":
      return "Apple Mail / 邮件";
    case "apple_shortcuts":
      return "Apple Shortcuts / 快捷指令";
  }
}

export function buildActionConfirmCardPayload(
  receipt: Omit<OutboundConfirmationReceipt, "actionConfirmCard">,
): ActionConfirmCardPayload {
  const fields: ApprovalField[] = [
    {
      key: "platform",
      label: "Platform / 平台",
      value: platformDisplayLabel(receipt.platform),
      editable: false,
    },
    {
      key: "recipientDisplayName",
      label: "Recipient / 收件人",
      value: receipt.recipientDisplayName,
      editable: false,
    },
    {
      key: "recipientId",
      label: "Verified Target ID / 核验目标 ID",
      value: receipt.recipientId,
      editable: false,
    },
  ];

  if (receipt.channelOrThreadName) {
    fields.push({
      key: "channelOrThreadName",
      label: "Channel or Thread / 群聊或会话",
      value: receipt.channelOrThreadName,
      editable: false,
    });
  }

  if (receipt.subject !== undefined) {
    fields.push({
      key: "subject",
      label: "Subject / 主题",
      value: receipt.subject,
      editable: true,
      multiline: false,
    });
  }

  fields.push({
    key: "draftContent",
    label: "Message Draft / 待发送内容",
    value: receipt.draftContent,
    editable: true,
    multiline: true,
  });

  const targetSummary = receipt.channelOrThreadName
    ? `${receipt.recipientDisplayName} (${receipt.channelOrThreadName})`
    : `${receipt.recipientDisplayName} (${receipt.recipientId})`;

  const warnText =
    receipt.warnings.length > 0 ? ` ⚠ ${receipt.warnings.join(" ")}` : "";

  return {
    title: `Confirm Outbound Send · ${platformDisplayLabel(receipt.platform)}`,
    summary: `Verify recipient "${targetSummary}" before sending. External messages cannot be recalled once delivered.${warnText}`,
    actionKind: `${receipt.platform}.${receipt.action}`,
    riskLevel: "high",
    confirmLabel: "Confirm & Send / 确认发送",
    fields,
  };
}

/**
 * Recipient Guard + Terminal Confirmation Gate shared across all IM connectors
 * and macOS native outbound actions (iMessage, Apple Mail send, high-risk Shortcuts).
 *
 * Security invariants:
 * 1. Unconfirmed outbound calls NEVER execute side effects; they return a structured
 *    `OutboundConfirmationReceipt` containing `requiresConfirmation: true`, recipient
 *    metadata, editable draft content, and `ActionConfirmCard` fields.
 * 2. Confirmation tokens are cryptographically bound to `(platform, action, recipientId, channelOrThreadName)`
 *    and are strictly single-use with expiration, preventing cross-recipient or replay attacks.
 * 3. Ambiguous recipient display names (multiple candidates) emit explicit disambiguation warnings
 *    and cannot bypass confirmation silently.
 */
export class OutboundConfirmationGate {
  private readonly pending = new Map<string, PendingConfirmationRecord>();
  private readonly ttlMs: number;
  private readonly strictTokenRequired: boolean;
  private readonly now: () => number;

  constructor(opts: OutboundConfirmationGateOptions = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
    this.strictTokenRequired = opts.strictTokenRequired ?? false;
    this.now = opts.now ?? (() => Date.now());
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [token, rec] of this.pending.entries()) {
      if (rec.expiresAtMs <= current) {
        this.pending.delete(token);
      }
    }
    while (this.pending.size > MAX_PENDING_CONFIRMATIONS) {
      const oldestKey = this.pending.keys().next().value;
      if (!oldestKey) break;
      this.pending.delete(oldestKey);
    }
  }

  public getPendingCount(): number {
    this.pruneExpired();
    return this.pending.size;
  }

  public cancelConfirmation(token: string): boolean {
    return this.pending.delete(token.trim());
  }

  public clearAll(): void {
    this.pending.clear();
  }

  /**
   * Issues a pending confirmation receipt without executing any send transport.
   */
  public createConfirmationReceipt(
    input: OutboundConfirmationInput,
  ): OutboundConfirmationReceipt {
    this.pruneExpired();
    const recipientId = sanitizeSingleLine(input.recipientId, 256);
    const recipientDisplayName =
      sanitizeSingleLine(input.recipientDisplayName, 200) || recipientId;
    const channelOrThreadName = sanitizeSingleLine(
      input.channelOrThreadName || recipientDisplayName,
      200,
    );
    const draftContent = sanitizeMultiline(input.draftContent);
    const subject =
      input.subject !== undefined
        ? sanitizeSingleLine(input.subject, 240)
        : undefined;

    if (!recipientId) {
      throw new ImConnectorError(
        "invalid_input",
        `Recipient ID is required before preparing an outbound ${input.platform} draft.`,
        400,
      );
    }
    if (!draftContent) {
      throw new ImConnectorError(
        "invalid_input",
        `Draft content cannot be empty for outbound ${input.platform} action.`,
        400,
      );
    }

    const warnings: string[] = [];
    const ambiguous = this.findAmbiguousCandidates(
      recipientId,
      recipientDisplayName,
      input.candidateRecipients,
    );
    if (ambiguous.length > 1) {
      warnings.push(
        `Multiple contacts/channels share a similar name (${ambiguous.map((c) => `${c.displayName}[${c.id}]`).join(", ")}). Double-check the exact target ID before confirming.`,
      );
    }
    if (recipientDisplayName === recipientId) {
      warnings.push(
        "Display name was not resolved separately from target ID; confirm the recipient identifier carefully.",
      );
    }

    const token = `confirm_${randomUUID()}`;
    const expiresAtMs = this.now() + this.ttlMs;
    const fingerprint = computeTargetFingerprint(
      input.platform,
      input.action,
      recipientId,
      channelOrThreadName,
    );

    this.pending.set(token, {
      token,
      platform: input.platform,
      action: input.action,
      recipientId,
      recipientDisplayName,
      channelOrThreadName,
      targetFingerprint: fingerprint,
      draftContent,
      ...(subject !== undefined ? { subject } : {}),
      expiresAtMs,
    });

    const baseReceipt: Omit<OutboundConfirmationReceipt, "actionConfirmCard"> = {
      ok: false,
      status: "confirmation_required",
      requiresConfirmation: true,
      confirmationToken: token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      platform: input.platform,
      action: input.action,
      recipientId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent,
      ...(subject !== undefined ? { subject } : {}),
      ...(input.richText !== undefined ? { richText: input.richText } : {}),
      riskLevel: "high",
      warnings,
      ...(ambiguous.length > 1 ? { ambiguousRecipients: ambiguous } : {}),
    };

    return {
      ...baseReceipt,
      actionConfirmCard: buildActionConfirmCardPayload(baseReceipt),
    };
  }

  private findAmbiguousCandidates(
    recipientId: string,
    recipientDisplayName: string,
    candidates?: readonly RecipientCandidate[],
  ): RecipientCandidate[] {
    if (!candidates || candidates.length <= 1) return [];
    const normalizedName = recipientDisplayName.trim().toLowerCase();
    const matched = candidates.filter(
      (c) =>
        c.displayName.trim().toLowerCase() === normalizedName ||
        c.id.trim() === recipientId.trim(),
    );
    return matched.length > 1 ? matched : [];
  }

  /**
   * Guards every outbound send/dispatch operation.
   * Returns `{ allowed: false, receipt }` whenever confirmation is missing,
   * throws `ImConnectorError` if a supplied token is invalid/expired/replayed/mismatched,
   * and returns `{ allowed: true, ... }` ONLY after explicit confirmation passes all recipient checks.
   */
  public evaluate(input: OutboundConfirmationInput): GateCheckOutcome {
    this.pruneExpired();

    const recipientId = sanitizeSingleLine(input.recipientId, 256);
    const recipientDisplayName =
      sanitizeSingleLine(input.recipientDisplayName, 200) || recipientId;
    const channelOrThreadName = sanitizeSingleLine(
      input.channelOrThreadName || recipientDisplayName,
      200,
    );
    const draftContent = sanitizeMultiline(input.draftContent);
    const subject =
      input.subject !== undefined
        ? sanitizeSingleLine(input.subject, 240)
        : undefined;

    if (!recipientId) {
      throw new ImConnectorError(
        "invalid_input",
        `Recipient ID is required for outbound ${input.platform} action "${input.action}".`,
        400,
      );
    }
    if (!draftContent) {
      throw new ImConnectorError(
        "invalid_input",
        `Message content cannot be empty for outbound ${input.platform} action "${input.action}".`,
        400,
      );
    }

    const token = input.confirmationToken?.trim();
    if (token) {
      const record = this.pending.get(token);
      if (!record) {
        throw new ImConnectorError(
          "confirmation_invalid",
          "Confirmation token is unknown, already used, or expired. Re-preview the draft before sending.",
          409,
        );
      }
      if (record.expiresAtMs <= this.now()) {
        this.pending.delete(token);
        throw new ImConnectorError(
          "confirmation_expired",
          "Confirmation token has expired. Please review the recipient and draft again.",
          409,
        );
      }
      const expectedFingerprint = computeTargetFingerprint(
        input.platform,
        input.action,
        recipientId,
        channelOrThreadName,
      );
      if (
        record.platform !== input.platform ||
        record.action !== input.action ||
        record.recipientId !== recipientId ||
        record.targetFingerprint !== expectedFingerprint
      ) {
        throw new ImConnectorError(
          "recipient_mismatch",
          `Confirmation token was issued for "${record.recipientDisplayName}" (${record.recipientId}) on ${record.platform}, not "${recipientDisplayName}" (${recipientId}). Blocked to prevent misdirected send.`,
          409,
          {
            expectedPlatform: record.platform,
            expectedRecipientId: record.recipientId,
            providedPlatform: input.platform,
            providedRecipientId: recipientId,
          },
        );
      }

      // Single-use token consumption
      this.pending.delete(token);
      return {
        allowed: true,
        verifiedRecipientId: record.recipientId,
        verifiedRecipientDisplayName: record.recipientDisplayName,
        verifiedChannelOrThreadName: record.channelOrThreadName,
        finalDraftContent: draftContent || record.draftContent,
        ...(subject !== undefined
          ? { finalSubject: subject }
          : record.subject !== undefined
            ? { finalSubject: record.subject }
            : {}),
        confirmationMethod: "token",
      };
    }

    if (input.confirmed === true && !this.strictTokenRequired) {
      const ambiguous = this.findAmbiguousCandidates(
        recipientId,
        recipientDisplayName,
        input.candidateRecipients,
      );
      if (
        ambiguous.length > 1 &&
        !ambiguous.some((c) => c.id.trim() === recipientId)
      ) {
        throw new ImConnectorError(
          "recipient_ambiguous",
          `Recipient "${recipientDisplayName}" matches multiple candidates; select a specific recipientId and re-confirm.`,
          409,
          { candidates: ambiguous },
        );
      }
      return {
        allowed: true,
        verifiedRecipientId: recipientId,
        verifiedRecipientDisplayName: recipientDisplayName,
        verifiedChannelOrThreadName: channelOrThreadName,
        finalDraftContent: draftContent,
        ...(subject !== undefined ? { finalSubject: subject } : {}),
        confirmationMethod: "explicit_confirmed",
      };
    }

    // Default: ALWAYS intercept and return structured confirmation draft receipt!
    const receipt = this.createConfirmationReceipt({
      ...input,
      recipientId,
      recipientDisplayName,
      channelOrThreadName,
      draftContent,
      subject,
    });
    return {
      allowed: false,
      receipt,
    };
  }
}

export const defaultOutboundConfirmationGate = new OutboundConfirmationGate();
