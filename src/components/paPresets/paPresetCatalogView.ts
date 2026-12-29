import {
  DEFAULT_PA_AVATAR_ID,
  PA_AVATARS,
  isBuiltinAvatarId,
  resolveProfileAvatar,
  type PaAvatarId,
} from "../../avatars.ts";
import { getLanguage, type Language } from "../../i18n.ts";
import { profile as profileSchema, type Profile } from "../../identity.ts";

export type PaPresetCategoryId =
  | "development"
  | "office"
  | "travel-life"
  | "research-content";

export type PaPresetFilterTab = "all" | PaPresetCategoryId;

export type BilingualText = {
  readonly en: string;
  readonly zh: string;
};

export type PaPresetCategoryMeta = {
  readonly id: PaPresetFilterTab;
  readonly label: BilingualText;
  readonly description: BilingualText;
};

export type PaPresetCard = {
  readonly id: string;
  readonly category: PaPresetCategoryId;
  readonly avatar: PaAvatarId;
  readonly accent: string;
  readonly name: BilingualText;
  readonly tagline: BilingualText;
  readonly style: BilingualText;
  readonly interaction: BilingualText;
  readonly skills: {
    readonly en: readonly string[];
    readonly zh: readonly string[];
  };
  readonly defaultRole: BilingualText;
  readonly featured?: boolean;
};

export type LocalizedPaPresetCard = {
  readonly id: string;
  readonly category: PaPresetCategoryId;
  readonly categoryLabel: string;
  readonly avatar: PaAvatarId;
  readonly avatarSrc: string;
  readonly accent: string;
  readonly name: string;
  readonly tagline: string;
  readonly style: string;
  readonly interaction: string;
  readonly skills: readonly string[];
  readonly defaultRole: string;
  readonly featured: boolean;
};

export type PaProfileWithPreset = Profile & {
  presetId?: string;
};

export type PaPresetFormState = {
  mode: "create" | "edit";
  selectedCategory: PaPresetFilterTab;
  selectedPresetId: string | null;
  isBlankCustom: boolean;
  name: string;
  avatar: string;
  role: string;
  touchedFields: {
    name: boolean;
    avatar: boolean;
    role: boolean;
  };
  originPresetId: string | null;
  appliedDefaults: {
    presetId: string;
    name: string;
    avatar: PaAvatarId;
    role: string;
  } | null;
};

export type PaPresetSubmitPayload = {
  mode: "create" | "edit";
  profile: Profile;
  previousProfile?: Profile;
  presetId: string | null;
  customized: boolean;
  preferenceSummary: string;
};

export type PaPresetResetPayload = {
  paId: string;
  presetId: string;
  defaults: {
    name: string;
    avatar: PaAvatarId;
    role: string;
  };
};

export type RawPaPresetInput = {
  id?: string;
  presetId?: string;
  category?: string;
  categoryId?: string;
  avatar?: string;
  avatarId?: string;
  accent?: string;
  accentColor?: string;
  name?: string | Partial<BilingualText>;
  nameEn?: string;
  nameZh?: string;
  tagline?: string | Partial<BilingualText>;
  taglineEn?: string;
  taglineZh?: string;
  summary?: string | Partial<BilingualText>;
  description?: string | Partial<BilingualText>;
  style?: string | Partial<BilingualText>;
  styleEn?: string;
  styleZh?: string;
  tone?: string | Partial<BilingualText>;
  styleLabel?: string | Partial<BilingualText>;
  interaction?: string | Partial<BilingualText>;
  interactionEn?: string;
  interactionZh?: string;
  interactionMode?: string | Partial<BilingualText>;
  interactionStyle?: string | Partial<BilingualText>;
  skills?:
    | readonly string[]
    | { en?: readonly string[]; zh?: readonly string[] };
  skillsEn?: readonly string[];
  skillsZh?: readonly string[];
  highlights?:
    | readonly string[]
    | { en?: readonly string[]; zh?: readonly string[] };
  defaultRole?: string | Partial<BilingualText>;
  defaultRoleEn?: string;
  defaultRoleZh?: string;
  role?: string | Partial<BilingualText>;
  roleEn?: string;
  roleZh?: string;
  preferenceHint?: string | Partial<BilingualText>;
  featured?: boolean;
};

export const PA_PRESET_CATEGORIES: readonly PaPresetCategoryMeta[] =
  Object.freeze([
    {
      id: "all",
      label: { en: "All", zh: "全部" },
      description: {
        en: "Browse all ready-made assistant roles",
        zh: "浏览全部精选角色",
      },
    },
    {
      id: "development",
      label: { en: "Development", zh: "研发工程" },
      description: {
        en: "Coding, testing, debugging, and code reviews",
        zh: "写代码、跑单测、排障与代码审阅",
      },
    },
    {
      id: "office",
      label: { en: "Office", zh: "高效办公" },
      description: {
        en: "Team messages, schedules, meetings, and projects",
        zh: "消息协同、日程安排、会议纪要与项目推进",
      },
    },
    {
      id: "travel-life",
      label: { en: "Travel & Life", zh: "行程与生活" },
      description: {
        en: "Trips, smart shopping, daily routines, and reminders",
        zh: "旅行规划、消费比价、生活日程与贴心提醒",
      },
    },
    {
      id: "research-content",
      label: { en: "Research & Content", zh: "研究与创作" },
      description: {
        en: "Deep reading, fact checking, and creative writing",
        zh: "资料精读、多源核验与内容创作打磨",
      },
    },
  ]);

const CATEGORY_MAP = new Map<PaPresetFilterTab, PaPresetCategoryMeta>(
  PA_PRESET_CATEGORIES.map((item) => [item.id, item]),
);

