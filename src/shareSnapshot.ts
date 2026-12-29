import { getLanguage } from "./i18n.ts";
import type { CanvasTask, Task } from "./model.ts";
import {
  getUnAppOpenUIParser,
  stripOpenUIModeDirective,
  walkOpenUINodes,
} from "./openui/runtime.ts";
import { sanitizeCodingPathsForShare } from "./openui/components/codingSessionHelpers.ts";
import type {
  CrossAppPrefetchedData,
  PAppMoodPalette,
} from "./crossAppResearchTypes.ts";
import { measure, tree, type Mini } from "./studio.ts";

export type ShareFieldEntry = {
  label: string;
  value: string;
};

export type ShareRatingEntry = {
  dimension: string;
  score: number;
  maxScore: number;
  note?: string;
};

export type ShareScenarioPick = {
  scenarioLabel: string;
  entityId: string;
  entityName: string;
  winningMetric: string;
  verdict: string;
};

export type ShareItem = {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  bestFor?: string;
  category?: string;
  highlight?: string;
  numericValue?: number;
  done?: boolean;
  important?: boolean;
  summary?: string;
  href?: string;
  specs?: ShareFieldEntry[];
  ratings?: ShareRatingEntry[];
  pros?: string[];
  tradeoffs?: string[];
  fields: ShareFieldEntry[];
};

export type ShareMetric = {
  label: string;
  value: string;
};

export type ShareBarPoint = {
  label: string;
  value: number;
  display: string;
};

export type ShareSnapshotPayload = {
  version: 1;
  lang: "zh" | "en";
  title: string;
  subtitle?: string;
  moodPalette?: PAppMoodPalette;
  snapshotName?: string;
  exportedAt: string;
  kindLabel: string;
  layout: "cards" | "table";
  filterLabel?: string;
  filterOptions: string[];
  metrics: ShareMetric[];
  scenarioPicks?: ShareScenarioPick[];
  chartTitle?: string;
  chart?: ShareBarPoint[];
  items: ShareItem[];
};

const SENSITIVE_PATH_RE =
  /(?:file:\/\/[^\s"'<>|;,)}\]]+|\/(?:Users|home|private\/var|var\/folders|Volumes|root|etc|tmp)\/[^\s"'<>|;,)}\]]+|[A-Za-z]:\\[^\s"'<>|;,)}\]]+)/gi;
