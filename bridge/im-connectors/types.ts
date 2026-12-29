import type { ApprovalField } from "../taskRunner.ts";

export type ImPlatform =
  | "feishu"
  | "slack"
  | "telegram"
  | "imessage"
  | "apple_mail"
  | "apple_shortcuts";

export type ImChatType = "dm" | "group" | "channel" | "private_channel" | "thread" | "unknown";

export interface ImConversation {
  id: string;
  platform: ImPlatform;
  name: string;
  chatType: ImChatType;
  description?: string;
  memberCount?: number;
  isPrivate?: boolean;
  isArchived?: boolean;
  avatarUrl?: string;
  username?: string;
  lastMessageAt?: string;
  extra?: Record<string, unknown>;
}

export interface ImMessage {
  id: string;
  platform: ImPlatform;
  conversationId: string;
  conversationName?: string;
  threadId?: string;
  replyCount?: number;
  senderId: string;
  senderName: string;
  text: string;
  msgType: string;
  createdAt: string;
  permalink?: string;
  isFromMe?: boolean;
  raw?: unknown;
}

export interface ImSearchResult {
  platform: ImPlatform;
  query: string;
  items: ImMessage[];
  total: number;
  searchStrategy: "native_api" | "history_scan" | "local_index" | "sqlite_readonly";
  hasMore?: boolean;
  nextPageToken?: string;
}

export interface ImHistoryResult {
  platform: ImPlatform;
  conversationId: string;
  conversationName?: string;
  threadId?: string;
  items: ImMessage[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface RecipientCandidate {
  id: string;
  displayName: string;
  hint?: string;
}

export interface OutboundConfirmationInput {
  platform: ImPlatform;
  action: string;
  recipientId: string;
  recipientDisplayName: string;
  channelOrThreadName?: string;
  draftContent: string;
  subject?: string;
  richText?: unknown;
  confirmed?: boolean;
  confirmationToken?: string;
  candidateRecipients?: readonly RecipientCandidate[];
  extraMetadata?: Record<string, string>;
}

export interface ActionConfirmCardPayload {
  title: string;
  summary: string;
  actionKind: string;
  riskLevel: "high";
  confirmLabel: string;
  fields: ApprovalField[];
}

export interface OutboundConfirmationReceipt {
  ok: false;
  status: "confirmation_required";
  requiresConfirmation: true;
  confirmationToken: string;
  expiresAt: string;
  platform: ImPlatform;
  action: string;
  recipientId: string;
  recipientDisplayName: string;
  channelOrThreadName: string;
  draftContent: string;
  subject?: string;
  richText?: unknown;
  riskLevel: "high";
  warnings: string[];
  ambiguousRecipients?: RecipientCandidate[];
  actionConfirmCard: ActionConfirmCardPayload;
}

export interface OutboundDraftOnlyResult {
  ok: true;
  status: "draft_created";
  requiresConfirmation: false;
  platform: ImPlatform;
  draftId: string;
  recipientId: string;
  recipientDisplayName: string;
  channelOrThreadName: string;
  draftContent: string;
  subject?: string;
  richText?: unknown;
  confirmationPreview?: OutboundConfirmationReceipt;
}

export interface OutboundSendResult {
  ok: true;
  status: "sent";
  requiresConfirmation: false;
  platform: ImPlatform;
  recipientId: string;
  recipientDisplayName: string;
  channelOrThreadName: string;
  draftContent: string;
  messageId?: string;
  threadId?: string;
  sentAt: string;
  raw?: unknown;
}

export type OutboundDispatchResult =
  | OutboundConfirmationReceipt
  | OutboundSendResult;

export interface HttpTransportRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface HttpTransportResponse<T = unknown> {
  status: number;
  ok: boolean;
  data: T;
  text?: string;
  headers?: Record<string, string>;
}

export type HttpTransport = <T = unknown>(
  req: HttpTransportRequest,
) => Promise<HttpTransportResponse<T>>;

export type ImConnectorErrorCode =
  | "invalid_input"
  | "not_configured"
  | "confirmation_required"
  | "confirmation_invalid"
  | "confirmation_expired"
  | "recipient_mismatch"
  | "recipient_ambiguous"
  | "unverified_chat_id"
  | "upstream_failed"
  | "auth_failed";

export class ImConnectorError extends Error {
  readonly code: ImConnectorErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ImConnectorErrorCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ImConnectorError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