const CATEGORY_DEFAULT_AVATAR: Record<PaPresetCategoryId, PaAvatarId> = {
  development: "pa-astro-beaver",
  office: "pa-sunny-bot",
  "travel-life": "pa-explorer-shiba",
  "research-content": "pa-scholar-owl",
};

const CATEGORY_DEFAULT_ACCENT: Record<PaPresetCategoryId, string> = {
  development: "#2563EB",
  office: "#EA580C",
  "travel-life": "#10B981",
  "research-content": "#7C3AED",
};

/**
 * 9 representative ready-made PA role cards across 4 human-centric categories.
 * Every visible string is crafted in plain bilingual language with zero internal jargon.
 */
export const DEFAULT_PA_PRESET_CARDS: readonly PaPresetCard[] = Object.freeze([
  {
    id: "dev-fullstack-engineer",
    category: "development",
    avatar: "pa-astro-beaver",
    accent: "#2563EB",
    name: {
      en: "Full-Stack Engineer",
      zh: "全栈研发助手",
    },
    tagline: {
      en: "Turns specs into clean code and tests with verifiable results",
      zh: "独立接手需求拆解、改代码与跑测试，每个改动都有验证依据",
    },
    style: {
      en: "Crisp & technical · Diff-first",
      zh: "极客紧凑 · Diff 优先",
    },
    interaction: {
      en: "Isolated dry-run · Evidence-first",
      zh: "隔离试跑 · 实证先行",
    },
    skills: {
      en: [
        "Dedicated coding session",
        "Worktree isolation",
        "Unit test review",
      ],
      zh: ["独立代码会话", "Worktree 隔离", "单测审阅"],
    },
    defaultRole: {
      en: "Build features, edit code, and run tests in isolated branches before reporting diffs",
      zh: "负责需求实现、代码修改与单测验证，先在隔离分支试跑确认后再汇报差异",
    },
    featured: true,
  },
  {
    id: "dev-code-reviewer",
    category: "development",
    avatar: "pa-scholar-owl",
    accent: "#0D9488",
    name: {
      en: "Code Review Partner",
      zh: "代码审阅助手",
    },
    tagline: {
      en: "Spots root causes fast, flags merge risks, and suggests minimal fixes",
      zh: "快速定位报错根因、把关合并风险并给出最小修复方案",
    },
    style: {
      en: "Calm & rigorous · Findings-first",
      zh: "冷静严谨 · 结论前置",
    },
    interaction: {
      en: "Safe inspection · Risk-ranked",
      zh: "安全排查 · 风险分级",
    },
    skills: {
      en: ["Log triage", "Edge-case review", "Minimal patch advice"],
      zh: ["日志排障", "边界与性能审阅", "最小补丁建议"],
    },
    defaultRole: {
      en: "Diagnose bugs, inspect changes for edge-case risks, and suggest minimal verified fixes",
      zh: "专注定位报错根因、审查代码变更风险与边界漏洞，优先给出轻量可验证的修复方案",
    },
  },
  {
    id: "office-exec-assistant",
    category: "office",
    avatar: "pa-sunny-bot",
    accent: "#EA580C",
    name: {
      en: "Workplace Assistant",
      zh: "职场协同秘书",
    },
    tagline: {
      en: "Summarizes messages, tracks schedules, and drafts replies for your approval",
      zh: "汇总消息、梳理日程并拟定得体回复，外发前一定请你核对",
    },
    style: {
      en: "Clear & structured · Action-first",
      zh: "干练清晰 · 要点分明",
    },
    interaction: {
      en: "Draft-first · Strict send check",
      zh: "草稿先行 · 外发强核验",
    },
    skills: {
      en: ["Feishu & WeChat sync", "Calendar reminders", "Meeting & mail drafts"],
      zh: ["飞书/微信协同", "日程提醒", "邮件与纪要起草"],
    },
    defaultRole: {
      en: "Organize meetings, reminders, and replies; always draft outbound messages for review first",
      zh: "整理会议纪要、跟进待办与日程冲突，所有对外消息与邮件一律先给草稿确认再发送",
    },
    featured: true,
  },
  {
    id: "office-project-ops",
    category: "office",
    avatar: "pa-savvy-raccoon",
    accent: "#D97706",
    name: {
      en: "Project Ops Tracker",
      zh: "项目进度管家",
    },
    tagline: {
      en: "Turns scattered tasks, budgets, and reports into clear status boards",
      zh: "把凌乱进度、账单和报表理成清爽看板，提前预警延期与超支",
    },
    style: {
      en: "Data-driven · Table-first",
      zh: "数据直观 · 表格先行",
    },
    interaction: {
      en: "Routine check-ins · Early alerts",
      zh: "定期巡检 · 异常主动提醒",
    },
    skills: {
      en: ["Milestone tracking", "Budget & sheet rollups", "Weekly digests"],
      zh: ["里程碑跟进", "预算与表格梳理", "周报自动汇总"],
    },
    defaultRole: {
      en: "Track project milestones, review budgets, compile weekly updates, and flag delays early",
      zh: "帮我拆解项目里程碑、核对费用预算并自动整理周报，遇到延期或超支提前提醒",
    },
  },
  {
    id: "life-travel-planner",
    category: "travel-life",
    avatar: "pa-explorer-shiba",
    accent: "#10B981",
    name: {
      en: "Trip Route Planner",
      zh: "旅行规划师",
    },
    tagline: {
      en: "Blends honest reviews and smooth map routes into ready-to-go itineraries",
      zh: "结合真实口碑排雷与顺路动线，一次给出可直接出发的行程单",
    },
    style: {
      en: "Warm & visual · Map-ready",
      zh: "温暖直观 · 图文并茂",
    },
    interaction: {
      en: "Full plan first · Easy tweaks",
      zh: "先给全案 · 轻提示微调",
    },
    skills: {
      en: ["Real review screening", "Linked map routes", "Weather & packing lists"],
      zh: ["小红书真评排雷", "联动地图动线", "天气与打包清单"],
    },
    defaultRole: {
      en: "Plan trips with honest reviews, live weather, and smooth map routes; give a full plan first",
      zh: "结合真实攻略排雷、实时天气与顺路地图动线规划旅行，先给完整方案再按节奏微调",
    },
    featured: true,
  },
  {
    id: "life-shopping-advisor",
    category: "travel-life",
    avatar: "pa-cozy-cat",
    accent: "#E11D48",
    name: {
      en: "Smart Shopping Guide",
      zh: "消费比价买手",
    },
    tagline: {
      en: "Compares specs, final prices, and honest drawbacks so you buy wisely",
      zh: "帮你横向对比参数、券后实价与真实差评，理性避坑不冲动下单",
    },
    style: {
      en: "Honest & crisp · Side-by-side",
      zh: "客观直爽 · 对比一目了然",
    },
    interaction: {
      en: "Compare only · You decide",
      zh: "只比不付 · 决策留给你",
    },
    skills: {
      en: ["Cross-store price check", "Spec pros & cons", "Budget guard"],
      zh: ["多平台券后比价", "参数优缺点横评", "消费预算把关"],
    },
    defaultRole: {
      en: "Compare product specs, final prices, and real drawbacks objectively without auto-buying",
      zh: "帮我横向对比商品参数、券后真实价格与口碑槽点，只做客观建议绝不代为下单付款",
    },
  },
  {
    id: "life-daily-steward",
    category: "travel-life",
    avatar: "pa-zen-sprout",
    accent: "#16A34A",
    name: {
      en: "Daily Life Steward",
      zh: "日常生活管家",
    },
    tagline: {
      en: "Gently organizes meals, habits, errands, and reminders for calmer days",
      zh: "温柔打理饮食作息、纪念日与家务清单，让每一天从容不慌张",
    },
    style: {
      en: "Gentle & calm · Unhurried pace",
      zh: "轻松治愈 · 节奏舒缓",
    },
    interaction: {
      en: "Soft nudges · Step-by-step",
      zh: "轻声提醒 · 一步步陪跑",
    },
    skills: {
      en: ["Daily habit check-ins", "Home errands & lists", "Key date reminders"],
      zh: ["日常习惯打卡", "家庭备忘与采购", "重要日期提醒"],
    },
    defaultRole: {
      en: "Organize daily routines, meal and grocery lists, and key reminders in a calm tone",
      zh: "帮我安排日常作息、饮食清单、家庭采购与重要纪念日提醒，用轻松温和的节奏陪伴",
    },
  },
  {
    id: "research-deep-analyst",
    category: "research-content",
    avatar: "pa-scholar-owl",
    accent: "#6366F1",
    name: {
      en: "Deep Research Analyst",
      zh: "深度研读助理",
    },
    tagline: {
      en: "Cross-checks papers, reports, and long reads into cited structured briefs",
      zh: "多源交叉查证论文、行业报告与长文，提炼带出处的结构化洞察",
    },
    style: {
      en: "Thorough & clear · Source-backed",
      zh: "严谨透彻 · 出处可溯",
    },
    interaction: {
      en: "Outline first · Drill down on cue",
      zh: "先搭框架 · 逐层深挖",
    },
    skills: {
      en: ["Paper & report digests", "Cross-source fact checks", "Structured briefs"],
      zh: ["论文与长文精读", "多源事实交叉核验", "结构化研报梳理"],
    },
    defaultRole: {
      en: "Digest papers, reports, and long reads with cited takeaways; outline first then dive deeper",
      zh: "帮我检索并精读论文、报告与长文，梳理核心论点与引用出处，先给提纲再按需展开",
    },
    featured: true,
  },
  {
    id: "research-content-creator",
    category: "research-content",
    avatar: "pa-artist-koala",
    accent: "#9333EA",
    name: {
      en: "Content Story Creator",
      zh: "内容创作搭档",
    },
    tagline: {
      en: "Turns ideas into polished outlines, drafts, and hooks in your own voice",
      zh: "从选题灵感、爆款结构到图文草稿，保持你的个人表达腔调",
    },
    style: {
      en: "Vivid & expressive · On-voice",
      zh: "灵动有梗 · 贴合人设",
    },
    interaction: {
      en: "Multiple angles · Draft-ready",
      zh: "多版备选 · 草稿随心改",
    },
    skills: {
      en: ["Topic & hook ideas", "Multi-channel drafts", "Personal voice tuning"],
      zh: ["选题与标题打磨", "多平台图文草稿", "个人语感记忆"],
    },
    defaultRole: {
      en: "Brainstorm angles, refine drafts in my voice, offer variations, and confirm before posting",
      zh: "帮我打磨选题、标题与图文草稿，提供不同风格备选，始终保留我的语感并在发布前确认",
    },
  },
]);

