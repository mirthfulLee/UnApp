import { english } from "./catalog.ts";

export const languageKey = "personal-agent.language.1";
export type Language = "en" | "zh";

function read(): Language {
  if (
    typeof window === "undefined" &&
    typeof process !== "undefined" &&
    process.env.UNAPP_LANGUAGE === "zh"
  )
    return "zh";
  try {
    return localStorage.getItem(languageKey) === "zh" ? "zh" : "en";
  } catch {
    return "en";
  }
}

export let lang: Language = read();
export let locale = lang === "zh" ? "zh-CN" : "en-US";

const listeners = new Set<() => void>();

export function getLanguage(): Language {
  return lang;
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const local = (en: string, zh: string) => (lang === "zh" ? zh : en);

// Existing Chinese domain identifiers remain stable. Only presentation calls use the catalogue.
export const tr = (key: string) =>
  lang === "zh" || !Object.hasOwn(english, key) ? key : english[key];

function applyDocumentLanguage() {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.title = local("Personal Agent · Workspace", "Personal Agent · 个人任务空间");
  }
}

export function chooseLanguage(value: string) {
  if (value === lang || !["en", "zh"].includes(value)) return;
  try {
    localStorage.setItem(languageKey, value);
    lang = value as Language;
    locale = lang === "zh" ? "zh-CN" : "en-US";
    applyDocumentLanguage();
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* ignore subscriber error */
      }
    }
  } catch {
    if (typeof window !== "undefined") {
      window.alert(local("Language could not be saved.", "无法保存语言设置。"));
    }
  }
}

applyDocumentLanguage();
