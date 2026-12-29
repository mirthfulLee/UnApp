import { z } from "zod/v4";

// Isomorphic R80 Living Canvas Routines & No-Op Condition Watchers model,
// bilingual human-readable cadence formatting (zero cron jargon), deterministic
// next-run calculation, and natural-language routine intent extractor.
// ZERO Node or React DOM imports.

const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const routineCadenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("interval_hours"),
    hours: z.number().int().min(1).max(168),
  }),
  z.strictObject({
    kind: z.literal("daily"),
    time: z.string().regex(TIME_HHMM_RE),
  }),
  z.strictObject({
    kind: z.literal("weekdays"),
    time: z.string().regex(TIME_HHMM_RE),
  }),
  z.strictObject({
    kind: z.literal("weekly"),
    dayOfWeek: z.number().int().min(0).max(6), // 0 = Sunday .. 6 = Saturday
    time: z.string().regex(TIME_HHMM_RE),
  }),
]);
export type RoutineCadence = z.infer<typeof routineCadenceSchema>;

export const routineOutcomeSchema = z.enum([
  "updated",
  "no_change",
  "waiting_approval",
  "error",
]);
export type RoutineOutcome = z.infer<typeof routineOutcomeSchema>;

export const taskRoutineSchema = z.strictObject({
  enabled: z.boolean(),
  cadence: routineCadenceSchema,
  timezone: z.string().trim().min(1).max(80).optional(),
  condition: z.string().trim().min(1).max(280).optional(),
  intentPrompt: z.string().trim().min(1).max(400).optional(),
  lastCheckedAt: z.string().trim().max(64).optional(),
  lastUpdatedAt: z.string().trim().max(64).optional(),
  nextRunAt: z.string().trim().max(64).optional(),
  lastOutcome: routineOutcomeSchema.optional(),
  lastChangeDigest: z.string().trim().max(240).optional(),
  unreadUpdate: z.boolean().optional(),
  lastFingerprint: z.string().trim().max(128).optional(),
});
export type TaskRoutine = z.infer<typeof taskRoutineSchema>;

export const routineConfigInputSchema = z.strictObject({
  enabled: z.boolean().optional(),
  cadence: routineCadenceSchema.optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  condition: z.string().trim().max(280).nullable().optional(),
  intentPrompt: z.string().trim().max(400).nullable().optional(),
});
export type RoutineConfigInput = z.infer<typeof routineConfigInputSchema>;

export type RoutineSseEvent = {
  type: "routine_event";
  taskId: string;
  taskTitle: string;
  outcome: RoutineOutcome;
  digest?: string;
  shouldNotify: boolean;
  checkedAt: string;
  updatedAt?: string;
  nextRunAt?: string;
  routine: TaskRoutine;
};

const WEEKDAYS_EN = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const WEEKDAYS_ZH = [
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
] as const;

/**
 * Formats a RoutineCadence into warm, human-readable bilingual text (ZERO cron syntax).
 */
export function formatRoutineCadence(
  cadence: RoutineCadence,
  locale: "en" | "zh" = "en",
): string {
  if (cadence.kind === "interval_hours") {
    if (locale === "zh") {
      return cadence.hours === 1 ? "每小时" : `每 ${cadence.hours} 小时`;
    }
    return cadence.hours === 1 ? "Every hour" : `Every ${cadence.hours} hours`;
  }
  if (cadence.kind === "daily") {
    return locale === "zh"
      ? `每天 ${cadence.time}`
      : `Daily at ${cadence.time}`;
  }
  if (cadence.kind === "weekdays") {
    return locale === "zh"
      ? `每个工作日 ${cadence.time}`
      : `Weekdays at ${cadence.time}`;
  }
  const dow = Math.max(0, Math.min(6, Math.trunc(cadence.dayOfWeek)));
  return locale === "zh"
    ? `每${WEEKDAYS_ZH[dow]} ${cadence.time}`
    : `Every ${WEEKDAYS_EN[dow]} at ${cadence.time}`;
}

function resolveValidTimezone(timezone?: string): string {
  const candidate = timezone?.trim();
  if (candidate) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate });
      return candidate;
    } catch {
      /* fallback below */
    }
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sun .. 6 = Sat
};

const WEEKDAY_SHORT_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const rawHour = Number(get("hour"));
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAY_SHORT_MAP[get("weekday")] ?? 0,
  };
}

/**
 * Converts a civil wall-clock timestamp `(year, month, day, hour, minute)` in `timeZone`
 * into an exact UTC Date, converging accurately even across DST boundaries.
 */
function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetUtcAsWall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetUtcAsWall;
  for (let i = 0; i < 3; i += 1) {
    const p = getZonedParts(new Date(guess), timeZone);
    const actualAsWall = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
      0,
    );
    const diff = targetUtcAsWall - actualAsWall;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Deterministically computes the next ISO-8601 run timestamp strictly after `fromDate`
 * for the given cadence and IANA timezone.
 */