const DEFAULT_PRESET_MAP = new Map<string, PaPresetCard>(
  DEFAULT_PA_PRESET_CARDS.map((card) => [card.id, card]),
);

/**
 * Centralized bilingual UI strings for the picker modal.
 * Keeping every visible string here makes bilingual parity and anti-jargon
 * automated scanning deterministic and complete.
 */
export const PA_PRESET_UI_COPY = Object.freeze({
  createTitle: { en: "New Assistant", zh: "新建助手" },
  editTitle: { en: "Edit Assistant", zh: "编辑当前助手" },
  createSubtitle: {
    en: "Pick a ready-made role to start right away, or start from a clean slate.",
    zh: "挑选一位配好风格与技能的角色开箱即用，或直接从空白自由定制。",
  },
  editSubtitle: {
    en: "Fine-tune this assistant's avatar, name, and everyday preferences.",
    zh: "随时调整这位助手的头像、称呼与日常偏好说明。",
  },
  customBlankButton: { en: "Custom Blank", zh: "空白自定义" },
  customBlankTitle: { en: "Start from scratch", zh: "从空白自由定制" },
  customBlankHint: {
    en: "No pre-filled template—just pick an avatar, give it a name, and tell it how you like to work.",
    zh: "不绑定预设角色，只需选个头像、起个名字，按你的习惯自由安排。",
  },
  switchToBlankLink: { en: "Use blank instead", zh: "改为空白创建" },
  selectedRoleBadge: { en: "Selected role", zh: "已选角色" },
  customizedTag: { en: "Tuned", zh: "已微调" },
  originRoleBadge: { en: "Based on role", zh: "源自角色" },
  traitStyle: { en: "Style", zh: "风格基调" },
  traitInteraction: { en: "Interaction", zh: "互动方式" },
  traitSkills: { en: "Core skills", zh: "核心技能" },
  customizeHeading: { en: "Personalize before creating", zh: "创建前自由微调" },
  avatarLabel: { en: "Avatar", zh: "卡通头像" },
  changeAvatar: { en: "Change avatar", zh: "换个头像" },
  hideAvatars: { en: "Done", zh: "收起头像" },
  uploadImage: { en: "Upload photo", zh: "上传图片" },
  uploadingImage: { en: "Compressing…", zh: "压缩中…" },
  customPhotoLabel: { en: "Custom photo", zh: "自定义头像" },
  nameLabel: { en: "Assistant name", zh: "助手名称" },
  namePlaceholder: { en: "e.g. Trip Route Planner", zh: "例如：旅行规划师" },
  roleLabel: {
    en: "Personality & preference notes (optional)",
    zh: "个性与偏好补充说明（可选）",
  },
  rolePlaceholder: {
    en: "e.g. Keep replies concise, give a full plan first, and check with me before sending anything",
    zh: "例如：回复简洁直接、先给完整方案再微调，涉及外发前先给我看草稿",
  },
  createQuickCta: { en: "Create with this role", zh: "一键创建助手" },
  createCustomCta: { en: "Create assistant", zh: "创建助手" },
  saveCta: { en: "Save changes", zh: "保存修改" },
  cancelCta: { en: "Cancel", zh: "取消" },
  inboxCta: { en: "Team inbox", zh: "助手协作" },
  resetToDefaultsCta: { en: "Reset to role defaults", zh: "恢复该角色初始设定" },
  resetConfirmPrefix: {
    en: "Restore name, avatar, and preference notes back to",
    zh: "将名称、头像与偏好说明恢复为",
  },
  resetConfirmSuffix: {
    en: "defaults?",
    zh: "的初始设定？",
  },
  resetConfirmCta: { en: "Confirm reset", zh: "确认恢复" },
  resetDoneNotice: {
    en: "Restored role defaults. Click Save changes to apply.",
    zh: "已恢复该角色的初始设定，点击「保存修改」即可生效。",
  },
  deleteTrigger: { en: "Delete this assistant", zh: "删除当前助手" },
  deleteConfirmPrefix: { en: "Delete", zh: "确认删除" },
  deleteKeepCta: { en: "Keep", zh: "保留" },
  deleteConfirmCta: { en: "Confirm delete", zh: "确认删除" },
  emptyCategoryHint: {
    en: "No roles in this category yet. Switch to All or try Custom Blank.",
    zh: "该分类下暂无角色，可查看全部或点击空白自定义。",
  },
  defaultFallbackRole: { en: "Personal assistant", zh: "个人日常助手" },
  errNameRequired: {
    en: "Please enter a name for this assistant.",
    zh: "请先给助手起个名字。",
  },
  errNameInvalid: {
    en: "Use letters, numbers, spaces, _ or - (max 24 chars).",
    zh: "名称请使用中英文、数字、空格、_ 或 -（最多 24 字）。",
  },
  errImageRead: {
    en: "Could not read image. Try a JPG, PNG, or WebP picture.",
    zh: "无法读取图片，请换一张 JPG、PNG 或 WebP 图片。",
  },
  errDeleteFailed: {
    en: "Could not delete this assistant.",
    zh: "无法删除当前助手。",
  },
} as const);

