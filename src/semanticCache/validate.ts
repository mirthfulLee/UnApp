import type { Parameters } from "../blueprints.ts";

// Validate the ENTIRE utterance independently of the learned model. These
// commands describe a new interface. No open, edit, record or service actions.
const subjects: Record<Parameters["subject"], RegExp> = {
  reading:
    /^(?:reading(?: progress| log)?|book(?: reading)? progress|books i(?:'ve)? read|pages (?:i(?:'ve)? )?read(?: in each book)?|how (?:many pages i(?:'ve)? read|far (?:i am|i've got) in (?:each book|my books))|(?:读书|阅读|看书|书籍阅读)(?:进度|进展|记录)|(?:每本书)?(?:读到哪一?页了?|读了多少页|已读页数))$/,
  course:
    /^(?:(?:course|class|coursework|online course|online class) (?:progress|completion)|(?:courses|lessons) (?:i(?:'ve)? )?(?:completed|finished)(?: in each course)?|(?:课程|网课|课时|上课|网课学习|课程学习)(?:进度|进展|完成情况)|每门课学到哪了?|已学课时)$/,
  project:
    /^(?:project (?:progress|completion|status|task progress)|(?:completed tasks|tasks (?:i(?:'ve)? )?(?:finished|completed)) (?:per|in each) project|(?:各个?|每个)?(?:项目|工程)(?:任务)?(?:完成情况|进度|进展))$/,
  home: /^(?:(?:family|household|home) (?:budget|spending|expenses|costs)|(?:家庭|家里|居家|家用)(?:收支|预算|开销|支出|开支|花费|费用))$/,
  travel:
    /^(?:(?:travel|trip|vacation|holiday) (?:budget|spending|expenses|costs)|(?:expenses|spending|budget) for (?:my |a )?trip|(?:旅行|旅游|出游|出行|旅途)(?:预算|开销|支出|开支|花费|费用)|旅费预算)$/,
  event:
    /^(?:(?:event|conference|party) (?:budget|spending|expenses|costs)|(?:expenses|spending|budget) for (?:my |an )?event|(?:活动|会议|聚会)(?:预算|开销|支出|开支|花费|费用))$/,
};

// Parse a small positive slot language from the end. Reject duplicates, unsupported
// currencies, zero, decimals, ranges and contradictory or unconsumed instructions.
export function validate(
  text: string,
  subject: Parameters["subject"],
): Parameters | undefined {
  const p: Parameters = { subject };
  let rest = text;
  while (true) {
    const option = rest.match(
      /(?:,? (?:and |with |in |as |using )?(?:a )?(table|cards?|chart|graph)(?: layout| view)?|[,，]?(?:带|加上|用|显示|使用|和|以)(表格|卡片|图表)(?:布局|视图)?)$/,
    );
    if (!option) break;
    const value = option[1] ?? option[2];
    if (/^(chart|graph|图表)$/.test(value)) {
      if (p.chart !== undefined) return;
      p.chart = true;
    } else {
      if (p.layout) return;
      p.layout = /^(table|表格)$/.test(value) ? "table" : "cards";
    }
    rest = rest.slice(0, option.index);
  }
  const amount = rest.match(
    /(?:,? (?:of |with (?:a )?(?:budget|limit|cap) of |capped at )(?:cny |rmb )?([1-9]\d{0,8})(?: cny| rmb)?|[,，]?(?:预算(?:为|是)?|上限(?:为)?|限额(?:为)?|为)([1-9]\d{0,8})元?)$/,
  );
  if (amount) {
    if (!["home", "travel", "event"].includes(subject)) return;
    // "Expenses of 500" can describe a payment. Only a budget or an
    // explicit limit can bind a ceiling. Never infer one from a record.
    if (/^,? of /.test(amount[0]) && !/\bbudget\b/.test(rest)) return;
    if (/^[,，]?为/.test(amount[0]) && !rest.includes("预算")) return;
    if ((amount[0].match(/cny|rmb/g) ?? []).length > 1) return;
    p.ceiling = Number(amount[1] ?? amount[2]);
    rest = rest.slice(0, amount.index);
  }
  // Anchored frames require a command or a request for a UI. Nothing
  // surrounding the subject can be silently discarded.
  const en = rest.match(
    /^(?:please )?(?:(?:can you |could you |help me |i (?:want|need) to )?(?:keep track of|track|monitor) (?:my |the )?(.+)|(?:(?:can you |could you )?(?:make|build|create|set up|design|give me|start)|i (?:need|want)) (?:me )?(?:a |an |another )?(?:new |separate )?(?:(?:tracker|dashboard|app|tool) (?:for|to track|to monitor) (?:my |the )?(.+)|(.+) (?:tracker|dashboard|app|tool|log)))$/,
  );
  const zh = rest.match(
    /^(?:请)?(?:帮我|给我|我想要?|我要|我需要)?(?:(?:跟踪|追踪|管理|统计|记录一下|记录|跟进)(?:我的?)?(.+)|(?:再|另)?(?:创建|新建|制作|做|建|设计|搭建|弄)(?:一个|一份|个|张|一张)?(?:全新|新的?|独立的?)?(?:用来|用于)?(?:跟踪|追踪|管理|记录)?(.+?)(?:管理|追踪|跟踪)?(看板|应用|工具|表格?|追踪器|跟踪器|小程序|仪表盘))$/,
  );
  if (zh?.[3]?.startsWith("表")) {
    if (p.layout && p.layout !== "table") return;
    p.layout = "table";
  }
  const core = en?.[1] ?? en?.[2] ?? en?.[3] ?? zh?.[1] ?? zh?.[2];
  return core && subjects[subject].test(core) ? p : undefined;
}
