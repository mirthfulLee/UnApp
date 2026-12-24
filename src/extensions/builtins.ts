import { soulExtension } from "./soul.ts";
import { multiPaExtension } from "./multiPa.ts";
import { harnessEvolutionExtension } from "./harnessEvolution.ts";
import {
  ExtensionRegistry,
  extensions,
  resolveEnabledExtensionIds,
} from "./registry.ts";
import type { CoreExtension, ExtensionId } from "./types.ts";

export const BUILTIN_EXTENSIONS: readonly CoreExtension[] = [
  soulExtension,
  multiPaExtension,
  harnessEvolutionExtension,
];

function builtinById(): Map<string, CoreExtension> {
  return new Map<string, CoreExtension>(
    BUILTIN_EXTENSIONS.map((ext) => [ext.id, ext]),
  );
}

export function createExtensionRegistry(
  selected?: readonly (ExtensionId | CoreExtension)[],
): ExtensionRegistry {
  const registry = new ExtensionRegistry([]);
  const list = selected ?? resolveEnabledExtensionIds();
  const byId = builtinById();
  for (const item of list) {
    if (typeof item === "string") {
      const ext = byId.get(item);
      if (ext) registry.register(ext);
    } else if (item && typeof item === "object") {
      registry.register(item);
    }
  }
  return registry;
}

export function configureExtensions(
  selected: readonly (ExtensionId | CoreExtension)[] | "all" | "none",
): ExtensionRegistry {
  extensions.clear();
  const byId = builtinById();
  const items =
    selected === "none"
      ? []
      : selected === "all"
        ? BUILTIN_EXTENSIONS
        : selected;
  for (const item of items) {
    if (typeof item === "string") {
      const ext = byId.get(item);
      if (ext) extensions.register(ext);
    } else {
      extensions.register(item);
    }
  }
  return extensions;
}

export function initBuiltinExtensions(): ExtensionRegistry {
  if (!extensions.configured) {
    configureExtensions(resolveEnabledExtensionIds());
  }
  return extensions;
}

// Auto-initialize built-in extensions (respecting ?extensions=none / __UNAPP_EXTENSIONS__).
initBuiltinExtensions();