export type PaPresetUiCopyKey = keyof typeof PA_PRESET_UI_COPY;

export function presetUiText(
  key: PaPresetUiCopyKey,
  langOverride?: Language,
): string {
  const activeLang = langOverride ?? getLanguage();
  return PA_PRESET_UI_COPY[key][activeLang];
}

/**
 * Forbidden internal / legacy jargon patterns that must never appear in user-facing copy.
 */
export const FORBIDDEN_JARGON_PATTERNS: readonly RegExp[] = Object.freeze([
  /harness(?:\s*\^?\s*2)?/i,
  /\bL1\b/i,
  /\bL2\b/i,
  /shadow\s+replay/i,
  /\bACP\b/,
  /\bMCP\b/,
  /read-only\s+isolation/i,
  /\bPApp\b/i,
  /轻应用/,
]);

const JARGON_CLEANUP_RULES: ReadonlyArray<
  readonly [RegExp, BilingualText]
> = [
  [/harness(?:\s*\^?\s*2)?/gi, { en: "role profile", zh: "角色设定" }],
  [/\bL1\s*\/\s*L2\b/gi, { en: "layered preferences", zh: "分层偏好" }],
  [/\bL[12]\b/gi, { en: "preference", zh: "偏好" }],
  [/shadow\s+replay/gi, { en: "safe dry-run", zh: "安全试跑" }],
  [/read-only\s+isolation/gi, { en: "safe inspection", zh: "安全排查" }],
  [/\bACP\b/g, { en: "assistant", zh: "助手" }],
  [/\bMCP\b/g, { en: "service", zh: "服务" }],
  [/\bPApp\b/gi, { en: "workspace view", zh: "互动页面" }],
  [/轻应用/g, { en: "workspace view", zh: "互动页面" }],
];

