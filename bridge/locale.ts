import { AsyncLocalStorage } from "node:async_hooks";
import { lang, type Language } from "../src/i18n.ts";
import { english } from "../src/catalog.ts";
export const languages = new AsyncLocalStorage<Language>();
export const requestLanguage = () => languages.getStore() ?? lang;
export const say = (id: string) => (requestLanguage() === "zh" ? id : (english[id] ?? id));
