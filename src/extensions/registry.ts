import type { Workspace } from "../model.ts";
import type { Mode } from "../protocol.ts";
import type { Lane, Memory } from "../personal.ts";
import type {
  CoreExtension,
  ExtensionId,
  ExtensionSlots,
  HarnessHook,
  PersonalProjection,
  RoutingAdvisor,
} from "./types.ts";

export const DEFAULT_EXTENSION_IDS: readonly ExtensionId[] = [
  "soul",
  "multi-pa",
  "harness-evolution",
];

export class ExtensionRegistry {
  private readonly items = new Map<string, CoreExtension>();
  private _configured = false;

  constructor(initial?: Iterable<CoreExtension>) {
    if (initial !== undefined) {
      this._configured = true;
      for (const ext of initial) this.register(ext);
    }
  }

  get configured(): boolean {
    return this._configured;
  }
  markConfigured(): void {
    this._configured = true;
  }

  register(ext: CoreExtension): this {
    this._configured = true;
    const existing = this.items.get(ext.id);
    if (existing && existing !== ext) existing.onDispose?.();
    this.items.set(ext.id, ext);
    ext.onInit?.();
    return this;
  }

  unregister(id: ExtensionId): boolean {
    const existing = this.items.get(id);
    if (!existing) return false;
    existing.onDispose?.();
    this.items.delete(id);
    return true;
  }

  clear(): void {
    for (const ext of this.items.values()) ext.onDispose?.();
    this.items.clear();
    this._configured = true;
  }

  has = (id: ExtensionId) => this.items.has(id);
  get = (id: ExtensionId) => this.items.get(id);
  list = (): CoreExtension[] => [...this.items.values()];
  ids = (): ExtensionId[] => [...this.items.keys()];
  hasSlot = (slot: keyof ExtensionSlots) =>
    this.list().some((ext) => Boolean(ext.slots?.[slot]));

  private firstDefined<T>(fn: (ext: CoreExtension) => T | undefined): T | undefined {
    for (const ext of this.items.values()) {
      const res = fn(ext);
      if (res !== undefined) return res;
    }
    return undefined;
  }

  projectContext = (state: Workspace, scope: string): PersonalProjection | undefined =>
    this.firstDefined((ext) => ext.projectContext?.(state, scope));
  resolveMemory = (state: Workspace, lane: Lane): Memory | undefined =>
    this.firstDefined((ext) => ext.resolveMemory?.(state, lane));
  resolvePreference = (
    state: Workspace,
    lane: Lane,
    scope: string,
    key: string,
  ): string | undefined =>
    this.firstDefined((ext) => ext.resolvePreference?.(state, lane, scope, key));
  handleFeedback = (
    state: Workspace,
    text: string,
    mode: Mode,
    fresh: boolean,
  ): Workspace | null =>
    this.firstDefined(
      (ext) => ext.handleFeedback?.(state, text, mode, fresh) ?? undefined,
    ) ?? null;
  getRoutingAdvisor = (): RoutingAdvisor | undefined =>
    this.firstDefined((ext) => ext.routingAdvisor);
  getHarness = (): HarnessHook | undefined => this.firstDefined((ext) => ext.harness);
}

export function parseExtensionList(
  raw: string | readonly string[] | null | undefined,
): ExtensionId[] | null {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item).trim().toLowerCase())
      .filter((item) => item.length > 0 && item !== "none");
  }
  const text = String(raw).trim().toLowerCase();
  if (text === "" || text === "none" || text === "0" || text === "false") return [];
  if (text === "all" || text === "default") return [...DEFAULT_EXTENSION_IDS];
  return text
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== "none");
}

export function resolveEnabledExtensionIds(): ExtensionId[] {
  try {
    if (typeof location !== "undefined" && location.search) {
      const params = new URLSearchParams(location.search);
      if (params.has("extensions")) {
        const parsed = parseExtensionList(params.get("extensions"));
        if (parsed !== null) return parsed;
      }
    }
  } catch {
    /* ignore */
  }
  try {
    const g = globalThis as unknown as {
      __UNAPP_EXTENSIONS__?: string | readonly string[];
    };
    const parsed = parseExtensionList(g.__UNAPP_EXTENSIONS__);
    if (parsed !== null) return parsed;
  } catch {
    /* ignore */
  }
  return [...DEFAULT_EXTENSION_IDS];
}

export const extensions = new ExtensionRegistry();