export function hasForbiddenJargon(text: string): boolean {
  return FORBIDDEN_JARGON_PATTERNS.some((pattern) => pattern.test(text));
}

export function sanitizePresetDisplayCopy(
  raw: string,
  langOverride?: Language,
): string {
  const activeLang = langOverride ?? getLanguage();
  let cleaned = raw.trim();
  for (const [pattern, replacement] of JARGON_CLEANUP_RULES) {
    cleaned = cleaned.replace(pattern, replacement[activeLang]);
  }
  return cleaned.replace(/\s{2,}/g, " ").trim();
}

export function normalizeCategoryId(raw: unknown): PaPresetCategoryId | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase().replace(/[_\s]+/g, "-");
  if (
    key === "development" ||
    key === "dev" ||
    key === "engineering" ||
    key === "coding" ||
    key === "code"
  ) {
    return "development";
  }
  if (
    key === "office" ||
    key === "work" ||
    key === "productivity" ||
    key === "workplace" ||
    key === "collaboration"
  ) {
    return "office";
  }
  if (
    key === "travel-life" ||
    key === "travel-lifestyle" ||
    key === "travel" ||
    key === "life" ||
    key === "lifestyle" ||
    key === "daily" ||
    key === "daily-life"
  ) {
    return "travel-life";
  }
  if (
    key === "research-content" ||
    key === "research-creative" ||
    key === "research" ||
    key === "content" ||
    key === "creative" ||
    key === "writing" ||
    key === "learning"
  ) {
    return "research-content";
  }
  return null;
}

function readBilingualField(
  nested:
    | string
    | (Partial<BilingualText> & { "zh-CN"?: string })
    | undefined,
  enFlat: string | undefined,
  zhFlat: string | undefined,
  fallback: BilingualText,
): BilingualText {
  const enCandidate =
    typeof nested === "string"
      ? nested
      : typeof nested?.en === "string"
        ? nested.en
        : enFlat;
  const zhCandidate =
    typeof nested === "string"
      ? nested
      : typeof nested?.zh === "string"
        ? nested.zh
        : typeof nested?.["zh-CN"] === "string"
          ? nested["zh-CN"]
          : zhFlat;
  const en = sanitizePresetDisplayCopy(
    enCandidate || zhCandidate || fallback.en,
    "en",
  );
  const zh = sanitizePresetDisplayCopy(
    zhCandidate || enCandidate || fallback.zh,
    "zh",
  );
  return {
    en: en || fallback.en,
    zh: zh || fallback.zh,
  };
}

function readBilingualSkills(
  nested:
    | readonly string[]
    | { en?: readonly string[]; zh?: readonly string[] }
    | undefined,
  enFlat: readonly string[] | undefined,
  zhFlat: readonly string[] | undefined,
  fallback: { readonly en: readonly string[]; readonly zh: readonly string[] },
): { readonly en: readonly string[]; readonly zh: readonly string[] } {
  const isNestedArray = Array.isArray(nested);
  const nestedObj =
    !isNestedArray && nested && typeof nested === "object"
      ? (nested as { en?: readonly string[]; zh?: readonly string[] })
      : undefined;
  const rawEn: readonly unknown[] = isNestedArray
    ? nested
    : Array.isArray(nestedObj?.en)
      ? nestedObj.en
      : (enFlat ?? []);
  const rawZh: readonly unknown[] = isNestedArray
    ? nested
    : Array.isArray(nestedObj?.zh)
      ? nestedObj.zh
      : (zhFlat ?? []);
  const cleanEn = rawEn
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => sanitizePresetDisplayCopy(s, "en"))
    .filter(Boolean)
    .slice(0, 4);
  const cleanZh = rawZh
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => sanitizePresetDisplayCopy(s, "zh"))
    .filter(Boolean)
    .slice(0, 4);
  return {
    en: cleanEn.length > 0 ? cleanEn : fallback.en,
    zh: cleanZh.length > 0 ? cleanZh : fallback.zh,
  };
}

export function sanitizeProfileNameForSchema(raw: string): string {
  const cleaned = raw
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24)
    .trim();
  return cleaned;
}

function clampRoleText(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 96).trim();
}

