import { getLanguage } from "./i18n.ts";

export const PA_AVATAR_IDS = [
  "pa-sunny-bot",
  "pa-scholar-owl",
  "pa-explorer-shiba",
  "pa-cozy-cat",
  "pa-savvy-raccoon",
  "pa-astro-beaver",
  "pa-artist-koala",
  "pa-zen-sprout",
] as const;

export type PaAvatarId = (typeof PA_AVATAR_IDS)[number];

export type PaAvatarOption = {
  readonly id: PaAvatarId;
  readonly src: string;
  readonly accent: string;
  readonly nameEn: string;
  readonly nameZh: string;
};

export const PA_AVATARS: readonly PaAvatarOption[] = Object.freeze([
  {
    id: "pa-sunny-bot",
    src: "/avatars/pa-sunny-bot.jpg",
    accent: "#F59E42",
    nameEn: "Sunny Bot",
    nameZh: "暖阳管家",
  },
  {
    id: "pa-scholar-owl",
    src: "/avatars/pa-scholar-owl.jpg",
    accent: "#5B5EA6",
    nameEn: "Scholar Owl",
    nameZh: "学者猫头鹰",
  },
  {
    id: "pa-explorer-shiba",
    src: "/avatars/pa-explorer-shiba.jpg",
    accent: "#3BB696",
    nameEn: "Explorer Shiba",
    nameZh: "探险柴犬",
  },
  {
    id: "pa-cozy-cat",
    src: "/avatars/pa-cozy-cat.jpg",
    accent: "#E87A90",
    nameEn: "Cozy Cat",
    nameZh: "暖心橘猫",
  },
  {
    id: "pa-savvy-raccoon",
    src: "/avatars/pa-savvy-raccoon.jpg",
    accent: "#E5A93B",
    nameEn: "Savvy Raccoon",
    nameZh: "理财小浣熊",
  },
  {
    id: "pa-astro-beaver",
    src: "/avatars/pa-astro-beaver.jpg",
    accent: "#489BE0",
    nameEn: "Astro Beaver",
    nameZh: "极客海狸",
  },
  {
    id: "pa-artist-koala",
    src: "/avatars/pa-artist-koala.jpg",
    accent: "#9472D6",
    nameEn: "Artist Koala",
    nameZh: "画家考拉",
  },
  {
    id: "pa-zen-sprout",
    src: "/avatars/pa-zen-sprout.jpg",
    accent: "#5EB957",
    nameEn: "Zen Sprout",
    nameZh: "治愈嫩芽",
  },
]);

const AVATAR_MAP = new Map<PaAvatarId, PaAvatarOption>(
  PA_AVATARS.map((item) => [item.id, item]),
);

export const DEFAULT_PA_AVATAR_ID: PaAvatarId = "pa-sunny-bot";

/** Maximum decoded image size (24 KB) and encoded data-URL character ceiling. */
export const MAX_CUSTOM_AVATAR_BYTES = 24 * 1024;
export const MAX_CUSTOM_AVATAR_DATA_URL_CHARS = 34_000;
const CUSTOM_AVATAR_DATA_URL_RE =
  /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export function isBuiltinAvatarId(value?: string | null): value is PaAvatarId {
  return typeof value === "string" && AVATAR_MAP.has(value as PaAvatarId);
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return Number.POSITIVE_INFINITY;
  const b64 = dataUrl.slice(comma + 1);
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function isSafeCustomAvatarDataUrl(value?: string | null): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_CUSTOM_AVATAR_DATA_URL_CHARS) {
    return false;
  }
  if (!CUSTOM_AVATAR_DATA_URL_RE.test(value)) return false;
  return estimateDataUrlBytes(value) <= MAX_CUSTOM_AVATAR_BYTES;
}

export function isValidProfileAvatar(value?: string | null): boolean {
  return isBuiltinAvatarId(value) || isSafeCustomAvatarDataUrl(value);
}

export function avatarLabel(
  option: PaAvatarOption,
  langOverride?: "en" | "zh",
): string {
  const activeLang = langOverride ?? getLanguage();
  return activeLang === "zh" ? option.nameZh : option.nameEn;
}

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Resolves a PA profile's visual avatar with lossless backward compatibility:
 * - Built-in avatar IDs map directly to `/avatars/<id>.jpg`
 * - Valid custom data URLs render as uploaded thumbnails
 * - Legacy profiles without `avatar` receive `pa-sunny-bot` (for default PA)
 *   or a deterministic, distinct built-in cartoon avatar based on order/id
 */
