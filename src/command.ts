import { addDays, getISODay } from "date-fns";
import { local, tr } from "./i18n.ts";
import {
  active,
  addItem,
  clock,
  createList,
  duration,
  finish,
  iso,
  mins,
  openTask,
  options,
  original,
  propose,
  shift,
  slot,
  startPlan,
  uid,
  valid,
  type List,
  type Plan,
  type Workspace,
} from "./model.ts";

const NUM_CHARS = "零一二三四五六七八九十";
const number = (a: string) =>
  a === "两"
    ? 2
    : a === "十一"
      ? 11
      : a === "十二"
        ? 12
        : NUM_CHARS.includes(a)
          ? NUM_CHARS.indexOf(a)
          : Number(a);
const timeRe =
  /(早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2}|十[一二]?|[一二两三四五六七八九])\s*(?:(?:[:：])(\d\d)|[点时](半|\d{1,2}分?)?)/;
const dayRe = /今天|明天|后天|(?:下|这|本)?(?:周|星期)[一二三四五六日天]/;
const moveRe =
  /改到|调到|挪到|移到|延到|放到|换到|推到|提前到?|推迟到?|调整到|改成|改为|延后|延迟|往后|往前|推后|顺延|后移|前移/;

function readDay(m: string) {
  if (m === "今天") return iso();
  if (m === "明天" || m === "后天") return shift(iso(), m === "明天" ? 1 : 2);
  const offset = "一二三四五六日天".indexOf(m.at(-1)!) + 1;
  const diff = Math.min(7, offset) - getISODay(new Date());
  return iso(addDays(new Date(), diff + (m.startsWith("下") || diff < 0 ? 7 : 0)));
}

function readTime(text: string, base: string) {
  const m = text.match(timeRe);
  if (!m) return;
  let h = number(m[2]);
  if (
    h < 12 &&
    (/中午|下午|傍晚|晚上/.test(m[1]) || (!m[1] && !m[3] && mins(base) >= 720 && h <= 7))
  )
    h += 12;
  const min = m[4] === "半" ? 30 : parseInt(m[3] || m[4] || "0");
  return min < 60 ? clock(h * 60 + min) : "";
}

function minutes(t: string) {
  const m = t.match(/(\d+|[一两二三四五六七八九十]|半)\s*(?:个)?(小时|分钟)/);
  return m ? (m[1] === "半" ? 0.5 : number(m[1])) * (m[2] === "小时" ? 60 : 1) : 0;
}

const strip = (t: string) =>
  t
    .replace(
      /^(?:请|帮我|给我|我想|我要|我想要|需要|把|将|一下|一个|的|\s|:|：|，|,)+/,
      "",
    )
    .trim();

