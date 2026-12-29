import type { OutboundConfirmationReceipt, OutboundSendResult } from "../im-connectors/types.ts";

export interface PlatformNotSupportedResult {
  ok: false;
  status: "platform_not_supported";
  platform: NodeJS.Platform;
  supportedPlatform: "darwin";
  feature: string;
  message: string;
  messageZh: string;
}

export interface PermissionRequiredResult {
  ok: false;
  status: "permission_required";
  permission: "full_disk_access" | "automation";
  targetApp: string;
  settingsUrl: string;
  message: string;
  messageZh: string;
  steps: string[];
  stepsZh: string[];
  diagnosticCode?: string;
}

export interface NativeCommandErrorResult {
  ok: false;
  status: "command_failed" | "database_not_found" | "invalid_input";
  message: string;
  messageZh: string;
  detail?: string;
}

export type NativeBridgeFailure =
  | PlatformNotSupportedResult
  | PermissionRequiredResult
  | NativeCommandErrorResult;

export interface NativeCommandExecutionInput {
  command: string;
  args: string[];
  stdin?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
}

export interface NativeCommandExecutionOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type NativeCommandRunner = (
  input: NativeCommandExecutionInput,
) => Promise<NativeCommandExecutionOutput>;

export interface ReadOnlySqliteStatement {
  all: (...params: Array<string | number | null>) => Array<Record<string, unknown>>;
  get: (...params: Array<string | number | null>) => Record<string, unknown> | undefined;
}

export interface ReadOnlySqliteHandle {
  prepare: (sql: string) => ReadOnlySqliteStatement;
  close: () => void;
}

export type ReadOnlySqliteOpener = (dbPath: string) => ReadOnlySqliteHandle;

export interface IMessageAccessProbe {
  ok: true;
  status: "accessible";
  dbPath: string;
  messageCount?: number;
}

export interface IMessageRecord {
  id: string;
  guid?: string;
  chatIdentifier: string;
  chatDisplayName: string;
  contactHandle: string;
  isFromMe: boolean;
  service: string;
  text: string;
  date: string;
}

export interface AppleNoteRecord {
  id: string;
  title: string;
  folder: string;
  snippet: string;
  body?: string;
  createdAt?: string;
  modifiedAt?: string;
}

export interface AppleReminderRecord {
  id: string;
  listName: string;
  title: string;
  notes?: string;
  completed: boolean;
  dueDate?: string;
  priority?: number;
}

export interface AppleCalendarEventRecord {
  id: string;
  calendar: string;
  title: string;
  start: string;
  end: string;
  location?: string;
  notes?: string;
  allDay?: boolean;
}

export interface AppleMailSummaryRecord {
  id: string;
  mailbox: string;
  subject: string;
  from: string;
  to?: string;
  date: string;
  read?: boolean;
  snippet?: string;
}

export interface AppleMailDraftCreatedResult {
  ok: true;
  status: "draft_created";
  requiresConfirmation: false;
  platform: "apple_mail";
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  draftContent: string;
  openedInMailApp: boolean;
}

export type ShortcutRiskLevel =
  | "known_safe_readonly"
  | "unknown_shortcut"
  | "high_risk_outbound";

export interface AppleShortcutRecord {
  name: string;
  identifier?: string;
  folder?: string;
  riskLevel: ShortcutRiskLevel;
  requiresConfirmation: boolean;
  riskReason?: string;
}

export interface AppleShortcutRunSuccess {
  ok: true;
  status: "executed";
  requiresConfirmation: false;
  name: string;
  output: string;
  riskLevel: ShortcutRiskLevel;
}

export type NativeOutboundResult =
  | OutboundConfirmationReceipt
  | OutboundSendResult
  | NativeBridgeFailure;