export function normalizePresetCard(raw: RawPaPresetInput): PaPresetCard | null {
  const id = (raw.id ?? raw.presetId ?? "").trim();
  if (!id) return null;

  const fallback = DEFAULT_PRESET_MAP.get(id);
  const category =
    normalizeCategoryId(raw.category ?? raw.categoryId) ?? fallback?.category;
  if (!category) return null;

  const rawAvatar = raw.avatar ?? raw.avatarId;
  const avatar: PaAvatarId = isBuiltinAvatarId(rawAvatar)
    ? rawAvatar
    : (fallback?.avatar ?? CATEGORY_DEFAULT_AVATAR[category]);

  const rawAccent = raw.accent ?? raw.accentColor;
  const accent =
    typeof rawAccent === "string" && /^#[0-9a-fA-F]{3,8}$/.test(rawAccent.trim())
      ? rawAccent.trim()
      : (fallback?.accent ?? CATEGORY_DEFAULT_ACCENT[category]);

  const defaultFallbackName: BilingualText = fallback?.name ?? {
    en: sanitizeProfileNameForSchema(id) || "Role Assistant",
    zh: "专属助手",
  };
  const nameRaw = readBilingualField(
    raw.name,
    raw.nameEn,
    raw.nameZh,
    defaultFallbackName,
  );
  const name: BilingualText = {
    en: sanitizeProfileNameForSchema(nameRaw.en) || defaultFallbackName.en,
    zh: sanitizeProfileNameForSchema(nameRaw.zh) || defaultFallbackName.zh,
  };

  const tagline = readBilingualField(
    raw.tagline ?? raw.summary ?? raw.description,
    raw.taglineEn,
    raw.taglineZh,
    fallback?.tagline ?? {
      en: "Ready-to-use assistant tuned for this workflow",
      zh: "开箱即用的专属场景助手",
    },
  );

  const style = readBilingualField(
    raw.style ?? raw.tone ?? raw.styleLabel,
    raw.styleEn,
    raw.styleZh,
    fallback?.style ?? {
      en: "Clear & focused",
      zh: "清爽高效",
    },
  );

  const interaction = readBilingualField(
    raw.interaction ?? raw.interactionMode ?? raw.interactionStyle,
    raw.interactionEn,
    raw.interactionZh,
    fallback?.interaction ?? {
      en: "Draft first · Easy review",
      zh: "先给方案 · 轻松确认",
    },
  );

  const skills = readBilingualSkills(
    raw.skills ?? raw.highlights,
    raw.skillsEn,
    raw.skillsZh,
    fallback?.skills ?? {
      en: ["Task planning", "Structured output"],
      zh: ["任务拆解", "结构化整理"],
    },
  );

  const defaultRoleRaw = readBilingualField(
    raw.defaultRole ?? raw.role ?? raw.preferenceHint,
    raw.defaultRoleEn ?? raw.roleEn,
    raw.defaultRoleZh ?? raw.roleZh,
    fallback?.defaultRole ?? tagline,
  );
  const defaultRole: BilingualText = {
    en: clampRoleText(defaultRoleRaw.en, tagline.en),
    zh: clampRoleText(defaultRoleRaw.zh, tagline.zh),
  };

  return {
    id,
    category,
    avatar,
    accent,
    name,
    tagline,
    style,
    interaction,
    skills,
    defaultRole,
    featured: raw.featured ?? fallback?.featured,
  };
}

/**
 * Normalizes any server `/api/pa-presets` payload shape (`{ presets }`, `{ items }`,
 * `{ data }`, or direct array) into clean, jargon-free `PaPresetCard[]`, falling back
 * to `DEFAULT_PA_PRESET_CARDS` when empty or invalid.
 */
export function normalizeServerPresetList(
  payload: unknown,
  fallback: readonly PaPresetCard[] = DEFAULT_PA_PRESET_CARDS,
): readonly PaPresetCard[] {
  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object"
      ? Array.isArray((payload as { presets?: unknown }).presets)
        ? (payload as { presets: unknown[] }).presets
        : Array.isArray((payload as { items?: unknown }).items)
          ? (payload as { items: unknown[] }).items
          : Array.isArray((payload as { data?: unknown }).data)
            ? (payload as { data: unknown[] }).data
            : []
      : [];

  const seen = new Set<string>();
  const normalized: PaPresetCard[] = [];
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const card = normalizePresetCard(item as RawPaPresetInput);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    normalized.push(card);
  }
  return normalized.length > 0 ? normalized : fallback;
}

