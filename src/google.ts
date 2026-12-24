import {tr} from "./i18n.ts";
import { z } from "zod/v4";

export const product = z.enum(["gmail", "calendar", "sheets", "drive"]);
export type Product = z.infer<typeof product>;
export const products = {
  gmail: {
    title: "Gmail",
    purpose: tr("近 30 天的邀请邮件主题"),
    scope: "gmail.messages.readonly",
    tool: "search_threads",
  },
  calendar: {
    title: "Calendar",
    purpose: tr("主日历忙闲与建议时段"),
    scope: "calendar.freebusy",
    tool: "suggest_time",
  },
  sheets: {
    title: "Sheets",
    purpose: tr("按表格 ID 读取 A1:C20"),
    scope: "spreadsheets.readonly",
    tool: "get_values",
  },
  drive: {
    title: "Drive",
    purpose: tr("按标题查找表格（可选）"),
    scope: "drive.metadata.readonly",
    tool: "search_files",
  },
} as const;
export const redirect = "http://127.0.0.1:4217/api/google/callback";
const date = z.iso.date().regex(/^20/);
export const sheetId = z.string().regex(/^[\w-]{10,150}$/);
export const query = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("invites") }),
  z.strictObject({ op: z.literal("busy"), date }),
  z.strictObject({ op: z.literal("slots"), date, attendee: z.email().max(254) }),
  z.strictObject({
    op: z.literal("find"),
    title: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[\p{L}\p{N} _-]+$/u),
  }),
  z.strictObject({ op: z.literal("cells"), id: sheetId }),
]);
export type Query = z.infer<typeof query>;
export const scenarios = {
  get normal() {
    return tr("正常");
  },
  get empty() {
    return tr("空结果");
  },
  get expired() {
    return tr("授权失效");
  },
  get failure() {
    return tr("服务错误");
  },
};
export type Scenario = keyof typeof scenarios;
export const example = {
  date: "2030-04-06",
  attendee: "tester@example.org",
  get title() {
    return tr("预算");
  },
  sheet: "abcdef012345",
  meetings: [
    { title: "设计评审", start: "10:00", end: "10:45" },
    { title: "季度预算会", start: "14:00", end: "14:30" },
  ],
};
export const mockRequest = z.strictObject({
  scenario: z.enum(["normal", "empty", "expired", "failure"]),
  action: query,
});
export const targets = {
  invites: "gmail",
  busy: "calendar",
  slots: "calendar",
  find: "drive",
  cells: "sheets",
} as const;
export const action = z.union([
  z.strictObject({ op: z.literal("status") }),
  z.strictObject({ op: z.literal("probe"), service: product }),
  z.strictObject({ op: z.literal("login"), service: product }),
  z.strictObject({ op: z.literal("disconnect"), service: product }),
  query,
]);
export type Action = z.infer<typeof action>;
export const states = {
  get missing() {
    return tr("未授权 · 待配置");
  },
  get invalid() {
    return tr("客户端配置错误");
  },
  get ready() {
    return tr("未授权");
  },
  get pending() {
    return tr("等待登录");
  },
  get denied() {
    return tr("未授权 · 已拒绝");
  },
  get expired() {
    return tr("授权过期");
  },
  get connected() {
    return tr("已连接");
  },
  get unreachable() {
    return tr("连接检查未通过");
  },
  get blocked() {
    return tr("服务或权限受限");
  },
  get incompatible() {
    return tr("工具不匹配");
  },
  get failure() {
    return tr("服务返回异常");
  },
};
export type State = keyof typeof states;
export type Status = {
  service: Product;
  state: State;
  configured: boolean;
  authorized: boolean;
  check?: Record<string, boolean>;
};
export type Grid = { columns: string[]; rows: string[][]; limited?: boolean };
export type Reply = { list: Status[]; login?: string; grid?: Grid; message?: string };