const LOCAL_MEDIA_PROXY_RE = /\/api\/media\/image\?[^\s"'<>|;,)}\]]+/gi;
const COMPUTER_USE_SCREENSHOT_RE =
  /\/api\/computer-use\/screenshots\/[^\s"'<>|;,)}\]]+/gi;
const SENSITIVE_TOKEN_RE =
  /(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:sk|pk|rk|ghp|gho|ghu|ghs|glpat|xox[baprs])-[A-Za-z0-9_-]{8,}|\bghp_[A-Za-z0-9]{10,}|\bprop_[A-Za-z0-9_-]{8,}|\bcu_(?:sess|frame)_[A-Za-z0-9_-]{4,}|\b(?:api[_-]?key|access[_-]?token|secret|cookie|authorization)\s*[:=]\s*\S+|\b(?:javascript|vbscript):[^\s"'<>|;,)}\]]+)/gi;

/**
 * Strips any local filesystem paths, local media proxy paths, Computer Use screenshot URLs/session IDs,
 * auth tokens, cookies, or secrets from arbitrary text before embedding into a shareable HTML snapshot.
 */
export function scrubSensitiveText(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const str = String(raw).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return sanitizeCodingPathsForShare(str)
    .replace(SENSITIVE_PATH_RE, "[redacted]")
    .replace(LOCAL_MEDIA_PROXY_RE, "[offline-art-cover]")
    .replace(COMPUTER_USE_SCREENSHOT_RE, "[window-capture-omitted]")
    .replace(SENSITIVE_TOKEN_RE, "[redacted]")
    .trim();
}

/**
 * Allows ONLY public `http://` and `https://` links without embedded
 * credentials or loopback/private hostnames.
 */
export function sanitizeSafeHref(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (u.username || u.password) return undefined;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "0.0.0.0" ||
      h === "::1" ||
      h.startsWith("127.") ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return undefined;
    }
    return u.toString();
  } catch {
    return undefined;
  }
}

/**
 * Escapes JSON safely for inline `<script type="application/json">` embedding.
 * Eliminates `</script>` breakout, HTML comment injection, and line separator hazards.
 */
export function serializeSafeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseLeadingNumber(raw: string): number | undefined {
  const cleaned = raw.replace(/[,¥$€£%\s]/g, "");
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function buildMiniPayload(
  task: Mini & Task,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  let spec;
  try {
    spec = tree(task).spec;
  } catch {
    spec = task.surface?.[1]?.updateComponents?.components?.[0]?.spec;
  }
  const title = scrubSensitiveText(task.alias || task.title || spec?.title) ||
    (lang === "zh" ? "未命名视图" : "Untitled View");
  const fields = spec?.fields ?? [];
  const primaryFilterId = spec?.filters?.[0];
  const filterField = fields.find((f) => f.id === primaryFilterId) ??
    fields.find((f) => f.type === "choice");
  const numericField = fields.find((f) =>
    ["money", "number", "integer", "percent"].includes(f.type),
  );
  const rows = Array.isArray(task.rows) ? task.rows : [];

  const metrics: ShareMetric[] = [];
  if (spec) {
    for (const m of spec.metrics) {
      const val = measure(m, rows) / 100;
      metrics.push({
        label: scrubSensitiveText(m.label),
        value: Number.isFinite(val)
          ? Number.isInteger(val)
            ? String(val)
            : val.toFixed(1)
          : "0",
      });
    }
  }
  if (!metrics.length) {
    metrics.push({
      label: lang === "zh" ? "总条目" : "Total items",
      value: String(rows.length),
    });
  }

  const filterSet = new Set<string>();
  const items: ShareItem[] = rows.map((row, idx) => {
    const vals = row.values ?? {};
    const firstField = fields[0];
    const itemTitle =
      scrubSensitiveText(firstField ? vals[firstField.id] : Object.values(vals)[0]) ||
      `${lang === "zh" ? "记录" : "Item"} #${idx + 1}`;
    const cat = filterField ? scrubSensitiveText(vals[filterField.id]) : "";
    if (cat) filterSet.add(cat);
    const numRaw = numericField ? scrubSensitiveText(vals[numericField.id]) : "";
    const numVal = numRaw ? parseLeadingNumber(numRaw) : undefined;
    const entryFields: ShareFieldEntry[] = [];
    let href: string | undefined;

    for (const f of fields) {
      const rawVal = vals[f.id];
      if (!rawVal) continue;
      if (!href) {
        const maybeLink = sanitizeSafeHref(rawVal);
        if (maybeLink) href = maybeLink;
      }
      entryFields.push({
        label: scrubSensitiveText(f.label),
        value: scrubSensitiveText(rawVal),
      });
    }

    const subtitleField = fields.find(
      (f) => f.id !== firstField?.id && f.id !== filterField?.id && vals[f.id],
    );
    return {
      id: `row-${idx + 1}`,
      title: itemTitle,
      ...(subtitleField ? { subtitle: scrubSensitiveText(vals[subtitleField.id]) } : {}),
      ...(cat ? { category: cat, badge: cat } : {}),
      ...(numRaw
        ? {
            highlight:
              numericField?.type === "percent"
                ? `${numRaw}%`
                : numRaw,
          }
        : {}),
      ...(numVal !== undefined ? { numericValue: numVal } : {}),
      ...(href ? { href } : {}),
      fields: entryFields,
    };
  });

  // Optional category breakdown bar chart
  let chart: ShareBarPoint[] | undefined;
  let chartTitle: string | undefined;
  if (spec?.chart) {
    const groupField = fields.find((f) => f.id === spec.chart!.group);
    const metricDef = spec.metrics.find((m) => m.id === spec.chart!.metric);
    if (groupField && metricDef) {
      const groups = new Map<string, typeof rows>();
      for (const r of rows) {
        const g = scrubSensitiveText(r.values[groupField.id]) ||
          (lang === "zh" ? "其他" : "Other");
        const bucket = groups.get(g) ?? [];
        bucket.push(r);
        groups.set(g, bucket);
      }
      chart = Array.from(groups.entries()).map(([gLabel, gRows]) => {
        const v = measure(metricDef, gRows) / 100;
        const safeV = Number.isFinite(v) ? v : 0;
        return {
          label: gLabel,
          value: safeV,
          display: Number.isInteger(safeV) ? String(safeV) : safeV.toFixed(1),
        };
      });
      chartTitle = `${scrubSensitiveText(metricDef.label)} · ${scrubSensitiveText(groupField.label)}`;
    }
  }

  return {
    version: 1,
    lang,
    title,
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "交互视图快照" : "Interactive Snapshot",
    layout: task.layout ?? spec?.layout ?? "cards",
    ...(filterField ? { filterLabel: scrubSensitiveText(filterField.label) } : {}),
    filterOptions: Array.from(filterSet),
    metrics,
    ...(chart?.length ? { chartTitle, chart } : {}),
    items,
  };
}

function buildListPayload(
  task: Extract<Task, { kind: "list" }>,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title = scrubSensitiveText(task.alias || task.title) ||
    (lang === "zh" ? "待办清单" : "Checklist");
  const doneCount = task.items.filter((i) => i.done).length;
  const impCount = task.items.filter((i) => i.important).length;
  const doneLabel = lang === "zh" ? "已完成" : "Completed";
  const todoLabel = lang === "zh" ? "待完成" : "Open";
  const impLabel = lang === "zh" ? "重要" : "Important";

  const items: ShareItem[] = task.items.map((item, idx) => {
    const status = item.done ? doneLabel : todoLabel;
    return {
      id: `todo-${idx + 1}`,
      title: scrubSensitiveText(item.label),
      category: item.important ? impLabel : status,
      badge: item.important ? `${impLabel} · ${status}` : status,
      done: item.done,
      important: item.important,
      fields: [
        { label: lang === "zh" ? "状态" : "Status", value: status },
        {
          label: lang === "zh" ? "优先级" : "Priority",
          value: item.important
            ? impLabel
            : lang === "zh"
              ? "普通"
              : "Normal",
        },
      ],
    };
  });

  return {
    version: 1,
    lang,
    title,
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "清单快照" : "Checklist Snapshot",
    layout: "cards",
    filterLabel: lang === "zh" ? "状态" : "Status",
    filterOptions: [todoLabel, doneLabel, impLabel],
    metrics: [
      { label: lang === "zh" ? "总项数" : "Total", value: String(task.items.length) },
      { label: doneLabel, value: String(doneCount) },
      { label: impLabel, value: String(impCount) },
    ],
    items,
  };
}

function buildPlanPayload(
  task: Extract<Task, { kind: "plan" }>,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title = scrubSensitiveText(task.alias || task.title) ||
    (lang === "zh" ? "日程安排" : "Schedule");
  const statusMap = {
    draft: lang === "zh" ? "待确认" : "Draft",
    confirmed: lang === "zh" ? "已确认" : "Confirmed",
    cancelled: lang === "zh" ? "已取消" : "Cancelled",
  };
  const status = statusMap[task.status];
  const slotStr = `${task.choice.date} ${task.choice.start} – ${task.choice.end}`;
  const reqStr = `${task.request.date} ${task.request.start} – ${task.request.end}`;

  return {
    version: 1,
    lang,
    title,
    subtitle: slotStr,
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "日程快照" : "Schedule Snapshot",
    layout: "cards",
    filterOptions: [status],
    metrics: [
      { label: lang === "zh" ? "当前状态" : "Status", value: status },
      { label: lang === "zh" ? "选定日期" : "Date", value: task.choice.date },
      {
        label: lang === "zh" ? "时间段" : "Time",
        value: `${task.choice.start} – ${task.choice.end}`,
      },
    ],
    items: [
      {
        id: "plan-choice",
        title,
        subtitle: slotStr,
        badge: status,
        category: status,
        highlight: `${task.choice.start} – ${task.choice.end}`,
        fields: [
          { label: lang === "zh" ? "状态" : "Status", value: status },
          { label: lang === "zh" ? "最终时间" : "Selected slot", value: slotStr },
          { label: lang === "zh" ? "原请求时间" : "Requested slot", value: reqStr },
        ],
      },
    ],
  };
}

function buildDiscoverPayload(
  task: Extract<Task, { kind: "discover" }>,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title = scrubSensitiveText(task.alias || task.title) ||
    (lang === "zh" ? "发现结果" : "Discovery Snapshot");
  const panel = task[task.mode];
  const items: ShareItem[] = [];
  const categories = new Set<string>();

  if (task.view === "shop" && panel.results?.items?.length) {
    for (const [idx, prod] of panel.results.items.entries()) {
      const cat = scrubSensitiveText(prod.category || prod.store);
      if (cat) categories.add(cat);
      const priceNum = prod.cents / 100;
      const priceStr = `$${priceNum.toFixed(2)}`;
      items.push({
        id: `prod-${idx + 1}`,
        title: scrubSensitiveText(prod.title),
        subtitle: scrubSensitiveText(prod.store),
        badge: cat,
        category: cat,
        highlight: priceStr,
        numericValue: priceNum,
        summary: scrubSensitiveText(prod.detail),
        href: sanitizeSafeHref(prod.url),
        fields: [
          { label: lang === "zh" ? "商家" : "Store", value: scrubSensitiveText(prod.store) },
          { label: lang === "zh" ? "分类" : "Category", value: cat },
          { label: lang === "zh" ? "价格" : "Price", value: priceStr },
          { label: lang === "zh" ? "规格摘要" : "Details", value: scrubSensitiveText(prod.detail) },
        ],
      });
    }
  } else if (task.view === "repos" && panel.repos?.items?.length) {
    for (const [idx, repo] of panel.repos.items.entries()) {
      const cat = scrubSensitiveText(repo.language) || (lang === "zh" ? "其他" : "Other");
      categories.add(cat);
      items.push({
        id: `repo-${idx + 1}`,
        title: scrubSensitiveText(repo.name),
        subtitle: cat,
        badge: cat,
        category: cat,
        highlight: `★ ${repo.stars}`,
        numericValue: repo.stars,
        summary: scrubSensitiveText(repo.description),
        href: sanitizeSafeHref(`https://github.com/${repo.name}`),
        fields: [
          { label: lang === "zh" ? "语言" : "Language", value: cat },
          { label: "Stars", value: String(repo.stars) },
          { label: "Forks", value: String(repo.forks) },
          {
            label: lang === "zh" ? "简介" : "Description",
            value: scrubSensitiveText(repo.description),
          },
        ],
      });
    }
  } else if (task.view === "web" && panel.web?.items?.length) {
    for (const [idx, page] of panel.web.items.entries()) {
      const safeUrl = sanitizeSafeHref(page.url);
      let host = "";
      try {
        if (safeUrl) host = new URL(safeUrl).hostname.replace(/^www\./, "");
      } catch {}
      if (host) categories.add(host);
      items.push({
        id: `web-${idx + 1}`,
        title: scrubSensitiveText(page.title),
        subtitle: host,
        badge: host || undefined,
        category: host || undefined,
        summary: scrubSensitiveText(page.summary),
        href: safeUrl,
        fields: [
          ...(host ? [{ label: lang === "zh" ? "来源" : "Source", value: host }] : []),
          { label: lang === "zh" ? "摘要" : "Summary", value: scrubSensitiveText(page.summary) },
        ],
      });
    }
  } else if (task.view === "nav") {
    const places = [
      ...(panel.from.matches?.items ?? []),
      ...(panel.to.matches?.items ?? []),
    ];
    for (const [idx, pl] of places.entries()) {
      const cat = lang === "zh" ? "地点" : "Place";
      categories.add(cat);
      items.push({
        id: `place-${idx + 1}`,
        title: scrubSensitiveText(pl.name),
        subtitle: scrubSensitiveText(pl.address),
        badge: cat,
        category: cat,
        fields: [
          { label: lang === "zh" ? "地址" : "Address", value: scrubSensitiveText(pl.address) },
          {
            label: lang === "zh" ? "坐标" : "Coordinates",
            value: `${pl.point[1].toFixed(4)}, ${pl.point[0].toFixed(4)}`,
          },
        ],
      });
    }
    if (panel.trip) {
      const cat = lang === "zh" ? "路线" : "Route";
      categories.add(cat);
      const km = (panel.trip.meters / 1000).toFixed(1);
      const mins = Math.max(1, Math.round(panel.trip.seconds / 60));
      items.unshift({
        id: "route-summary",
        title: `${scrubSensitiveText(panel.from.q || (lang === "zh" ? "起点" : "Start"))} → ${scrubSensitiveText(panel.to.q || (lang === "zh" ? "目的地" : "Destination"))}`,
        badge: cat,
        category: cat,
        highlight: `${km} km · ${mins} min`,
        numericValue: panel.trip.meters,
        summary: panel.trip.steps
          .slice(0, 8)
          .map((st) => `${scrubSensitiveText(st.text)} (${Math.round(st.meters)}m)`)
          .join(" → "),
        fields: panel.trip.steps.slice(0, 12).map((st, idx) => ({
          label: `${lang === "zh" ? "步骤" : "Step"} ${idx + 1}`,
          value: `${scrubSensitiveText(st.text)} · ${Math.round(st.meters)}m`,
        })),
      });
    }
  }

  return {
    version: 1,
    lang,
    title,
    subtitle: scrubSensitiveText(panel.query || panel.to.q || ""),
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "专题快照" : "Topic Snapshot",
    layout: "cards",
    filterOptions: Array.from(categories),
    metrics: [
      { label: lang === "zh" ? "收录条目" : "Items", value: String(items.length) },
      ...(panel.budget
        ? [{ label: lang === "zh" ? "预算" : "Budget", value: scrubSensitiveText(panel.budget) }]
        : []),
    ],
    items,
  };
}

function buildGenericPayload(
  task: Task,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title = scrubSensitiveText(task.alias || task.title) ||
    (lang === "zh" ? "分享页面" : "Shared View");
  const items: ShareItem[] = [];
  if (task.kind === "flow") {
    const flowSteps = task.surface?.[1]?.updateComponents?.components?.[0]?.children ?? [];
    for (const [idx, step] of flowSteps.entries()) {
      items.push({
        id: `step-${idx + 1}`,
        title: scrubSensitiveText(step),
        badge: lang === "zh" ? "步骤" : "Step",
        category: lang === "zh" ? "步骤" : "Step",
        fields: [
          { label: lang === "zh" ? "阶段" : "Stage", value: scrubSensitiveText(step) },
          { label: lang === "zh" ? "日期" : "Date", value: scrubSensitiveText(task.date) },
          { label: lang === "zh" ? "地点" : "Place", value: scrubSensitiveText(task.place) },
        ],
      });
    }
  } else if (task.kind === "decision") {
    const answer = scrubSensitiveText(task.summary?.answer || task.plan.answer);
    items.push({
      id: "decision-summary",
      title,
      summary: answer,
      badge: lang === "zh" ? "结论" : "Summary",
      category: lang === "zh" ? "结论" : "Summary",
      fields: [{ label: lang === "zh" ? "结论摘要" : "Summary", value: answer }],
    });
  }

  return {
    version: 1,
    lang,
    title,
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "页面快照" : "Page Snapshot",
    layout: "cards",
    filterOptions: [],
    metrics: [{ label: lang === "zh" ? "条目" : "Items", value: String(items.length) }],
    items,
  };
}

function buildResearchPayload(
  task: Task,
  research: CrossAppPrefetchedData,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title =
    scrubSensitiveText(task.alias || research.headline || task.title) ||
    (lang === "zh" ? "交互快照" : "Interactive Snapshot");
  const takeaway = scrubSensitiveText(
    lang === "zh" ? research.takeawayZh || research.takeawayEn : research.takeawayEn || research.takeawayZh,
  );
  const categories = new Set<string>();
  const items: ShareItem[] = research.recommendations.map((rec, idx) => {
    const itemTitle = scrubSensitiveText(rec.title || rec.name) || `#${idx + 1}`;
    const cat = scrubSensitiveText(rec.category) || (lang === "zh" ? "精选" : "Pick");
    categories.add(cat);
    const dist = scrubSensitiveText(
      lang === "zh" ? rec.proximityLabelZh : rec.proximityLabelEn,
    );
    const fit = scrubSensitiveText(
      rec.contextFit || (lang === "zh" ? rec.weatherFitZh : rec.weatherFitEn),
    );
    const summary = scrubSensitiveText(rec.summary || rec.highlights || "");
    const fields: ShareFieldEntry[] = [
      { label: lang === "zh" ? "分类" : "Category", value: cat },
    ];
    if (dist) {
      fields.push({ label: lang === "zh" ? "距离与位置" : "Distance", value: dist });
    }
    if (fit) {
      fields.push({ label: lang === "zh" ? "场景适配" : "Fit", value: fit });
    }
    if (rec.bestTime) {
      fields.push({
        label: lang === "zh" ? "建议时段" : "Best time",
        value: scrubSensitiveText(rec.bestTime),
      });
    }
    if (rec.tips) {
      fields.push({
        label: lang === "zh" ? "贴士" : "Tips",
        value: scrubSensitiveText(rec.tips),
      });
    }
    const specs: ShareFieldEntry[] = (rec.specs ?? [])
      .map((s) => ({
        label: scrubSensitiveText(s.label),
        value: scrubSensitiveText(s.value),
      }))
      .filter((s) => s.label && s.value)
      .slice(0, 4);
    const ratings: ShareRatingEntry[] = (
      rec.ratings?.length
        ? rec.ratings.map((r) => ({
            dimension: scrubSensitiveText(r.dimension),
            score: r.score,
            maxScore: r.maxScore ?? (r.score <= 5 ? 5 : r.score <= 10 ? 10 : 100),
            ...(r.note ? { note: scrubSensitiveText(r.note) } : {}),
          }))
        : (rec.scoreMetrics ?? []).map((m) => ({
            dimension: scrubSensitiveText(m.label),
            score: m.score,
            maxScore: m.maxScore ?? (m.score <= 5 ? 5 : m.score <= 10 ? 10 : 100),
          }))
    )
      .filter((r) => r.dimension && Number.isFinite(r.score) && r.score > 0)
      .slice(0, 5);
    const pros = (rec.pros ?? []).map(scrubSensitiveText).filter(Boolean).slice(0, 3);
    const tradeoffs = (rec.tradeoffs ?? [])
      .map(scrubSensitiveText)
      .filter(Boolean)
      .slice(0, 2);
    const bestFor = rec.bestFor ? scrubSensitiveText(rec.bestFor) : undefined;
    for (const sp of specs) {
      fields.push({ label: sp.label, value: sp.value });
    }
    if (rec.detailHighlights?.length) {
      fields.push({
        label: lang === "zh" ? "核心亮点" : "Highlights",
        value: rec.detailHighlights.map(scrubSensitiveText).filter(Boolean).join(" · "),
      });
    }
    const href = sanitizeSafeHref(rec.sources?.[0]?.url || rec.sourceUrl);
    return {
      id: rec.id || `pick-${idx + 1}`,
      title: itemTitle,
      ...(dist ? { subtitle: dist } : {}),
      badge: cat,
      ...(bestFor ? { bestFor } : {}),
      category: cat,
      ...(typeof rec.distanceKm === "number"
        ? { highlight: `${rec.distanceKm} km`, numericValue: rec.distanceKm }
        : specs[0]?.value
          ? { highlight: specs[0].value }
          : fit
            ? { highlight: fit }
            : {}),
      ...(summary ? { summary } : {}),
      ...(href ? { href } : {}),
      ...(specs.length ? { specs } : {}),
      ...(ratings.length ? { ratings } : {}),
      ...(pros.length ? { pros } : {}),
      ...(tradeoffs.length ? { tradeoffs } : {}),
      fields,
    };
  });

  const rawScenarioPicks =
    research.composition?.scenarioPicks?.length
      ? research.composition.scenarioPicks
      : research.scenarioPicks ?? [];
  const scenarioPicks: ShareScenarioPick[] = rawScenarioPicks
    .map((sp) => ({
      scenarioLabel: scrubSensitiveText(sp.scenarioLabel),
      entityId: scrubSensitiveText(sp.entityId),
      entityName: scrubSensitiveText(sp.entityName),
      winningMetric: scrubSensitiveText(sp.winningMetric),
      verdict: scrubSensitiveText(sp.verdict),
    }))
    .filter((sp) => sp.scenarioLabel && sp.entityName)
    .slice(0, 4);

  const metrics: ShareMetric[] = [
    { label: lang === "zh" ? "精选条目" : "Picks", value: String(items.length) },
    { label: lang === "zh" ? "分类数" : "Categories", value: String(categories.size) },
  ];
  if (research.anchor?.label) {
    metrics.push({
      label: lang === "zh" ? "参考位置" : "Location",
      value: scrubSensitiveText(research.anchor.label),
    });
  }

  return {
    version: 1,
    lang,
    title,
    ...(takeaway ? { subtitle: takeaway } : {}),
    ...(research.composition?.moodPalette
      ? { moodPalette: research.composition.moodPalette }
      : {}),
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel: lang === "zh" ? "互动快照" : "Interactive Snapshot",
    layout: "cards",
    filterLabel: lang === "zh" ? "分类" : "Category",
    filterOptions: Array.from(categories),
    metrics,
    ...(scenarioPicks.length ? { scenarioPicks } : {}),
    items,
  };
}

function unwrapOpenUINodeProps(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const r = node as Record<string, unknown>;
  if (r.type === "element" && r.props && typeof r.props === "object") {
    return r.props as Record<string, unknown>;
  }
  return r;
}

function buildCanvasPayload(
  task: CanvasTask & Task,
  lang: "zh" | "en",
  snapshotName?: string,
): ShareSnapshotPayload {
  const title =
    scrubSensitiveText(task.alias || task.title) ||
    (lang === "zh" ? "画布快照" : "Canvas Snapshot");
  const metrics: ShareMetric[] = [];
  const scenarioPicks: ShareScenarioPick[] = [];
  const items: ShareItem[] = [];
  const filterSet = new Set<string>();
  let subtitle: string | undefined;
  let moodPalette: PAppMoodPalette | undefined;
  let chartTitle: string | undefined;
  let chart: ShareBarPoint[] | undefined;

  const checklistsState =
    (task.openuiState?.__checklists as Record<string, Record<string, boolean>> | undefined) ?? {};
  const draftsState =
    (task.openuiState?.__drafts as Record<string, string> | undefined) ?? {};
  const approvalsState =
    (task.openuiState?.__approvals as
      | Record<
          string,
          {
            status?: string;
            summary?: string;
            title?: string;
            fields?: Array<{ key?: string; label?: string; value?: string }>;
          }
        >
      | undefined) ?? {};

  const cleanProgram = task.openuiProgram
    ? stripOpenUIModeDirective(task.openuiProgram).trim()
    : "";
  if (task.mode === "openui" && cleanProgram) {
    const parsed = getUnAppOpenUIParser().parse(cleanProgram);
    if (parsed.root) {
      walkOpenUINodes(parsed.root, (el) => {
        const p = el.props ?? {};
        if (el.typeName === "Canvas") {
          if (typeof p.subtitle === "string" && p.subtitle.trim()) {
            subtitle = scrubSensitiveText(p.subtitle);
          }
          if (typeof p.mood === "string" && p.mood !== "neutral") {
            moodPalette = p.mood as PAppMoodPalette;
          }
        } else if (el.typeName === "ScenarioPick") {
          const scenarioLabel = scrubSensitiveText(p.scenario);
          const entityName = scrubSensitiveText(p.winnerName);
          if (scenarioLabel && entityName) {
            scenarioPicks.push({
              scenarioLabel,
              entityId: scrubSensitiveText(p.targetId) || entityName,
              entityName,
              winningMetric: scrubSensitiveText(p.metric),
              verdict: scrubSensitiveText(p.verdict),
            });
          }
        } else if (el.typeName === "CompareItem") {
          const name = scrubSensitiveText(p.name);
          if (!name) return;
          const badge = scrubSensitiveText(p.badge);
          if (badge) filterSet.add(badge);
          const specs: ShareFieldEntry[] = Array.isArray(p.specs)
            ? p.specs
                .map((s) => unwrapOpenUINodeProps(s))
                .filter((s): s is Record<string, unknown> => Boolean(s?.label))
                .map((s) => ({
                  label: scrubSensitiveText(s.label),
                  value: scrubSensitiveText(s.value),
                }))
            : [];
          const ratings: ShareRatingEntry[] = Array.isArray(p.ratings)
            ? p.ratings
                .map((r) => unwrapOpenUINodeProps(r))
                .filter(
                  (r): r is Record<string, unknown> =>
                    Boolean(r?.dimension) && typeof r?.score === "number",
                )
                .map((r) => ({
                  dimension: scrubSensitiveText(r.dimension),
                  score: Number(r.score),
                  maxScore:
                    typeof r.maxScore === "number" && r.maxScore > 0 ? r.maxScore : 10,
                  ...(typeof r.note === "string" ? { note: scrubSensitiveText(r.note) } : {}),
                }))
            : [];
          const pros = Array.isArray(p.pros)
            ? p.pros.map((x) => scrubSensitiveText(x)).filter(Boolean)
            : [];
          const tradeoffs = Array.isArray(p.tradeoffs)
            ? p.tradeoffs.map((x) => scrubSensitiveText(x)).filter(Boolean)
            : [];
          const href = sanitizeSafeHref(p.sourceUrl);
          items.push({
            id: scrubSensitiveText(p.id) || `item-${items.length + 1}`,
            title: name,
            ...(badge ? { badge, category: badge } : {}),
            ...(typeof p.summary === "string"
              ? { summary: scrubSensitiveText(p.summary) }
              : {}),
            ...(specs[0]?.value ? { highlight: specs[0].value } : {}),
            ...(href ? { href } : {}),
            ...(specs.length ? { specs } : {}),
            ...(ratings.length ? { ratings } : {}),
            ...(pros.length ? { pros } : {}),
            ...(tradeoffs.length ? { tradeoffs } : {}),
            fields: specs,
          });
        } else if (el.typeName === "EntityCard") {
          const cardTitle = scrubSensitiveText(p.title);
          if (!cardTitle) return;
          const badge = scrubSensitiveText(p.badge);
          if (badge) filterSet.add(badge);
          const specs: ShareFieldEntry[] = Array.isArray(p.specs)
            ? p.specs
                .map((s) => unwrapOpenUINodeProps(s))
                .filter((s): s is Record<string, unknown> => Boolean(s?.label))
                .map((s) => ({
                  label: scrubSensitiveText(s.label),
                  value: scrubSensitiveText(s.value),
                }))
            : [];
          items.push({
            id: scrubSensitiveText(p.id) || `card-${items.length + 1}`,
            title: cardTitle,
            ...(badge ? { badge, category: badge } : {}),
            ...(typeof p.summary === "string"
              ? { summary: scrubSensitiveText(p.summary) }
              : {}),
            ...(sanitizeSafeHref(p.sourceUrl)
              ? { href: sanitizeSafeHref(p.sourceUrl) }
              : {}),
            fields: specs,
          });
        } else if (el.typeName === "Metric") {
          const label = scrubSensitiveText(p.label);
          const value = scrubSensitiveText(p.value);
          if (label && value) metrics.push({ label, value });
        } else if (el.typeName === "Chart" && !chart) {
          const labels = Array.isArray(p.labels) ? p.labels.map(String) : [];
          const firstSeries = Array.isArray(p.series)
            ? unwrapOpenUINodeProps(p.series[0])
            : null;
          const values = Array.isArray(firstSeries?.values)
            ? (firstSeries.values as unknown[]).map((v) => Number(v) || 0)
            : [];
          if (labels.length && values.length) {
            const unit = typeof p.unit === "string" ? scrubSensitiveText(p.unit) : "";
            chartTitle = scrubSensitiveText(p.title || firstSeries?.name || "");
            chart = labels.map((lbl, idx) => {
              const v = values[idx] ?? 0;
              return {
                label: scrubSensitiveText(lbl),
                value: v,
                display: `${Number.isInteger(v) ? v : v.toFixed(1)}${unit}`,
              };
            });
          }
        } else if (el.typeName === "TimelineStep") {
          const stTitle = scrubSensitiveText(p.title || p.phase);
          if (!stTitle) return;
          const phase = scrubSensitiveText(p.phase);
          items.push({
            id: `step-${items.length + 1}`,
            title: stTitle,
            ...(phase ? { badge: phase, category: phase } : {}),
            ...(typeof p.summary === "string"
              ? { summary: scrubSensitiveText(p.summary) }
              : {}),
            fields: [
              ...(phase ? [{ label: lang === "zh" ? "阶段" : "Phase", value: phase }] : []),
              ...(typeof p.detail === "string" && p.detail.trim()
                ? [{ label: lang === "zh" ? "详情" : "Details", value: scrubSensitiveText(p.detail) }]
                : []),
            ],
          });
        } else if (el.typeName === "Checklist") {
          const cid = typeof p.id === "string" ? p.id : "checklist";
          const savedMap = checklistsState[cid] ?? {};
          if (Array.isArray(p.items)) {
            for (const rawIt of p.items) {
              const it = unwrapOpenUINodeProps(rawIt);
              if (!it?.label) continue;
              const itId = typeof it.id === "string" ? it.id : `ck-${items.length + 1}`;
              const done =
                itId in savedMap ? Boolean(savedMap[itId]) : Boolean(it.defaultChecked);
              const statusLbl = done
                ? lang === "zh"
                  ? "已完成"
                  : "Done"
                : lang === "zh"
                  ? "待办"
                  : "Open";
              items.push({
                id: itId,
                title: scrubSensitiveText(it.label),
                badge: statusLbl,
                category: statusLbl,
                done,
                ...(typeof it.hint === "string"
                  ? { summary: scrubSensitiveText(it.hint) }
                  : {}),
                fields: [{ label: lang === "zh" ? "状态" : "Status", value: statusLbl }],
              });
            }
          }
        } else if (el.typeName === "DraftEditor") {
          const did = typeof p.id === "string" ? p.id : "draft";
          const bodyText = scrubSensitiveText(
            draftsState[did] !== undefined ? draftsState[did] : p.initialText,
          );
          if (bodyText) {
            items.push({
              id: did,
              title: scrubSensitiveText(p.title) || (lang === "zh" ? "草稿" : "Draft"),
              summary: bodyText,
              fields: [],
            });
          }
        } else if (el.typeName === "TaskProgress") {
          const progTitle =
            scrubSensitiveText(p.title) ||
            (lang === "zh" ? "任务进度" : "Task Progress");
          const stepFields: ShareFieldEntry[] = [];
          if (Array.isArray(p.steps)) {
            for (const rawStep of p.steps) {
              const st = unwrapOpenUINodeProps(rawStep);
              if (!st?.label) continue;
              const statusStr = scrubSensitiveText(st.status || "pending");
              stepFields.push({
                label: scrubSensitiveText(st.label),
                value: st.detail
                  ? `${statusStr} · ${scrubSensitiveText(st.detail)}`
                  : statusStr,
              });
            }
          }
          items.push({
            id: `progress-${items.length + 1}`,
            title: progTitle,
            badge: scrubSensitiveText(p.status || "running"),
            category: lang === "zh" ? "执行进度" : "Progress",
            ...(typeof p.summary === "string" && p.summary.trim()
              ? { summary: scrubSensitiveText(p.summary) }
              : {}),
            fields: stepFields,
          });
        } else if (el.typeName === "ActionConfirmCard") {
          // Strip live proposalId tokens completely; render safe receipt status & scrubbed fields
          const rawPid = typeof p.proposalId === "string" ? p.proposalId : "";
          const receipt = rawPid ? approvalsState[rawPid] : undefined;
          const statusLabel =
            receipt?.status === "approved"
              ? lang === "zh"
                ? "已确认并执行 ✓"
                : "Executed ✓"
              : receipt?.status === "rejected"
                ? lang === "zh"
                  ? "已取消"
                  : "Cancelled"
                : lang === "zh"
                  ? "待确认"
                  : "Pending approval";
          const rawFields = Array.isArray(receipt?.fields)
            ? receipt.fields
            : Array.isArray(p.fields)
              ? p.fields
                  .map((f) => unwrapOpenUINodeProps(f))
                  .filter((f): f is Record<string, unknown> => Boolean(f))
              : [];
          const cleanFields: ShareFieldEntry[] = rawFields
            .map((f) => ({
              label: scrubSensitiveText(f.label || f.key || ""),
              value: scrubSensitiveText(f.value || ""),
            }))
            .filter((f) => f.label && f.value);
          items.push({
            id: `action-receipt-${items.length + 1}`,
            title:
              scrubSensitiveText(p.title) ||
              (lang === "zh" ? "操作回执" : "Action Receipt"),
            badge: statusLabel,
            category: statusLabel,
            done: receipt?.status === "approved",
            summary: scrubSensitiveText(receipt?.summary || p.summary || ""),
            fields: cleanFields,
          });
        } else if (el.typeName === "ComputerUseViewport") {
          // Strip private window screenshot URLs & session IDs completely for share snapshot privacy!
          const appName =
            scrubSensitiveText(p.appName) ||
            (lang === "zh" ? "桌面应用" : "Desktop App");
          const privacyReceipt =
            lang === "zh"
              ? "已通过电脑操控完成 · 窗口画面已脱敏隐藏"
              : "Completed via Computer Use · Window capture omitted for privacy";
          const cleanFields: ShareFieldEntry[] = [
            {
              label: lang === "zh" ? "应用" : "Application",
              value: appName,
            },
            ...(typeof p.lastAction === "string" && p.lastAction.trim()
              ? [
                  {
                    label: lang === "zh" ? "最近操作" : "Last action",
                    value: scrubSensitiveText(p.lastAction),
                  },
                ]
              : []),
            {
              label: lang === "zh" ? "隐私保护" : "Privacy",
              value: privacyReceipt,
            },
          ];
          items.push({
            id: `computer-use-receipt-${items.length + 1}`,
            title: `${appName} · ${lang === "zh" ? "电脑操控回执" : "Computer Use Receipt"}`,
            badge:
              lang === "zh" ? "画面已脱敏" : "Capture omitted",
            category: lang === "zh" ? "电脑操控" : "Computer Use",
            done: p.status === "completed",
            summary: privacyReceipt,
            fields: cleanFields,
          });
        } else if (el.typeName === "DeliverableCard") {
          // Strip local download URLs, artifact IDs & host paths for portable offline snapshot privacy!
          const fmt =
            typeof p.format === "string" ? p.format.trim().toUpperCase() : "FILE";
          const cleanFields: ShareFieldEntry[] = [
            {
              label: lang === "zh" ? "格式" : "Format",
              value: fmt,
            },
            ...(typeof p.metaLabel === "string" && p.metaLabel.trim()
              ? [
                  {
                    label: lang === "zh" ? "结构" : "Contents",
                    value: scrubSensitiveText(p.metaLabel),
                  },
                ]
              : []),
          ];
          items.push({
            id: `deliverable-${items.length + 1}`,
            title:
              scrubSensitiveText(p.title) ||
              (lang === "zh" ? "导出成果" : "Deliverable"),
            badge: fmt,
            category: lang === "zh" ? "导出成果" : "Deliverable",
            summary:
              scrubSensitiveText(p.summary) ||
              (lang === "zh"
                ? "此交互快照已省略本机下载链接，可在原工作区导出文件。"
                : "Local download link omitted in offline snapshot."),
            fields: cleanFields,
          });
        } else if (el.typeName === "CodingSessionCard") {
          const cleanCoding = (val: unknown) =>
            scrubSensitiveText(
              sanitizeCodingPathsForShare(
                typeof val === "string" ? val : val == null ? "" : String(val),
                { repoRoot: task.localDir },
              ),
            );
          const sessionFields: ShareFieldEntry[] = [];
          if (typeof p.agent === "string" && p.agent.trim()) {
            sessionFields.push({
              label: lang === "zh" ? "开发引擎" : "Agent",
              value: cleanCoding(
                typeof p.model === "string" && p.model.trim()
                  ? `${p.agent} · ${p.model}`
                  : p.agent,
              ),
            });
          }
          if (typeof p.repo === "string" && p.repo.trim()) {
            sessionFields.push({
              label: lang === "zh" ? "仓库" : "Repository",
              value: cleanCoding(p.repo),
            });
          }
          if (typeof p.branch === "string" && p.branch.trim()) {
            sessionFields.push({
              label: lang === "zh" ? "分支" : "Branch",
              value: cleanCoding(p.branch),
            });
          }
          if (p.turn !== undefined && p.turn !== null && String(p.turn).trim()) {
            sessionFields.push({
              label: lang === "zh" ? "会话轮次" : "Turn",
              value: `Turn ${cleanCoding(p.turn)}`,
            });
          }
          items.push({
            id: `coding-session-${items.length + 1}`,
            title:
              cleanCoding(p.title) ||
              (lang === "zh" ? "独立开发会话" : "Coding Session"),
            badge: cleanCoding(p.status || "completed"),
            category: lang === "zh" ? "代码开发" : "Coding Session",
            done: p.status === "completed",
            ...(typeof p.summary === "string" && p.summary.trim()
              ? { summary: cleanCoding(p.summary) }
              : {}),
            fields: sessionFields,
          });
        } else if (el.typeName === "CodeDiffViewer") {
          const cleanCoding = (val: unknown) =>
            scrubSensitiveText(
              sanitizeCodingPathsForShare(
                typeof val === "string" ? val : val == null ? "" : String(val),
                { repoRoot: task.localDir },
              ),
            );
          const rawFiles = Array.isArray(p.files) ? p.files : [];
          const fileFields: ShareFieldEntry[] = [];
          let totalAdd = 0;
          let totalDel = 0;
          for (const rawFile of rawFiles) {
            const f = unwrapOpenUINodeProps(rawFile);
            if (!f?.path) continue;
            const add = typeof f.additions === "number" ? f.additions : 0;
            const del = typeof f.deletions === "number" ? f.deletions : 0;
            totalAdd += add;
            totalDel += del;
            fileFields.push({
              label: cleanCoding(f.path),
              value: `${cleanCoding(f.status || "M")} (+${add} / -${del})`,
            });
          }
          items.push({
            id: `code-diff-${items.length + 1}`,
            title:
              cleanCoding(p.title) ||
              (lang === "zh" ? "代码变更清单" : "Changed Files"),
            badge: `+${typeof p.totalAdditions === "number" ? p.totalAdditions : totalAdd} / -${typeof p.totalDeletions === "number" ? p.totalDeletions : totalDel}`,
            category: lang === "zh" ? "代码差异" : "Code Diff",
            ...(typeof p.summary === "string" && p.summary.trim()
              ? { summary: cleanCoding(p.summary) }
              : {}),
            fields: fileFields,
          });
        } else if (el.typeName === "TestRunSummary") {
          const cleanCoding = (val: unknown) =>
            scrubSensitiveText(
              sanitizeCodingPathsForShare(
                typeof val === "string" ? val : val == null ? "" : String(val),
                { repoRoot: task.localDir },
              ),
            );
          const rawRuns = Array.isArray(p.runs) ? p.runs : [];
          const runFields: ShareFieldEntry[] = [];
          let allPassed = rawRuns.length > 0;
          for (const rawRun of rawRuns) {
            const r = unwrapOpenUINodeProps(rawRun);
            if (!r?.command) continue;
            const st = String(r.status || "passed");
            if (st !== "passed") allPassed = false;
            const counts =
              typeof r.passed === "number" && typeof r.total === "number"
                ? ` (${r.passed}/${r.total})`
                : "";
            const errText =
              typeof r.errorSummary === "string" && r.errorSummary.trim()
                ? ` · ${cleanCoding(r.errorSummary)}`
                : "";
            runFields.push({
              label: cleanCoding(r.command),
              value: `${st}${counts}${errText}`,
            });
          }
          items.push({
            id: `test-summary-${items.length + 1}`,
            title:
              cleanCoding(p.title) ||
              (lang === "zh" ? "构建与测试结果" : "Build & Test Summary"),
            badge: allPassed
              ? lang === "zh"
                ? "全部通过"
                : "All Passed"
              : lang === "zh"
                ? "存在失败"
                : "Needs Attention",
            category: lang === "zh" ? "测试结果" : "Test Results",
            done: allPassed,
            ...(typeof p.summary === "string" && p.summary.trim()
              ? { summary: cleanCoding(p.summary) }
              : {}),
            fields: runFields,
          });
        } else if (el.typeName === "Markdown" || el.typeName === "Callout") {
          const txt = scrubSensitiveText(p.text);
          if (txt && items.length === 0) {
            items.push({
              id: `note-${items.length + 1}`,
              title:
                scrubSensitiveText(p.title) ||
                (lang === "zh" ? "内容摘要" : "Summary"),
              summary: txt,
              fields: [],
            });
          }
        }
      });
    }
  } else if (task.markdown?.trim()) {
    items.push({
      id: "markdown-1",
      title,
      summary: scrubSensitiveText(stripOpenUIModeDirective(task.markdown)),
      fields: [],
    });
  }

  if (task.executionTrace && task.executionTrace.steps.length > 0) {
    const cleanSteps = task.executionTrace.steps
      .slice(0, 12)
      .map((s) => ({
        label: scrubSensitiveText(s.title) || (lang === "zh" ? "步骤" : "Step"),
        value:
          scrubSensitiveText(
            [s.detail, ...(s.chips ?? [])].filter(Boolean).join(" · "),
          ) || (s.status === "done" ? (lang === "zh" ? "已完成" : "Done") : s.status),
      }));
    items.push({
      id: "execution-trace-summary",
      title:
        lang === "zh"
          ? `执行过程 · 共 ${task.executionTrace.steps.length} 步`
          : `Execution trace · ${task.executionTrace.steps.length} steps`,
      badge:
        task.executionTrace.computerUseSummary
          ? lang === "zh"
            ? `${scrubSensitiveText(task.executionTrace.computerUseSummary.appName)} · 画面已脱敏`
            : `${scrubSensitiveText(task.executionTrace.computerUseSummary.appName)} · Capture omitted`
          : lang === "zh"
            ? "执行摘要"
            : "Trace summary",
      category: lang === "zh" ? "执行过程" : "Execution Trace",
      done: true,
      summary: task.executionTrace.computerUseSummary
        ? lang === "zh"
          ? "已隐藏所有窗口截图画面与本地令牌，仅保留结构化步骤摘要。"
          : "Private window screenshots and local tokens omitted; structured step summary preserved."
        : undefined,
      fields: cleanSteps,
    });
  }

  if (!metrics.length) {
    metrics.push({
      label: lang === "zh" ? "条目" : "Items",
      value: String(items.length),
    });
  }

  return {
    version: 1,
    lang,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(moodPalette ? { moodPalette } : {}),
    ...(snapshotName ? { snapshotName: scrubSensitiveText(snapshotName) } : {}),
    exportedAt: new Date().toISOString().slice(0, 10),
    kindLabel:
      task.mode === "openui"
        ? lang === "zh"
          ? "自适应画布快照"
          : "Adaptive Canvas Snapshot"
        : lang === "zh"
          ? "文档快照"
          : "Document Snapshot",
    layout: "cards",
    ...(filterSet.size > 0
      ? { filterLabel: lang === "zh" ? "分类" : "Category" }
      : {}),
    filterOptions: Array.from(filterSet),
    metrics,
    ...(scenarioPicks.length ? { scenarioPicks: scenarioPicks.slice(0, 4) } : {}),
    ...(chart?.length ? { chartTitle, chart } : {}),
    items,
  };
}

/**
 * Produces a 100% sanitized, self-contained JSON payload from any UnApp Task.
 * Excludes all personal paths, window model/agent info, conversation history,
 * credentials, local media proxy URLs, and internal host metadata.
 */
export function buildShareSnapshotPayload(
  task: Task,
  opts?: { snapshotName?: string; language?: "zh" | "en" },
): ShareSnapshotPayload {
  const lang = opts?.language ?? (getLanguage() === "zh" ? "zh" : "en");
  if (task.kind === "canvas") return buildCanvasPayload(task, lang, opts?.snapshotName);
  if (
    (task.kind === "mini" || task.kind === "decision") &&
    task.research?.recommendations?.length
  ) {
    return buildResearchPayload(task, task.research, lang, opts?.snapshotName);
  }
  if (task.kind === "mini") return buildMiniPayload(task, lang, opts?.snapshotName);
  if (task.kind === "list") return buildListPayload(task, lang, opts?.snapshotName);
  if (task.kind === "plan") return buildPlanPayload(task, lang, opts?.snapshotName);
  if (task.kind === "discover") return buildDiscoverPayload(task, lang, opts?.snapshotName);
  return buildGenericPayload(task, lang, opts?.snapshotName);
}

export function buildShareFileName(title: string, snapshotName?: string): string {
  const base = [scrubSensitiveText(title), snapshotName ? scrubSensitiveText(snapshotName) : ""]
    .filter(Boolean)
    .join("-");
  const safe = base
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return `${safe || "unapp-share"}.html`;
}

/**
 * Generates a standalone, offline-capable interactive single-file `.html` page
 * with zero external dependencies, strict XSS protection, and full client-side
 * search, filtering, sorting, card/table switching, and Level-2 detail view.
 */
export function generateShareSnapshotHtml(
  task: Task,
  opts?: { snapshotName?: string; language?: "zh" | "en" },
): string {
  const payload = buildShareSnapshotPayload(task, opts);
  const safeTitle = escapeHtmlText(payload.title);
  const safeJson = serializeSafeJsonForScript(payload);
  const htmlLang = payload.lang === "zh" ? "zh-CN" : "en-US";

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${safeTitle} · UnApp</title>
  <style>
    :root {
      --bg: #f6f8f7;
      --card: #ffffff;
      --ink: #182725;
      --sub: #5c6b68;
      --muted: #7a8784;
      --accent: #10735f;
      --accent-dark: #095a4b;
      --tint: #e4f3ed;
      --hero-bg: #ffffff;
      --line: #e2e8e5;
      --shadow: 0 2px 10px rgba(20, 44, 38, 0.06);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", sans-serif;
    }
    body[data-mood="warm-amber"] {
      --accent: #c46218;
      --accent-dark: #96440a;
      --tint: #fdebd8;
      --hero-bg: linear-gradient(135deg, #fff9f2 0%, #fef1e0 100%);
    }
    body[data-mood="forest-sage"] {
      --accent: #12785e;
      --accent-dark: #0a5643;
      --tint: #e4f5ec;
      --hero-bg: linear-gradient(135deg, #f2fbf6 0%, #e4f5ec 100%);
    }
    body[data-mood="ocean-indigo"] {
      --accent: #3955c6;
      --accent-dark: #263b96;
      --tint: #e7edff;
      --hero-bg: linear-gradient(135deg, #f3f6ff 0%, #e7edff 100%);
    }
    body[data-mood="coral-rose"] {
      --accent: #c94362;
      --accent-dark: #992b45;
      --tint: #fde9ee;
      --hero-bg: linear-gradient(135deg, #fff5f7 0%, #fde9ee 100%);
    }
    body[data-mood="clean-slate"] {
      --accent: #2b6578;
      --accent-dark: #1c4958;
      --tint: #e9f2f5;
      --hero-bg: linear-gradient(135deg, #f5f9fb 0%, #e9f2f5 100%);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-size: 14px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      max-width: 960px;
      margin: 0 auto;
      padding: 28px 18px 56px;
    }
    .hero {
      background: var(--hero-bg);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 22px 24px;
      box-shadow: var(--shadow);
    }
    .heroTop {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: var(--tint);
      color: var(--accent-dark);
    }
    .pill.muted {
      background: #eef2f0;
      color: var(--sub);
      font-weight: 500;
    }
    h1 {
      margin: 0;
      font-size: 24px;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .subtitle {
      margin: 6px 0 0;
      color: var(--sub);
      font-size: 13.5px;
    }
    .metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
      margin-top: 16px;
    }
    .metric {
      background: #f8fbf9;
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px 14px;
    }
    .metric small {
      display: block;
      font-size: 12px;
      color: var(--sub);
    }
    .metric strong {
      display: block;
      font-size: 20px;
      margin-top: 2px;
      color: var(--ink);
      font-variant-numeric: tabular-nums;
    }
    .chartCard {
      margin-top: 14px;
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 16px 18px;
    }
    .chartTitle {
      font-size: 13px;
      font-weight: 600;
      color: var(--sub);
      margin-bottom: 10px;
    }
    .barRow {
      display: grid;
      grid-template-columns: minmax(70px, 130px) 1fr auto;
      align-items: center;
      gap: 10px;
      margin: 6px 0;
      font-size: 12.5px;
    }
    .barTrack {
      height: 10px;
      border-radius: 999px;
      background: #ebf1ee;
      overflow: hidden;
    }
    .barFill {
      height: 100%;
      border-radius: 999px;
      background: var(--accent);
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin: 18px 0 12px;
    }
    .searchInput {
      flex: 1 1 220px;
      min-width: 0;
      height: 38px;
      border: 1px solid #d4ddd9;
      border-radius: 10px;
      background: var(--card);
      padding: 0 12px;
      font: inherit;
      color: var(--ink);
    }
    .searchInput:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(16, 115, 95, 0.14);
    }
    .sortSelect {
      height: 38px;
      border: 1px solid #d4ddd9;
      border-radius: 10px;
      background: var(--card);
      padding: 0 10px;
      font: inherit;
      color: var(--ink);
    }
    .layoutBtn {
      height: 38px;
      padding: 0 12px;
      border: 1px solid #d4ddd9;
      border-radius: 10px;
      background: var(--card);
      color: var(--ink);
      font: inherit;
      font-size: 13px;
      cursor: pointer;
    }
    .layoutBtn:hover { background: #edf3f0; }
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      margin-bottom: 14px;
    }
    .chip {
      border: 1px solid var(--line);
      background: var(--card);
      color: var(--sub);
      border-radius: 999px;
      padding: 5px 12px;
      font: inherit;
      font-size: 12.5px;
      cursor: pointer;
    }
    .chip[aria-pressed="true"] {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
      font-weight: 600;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(270px, 100%), 1fr));
      gap: 12px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 15px 16px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      cursor: pointer;
      transition: border-color 0.14s, transform 0.14s, box-shadow 0.14s;
      text-align: left;
    }
    .card:hover {
      border-color: #8bc2b5;
      box-shadow: 0 4px 14px rgba(16, 115, 95, 0.1);
      transform: translateY(-1px);
    }
    .cardHead {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .cardTitle {
      font-size: 15px;
      font-weight: 600;
      color: var(--ink);
      overflow-wrap: anywhere;
    }
    .cardHighlight {
      font-size: 14px;
      font-weight: 700;
      color: var(--accent-dark);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .cardSub {
      font-size: 12.5px;
      color: var(--sub);
      overflow-wrap: anywhere;
    }
    .cardFooter {
      margin-top: auto;
      padding-top: 6px;
      border-top: 1px solid #f0f4f2;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      color: var(--accent);
      font-weight: 600;
    }
    .tableWrap {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 14px;
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13.5px;
    }
    th, td {
      text-align: left;
      padding: 11px 14px;
      border-bottom: 1px solid var(--line);
    }
    th {
      font-size: 12px;
      color: var(--sub);
      background: #f8fbf9;
      font-weight: 600;
    }
    tbody tr { cursor: pointer; }
    tbody tr:hover { background: #f3f9f6; }
    .detailView {
      margin-top: 16px;
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 20px 22px;
      box-shadow: var(--shadow);
    }
    .detailNav {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--line);
    }
    .backBtn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 36px;
      padding: 0 14px;
      border-radius: 9px;
      border: 1px solid #cfd9d5;
      background: var(--card);
      color: var(--ink);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .backBtn:hover { background: #edf3f0; }
    .detailFields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px;
      margin-top: 16px;
    }
    .detailField {
      background: #f8fbf9;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 12px;
    }
    .detailField small {
      display: block;
      font-size: 12px;
      color: var(--sub);
      margin-bottom: 3px;
    }
    .detailField strong {
      display: block;
      font-size: 14px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .detailSummary {
      margin-top: 14px;
      padding: 12px 14px;
      border-radius: 10px;
      background: #f8fbf9;
      color: var(--ink);
      line-height: 1.7;
      white-space: pre-wrap;
    }
    .extLink {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-top: 14px;
      padding: 8px 14px;
      border-radius: 9px;
      background: var(--accent);
      color: #ffffff;
      text-decoration: none;
      font-weight: 600;
      font-size: 13px;
    }
    .empty {
      background: var(--card);
      border: 1px dashed #cbd6d2;
      border-radius: 14px;
      padding: 28px 16px;
      text-align: center;
      color: var(--sub);
    }
    .foot {
      margin-top: 28px;
      text-align: center;
      font-size: 12px;
      color: var(--muted);
    }
    .scenarioStrip {
      margin-top: 14px;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
      gap: 10px;
    }
    .scenarioCard {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 13px;
      padding: 12px 14px;
      display: grid;
      gap: 5px;
      text-align: left;
      cursor: pointer;
    }
    .scenarioCard:hover { border-color: var(--accent); }
    .scenarioWinner { font-size: 14.5px; font-weight: 700; color: var(--ink); }
    .scenarioMetric { font-size: 11.5px; font-weight: 600; color: var(--accent-dark); }
    .specRow {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
      gap: 6px;
    }
    .specChip {
      background: #f6f9f8;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 5px 8px;
    }
    .specChip small { display: block; font-size: 10.5px; color: var(--sub); }
    .specChip strong { display: block; font-size: 12px; color: var(--ink); }
    .ratingList { display: grid; gap: 5px; margin-top: 4px; }
    .ratingRow {
      display: grid;
      grid-template-columns: minmax(70px, 110px) 1fr auto;
      align-items: center;
      gap: 8px;
      font-size: 11.5px;
    }
    .ratingTrack { height: 6px; border-radius: 999px; background: #e8efec; overflow: hidden; }
    .ratingFill { height: 100%; border-radius: 999px; background: var(--accent); }
    .prosWrap { display: grid; gap: 3px; font-size: 12px; color: var(--ink); }
    .tradeLine { color: var(--sub); }
    @media (max-width: 600px) {
      .wrap { padding: 14px 12px 36px; }
      .hero { padding: 16px; }
      h1 { font-size: 20px; }
    }
  </style>
</head>
<body>
  <div class="wrap" id="app"></div>
  <script id="unapp-snapshot-data" type="application/json">${safeJson}</script>
  <script>
    (function () {
      var rawEl = document.getElementById("unapp-snapshot-data");
      var data = JSON.parse(rawEl ? rawEl.textContent || "{}" : "{}");
      if (data.moodPalette) document.body.setAttribute("data-mood", data.moodPalette);
      var zh = data.lang === "zh";
      var state = {
        query: "",
        filter: "",
        sort: "default",
        layout: data.layout === "table" ? "table" : "cards",
        selectedId: null
      };

      function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      }

      function isSafeUrl(href) {
        return typeof href === "string" && /^https?:\\/\\//i.test(href);
      }

      function getFilteredItems() {
        var q = state.query.trim().toLowerCase();
        var list = (data.items || []).filter(function (item) {
          if (state.filter && item.category !== state.filter && item.badge !== state.filter) {
            return false;
          }
          if (!q) return true;
          var hay = [item.title, item.subtitle, item.badge, item.category, item.summary, item.highlight]
            .concat((item.fields || []).map(function (f) { return f.label + " " + f.value; }))
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return hay.indexOf(q) !== -1;
        });
        if (state.sort === "title_asc") {
          list = list.slice().sort(function (a, b) { return String(a.title).localeCompare(String(b.title)); });
        } else if (state.sort === "title_desc") {
          list = list.slice().sort(function (a, b) { return String(b.title).localeCompare(String(a.title)); });
        } else if (state.sort === "num_desc") {
          list = list.slice().sort(function (a, b) { return (b.numericValue || 0) - (a.numericValue || 0); });
        } else if (state.sort === "num_asc") {
          list = list.slice().sort(function (a, b) { return (a.numericValue || 0) - (b.numericValue || 0); });
        }
        return list;
      }

      function render() {
        var root = document.getElementById("app");
        if (!root) return;
        root.textContent = "";

        var hero = el("header", "hero");
        var top = el("div", "heroTop");
        top.appendChild(el("span", "pill", data.kindLabel || (zh ? "交互快照" : "Snapshot")));
        if (data.snapshotName) {
          top.appendChild(el("span", "pill", (zh ? "快照：" : "Snapshot: ") + data.snapshotName));
        }
        if (data.exportedAt) {
          top.appendChild(el("span", "pill muted", data.exportedAt));
        }
        hero.appendChild(top);
        hero.appendChild(el("h1", "", data.title || ""));
        if (data.subtitle) hero.appendChild(el("p", "subtitle", data.subtitle));

        if (data.metrics && data.metrics.length) {
          var mGrid = el("div", "metrics");
          data.metrics.forEach(function (m) {
            var mBox = el("div", "metric");
            mBox.appendChild(el("small", "", m.label));
            mBox.appendChild(el("strong", "", m.value));
            mGrid.appendChild(mBox);
          });
          hero.appendChild(mGrid);
        }
        root.appendChild(hero);

        if (data.scenarioPicks && data.scenarioPicks.length && !state.selectedId) {
          var sStrip = el("section", "scenarioStrip");
          data.scenarioPicks.forEach(function (sp) {
            var sc = el("button", "scenarioCard");
            sc.type = "button";
            sc.appendChild(el("span", "pill", sp.scenarioLabel));
            sc.appendChild(el("div", "scenarioWinner", sp.entityName));
            if (sp.winningMetric) sc.appendChild(el("div", "scenarioMetric", sp.winningMetric));
            if (sp.verdict) sc.appendChild(el("div", "cardSub", sp.verdict));
            sc.addEventListener("click", function () {
              var match = (data.items || []).find(function (it) {
                return it.id === sp.entityId || it.title === sp.entityName;
              });
              if (match) {
                state.selectedId = match.id;
                render();
              }
            });
            sStrip.appendChild(sc);
          });
          root.appendChild(sStrip);
        }

        if (data.chart && data.chart.length && !state.selectedId) {
          var chartCard = el("section", "chartCard");
          chartCard.appendChild(el("div", "chartTitle", data.chartTitle || (zh ? "分布统计" : "Breakdown")));
          var maxVal = Math.max.apply(null, data.chart.map(function (c) { return Math.abs(c.value || 0); }).concat([1]));
          data.chart.forEach(function (pt) {
            var row = el("div", "barRow");
            row.appendChild(el("span", "", pt.label));
            var track = el("div", "barTrack");
            var fill = el("div", "barFill");
            fill.style.width = Math.max(4, Math.round((Math.abs(pt.value || 0) / maxVal) * 100)) + "%";
            track.appendChild(fill);
            row.appendChild(track);
            row.appendChild(el("strong", "", pt.display));
            chartCard.appendChild(row);
          });
          root.appendChild(chartCard);
        }

        var filtered = getFilteredItems();

        if (state.selectedId) {
          var selected = (data.items || []).find(function (it) { return it.id === state.selectedId; });
          if (selected) {
            var detail = el("section", "detailView");
            detail.setAttribute("data-share-detail", selected.id);
            var nav = el("div", "detailNav");
            var back = el("button", "backBtn", zh ? "← 返回列表" : "← Back to list");
            back.type = "button";
            back.setAttribute("data-share-back", "");
            back.addEventListener("click", function () {
              state.selectedId = null;
              render();
            });
            nav.appendChild(back);
            var crumb = el("span", "pill muted", (data.title || "") + " / " + selected.title);
            nav.appendChild(crumb);
            detail.appendChild(nav);

            var dTop = el("div", "heroTop");
            if (selected.badge) dTop.appendChild(el("span", "pill", selected.badge));
            if (selected.highlight) dTop.appendChild(el("span", "pill", selected.highlight));
            if (dTop.childNodes.length) detail.appendChild(dTop);

            detail.appendChild(el("h2", "", selected.title));
            if (selected.subtitle) detail.appendChild(el("p", "subtitle", selected.subtitle));
            if (selected.summary) detail.appendChild(el("div", "detailSummary", selected.summary));

            if (selected.ratings && selected.ratings.length) {
              var rWrap = el("div", "chartCard");
              rWrap.appendChild(el("div", "chartTitle", zh ? "多维度评分" : "Dimension Scores"));
              selected.ratings.forEach(function (rt) {
                var rRow = el("div", "barRow");
                rRow.appendChild(el("span", "", rt.dimension));
                var rTrack = el("div", "barTrack");
                var rFill = el("div", "barFill");
                var max = rt.maxScore > 0 ? rt.maxScore : 10;
                rFill.style.width = Math.max(6, Math.min(100, Math.round((rt.score / max) * 100))) + "%";
                rTrack.appendChild(rFill);
                rRow.appendChild(rTrack);
                rRow.appendChild(el("strong", "", String(rt.score) + "/" + String(max)));
                rWrap.appendChild(rRow);
              });
              detail.appendChild(rWrap);
            }

            if ((selected.pros && selected.pros.length) || (selected.tradeoffs && selected.tradeoffs.length)) {
              var ptWrap = el("div", "detailFields");
              if (selected.pros && selected.pros.length) {
                var pBox = el("div", "detailField");
                pBox.appendChild(el("small", "", zh ? "核心优势" : "Strengths"));
                pBox.appendChild(el("strong", "", selected.pros.map(function (p) { return "✓ " + p; }).join(" · ")));
                ptWrap.appendChild(pBox);
              }
              if (selected.tradeoffs && selected.tradeoffs.length) {
                var tBox = el("div", "detailField");
                tBox.appendChild(el("small", "", zh ? "主要取舍" : "Trade-offs"));
                tBox.appendChild(el("strong", "", selected.tradeoffs.map(function (t) { return "• " + t; }).join(" · ")));
                ptWrap.appendChild(tBox);
              }
              detail.appendChild(ptWrap);
            }

            if (selected.fields && selected.fields.length) {
              var fGrid = el("div", "detailFields");
              selected.fields.forEach(function (f) {
                var box = el("div", "detailField");
                box.appendChild(el("small", "", f.label));
                box.appendChild(el("strong", "", f.value));
                fGrid.appendChild(box);
              });
              detail.appendChild(fGrid);
            }

            if (isSafeUrl(selected.href)) {
              var a = el("a", "extLink", zh ? "打开原链接 ↗" : "Open source link ↗");
              a.href = selected.href;
              a.target = "_blank";
              a.rel = "noopener noreferrer";
              detail.appendChild(a);
            }

            root.appendChild(detail);
            root.appendChild(el("footer", "foot", zh ? "由 UnApp 生成" : "Generated with UnApp"));
            return;
          }
          state.selectedId = null;
        }

        var toolbar = el("div", "toolbar");
        var search = el("input", "searchInput");
        search.type = "search";
        search.value = state.query;
        search.placeholder = zh ? "搜索关键词过滤条目…" : "Search items…";
        search.setAttribute("aria-label", search.placeholder);
        search.setAttribute("data-share-search", "");
        search.addEventListener("input", function (ev) {
          state.query = ev.target.value;
          renderListOnly();
        });
        toolbar.appendChild(search);

        var hasNumeric = (data.items || []).some(function (it) { return typeof it.numericValue === "number"; });
        var sort = el("select", "sortSelect");
        sort.setAttribute("aria-label", zh ? "排序方式" : "Sort order");
        sort.setAttribute("data-share-sort", "");
        [
          ["default", zh ? "默认排序" : "Default order"],
          ["title_asc", zh ? "名称 A → Z" : "Title A → Z"],
          ["title_desc", zh ? "名称 Z → A" : "Title Z → A"]
        ].concat(hasNumeric ? [
          ["num_desc", zh ? "数值从高到低" : "Value high → low"],
          ["num_asc", zh ? "数值从低到高" : "Value low → high"]
        ] : []).forEach(function (opt) {
          var o = el("option", "", opt[1]);
          o.value = opt[0];
          if (state.sort === opt[0]) o.selected = true;
          sort.appendChild(o);
        });
        sort.addEventListener("change", function (ev) {
          state.sort = ev.target.value;
          render();
        });
        toolbar.appendChild(sort);

        var layoutBtn = el("button", "layoutBtn", state.layout === "table" ? (zh ? "切换卡片" : "Cards") : (zh ? "切换表格" : "Table"));
        layoutBtn.type = "button";
        layoutBtn.setAttribute("data-share-layout", "");
        layoutBtn.addEventListener("click", function () {
          state.layout = state.layout === "table" ? "cards" : "table";
          render();
        });
        toolbar.appendChild(layoutBtn);
        root.appendChild(toolbar);

        if (data.filterOptions && data.filterOptions.length) {
          var fRow = el("div", "filters");
          var allBtn = el("button", "chip", zh ? "全部" : "All");
          allBtn.type = "button";
          allBtn.setAttribute("data-share-filter", "");
          allBtn.setAttribute("aria-pressed", String(state.filter === ""));
          allBtn.addEventListener("click", function () {
            state.filter = "";
            render();
          });
          fRow.appendChild(allBtn);

          data.filterOptions.forEach(function (opt) {
            var btn = el("button", "chip", opt);
            btn.type = "button";
            btn.setAttribute("data-share-filter", opt);
            btn.setAttribute("aria-pressed", String(state.filter === opt));
            btn.addEventListener("click", function () {
              state.filter = state.filter === opt ? "" : opt;
              render();
            });
            fRow.appendChild(btn);
          });
          root.appendChild(fRow);
        }

        var container = el("div", "");
        container.id = "share-list-container";
        root.appendChild(container);
        renderListNodes(container, filtered);

        root.appendChild(el("footer", "foot", zh ? "由 UnApp 生成" : "Generated with UnApp"));
      }

      function renderListOnly() {
        var container = document.getElementById("share-list-container");
        if (!container) return render();
        renderListNodes(container, getFilteredItems());
      }

      function renderListNodes(container, filtered) {
        container.textContent = "";
        if (!filtered.length) {
          container.appendChild(el("div", "empty", zh ? "没有符合筛选条件的条目。" : "No matching items."));
          return;
        }
        if (state.layout === "table") {
          var wrap = el("div", "tableWrap");
          var table = el("table", "");
          var thead = el("thead", "");
          var hr = el("tr", "");
          hr.appendChild(el("th", "", zh ? "名称" : "Title"));
          hr.appendChild(el("th", "", zh ? "分类 / 状态" : "Category"));
          hr.appendChild(el("th", "", zh ? "数值 / 摘要" : "Summary"));
          thead.appendChild(hr);
          table.appendChild(thead);
          var tbody = el("tbody", "");
          tbody.setAttribute("data-share-list", "");
          filtered.forEach(function (item) {
            var tr = el("tr", "");
            tr.setAttribute("data-share-item", item.id);
            tr.appendChild(el("td", "", item.title));
            tr.appendChild(el("td", "", item.badge || item.category || "—"));
            tr.appendChild(el("td", "", item.highlight || item.subtitle || "—"));
            tr.addEventListener("click", function () {
              state.selectedId = item.id;
              render();
            });
            tbody.appendChild(tr);
          });
          table.appendChild(tbody);
          wrap.appendChild(table);
          container.appendChild(wrap);
          return;
        }

        var grid = el("div", "grid");
        grid.setAttribute("data-share-list", "");
        filtered.forEach(function (item) {
          var card = el("button", "card");
          card.type = "button";
          card.setAttribute("data-share-item", item.id);
          var head = el("div", "cardHead");
          head.appendChild(el("span", "cardTitle", item.title));
          if (item.highlight) head.appendChild(el("span", "cardHighlight", item.highlight));
          card.appendChild(head);
          if (item.bestFor) card.appendChild(el("span", "pill", item.bestFor));
          else if (item.badge) card.appendChild(el("span", "pill", item.badge));
          if (item.subtitle) card.appendChild(el("div", "cardSub", item.subtitle));
          if (item.specs && item.specs.length) {
            var spRow = el("div", "specRow");
            item.specs.slice(0, 3).forEach(function (sp) {
              var chip = el("div", "specChip");
              chip.appendChild(el("small", "", sp.label));
              chip.appendChild(el("strong", "", sp.value));
              spRow.appendChild(chip);
            });
            card.appendChild(spRow);
          }
          if (item.ratings && item.ratings.length) {
            var rtList = el("div", "ratingList");
            item.ratings.slice(0, 3).forEach(function (rt) {
              var rr = el("div", "ratingRow");
              rr.appendChild(el("span", "", rt.dimension));
              var trk = el("div", "ratingTrack");
              var fl = el("div", "ratingFill");
              var mx = rt.maxScore > 0 ? rt.maxScore : 10;
              fl.style.width = Math.max(6, Math.min(100, Math.round((rt.score / mx) * 100))) + "%";
              trk.appendChild(fl);
              rr.appendChild(trk);
              rr.appendChild(el("strong", "", String(rt.score)));
              rtList.appendChild(rr);
            });
            card.appendChild(rtList);
          }
          if (item.summary && item.summary !== item.subtitle && !(item.specs && item.specs.length)) {
            card.appendChild(el("div", "cardSub", item.summary.slice(0, 120)));
          }
          if ((item.pros && item.pros.length) || (item.tradeoffs && item.tradeoffs.length)) {
            var pw = el("div", "prosWrap");
            (item.pros || []).slice(0, 1).forEach(function (p) { pw.appendChild(el("div", "", "✓ " + p)); });
            (item.tradeoffs || []).slice(0, 1).forEach(function (t) { pw.appendChild(el("div", "tradeLine", "• " + t)); });
            card.appendChild(pw);
          }
          var footer = el("div", "cardFooter");
          footer.appendChild(el("span", "", (item.fields || []).length + (zh ? " 项详情" : " details")));
          footer.appendChild(el("span", "", zh ? "查看详情 ›" : "Details ›"));
          card.appendChild(footer);
          card.addEventListener("click", function () {
            state.selectedId = item.id;
            render();
          });
          grid.appendChild(card);
        });
        container.appendChild(grid);
      }

      render();
    })();
  </script>
</body>
</html>
`;
}

/**
 * Generates and triggers a browser download for a standalone interactive `.html`
 * snapshot of the given task.
 */
export function downloadShareSnapshotHtml(
  task: Task,
  opts?: { snapshotName?: string; language?: "zh" | "en" },
): { filename: string; html: string } {
  const payload = buildShareSnapshotPayload(task, opts);
  const filename = buildShareFileName(payload.title, opts?.snapshotName);
  const html = generateShareSnapshotHtml(task, opts);

  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename, html };
}