export function computeNextRoutineRunAt(
  cadence: RoutineCadence,
  fromDate: Date | string = new Date(),
  timezone?: string,
): string {
  const base = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const baseMs = Number.isFinite(base.getTime()) ? base.getTime() : Date.now();

  if (cadence.kind === "interval_hours") {
    const hours = Math.max(1, Math.min(168, Math.trunc(cadence.hours)));
    return new Date(baseMs + hours * 3600_000).toISOString();
  }

  const tz = resolveValidTimezone(timezone);
  const [hh, mm] = cadence.time.split(":").map(Number);
  const startParts = getZonedParts(new Date(baseMs), tz);

  for (let dayOffset = 0; dayOffset <= 8; dayOffset += 1) {
    const cal = addCalendarDays(
      startParts.year,
      startParts.month,
      startParts.day,
      dayOffset,
    );
    const candidate = zonedWallClockToUtc(cal.year, cal.month, cal.day, hh, mm, tz);
    if (candidate.getTime() <= baseMs) continue;

    const candParts = getZonedParts(candidate, tz);
    if (cadence.kind === "daily") {
      return candidate.toISOString();
    }
    if (cadence.kind === "weekdays") {
      if (candParts.weekday >= 1 && candParts.weekday <= 5) {
        return candidate.toISOString();
      }
      continue;
    }
    if (cadence.kind === "weekly") {
      if (candParts.weekday === cadence.dayOfWeek) {
        return candidate.toISOString();
      }
      continue;
    }
  }

  // Fallback (unreachable for valid cadences)
  return new Date(baseMs + 24 * 3600_000).toISOString();
}

// --- Natural-Language Routine Intent Extractor (EN & ZH) ---

export type ExtractedRoutineIntent =
  | {
      action: "configure";
      cadence: RoutineCadence;
      condition?: string;
      timezone?: string;
      intentPrompt: string;
    }
  | {
      action: "pause" | "resume" | "cancel";
    };