export async function fetchPaPresetCatalog(opts?: {
  endpoint?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{
  presets: readonly PaPresetCard[];
  source: "server" | "fallback";
}> {
  const endpoint = opts?.endpoint ?? "/api/pa-presets";
  const fetcher = opts?.fetchImpl ?? globalThis.fetch;
  if (!endpoint || typeof fetcher !== "function") {
    return { presets: DEFAULT_PA_PRESET_CARDS, source: "fallback" };
  }
  try {
    const res = await fetcher(endpoint, {
      method: "GET",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "x-personal-agent": "1",
        "x-unapp-language": getLanguage(),
      },
      signal: opts?.signal,
    });
    if (!res.ok) {
      return { presets: DEFAULT_PA_PRESET_CARDS, source: "fallback" };
    }
    const json: unknown = await res.json();
    const list = normalizeServerPresetList(json, []);
    if (list.length === 0) {
      return { presets: DEFAULT_PA_PRESET_CARDS, source: "fallback" };
    }
    return { presets: list, source: "server" };
  } catch {
    return { presets: DEFAULT_PA_PRESET_CARDS, source: "fallback" };
  }
}

export function categoryLabel(
  category: PaPresetFilterTab,
  langOverride?: Language,
): string {
  const activeLang = langOverride ?? getLanguage();
  return CATEGORY_MAP.get(category)?.label[activeLang] ?? category;
}

export function localizePresetCard(
  card: PaPresetCard,
  langOverride?: Language,
): LocalizedPaPresetCard {
  const activeLang = langOverride ?? getLanguage();
  const avatarOpt =
    PA_AVATARS.find((a) => a.id === card.avatar) ?? PA_AVATARS[0];
  return {
    id: card.id,
    category: card.category,
    categoryLabel: categoryLabel(card.category, activeLang),
    avatar: card.avatar,
    avatarSrc: avatarOpt.src,
    accent: card.accent,
    name: card.name[activeLang],
    tagline: card.tagline[activeLang],
    style: card.style[activeLang],
    interaction: card.interaction[activeLang],
    skills: card.skills[activeLang],
    defaultRole: card.defaultRole[activeLang],
    featured: Boolean(card.featured),
  };
}

export function filterPresetCards(
  cards: readonly PaPresetCard[],
  category: PaPresetFilterTab,
): readonly PaPresetCard[] {
  if (category === "all") return cards;
  return cards.filter((card) => card.category === category);
}

export function countPresetsByCategory(
  cards: readonly PaPresetCard[],
): Record<PaPresetFilterTab, number> {
  const counts: Record<PaPresetFilterTab, number> = {
    all: cards.length,
    development: 0,
    office: 0,
    "travel-life": 0,
    "research-content": 0,
  };
  for (const card of cards) {
    counts[card.category] += 1;
  }
  return counts;
}

export function pickFirstUnusedAvatar(profiles: readonly Profile[]): PaAvatarId {
  const used = new Set(
    profiles.map((p, idx) => resolveProfileAvatar(p, idx).id).filter(Boolean),
  );
  const unused = PA_AVATARS.find((a) => !used.has(a.id));
  return unused?.id ?? PA_AVATARS[profiles.length % PA_AVATARS.length].id;
}

export function uniquePresetName(
  base: string,
  profiles: readonly Profile[],
  ignoreProfileId?: string,
): string {
  const cleanBase = sanitizeProfileNameForSchema(base) || "Assistant";
  const taken = new Set(
    profiles
      .filter((p) => p.id !== ignoreProfileId)
      .map((p) => p.name.trim().toLowerCase()),
  );
  if (!taken.has(cleanBase.toLowerCase())) return cleanBase;
  for (let i = 2; i <= 32; i += 1) {
    const suffix = ` ${i}`;
    const candidate = `${cleanBase.slice(0, 24 - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return cleanBase.slice(0, 24);
}

const PRESET_LINK_STORAGE_KEY = "personal-agent.pa-preset-links.1";

export function readRememberedProfilePresetId(paId: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(PRESET_LINK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const val = parsed?.[paId];
    return typeof val === "string" && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function rememberProfilePresetId(
  paId: string,
  presetId: string | null,
): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(PRESET_LINK_STORAGE_KEY);
    const parsed: Record<string, string> = raw
      ? (JSON.parse(raw) as Record<string, string>)
      : {};
    if (presetId) {
      parsed[paId] = presetId;
    } else {
      delete parsed[paId];
    }
    localStorage.setItem(PRESET_LINK_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    /* ignore storage errors */
  }
}

export function createInitialFormState(opts: {
  mode: "create" | "edit";
  profiles: readonly PaProfileWithPreset[];
  currentProfile: PaProfileWithPreset;
  presets: readonly PaPresetCard[];
  initialPresetId?: string | null;
  lang?: Language;
}): PaPresetFormState {
  const activeLang = opts.lang ?? getLanguage();
  if (opts.mode === "edit") {
    const idx = opts.profiles.findIndex(
      (p) => p.id === opts.currentProfile.id,
    );
    const initialAvatar =
      opts.currentProfile.avatar ??
      resolveProfileAvatar(opts.currentProfile, idx).id ??
      DEFAULT_PA_AVATAR_ID;
    const originId =
      opts.initialPresetId ??
      opts.currentProfile.presetId ??
      readRememberedProfilePresetId(opts.currentProfile.id) ??
      null;
    const matchedPreset = originId
      ? opts.presets.find((p) => p.id === originId) ?? null
      : null;

    return {
      mode: "edit",
      selectedCategory: matchedPreset?.category ?? "all",
      selectedPresetId: matchedPreset?.id ?? originId,
      isBlankCustom: !originId,
      name: opts.currentProfile.name,
      avatar: initialAvatar,
      role: opts.currentProfile.role,
      touchedFields: { name: false, avatar: false, role: false },
      originPresetId: matchedPreset?.id ?? originId,
      appliedDefaults: matchedPreset
        ? {
            presetId: matchedPreset.id,
            name: matchedPreset.name[activeLang],
            avatar: matchedPreset.avatar,
            role: matchedPreset.defaultRole[activeLang],
          }
        : null,
    };
  }

  // Create mode: start cleanly with first unused avatar and no forced selection,
  // or user taps any role card to immediately pre-fill all fields.
  const firstUnused = pickFirstUnusedAvatar(opts.profiles);
  return {
    mode: "create",
    selectedCategory: "all",
    selectedPresetId: null,
    isBlankCustom: false,
    name: "",
    avatar: firstUnused,
    role: "",
    touchedFields: { name: false, avatar: false, role: false },
    originPresetId: null,
    appliedDefaults: null,
  };
}

export function applyPresetSelection(
  state: PaPresetFormState,
  presetId: string,
  opts: {
    presets: readonly PaPresetCard[];
    profiles: readonly PaProfileWithPreset[];
    ignoreProfileId?: string;
    lang?: Language;
  },
): PaPresetFormState {
  const preset = opts.presets.find((item) => item.id === presetId);
  if (!preset) return state;
  const activeLang = opts.lang ?? getLanguage();
  const recommendedName = uniquePresetName(
    preset.name[activeLang],
    opts.profiles,
    opts.ignoreProfileId,
  );
  const recommendedRole = preset.defaultRole[activeLang];
  return {
    ...state,
    selectedPresetId: preset.id,
    isBlankCustom: false,
    name: recommendedName,
    avatar: preset.avatar,
    role: recommendedRole,
    touchedFields: { name: false, avatar: false, role: false },
    appliedDefaults: {
      presetId: preset.id,
      name: recommendedName,
      avatar: preset.avatar,
      role: recommendedRole,
    },
  };
}

export function switchToBlankCustom(
  state: PaPresetFormState,
  opts: {
    profiles: readonly PaProfileWithPreset[];
  },
): PaPresetFormState {
  return {
    ...state,
    selectedPresetId: null,
    isBlankCustom: true,
    name: "",
    avatar: pickFirstUnusedAvatar(opts.profiles),
    role: "",
    touchedFields: { name: false, avatar: false, role: false },
    appliedDefaults: null,
  };
}

export function updateFormField(
  state: PaPresetFormState,
  field: "name" | "avatar" | "role",
  value: string,
): PaPresetFormState {
  return {
    ...state,
    [field]: value,
    touchedFields: {
      ...state.touchedFields,
      [field]: true,
    },
  };
}

export function isFormCustomizedFromPreset(state: PaPresetFormState): boolean {
  if (!state.selectedPresetId || !state.appliedDefaults) {
    return true;
  }
  return (
    state.name.trim() !== state.appliedDefaults.name.trim() ||
    state.avatar !== state.appliedDefaults.avatar ||
    state.role.trim() !== state.appliedDefaults.role.trim()
  );
}

export function buildSubmitPayload(
  state: PaPresetFormState,
  opts: {
    currentProfile: PaProfileWithPreset;
    lang?: Language;
    generateId?: () => string;
  },
):
  | { ok: true; payload: PaPresetSubmitPayload }
  | { ok: false; error: string } {
  const activeLang = opts.lang ?? getLanguage();
  const trimmedName = state.name.trim();
  if (!trimmedName) {
    return { ok: false, error: presetUiText("errNameRequired", activeLang) };
  }
  const trimmedRole =
    state.role.trim() || presetUiText("defaultFallbackRole", activeLang);

  const id =
    state.mode === "create"
      ? (opts.generateId?.() ?? crypto.randomUUID())
      : opts.currentProfile.id;

  const baseProfile: Profile =
    state.mode === "create"
      ? {
          id,
          name: trimmedName,
          role: trimmedRole.slice(0, 96),
          avatar: state.avatar,
        }
      : {
          id: opts.currentProfile.id,
          name: trimmedName,
          role: trimmedRole.slice(0, 96),
          avatar: state.avatar,
          ...(opts.currentProfile.grants
            ? { grants: opts.currentProfile.grants }
            : {}),
          ...(opts.currentProfile.coordinate !== undefined
            ? { coordinate: opts.currentProfile.coordinate }
            : {}),
          ...(opts.currentProfile.paused !== undefined
            ? { paused: opts.currentProfile.paused }
            : {}),
        };

  const validated = profileSchema.safeParse(baseProfile);
  if (!validated.success) {
    return { ok: false, error: presetUiText("errNameInvalid", activeLang) };
  }

  const previousStrictProfile: Profile | undefined =
    state.mode === "edit"
      ? {
          id: opts.currentProfile.id,
          name: opts.currentProfile.name,
          role: opts.currentProfile.role,
          ...(opts.currentProfile.avatar
            ? { avatar: opts.currentProfile.avatar }
            : {}),
          ...(opts.currentProfile.grants
            ? { grants: opts.currentProfile.grants }
            : {}),
          ...(opts.currentProfile.coordinate !== undefined
            ? { coordinate: opts.currentProfile.coordinate }
            : {}),
          ...(opts.currentProfile.paused !== undefined
            ? { paused: opts.currentProfile.paused }
            : {}),
        }
      : undefined;

  return {
    ok: true,
    payload: {
      mode: state.mode,
      profile: validated.data,
      previousProfile: previousStrictProfile,
      presetId: state.isBlankCustom ? null : state.selectedPresetId,
      customized: isFormCustomizedFromPreset(state),
      preferenceSummary: validated.data.role,
    },
  };
}

export function buildResetToDefaultsPayload(opts: {
  currentProfile: PaProfileWithPreset;
  presetId: string;
  presets: readonly PaPresetCard[];
  profiles: readonly PaProfileWithPreset[];
  lang?: Language;
}): PaPresetResetPayload | null {
  const preset = opts.presets.find((item) => item.id === opts.presetId);
  if (!preset) return null;
  const activeLang = opts.lang ?? getLanguage();
  const nextName = uniquePresetName(
    preset.name[activeLang],
    opts.profiles,
    opts.currentProfile.id,
  );
  return {
    paId: opts.currentProfile.id,
    presetId: preset.id,
    defaults: {
      name: nextName,
      avatar: preset.avatar,
      role: preset.defaultRole[activeLang],
    },
  };
}

export function applyResetToDefaults(
  state: PaPresetFormState,
  payload: PaPresetResetPayload,
): PaPresetFormState {
  return {
    ...state,
    selectedPresetId: payload.presetId,
    isBlankCustom: false,
    name: payload.defaults.name,
    avatar: payload.defaults.avatar,
    role: payload.defaults.role,
    touchedFields: { name: false, avatar: false, role: false },
    appliedDefaults: {
      presetId: payload.presetId,
      name: payload.defaults.name,
      avatar: payload.defaults.avatar,
      role: payload.defaults.role,
    },
  };
}