function listIntent(s: Workspace, t: string, here: List | undefined) {
  const named = s.tasks.find((x): x is List => x.kind === "list" && t.includes(x.title));
  const existing = named ?? here ?? s.tasks.find((x): x is List => x.kind === "list");
  const items = existing?.items ?? [];
  const position = t.match(/第(\d+|[一二两三四五六七八九十])(?:条|个|项)/);
  const matched = position
    ? items.slice(number(position[1]) - 1, number(position[1]))
    : items.filter((i) => t.includes(i.label));
  const checked = /完成|勾选|做完|搞定/.test(t) && !/(已|未)完成|查看|显示|打开/.test(t);
  if (checked && !/添加|新建|新增/.test(t)) {
    if (!existing || !matched.length) return tr("要完成哪一项？请说出待办的完整名称。");
    matched.forEach((i) => (i.done = !/取消|撤销|未完成/.test(t)));
    existing.filter = "全部";
    openTask(s, existing.id);
    return;
  }
  const titleAndItems = strip(t).split(/[:：]/);
  if (
    /^(?:新建|创建|建)(?:一个|一份|个)?(?:待办)?(?:清单|列表)$/.test(titleAndItems[0])
  ) {
    const title = "待办清单 " + (s.tasks.filter((x) => x.kind === "list").length + 1);
    createList(s, title, (titleAndItems[1] ?? "").split(/[，,、；;]/));
    return;
  }
  if (
    !/加入|添加|新增|记下|提醒我|加一|创建|新建/.test(t) &&
    /(?:整理|管理|看看|列出|查看|打开|切换|有哪些|还有什么|已完成|未完成)/.test(t) &&
    /待办|我的清单/.test(t)
  ) {
    const target = existing ?? createList(s, local("To-do list", "待办清单"));
    if (t.includes("未完成")) target.filter = "未完成";
    else if (t.includes("已完成")) target.filter = "已完成";
    openTask(s, target.id);
    return;
  }
  if (
    /清单|列表/.test(t) &&
    !named &&
    (!/添加|加入|记下|加一条/.test(t) || /新建|创建/.test(t))
  ) {
    const title = strip(
      titleAndItems[0]
        .replace(
          /^(?:新建|创建|做|列|整理|准备|制定|生成|打开|查看|建|列出)(?:一个|一份|个)?/,
          "",
        )
        .replace(/(?:待办)?(?:清单|列表)$/, ""),
    );
    if (title && !/^(待办|我的|今日|全部|今天|个人|任务)$/.test(title)) {
      const list = createList(s, title + "清单");
      titleAndItems
        .slice(1)
        .join("：")
        .split(/[，,、；;]/)
        .forEach((x) => addItem(list, x));
      return;
    }
  }
  const target = existing ?? createList(s, local("To-do list", "待办清单"));
  const body = strip(
    t
      .replace(named?.title ?? "", "")
      .replace(
        /^(?:请|帮我|给我|我要|我想|在|往|向|给|里|中|到|新建|创建|新增|添加|增加|记下|记得|提醒我|记一笔|加上|加入|加|一条|一个|一项|个|条|我的|今日|今天的|查看|显示|打开|切换|回到|看看|看|待办事项|待办|任务列表|清单|任务|列表|\s|:|：)+/,
        "",
      )
      .replace(/(?:加入|加到|添加到|放到)?(?:我的)?待办(?:清单)?$/, "")
      .replace(/^把/, ""),
  );
  if (
    body &&
    !/^(今天|今天的|还有哪些|有哪些|有什么|有哪些未完成|所有|一下|一下我的|还有什么|未完成的?|已完成的?)[？?]?$/.test(
      body,
    ) &&
    (!named || /添加|加|记下|新增/.test(t))
  ) {
    body.split(/[，,、；;]/).forEach((x) => addItem(target, x));
  } else if (t.includes("未完成")) target.filter = "未完成";
  else if (t.includes("已完成")) target.filter = "已完成";
  openTask(s, target.id);
}

