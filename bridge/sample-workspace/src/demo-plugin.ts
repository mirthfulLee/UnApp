// Sample read-only file inside bridge/sample-workspace
export const connectorManifest = {
  id: "local-files",
  mode: "read-only",
  tools: ["list_files", "search_text", "read_excerpt", "workspace_summary"],
  protections: ["realpath", "no-traversal", "no-symlink-escape", "sensitive-denylist"],
} as const;
