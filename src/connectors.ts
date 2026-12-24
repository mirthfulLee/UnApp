import { lang, local } from "./i18n.ts";
import { openTask, uid, type Workspace } from "./model.ts";
import {
  compile,
  install,
  type Mini,
  type MiniMcpConnector,
  type Row,
  type Spec,
} from "./studio.ts";
import { compileArchetype, makeArchetypeSelection } from "./ui/archetypes.ts";
import { hydrateMiniMcpDataset } from "./data/store.ts";
import { callMcpTool, ensureMcpReadGrant } from "./mcpClient.ts";
import type { Output } from "./services/contracts.ts";
import type { DatasetSource } from "./ui/datasets.ts";
import type { ServiceCapability } from "./ui/protocol.ts";
import type { Update } from "./ui.tsx";

const opt = (spec: Spec, fieldId: string, index = 0) => {
  const f = spec.fields.find((item) => item.id === fieldId);
  return f?.options[index] ?? f?.options[0] ?? "";
};

const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;

export function mapLocalFilesToInboxRows(
  listData: Output<"list_files">,
  summaryData: Output<"workspace_summary"> | undefined,
  spec: Spec,
): Row[] {
  const seen = new Set<string>();
  const merged: Array<{
    path: string;
    size: number;
    ext: string;
    modifiedAt: string;
  }> = [];
  for (const item of listData.items) {
    if (item.kind !== "file") continue;
    seen.add(item.path);
    merged.push({
      path: item.path,
      size: item.size,
      ext: item.ext,
      modifiedAt: item.modifiedAt,
    });
  }
  for (const file of summaryData?.recentFiles ?? []) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    const ext = file.path.includes(".")
      ? "." + file.path.split(".").pop()!.toLowerCase()
      : "(none)";
    merged.push({
      path: file.path,
      size: file.size,
      ext,
      modifiedAt: file.modifiedAt,
    });
  }
  merged.sort((a, b) => a.path.localeCompare(b.path));

  const modeLabel =
    listData.mode === "custom"
      ? local("Custom root", "自定义目录")
      : local("Sample workspace", "内置样例目录");
  const hint = local(
    "Use Read excerpt to inspect safely.",
    "点击「读取摘录」安全查看文件内容。",
  );
  return merged.map((file) => {
    const isCode = /\.(ts|tsx|js|mjs|json|css|py|go|rs)$/i.test(file.path);
    const isReadme = /readme|roadmap|checklist/i.test(file.path);
    const dirPart = file.path.includes("/")
      ? file.path.slice(0, file.path.lastIndexOf("/"))
      : listData.rootLabel;
    return {
      id: `lf-${file.path.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
      values: {
        subject: file.path,
        sender: `${dirPart} (${file.ext})`,
        status: opt(spec, "status", isReadme ? 0 : 1),
        category: opt(spec, "category", isCode ? 0 : isReadme ? 2 : 3),
        priority: opt(spec, "priority", isReadme ? 0 : isCode ? 1 : 2),
        received: file.modifiedAt.slice(0, 10),
        summary: `${formatBytes(file.size)} · ${modeLabel} · ${hint}`,
      },
    };
  });
}

export function mapGitHubIssuesToInboxRows(
  data: Output<"list_issues">,
  spec: Spec,
): Row[] {
  return data.items.map((item) => {
    const hasHigh = item.labels.some((l) => /high|p0|security|bug/i.test(l));
    const hasReview = item.labels.some((l) => /review|security|mcp/i.test(l));
    const labelText = item.labels.length ? ` [${item.labels.join(", ")}]` : "";
    return {
      id: `gh-issue-${item.number}`,
      values: {
        subject: `#${item.number} ${item.title}`,
        sender: `${data.repo} · @${item.author}`,
        status: opt(spec, "status", item.state === "closed" ? 2 : 0),
        category: opt(spec, "category", hasReview ? 0 : 3),
        priority: opt(spec, "priority", hasHigh ? 0 : item.comments >= 4 ? 1 : 2),
        received: item.updatedAt.slice(0, 10),
        summary: `${item.summary}${labelText} (${item.comments} ${local("comments", "条评论")})`,
      },
    };
  });
}

export function mapGitHubPrsToBoardRows(data: Output<"list_prs">, spec: Spec): Row[] {
  return data.items.map((pr) => {
    const hasHigh = pr.labels.some((l) => /high|security|mcp|p0/i.test(l));
    return {
      id: `gh-pr-${pr.number}`,
      values: {
        title: `#${pr.number} ${pr.title}`,
        status: opt(spec, "status", pr.state === "closed" ? 3 : pr.draft ? 0 : 2),
        priority: opt(spec, "priority", hasHigh ? 0 : pr.draft ? 2 : 1),
        owner: opt(spec, "owner", 1),
        due: pr.updatedAt.slice(0, 10),
        points: hasHigh ? "3" : pr.draft ? "2" : "1",
        notes: `${pr.head} → ${pr.base} · @${pr.author} · ${pr.summary}`,
      },
    };
  });
}