export function resolveProfileAvatar(
  profile: { id: string; avatar?: string },
  index?: number,
): {
  src: string;
  accent: string;
  id?: PaAvatarId;
  isCustom: boolean;
} {
  if (isBuiltinAvatarId(profile.avatar)) {
    const preset = AVATAR_MAP.get(profile.avatar)!;
    return {
      src: preset.src,
      accent: preset.accent,
      id: preset.id,
      isCustom: false,
    };
  }
  if (isSafeCustomAvatarDataUrl(profile.avatar)) {
    const fallbackIdx =
      profile.id === "default"
        ? 0
        : typeof index === "number" && index >= 0
          ? index % PA_AVATARS.length
          : (stableHash(profile.id) % (PA_AVATARS.length - 1)) + 1;
    return {
      src: profile.avatar!,
      accent: PA_AVATARS[fallbackIdx].accent,
      isCustom: true,
    };
  }
  if (profile.id === "default") {
    const preset = PA_AVATARS[0];
    return {
      src: preset.src,
      accent: preset.accent,
      id: preset.id,
      isCustom: false,
    };
  }
  const slot =
    typeof index === "number" && index > 0
      ? index % PA_AVATARS.length
      : (stableHash(profile.id) % (PA_AVATARS.length - 1)) + 1;
  const preset = PA_AVATARS[slot] ?? PA_AVATARS[0];
  return {
    src: preset.src,
    accent: preset.accent,
    id: preset.id,
    isCustom: false,
  };
}

export type PaPresetTemplate = {
  readonly id: "daily" | "travel" | "finance" | "learning" | "work";
  readonly avatar: PaAvatarId;
  readonly nameEn: string;
  readonly nameZh: string;
  readonly roleEn: string;
  readonly roleZh: string;
};

/**
 * 5 everyday-life PA starter templates designed for non-technical users.
 */
export const PA_PRESET_TEMPLATES: readonly PaPresetTemplate[] = /*#__PURE__*/ Object.freeze([
  {
    id: "daily",
    avatar: "pa-sunny-bot",
    nameEn: "Daily Helper",
    nameZh: "日常事务",
    roleEn: "Help organize daily schedules, to-do lists, and life reminders",
    roleZh: "帮我安排日常日程、待办清单与生活提醒",
  },
  {
    id: "travel",
    avatar: "pa-explorer-shiba",
    nameEn: "Travel Planner",
    nameZh: "出行规划",
    roleEn: "Plan trips, itineraries, packing lists, and travel budgets",
    roleZh: "帮我规划行程路线、打包清单与出行预算",
  },
  {
    id: "finance",
    avatar: "pa-savvy-raccoon",
    nameEn: "Budget Keeper",
    nameZh: "记账消费",
    roleEn: "Track daily spending, categorize expenses, and watch budgets",
    roleZh: "帮我记录日常收支、分类统计与月度预算控制",
  },
  {
    id: "learning",
    avatar: "pa-scholar-owl",
    nameEn: "Study Buddy",
    nameZh: "学习阅读",
    roleEn: "Organize reading notes, study plans, and learning progress",
    roleZh: "帮我整理读书笔记、学习进度与知识卡片",
  },
  {
    id: "work",
    avatar: "pa-astro-beaver",
    nameEn: "Work Partner",
    nameZh: "工作项目",
    roleEn: "Track work tasks, meeting notes, and project milestones",
    roleZh: "帮我跟进工作任务、会议纪要与项目进度",
  },
]);

export function localizedPaPreset(
  template: PaPresetTemplate,
  langOverride?: "en" | "zh",
): {
  id: PaPresetTemplate["id"];
  avatar: PaAvatarId;
  name: string;
  role: string;
} {
  const activeLang = langOverride ?? getLanguage();
  return {
    id: template.id,
    avatar: template.avatar,
    name: activeLang === "zh" ? template.nameZh : template.nameEn,
    role: activeLang === "zh" ? template.roleZh : template.roleEn,
  };
}

const ALLOWED_UPLOAD_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * Pure client-side `<canvas>` center-square crop and JPEG compression helper.
 * Produces a safe `128x128` data URL strictly `<= 24 KB` for local profile storage.
 */
export async function compressAvatarImageFile(
  file: Blob,
  opts?: { size?: number; maxBytes?: number },
): Promise<string> {
  const mime = (file.type || "").toLowerCase();
  if (mime && !ALLOWED_UPLOAD_MIMES.has(mime)) {
    throw new Error("Unsupported avatar image format.");
  }
  if (typeof document === "undefined") {
    throw new Error("Canvas image compression requires a browser environment.");
  }
  const size = Math.max(32, Math.min(256, Math.round(opts?.size ?? 128)));
  const maxBytes = Math.min(
    MAX_CUSTOM_AVATAR_BYTES,
    Math.max(4096, Math.round(opts?.maxBytes ?? MAX_CUSTOM_AVATAR_BYTES)),
  );

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode avatar image."));
      el.src = objectUrl;
    });
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error("Invalid avatar image dimensions.");
    }
    const side = Math.min(srcW, srcH);
    const sx = Math.floor((srcW - side) / 2);
    const sy = Math.floor((srcH - side) / 2);

    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    const qualities = [0.84, 0.74, 0.64, 0.54, 0.44, 0.34];
    for (const q of qualities) {
      const dataUrl = canvas.toDataURL("image/jpeg", q);
      if (
        estimateDataUrlBytes(dataUrl) <= maxBytes &&
        isSafeCustomAvatarDataUrl(dataUrl)
      ) {
        return dataUrl;
      }
    }
    throw new Error("Avatar image could not be compressed within 24 KB.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