function planIntent(s: Workspace, t: string, here: Plan | undefined) {
  const parts = t.split(moveRe);
  const targetText = parts.at(-1)!;
  const sourceTime = parts.length > 1 ? readTime(parts[0], "14:00") : undefined;
  const sourceDay = parts[0].match(dayRe)?.[0];
  const byName =
    s.events.find((e) => t.includes(e.title)) ??
    s.events.find(
      (e) =>
        e.title.endsWith("会") &&
        e.title.length > 2 &&
        (t.includes(e.title.slice(0, -1)) ||
          (e.title.length > 3 && t.includes(e.title.slice(2)))),
    );
  const explicit =
    byName ??
    (sourceTime
      ? s.events.find(
          (e) =>
            e.start === sourceTime && e.date === (sourceDay ? readDay(sourceDay) : iso()),
        )
      : undefined);
  if (sourceTime && !explicit) return tr("没有找到这个时间开始的日程，请提供日程名称。");
  const day = targetText.match(dayRe)?.[0] ?? t.match(dayRe)?.[0];
  const date = day ? readDay(day) : undefined;
  const targetTime = readTime(targetText, here?.choice.start ?? "14:00");
  const named = s.tasks.find((x): x is Plan => x.kind === "plan" && t.includes(x.title));
  let p = named ?? (explicit ? undefined : here);
  const forward = /推迟|延迟|延后|顺延|往后|推后|推一|推半|后移|晚(?=半|\d|一|两)/.test(
    t,
  );
  const earlier = /提前|往前|前移|早(?=半|\d|一|两)/.test(t);
  const specific =
    moveRe.test(t) || forward || earlier || /改期|重排|调整|挪|延长|缩短/.test(t);
  if (
    !explicit &&
    !named &&
    /日程|日历/.test(t) &&
    (!specific || /打开|查看|切换|回到/.test(t)) &&
    !/新建|添加|安排|创建/.test(t)
  ) {
    const recent = s.tasks.find((x): x is Plan => x.kind === "plan")!;
    if (!recent)
      return local("No events yet. What should I schedule?", "还没有日程，想安排什么？");
    if (date) recent.date = date;
    openTask(s, recent.id);
    return;
  }
  if (explicit && !p) {
    p = startPlan(s, explicit);
    if (!specific && targetTime === undefined && !date) return;
  }
  if (
    !explicit &&
    !named &&
    !specific &&
    (targetTime !== undefined || /安排|预约|新建日程|添加日程/.test(t))
  ) {
    const title = strip(
      t
        .replace(timeRe, "")
        .replace(dayRe, "")
        .replace(
          /(?:请|帮我|给我|我想|我要|安排|新建|创建|添加|预约|日程|一个|一场|一次|个|下午|上午|晚上|的会议时间|一小时|半小时)/g,
          "",
        ),
    );
    if (title && !/^(日程表|日历|会议|改|就|换成|选|定在|定|换|时间)$/.test(title)) {
      const d = slot(date ?? iso(), targetTime ?? "09:00", minutes(t) || 60);
      if (!valid(d)) return tr("时间无效，请提供同一天内的开始时间和时长。");
      startPlan(s, { ...d, id: uid(), title }, d);
      return;
    }
  }
  if (!p && /会议|开会|日程|日历|改期|[的午]会(?:挪|改|调|往|推|提|移|$)/.test(t))
    p = s.tasks.find((x): x is Plan => x.kind === "plan");
  if (!p) return tr("想调整哪项日程，或新增什么待办？");
  if (
    /^(?:确认|确定|同意|就这样|应用|取消|放弃)(?:改期|调整|修改|安排|保存|吧)?$/.test(t)
  ) {
    if (p.status !== "draft") return tr("当前没有待确认的改动。");
    finish(s, p, !/取消|放弃/.test(t));
    return;
  }
  const index = t.match(/(?:第|方案)\s*([12一二两])/);
  if (index && p.status === "draft") {
    const chosen = options(s, p)[number(index[1]) - 1];
    if (!chosen) return tr("这个选项已不可用，请重新选择。");
    p.choice = chosen;
    p.date = chosen.date;
    return;
  }
  const base =
    explicit && (sourceTime || !here || here.id !== p.id)
      ? explicit
      : p.status === "draft"
        ? p.choice
        : (original(s, p) ?? p.request);
  const delta = minutes(t);
  if (
    !specific &&
    !named &&
    !explicit &&
    !targetTime &&
    !delta &&
    date &&
    !/^(?:改|换|那就|就|放在|选|安排在)?(?:今天|明天|后天|(?:下|这|本)?(?:周|星期)[一二三四五六日天])(?:吧)?$/.test(
      strip(t),
    )
  )
    return tr("想调整哪项日程，或新增什么待办？");
  if (
    !date &&
    targetTime === undefined &&
    !delta &&
    (!specific || p.status === "draft")
  ) {
    if (!named && !explicit && !/日程|安排|日历|会议|会$/.test(t))
      return tr("想改到哪天、几点？也可以添加一条待办。");
    openTask(s, p.id);
    return;
  }
  if (
    !date &&
    !specific &&
    targetTime === undefined &&
    delta &&
    !/时长|改为|改成|持续/.test(t)
  )
    return tr("想调整时长，还是提前或推迟？");
  const start =
    targetTime ??
    (delta && (earlier || forward)
      ? clock(mins(base.start) + (earlier ? -delta : delta))
      : base.start);
  const length =
    delta && !earlier && !forward
      ? /延长/.test(t)
        ? duration(base) + delta
        : /缩短/.test(t)
          ? duration(base) - delta
          : delta
      : duration(base);
  const d = slot(date ?? base.date, start, length);
  if (!valid(d)) return tr("时间无效，请提供同一天内的开始时间和时长。");
  openTask(s, p.id);
  propose(s, p, d);
}