function hydrateConnectorTask(
  update: Update,
  opts: {
    existingTaskId?: string;
    archetypeId: "inbox" | "board";
    preset: "github" | "issues" | "general";
    title: string;
    sourceLabel: string;
    datasetId: DatasetSource;
    capability: ServiceCapability;
    schemaKind: "workspaceFiles" | "githubItems";
    readKey: string;
    connector: MiniMcpConnector;
    buildRows: (spec: Spec) => Row[];
  },
) {
  update((s: Workspace) => {
    const existing = opts.existingTaskId
      ? s.tasks.find(
          (t): t is Mini =>
            t.kind === "mini" && t.id === opts.existingTaskId && !t.archived,
        )
      : s.tasks.find(
          (t): t is Mini =>
            t.kind === "mini" &&
            !t.archived &&
            t.mcpConnector?.datasetId === opts.datasetId,
        );
    let task: Mini;
    let spec: Spec;
    if (existing) {
      task = existing;
      spec = existing.surface[1].updateComponents.components[0].spec;
      openTask(s, existing.id);
    } else {
      const compiled = compileArchetype(
        makeArchetypeSelection({
          id: opts.archetypeId,
          title: opts.title,
          params: { preset: opts.preset },
        }),
        lang,
      );
      const taskId = uid();
      install(s, compiled.spec, opts.sourceLabel, undefined, opts.title, "demo", taskId);
      task = s.tasks.find((t): t is Mini => t.kind === "mini" && t.id === taskId)!;
      task.archetype = { id: compiled.id, version: compiled.version };
      task.surface = compile(task.id, compiled.spec);
      spec = compiled.spec;
    }
    task.mcpConnector = opts.connector;
    hydrateMiniMcpDataset(task, {
      datasetId: opts.datasetId,
      source: opts.datasetId,
      capability: opts.capability,
      rows: opts.buildRows(spec),
      readKey: opts.readKey,
      schemaKind: opts.schemaKind,
    });
  });
}

export async function launchLocalFilesInbox(
  update: Update,
  opts: { dir?: string; existingTaskId?: string } = {},
) {
  await ensureMcpReadGrant("local-files");
  const listRes = await callMcpTool("list_files", {
    ...(opts.dir ? { dir: opts.dir } : {}),
    maxEntries: 60,
  });
  const summaryRes = await callMcpTool("workspace_summary", {}).catch(() => undefined);
  const datasetId = "mcp:local-files:list_files" as const;
  hydrateConnectorTask(update, {
    existingTaskId: opts.existingTaskId,
    archetypeId: "inbox",
    preset: "general",
    title: local("Workspace Files", "工作区文件"),
    sourceLabel: "MCP · local-files",
    datasetId,
    capability: "local-files",
    schemaKind: "workspaceFiles",
    readKey: JSON.stringify(["local-files", "list_files", opts.dir ?? "."]),
    connector: {
      service: "local-files",
      tool: "list_files",
      datasetId,
      mode: listRes.mode,
      dir: listRes.dir,
      rootLabel: listRes.rootLabel,
    },
    buildRows: (spec) => mapLocalFilesToInboxRows(listRes, summaryRes, spec),
  });
}

type GitHubLaunchOpts = {
  repo?: string;
  mode?: "mock" | "live";
  state?: "open" | "closed" | "all";
  existingTaskId?: string;
};

export async function launchGitHubIssuesInbox(
  update: Update,
  opts: GitHubLaunchOpts = {},
) {
  const repo = opts.repo?.trim() || "unapp-dev/unapp";
  const mode = opts.mode ?? "mock";
  const state = opts.state ?? "all";
  await ensureMcpReadGrant("github");
  const res = await callMcpTool("list_issues", {
    repo,
    state,
    limit: 15,
    mode,
  });
  const datasetId = "mcp:github:list_issues" as const;
  hydrateConnectorTask(update, {
    existingTaskId: opts.existingTaskId,
    archetypeId: "inbox",
    preset: "github",
    title: local("GitHub Issues", "GitHub Issue 分诊"),
    sourceLabel: "MCP · github",
    datasetId,
    capability: "github",
    schemaKind: "githubItems",
    readKey: JSON.stringify(["github", "list_issues", repo, mode, state]),
    connector: {
      service: "github",
      tool: "list_issues",
      datasetId,
      mode: res.mode,
      repo: res.repo,
      authenticated: res.authenticated,
    },
    buildRows: (spec) => mapGitHubIssuesToInboxRows(res, spec),
  });
}

export async function launchGitHubPrBoard(update: Update, opts: GitHubLaunchOpts = {}) {
  const repo = opts.repo?.trim() || "unapp-dev/unapp";
  const mode = opts.mode ?? "mock";
  const state = opts.state ?? "all";
  await ensureMcpReadGrant("github");
  const res = await callMcpTool("list_prs", { repo, state, limit: 15, mode });
  const datasetId = "mcp:github:list_prs" as const;
  hydrateConnectorTask(update, {
    existingTaskId: opts.existingTaskId,
    archetypeId: "board",
    preset: "issues",
    title: local("GitHub PR Board", "GitHub PR 看板"),
    sourceLabel: "MCP · github",
    datasetId,
    capability: "github",
    schemaKind: "githubItems",
    readKey: JSON.stringify(["github", "list_prs", repo, mode, state]),
    connector: {
      service: "github",
      tool: "list_prs",
      datasetId,
      mode: res.mode,
      repo: res.repo,
      authenticated: res.authenticated,
    },
    buildRows: (spec) => mapGitHubPrsToBoardRows(res, spec),
  });
}
