import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { privateBridge } from "./bridge/preview";

function packageName(id: string): string | null {
  const normalized = id.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/node_modules/");
  if (idx === -1) return null;
  const rest = normalized.slice(idx + "/node_modules/".length);
  const parts = rest.split("/");
  if (parts[0].startsWith("@")) return parts.length > 1 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] || null;
}

const REACT_PKGS = new Set(["react", "react-dom", "scheduler", "tslib"]);
const RADIX_UI_PKGS = new Set([
  "lucide-react",
  "react-remove-scroll",
  "react-remove-scroll-bar",
  "react-style-singleton",
  "aria-hidden",
  "use-callback-ref",
  "use-sidecar",
  "get-nonce",
  "detect-node-es",
]);
const AGUI_PKGS = new Set([
  "rxjs",
  "zod-to-json-schema",
  "fast-json-patch",
  "jsonrepair",
  "uuid",
]);

function manualChunks(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/");
  if (normalized.endsWith("/src/csp.ts")) return "csp";
  if (normalized.endsWith("/src/ui/archetypes.ts")) return "ui-archetypes";
  if (id.includes("commonjsHelpers")) return "vendor-react";
  const pkg = packageName(id);
  if (!pkg) return undefined;
  if (REACT_PKGS.has(pkg)) return "vendor-react";
  if (pkg === "leaflet") return "vendor-leaflet";
  if (pkg === "zod") return "vendor-zod";
  if (pkg === "date-fns") return "vendor-date";
  if (pkg.startsWith("@openuidev/")) return "vendor-openui";
  if (
    pkg.startsWith("@radix-ui/") ||
    pkg.startsWith("@floating-ui/") ||
    RADIX_UI_PKGS.has(pkg)
  ) {
    return "vendor-radix";
  }
  if (pkg.startsWith("@ag-ui/") || pkg.startsWith("@bufbuild/") || AGUI_PKGS.has(pkg)) {
    return "vendor-agui";
  }
  return undefined;
}

const bindHost = process.env.UNAPP_BIND_HOST?.trim() || "127.0.0.1";

export default defineConfig({
  plugins: [react(), privateBridge],
  server: { host: bindHost },
  build: {
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
  },
  preview: {
    host: bindHost,
    allowedHosts: [".local", ".ts.net"],
    cors: false,
    headers: {
      "Content-Security-Policy":
        "default-src 'self'; connect-src 'self' http: https:; img-src 'self' data: blob: https://tile.openstreetmap.de; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      "Referrer-Policy": "no-referrer",
    },
  },
});