function englishIntent(s: Workspace, text: string, fresh: boolean) {
  const t = text.replace(/^please\s+/i, "").replace(/\.$/, "");
  const current = active(s);
  const list = t.match(
    /^(?:create|make|start|new)(?: a)?(?: new)? (.+?) (?:checklist|list)(?:\s*:\s*(.*))?$/i,
  );
  if (list) {
    createList(
      s,
      list[1] + " list",
      list[2]
        ?.split(/[,;]/)
        .map((x) => x.trim())
        .filter(Boolean) ?? [],
    );
    return true;
  }
  const todo = t.match(
    /^(?:add(?: a)?(?: to my)? (?:to-?do|task)(?: list)?|remind me to|add to my list)\s*:?\s+(.+)$/i,
  );
  if (todo) return "添加待办：" + todo[1];
  const done = t.match(/^(complete|check off|undo|reopen)\s+(?:to-?do\s+)?(.+)$/i);
  if (done)
    return (
      (/undo|reopen/i.test(done[1]) ? "取消完成待办" : "完成待办") +
      done[2].replace(/^#?(\d+)$/, "第$1条")
    );
  if (/^(?:show|open|view) (?:my )?(?:to-?dos|tasks|list)$/i.test(t)) return "查看待办";
  if (/^(?:show|open|view) (?:my )?(?:calendar|schedule)$/i.test(t)) return "查看日历";
  if (/^(?:confirm|cancel)$/i.test(t)) return /^confirm/i.test(t) ? "确认" : "取消";
  const option = t.match(
    /^(?:choose |select |use )?(?:option )?(first|second|1|2)(?: option)?$/i,
  );
  if (option) return /first|1/i.test(option[1]) ? "第一" : "第二";
  const delta = t.match(
    /^(?:move(?: it)? |shift |push(?: it)? )?(back|later|earlier|forward|delay|postpone)(?: by)? (\d+) (minutes?|mins?|hours?)$/i,
  );
  if (delta)
    return (
      (/earlier|forward/i.test(delta[1]) ? "提前" : "推迟") +
      delta[2] +
      (/^hour/i.test(delta[3]) ? "小时" : "分钟")
    );
  const time = t.match(/\b(?:at |to )?(\d{1,2})(?::(\d\d))?\s*(am|pm)?\b/i);
  if (
    time &&
    /^(?:move|reschedule|schedule|book|plan|set|tomorrow|today|at)\b/i.test(t)
  ) {
    const hour = +time[1];
    const suffix = time[3]?.toLowerCase();
    const start = clock(
      60 * (suffix ? (hour % 12) + (suffix === "pm" ? 12 : 0) : hour) +
        Number(time[2] ?? 0),
    );
    const date = shift(iso(), /\btomorrow\b/i.test(t) ? 1 : 0);
    const moving = /^(?:move|reschedule|set|tomorrow|today|at)\b/i.test(t);
    const title = t
      .replace(time[0], "")
      .replace(/^(?:move|reschedule|schedule|book|plan|set)\s+/i, "")
      .replace(/\b(tomorrow|today)\b/gi, "")
      .trim();
    if (!start || +(time[2] ?? 0) >= 60 || (suffix && (hour < 1 || hour > 12)))
      return null;
    if (!moving && title) {
      const d = slot(date, start);
      if (!valid(d)) return null;
      startPlan(s, { ...d, title, id: uid() }, d);
      return true;
    }
    const named = s.events.find((e) => e.title.toLowerCase() === title.toLowerCase());
    const subject =
      named?.title ?? (!fresh && current.kind === "plan" ? current.title : title);
    return (
      "把" +
      subject +
      "改到" +
      (/\btomorrow\b/i.test(t) ? "明天" : /\btoday\b/i.test(t) ? "今天" : "") +
      start
    );
  }
  return text;
}

export function interpret(state: Workspace, text: string, fresh = false) {
  const s = structuredClone(state);
  const current = active(s);
  const raw = text.trim().replace(/[。！!]+$/, "");
  const parsed = /^[a-z]/i.test(raw) ? englishIntent(s, raw, fresh) : raw;
  if (parsed === true) {
    if (fresh) s.goal = "";
    else current.input = "";
    s.question = "";
    return s;
  }
  if (parsed === null) {
    const error = tr("时间无效，请提供同一天内的开始时间和时长。");
    if (fresh) s.question = error;
    else current.note = error;
    return s;
  }
  const t = parsed;
  const list =
    /待办|清单|提醒我|记下|勾选|做完|搞定|完成|任务列表/.test(t) ||
    s.tasks.some((x) => x.kind === "list" && t.includes(x.title)) ||
    /^(?:请|帮我|我要|我得|记得|下班后|今天|明天)*(?:买|取快递|缴|交房租|打扫)/.test(t);
  const plan =
    /日程|会|改期|安排|提前|延后|推迟|调到|挪到|预约|日历/.test(t) ||
    timeRe.test(t) ||
    s.events.some((e) => t.includes(e.title));
  const error =
    list || (!fresh && !plan && current.kind === "list" && /新增|添加|记|加/.test(t))
      ? listIntent(s, t, !fresh && current.kind === "list" ? current : undefined)
      : planIntent(s, t, !fresh && current.kind === "plan" ? current : undefined);
  if (error) {
    const unchanged = structuredClone(state);
    if (fresh) unchanged.question = error;
    else active(unchanged).note = error;
    return unchanged;
  }
  if (fresh) s.goal = "";
  else current.input = "";
  s.question = "";
  if (active(s) && (active(s) !== current || !/^确认|确定|应用/.test(t)))
    active(s).note = "";
  return s;
}
