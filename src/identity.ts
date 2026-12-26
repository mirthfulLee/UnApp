import { z } from "zod/v4";
import { local } from "./i18n.ts";
import {
  DEFAULT_PA_AVATAR_ID,
  isValidProfileAvatar,
  MAX_CUSTOM_AVATAR_DATA_URL_CHARS,
} from "./avatars.ts";

export const directoryKey = "personal-agent.directory.1";
const selectionKey = "personal-agent.selected.1";
export const paId = z.union([z.literal("default"), z.uuid()]);
export const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const capability = z.enum([
  "budget",
  "duration",
  "risk",
  "quality",
  "analysis",
]);
export type Capability = z.infer<typeof capability>;
export const skills: Record<Capability, string> = {
  budget: local("Cost", "费用"),
  duration: local("Time", "用时"),
  risk: local("Risk", "风险"),
  quality: local("Quality", "质量"),
  analysis: local("Trade-offs", "权衡"),
};
export const profileAvatar = z
  .string()
  .min(1)
  .max(MAX_CUSTOM_AVATAR_DATA_URL_CHARS)
  .refine((v) => isValidProfileAvatar(v), "Invalid profile avatar");

export const profile = z.strictObject({
  id: paId,
  name: line(24).regex(/^[\p{L}\p{N} _-]+$/u),
  role: line(96),
  avatar: profileAvatar.optional(),
  grants: z.array(capability).max(5).optional(),
  coordinate: z.boolean().optional(),
  paused: z.boolean().optional(),
});
export type Profile = z.infer<typeof profile>;
const directory = z.strictObject({
  profiles: z.array(profile).min(1).max(32),
  shared: z.strictObject({
    habit: line(96).optional(),
    style: line(96).optional(),
    rule: line(96).optional(),
  }),
});
export type Directory = z.infer<typeof directory>;
export function initialDirectory(): Directory {
  return {
    profiles: [
      {
        id: "default",
        name: "Personal",
        role: "Personal assistant",
        avatar: DEFAULT_PA_AVATAR_ID,
      },
    ],
    shared: {},
  };
}
export function readDirectory() {
  if (typeof window === "undefined") return initialDirectory();
  const raw = localStorage.getItem(directoryKey);
  return raw === null ? initialDirectory() : directory.parse(JSON.parse(raw));
}
function selected() {
  try {
    const id =
      sessionStorage.getItem(selectionKey) ??
      localStorage.getItem(selectionKey) ??
      "default";
    if (readDirectory().profiles.some((p) => p.id === id)) {
      sessionStorage.setItem(selectionKey, id);
      return id;
    }
  } catch {}
  return "default";
}
// A document never changes identity. All async callbacks keep their original scope.
export const currentId = selected();
export const scoped = (key: string) =>
  currentId === "default" ? key : key + "." + currentId;
export function switchTo(id: string) {
  if (!readDirectory().profiles.some((p) => p.id === id)) throw Error();
  sessionStorage.setItem(selectionKey, id);
  try {
    localStorage.setItem(selectionKey, id);
  } catch {}
  history.replaceState(null, "", location.pathname + location.search);
  location.reload();
}
export const stale = () =>
  Error(
    local(
      "Changed in another tab. Reopen and try again.",
      "其他标签页已更改，请重新打开后重试。",
    ),
  );
export async function modify<T>(
  key: string,
  schema: z.ZodType<T>,
  initial: () => T,
  edit: (data: T) => void,
) {
  if (!navigator.locks)
    throw Error(local("Browser locking unavailable.", "浏览器不支持安全锁。"));
  return navigator.locks.request(key, () => {
    const raw = localStorage.getItem(key);
    const data = raw === null ? initial() : schema.parse(JSON.parse(raw));
    edit(data);
    localStorage.setItem(key, JSON.stringify(schema.parse(data)));
    window.dispatchEvent(new Event("pa-change"));
  });
}
export function saveProfile(p: Profile, previous?: Profile) {
  return modify(directoryKey, directory, initialDirectory, (d) => {
    const i = d.profiles.findIndex((a) => a.id === p.id);
    if (JSON.stringify(d.profiles[i]) !== JSON.stringify(previous))
      throw stale();
    if (
      d.profiles.some(
        (a) =>
          a.id !== p.id && a.name.toLowerCase() === p.name.trim().toLowerCase(),
      )
    )
      throw Error(local("Choose a unique PA name.", "PA 名称已存在。"));
    if (i === -1) d.profiles.push(p);
    else d.profiles[i] = p;
  });
}
export function canDeleteProfile(profiles: readonly Profile[]): boolean {
  return profiles.length > 1;
}

export function setProfilePaused(id: string, paused: boolean) {
  return modify(directoryKey, directory, initialDirectory, (d) => {
    const target = d.profiles.find((a) => a.id === id);
    if (!target) return;
    if (paused) target.paused = true;
    else delete target.paused;
  });
}

export function purgePaLocalStorage(id: string) {
  const bases = [
    "personal-agent.workspace.1",
    "personal-agent.ui-choices.1",
    "personal-agent.harness.1",
    "personal-agent.reflect.until.1",
    "personal-agent.templates.2",
    "personal-agent.semantic.1",
  ];
  const suffix = id === "default" ? "" : "." + id;
  try {
    if (typeof localStorage !== "undefined") {
      for (const base of bases) {
        localStorage.removeItem(base + suffix);
      }
      localStorage.removeItem("personal-agent.seen." + id);
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem("personal-agent.queue.1" + suffix);
    }
  } catch {
    /* ignore */
  }
}

export function deleteProfile(id: string) {
  return modify(directoryKey, directory, initialDirectory, (d) => {
    if (!canDeleteProfile(d.profiles)) {
      throw Error(
        local(
          "Keep at least one assistant.",
          "至少保留一位助手。",
        ),
      );
    }
    const idx = d.profiles.findIndex((a) => a.id === id);
    if (idx === -1) return;
    d.profiles.splice(idx, 1);
  });
}
export function share(
  key: keyof Directory["shared"],
  value: string,
  previous?: string,
) {
  return modify(directoryKey, directory, initialDirectory, (d) => {
    if (d.shared[key] !== previous) throw stale();
    if (value.trim()) d.shared[key] = value.trim();
    else delete d.shared[key];
  });
}