function normalizeClockTime(
  hourRaw: number,
  minuteRaw: number,
  period?: string,
): string | null {
  let h = hourRaw;
  const m = Number.isFinite(minuteRaw) ? minuteRaw : 0;
  if (!Number.isFinite(h) || m < 0 || m > 59) return null;
  const p = (period ?? "").toLowerCase();
  if (
    (p === "pm" || p === "p.m." || p === "下午" || p === "晚上" || p === "傍晚") &&
    h >= 1 &&
    h <= 11
  ) {
    h += 12;
  } else if ((p === "am" || p === "a.m." || p === "凌晨") && h === 12) {
    h = 0;
  }
  if (h < 0 || h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function parseTimeFromText(text: string, defaultTime: string): string {
  // ZH: 早上8:30 / 上午9点半 / 下午3点15 / 晚上 20:00 / 8点
  const zhRe =
    /(早上|上午|清晨|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|点\s*(半|(\d{1,2})\s*分?)?)/;
  const zm = zhRe.exec(text);
  if (zm) {
    const period = zm[1];
    const hour = Number(zm[2]);
    const min =
      zm[3] !== undefined
        ? Number(zm[3])
        : zm[4] === "半"
          ? 30
          : zm[5] !== undefined
            ? Number(zm[5])
            : 0;
    const norm = normalizeClockTime(hour, min, period);
    if (norm) return norm;
  }

  // EN: at 8:30 / at 8:30 am / at 9 pm / 08:30
  const enRe =
    /(?:\bat\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b|\bat\s+(\d{1,2}):(\d{2})\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/i;
  const em = enRe.exec(text);
  if (em) {
    if (em[1] !== undefined) {
      const norm = normalizeClockTime(Number(em[1]), Number(em[2] ?? 0), em[3]);
      if (norm) return norm;
    } else if (em[4] !== undefined) {
      const norm = normalizeClockTime(Number(em[4]), Number(em[5] ?? 0));
      if (norm) return norm;
    } else if (em[6] !== undefined) {
      const norm = normalizeClockTime(Number(em[6]), Number(em[7] ?? 0));
      if (norm) return norm;
    }
  }

  // Period-only defaults
  if (/晚上|傍晚|evening|night/i.test(text)) return "20:00";
  if (/下午|afternoon/i.test(text)) return "14:00";
  if (/中午|noon/i.test(text)) return "12:00";
  return defaultTime;
}

function extractConditionFromText(text: string): string | undefined {
  // ZH condition patterns: "跌破 1200 提醒我", "价格低于 1200 元时通知我", "如果有新版本发布提醒我", "一旦...通知我"
  const zhCondPatterns: RegExp[] = [
    /(?:如果|当|一旦|只要)\s*([^，。,.\n]{2,120}?)(?:时|就|再)?(?:提醒|通知|告诉|发消息|报警|更新)/,
    /[，,]\s*((?:价格|低于|高于|跌破|涨破|降到|降价|出现|有新|发布|超过|少于|库存|余票|降幅|涨幅)[^，。,.\n]{1,100}?)(?:时|就|再)?(?:提醒|通知|告诉|我)/,
    /((?:价格)?(?:低于|高于|跌破|涨破|降到|超过)\s*[\d,.]+\s*(?:元|块|美元|\$|¥|%)?)/,
  ];
  for (const re of zhCondPatterns) {
    const m = re.exec(text);
    if (m?.[1]?.trim()) {
      return m[1].trim().replace(/[，,。.\s]+$/, "").slice(0, 200);
    }
  }

  // EN condition patterns: "check if ...", "notify me when/if ...", "alert me if ..."
  const enCondPatterns: RegExp[] = [
    /\b(?:check|watch|monitor|alert me|notify me|let me know|remind me)\s+(?:if|when|whether)\s+([^.!?\n]{3,160})/i,
    /\b(?:if|when)\s+([^,!?\n]{3,140}?)\s*(?:,?\s*(?:alert|notify|remind|tell|ping)\s+me)\b/i,
  ];
  for (const re of enCondPatterns) {
    const m = re.exec(text);
    if (m?.[1]?.trim()) {
      return m[1]
        .trim()
        .replace(/\b(?:and\s+)?(?:alert|notify|remind|tell)\s+me\b.*$/i, "")
        .replace(/[,.\s]+$/, "")
        .slice(0, 200);
    }
  }
  return undefined;
}

const ZH_DOW_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

const EN_DOW_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

/**
 * Extracts a Living Canvas routine configuration or pause/resume/cancel intent
 * from natural-language user prompts in Simplified Chinese or English.
 */
export function extractRoutineIntent(
  rawPrompt: string,
  opts?: { timezone?: string },
): ExtractedRoutineIntent | null {
  const prompt = rawPrompt.trim();
  if (!prompt || prompt.length > 1000) return null;

  // Pause / Cancel / Resume controls
  if (
    /(?:取消|停止|关闭|删除)\s*(?:这个|当前|该)?\s*(?:定时|自动更新|自动刷新|提醒|盯盘|监控|监控任务|关注)|^(?:stop|cancel|remove|delete|disable)\s+(?:this\s+)?(?:routine|schedule|watcher|watching|auto[- ]?refresh|alerts?)\b/i.test(
      prompt,
    )
  ) {
    return { action: "cancel" };
  }
  if (
    /(?:暂停|先停一下)\s*(?:这个|当前|该)?\s*(?:定时|自动更新|自动刷新|提醒|盯盘|监控)|^(?:pause|mute|snooze)\s+(?:this\s+)?(?:routine|schedule|watcher|auto[- ]?refresh)\b/i.test(
      prompt,
    )
  ) {
    return { action: "pause" };
  }
  if (
    /(?:恢复|重新开启|重启)\s*(?:这个|当前|该)?\s*(?:定时|自动更新|自动刷新|提醒|盯盘|监控)|^(?:resume|unpause|re-?enable)\s+(?:this\s+)?(?:routine|schedule|watcher|auto[- ]?refresh)\b/i.test(
      prompt,
    )
  ) {
    return { action: "resume" };
  }

  let cadence: RoutineCadence | null = null;

  // 1. Interval hours: "每 6 小时" / "每隔4小时" / "每小时" / "every 4 hours" / "hourly"
  const zhInterval = /每(?:隔)?\s*(\d{1,3}|半|一|两|二|三|四|六|八|十二)?\s*(?:个)?小时/.exec(
    prompt,
  );
  const enInterval = /\bevery\s+(\d{1,3})\s*(?:hours?|hrs?|h)\b|\b(?:every\s+hour|hourly)\b/i.exec(
    prompt,
  );
  if (zhInterval) {
    const rawNum = zhInterval[1];
    const zhMap: Record<string, number> = {
      一: 1,
      两: 2,
      二: 2,
      三: 3,
      四: 4,
      六: 6,
      八: 8,
      十二: 12,
      半: 1,
    };
    const hours = rawNum
      ? zhMap[rawNum] ?? Math.max(1, Math.min(168, Number(rawNum) || 1))
      : 1;
    cadence = { kind: "interval_hours", hours };
  } else if (enInterval) {
    const hours = enInterval[1]
      ? Math.max(1, Math.min(168, Number(enInterval[1]) || 1))
      : 1;
    cadence = { kind: "interval_hours", hours };
  }

  // 2. Weekdays: "每个工作日" / "工作日每天" / "every weekday" / "weekdays at ..."
  if (
    !cadence &&
    (/(?:每(?:个)?工作日|工作日(?:每天|早上|上午|下午|晚上)?)/.test(prompt) ||
      /\b(?:every\s+weekday|on\s+weekdays|weekdays\s+at)\b/i.test(prompt))
  ) {
    cadence = {
      kind: "weekdays",
      time: parseTimeFromText(prompt, "09:00"),
    };
  }

  // 3. Weekly: "每周一" / "每星期五" / "every Monday" / "weekly on Friday"
  if (!cadence) {
    const zhWeekly = /每(?:周|星期|礼拜)\s*([日天一二三四五六])/.exec(prompt);
    const enWeekly =
      /\b(?:every|weekly\s+on)\s+(sunday|sun|monday|mon|tuesday|tues?|wednesday|wed|thursday|thurs?|friday|fri|saturday|sat)\b/i.exec(
        prompt,
      );
    if (zhWeekly) {
      cadence = {
        kind: "weekly",
        dayOfWeek: ZH_DOW_MAP[zhWeekly[1]] ?? 1,
        time: parseTimeFromText(prompt, "09:00"),
      };
    } else if (enWeekly) {
      cadence = {
        kind: "weekly",
        dayOfWeek: EN_DOW_MAP[enWeekly[1].toLowerCase()] ?? 1,
        time: parseTimeFromText(prompt, "09:00"),
      };
    }
  }

  // 4. Daily: "每天" / "每日" / "every day" / "every morning" / "daily at"
  if (
    !cadence &&
    (/(?:每天|每日|天天)(?:早上|上午|中午|下午|晚上|定时|自动|帮我|给我|更新|刷新|汇总|整理|盯|查|看|\s*\d)/.test(
      prompt,
    ) ||
      /\b(?:every\s+(?:day|morning|evening|afternoon|night)|daily(?:\s+at)?)\b/i.test(
        prompt,
      ))
  ) {
    const defaultDailyTime = /晚上|evening|night/i.test(prompt)
      ? "20:00"
      : /下午|afternoon/i.test(prompt)
        ? "14:00"
        : "08:30";
    cadence = {
      kind: "daily",
      time: parseTimeFromText(prompt, defaultDailyTime),
    };
  }

  if (!cadence) return null;

  const condition = extractConditionFromText(prompt);
  return {
    action: "configure",
    cadence,
    ...(condition ? { condition } : {}),
    ...(opts?.timezone ? { timezone: opts.timezone } : {}),
    intentPrompt: prompt.slice(0, 400),
  };
}

// --- Structured Agent Output Parser for Routine Runs (No-Op Gate & Digest) ---

const NO_CHANGE_TAG_RE = /<unapp_no_change(?:\s+reason="([^"]{1,200})")?\s*\/?>/i;
const META_COMMENT_RE = /<!--\s*unapp-meta\s*:\s*(\{[\s\S]*?\})\s*-->/i;

export type ParsedRoutineAgentOutput = {
  isNoChange: boolean;
  noChangeReason?: string;
  changeDigest?: string;
  cleanedBody: string;
  routineMeta?: RoutineConfigInput;
};

export function parseRoutineAgentOutput(rawText: string): ParsedRoutineAgentOutput {
  const trimmed = rawText.trim();
  let changeDigest: string | undefined;
  let routineMeta: RoutineConfigInput | undefined;

  const metaMatch = META_COMMENT_RE.exec(trimmed);
  if (metaMatch) {
    try {
      const obj = JSON.parse(metaMatch[1]) as Record<string, unknown>;
      if (typeof obj.changeDigest === "string" && obj.changeDigest.trim()) {
        changeDigest = obj.changeDigest.trim().slice(0, 220);
      }
      if (obj.routine && typeof obj.routine === "object") {
        const parsed = routineConfigInputSchema.safeParse(obj.routine);
        if (parsed.success) routineMeta = parsed.data;
      }
    } catch {
      /* ignore malformed meta */
    }
  }

  const tagMatch = NO_CHANGE_TAG_RE.exec(trimmed);
  const bodyWithoutMeta = trimmed.replace(META_COMMENT_RE, "").trim();
  const isExactNoChangeToken = /^(?:NO_CHANGE|\[NO_CHANGE\])$/i.test(
    bodyWithoutMeta,
  );

  if (tagMatch || isExactNoChangeToken) {
    return {
      isNoChange: true,
      noChangeReason: tagMatch?.[1]?.trim() || changeDigest,
      changeDigest,
      cleanedBody: "",
      routineMeta,
    };
  }

  return {
    isNoChange: false,
    changeDigest,
    cleanedBody: bodyWithoutMeta,
    routineMeta,
  };
}
