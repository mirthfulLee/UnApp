import { z } from "zod/v4";
import {
  catalogId,
  catalogVersion,
  serviceCapability,
  steps as step,
  validateFlow,
  type ServiceCapability,
  type Step,
} from "../ui/protocol.ts";

export { catalogId };
export const version = catalogVersion;
export type { Step };

const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const buffer = z.int().min(0).max(90);

export const composeIntent = z.strictObject({
  action: z.literal("compose"),
  title: label,
  steps: z.array(step).min(1).max(5),
  buffer,
});
export type Goal = z.infer<typeof composeIntent>;

export const flowSurface = z.tuple([
  z.strictObject({
    version: z.literal(version),
    createSurface: z.strictObject({
      surfaceId: z.uuid(),
      catalogId: z.literal(catalogId),
    }),
  }),
  z.strictObject({
    version: z.literal(version),
    updateComponents: z.strictObject({
      surfaceId: z.uuid(),
      components: z.tuple(
        [
          z.strictObject({
            id: z.literal("root"),
            component: z.literal("Column"),
            children: z.array(step).min(1).max(5),
          }),
        ],
        z.strictObject({ id: step, component: step }),
      ),
    }),
  }),
]);
export type FlowSurface = z.infer<typeof flowSurface>;

export function validateFlowSurface(
  surfaceId: string,
  bufferMinutes: number,
  rawSurface: unknown,
  invalidMessage = "Invalid flow surface",
) {
  const [start, update] = flowSurface.parse(rawSurface);
  const [root, ...nodes] = update.updateComponents.components;
  if (
    start.createSurface.surfaceId !== surfaceId ||
    update.updateComponents.surfaceId !== surfaceId ||
    nodes.length !== root.children.length ||
    new Set(root.children).size !== nodes.length ||
    nodes.some((n, i) => n.id !== n.component || n.id !== root.children[i]) ||
    root.children.some(
      (n, i) =>
        i > 0 && step.options.indexOf(n) <= step.options.indexOf(root.children[i - 1]),
    ) ||
    (root.children.includes("save") &&
      !(root.children.includes("agenda") && root.children.includes("inbox")))
  )
    throw Error(invalidMessage);
  validateFlow(root.children, bufferMinutes);
  return root.children;
}

export const areas = ["人民广场", "静安寺", "上海站"] as const;
export const places = ["陆家嘴", "外滩", "徐家汇"] as const;
const date = z.iso.date().regex(/^20/);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const event = z
  .strictObject({ title: label, date, start: time, end: time })
  .refine((e) => e.start < e.end);
const invite = z
  .strictObject({
    ...event.shape,
    id: z.uuid(),
    from: label,
    place: z.enum(places),
  })
  .refine((e) => e.start < e.end);
export type Invite = z.infer<typeof invite>;
const route = z.strictObject({
  mode: label,
  minutes: z.int().min(1).max(300),
  detail: label,
});
export type Route = z.infer<typeof route>;
export const trip = z.strictObject({
  origin: z.enum(areas),
  place: z.enum(places),
});
export const entry = z.strictObject({
  invite,
  origin: z.enum(areas),
  route: route.nullable(),
  buffer,
  via: z.enum(["map", "road"]).optional(),
});
export type Entry = z.infer<typeof entry>;

export const service = serviceCapability;
export type Service = ServiceCapability;

const safePath = z.string().trim().min(1).max(260);
const repoName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.-]{1,64}\/[a-zA-Z0-9_.-]{1,100}$/);
const isoStamp = z.string().min(1).max(40);
const ghMode = z.enum(["mock", "live"]);
const ghRepoListInput = z.strictObject({
  repo: repoName,
  state: z.enum(["open", "closed", "all"]).optional(),
  limit: z.int().min(1).max(30).optional(),
  mode: ghMode.optional(),
});
const ghItemShape = {
  number: z.int().positive(),
  title: z.string().min(1).max(200),
  state: z.enum(["open", "closed"]),
  author: z.string().min(1).max(80),
  labels: z.array(z.string().max(50)).max(10),
  updatedAt: isoStamp,
  summary: z.string().max(300),
  url: z.string().min(1).max(320),
};
const routeListOut = z.strictObject({ items: z.array(route).min(1).max(8) });

export const tools = {
  invites: {
    service: "mail",
    input: z.strictObject({ date }),
    output: z.strictObject({ items: z.array(invite).max(30) }),
  },
  events: {
    service: "calendar",
    input: z.strictObject({ date }),
    output: z.strictObject({ items: z.array(event).max(100) }),
  },
  insert: {
    service: "calendar",
    input: entry,
    output: z.strictObject({
      status: z.enum(["saved", "duplicate", "conflict"]),
    }),
  },
  compare: { service: "map", input: trip, output: routeListOut },
  driving: { service: "road", input: trip, output: routeListOut },
  table: {
    service: "files",
    input: z.strictObject({}),
    output: z.strictObject({
      rows: z
        .array(z.tuple([label, label, label]))
        .min(1)
        .max(100),
    }),
  },
  list_files: {
    service: "local-files",
    input: z.strictObject({
      dir: z.string().trim().max(240).optional(),
      maxEntries: z.int().min(1).max(100).optional(),
    }),
    output: z.strictObject({
      rootLabel: z.string().min(1).max(80),
      mode: z.enum(["custom", "sample"]),
      dir: z.string().min(1).max(260),
      items: z
        .array(
          z.strictObject({
            path: safePath,
            name: z.string().min(1).max(140),
            kind: z.enum(["file", "dir"]),
            size: z.int().nonnegative(),
            ext: z.string().min(1).max(24),
            modifiedAt: isoStamp,
          }),
        )
        .max(100),
    }),
  },
  search_text: {
    service: "local-files",
    input: z.strictObject({
      query: z.string().trim().min(1).max(120),
      dir: z.string().trim().max(240).optional(),
      maxMatches: z.int().min(1).max(50).optional(),
    }),
    output: z.strictObject({
      rootLabel: z.string().min(1).max(80),
      query: z.string().min(1).max(120),
      matches: z
        .array(
          z.strictObject({
            path: safePath,
            line: z.int().positive(),
            snippet: z.string().max(240),
          }),
        )
        .max(50),
    }),
  },
  read_excerpt: {
    service: "local-files",
    input: z.strictObject({
      path: safePath,
      startLine: z.int().min(1).max(10000).optional(),
      maxLines: z.int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      path: safePath,
      startLine: z.int().positive(),
      endLine: z.int().positive(),
      totalLines: z.int().nonnegative(),
      truncated: z.boolean(),
      content: z.string().max(18000),
    }),
  },
  workspace_summary: {
    service: "local-files",
    input: z.strictObject({}),
    output: z.strictObject({
      rootLabel: z.string().min(1).max(80),
      mode: z.enum(["custom", "sample"]),
      totalFiles: z.int().nonnegative(),
      totalDirs: z.int().nonnegative(),
      totalBytes: z.int().nonnegative(),
      languages: z
        .array(
          z.strictObject({
            ext: z.string().min(1).max(24),
            count: z.int().positive(),
          }),
        )
        .max(20),
      recentFiles: z
        .array(
          z.strictObject({
            path: safePath,
            size: z.int().nonnegative(),
            modifiedAt: isoStamp,
          }),
        )
        .max(20),
    }),
  },
  append_note: {
    service: "local-files",
    input: z.strictObject({
      path: safePath,
      content: z.string().min(1).max(16000),
      expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
      expectedMtimeMs: z.int().nonnegative().optional(),
    }),
    output: z.strictObject({
      status: z.literal("appended"),
      path: safePath,
      bytesAppended: z.int().positive(),
      totalBytes: z.int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      modifiedAt: isoStamp,
    }),
  },
  create_draft: {
    service: "local-files",
    input: z.strictObject({
      path: safePath,
      content: z.string().min(1).max(32000),
    }),
    output: z.strictObject({
      status: z.literal("created"),
      path: safePath,
      bytes: z.int().positive(),
      modifiedAt: isoStamp,
    }),
  },
  list_issues: {
    service: "github",
    input: ghRepoListInput,
    output: z.strictObject({
      repo: repoName,
      mode: ghMode,
      authenticated: z.boolean(),
      items: z
        .array(
          z.strictObject({
            ...ghItemShape,
            comments: z.int().nonnegative(),
          }),
        )
        .max(30),
    }),
  },
  list_issue_comments: {
    service: "github",
    input: z.strictObject({
      repo: repoName,
      issueNumber: z.int().min(1).max(1_000_000),
      limit: z.int().min(1).max(30).optional(),
      mode: ghMode.optional(),
    }),
    output: z.strictObject({
      repo: repoName,
      issueNumber: z.int().positive(),
      mode: ghMode,
      authenticated: z.boolean(),
      items: z
        .array(
          z.strictObject({
            id: z.int().positive(),
            author: z.string().min(1).max(80),
            body: z.string().max(4000),
            createdAt: isoStamp,
            url: z.string().min(1).max(320),
          }),
        )
        .max(30),
    }),
  },
  comment_issue: {
    service: "github",
    input: z.strictObject({
      repo: repoName,
      issueNumber: z.int().min(1).max(1_000_000),
      body: z.string().trim().min(1).max(4000),
      mode: ghMode.optional(),
    }),
    output: z.strictObject({
      status: z.literal("commented"),
      mode: ghMode,
      repo: repoName,
      issueNumber: z.int().positive(),
      commentId: z.int().positive(),
      author: z.string().min(1).max(80),
      body: z.string().min(1).max(4000),
      createdAt: isoStamp,
      url: z.string().min(1).max(320),
      totalComments: z.int().positive(),
    }),
  },
  list_prs: {
    service: "github",
    input: ghRepoListInput,
    output: z.strictObject({
      repo: repoName,
      mode: ghMode,
      authenticated: z.boolean(),
      items: z
        .array(
          z.strictObject({
            ...ghItemShape,
            draft: z.boolean(),
            head: z.string().min(1).max(100),
            base: z.string().min(1).max(100),
          }),
        )
        .max(30),
    }),
  },
  search_repos: {
    service: "github",
    input: z.strictObject({
      query: z.string().trim().min(1).max(120),
      limit: z.int().min(1).max(20).optional(),
      mode: ghMode.optional(),
    }),
    output: z.strictObject({
      query: z.string().min(1).max(120),
      mode: ghMode,
      authenticated: z.boolean(),
      items: z
        .array(
          z.strictObject({
            fullName: z.string().min(1).max(140),
            description: z.string().max(300),
            language: z.string().min(1).max(50),
            stars: z.int().nonnegative(),
            forks: z.int().nonnegative(),
            openIssues: z.int().nonnegative(),
            updatedAt: isoStamp,
            url: z.string().min(1).max(320),
          }),
        )
        .max(20),
    }),
  },
} as const;
export type Tool = keyof typeof tools;
export const WRITE_TOOLS = new Set<Tool>([
  "insert",
  "append_note",
  "create_draft",
  "comment_issue",
]);
export type WriteTool = "insert" | "append_note" | "create_draft" | "comment_issue";
export type ControlledWriteTool = "append_note" | "create_draft" | "comment_issue";
export type ReadTool = Exclude<Tool, WriteTool>;
export type Output<T extends Tool> = z.infer<(typeof tools)[T]["output"]>;
export type Status = {
  id: Service;
  connected: boolean;
  grant: "none" | "read" | "write";
  names: string[];
  external: boolean;
};

export type ControlledWritePreview =
  | {
      token: string;
      until: number;
      tool: "append_note";
      service: "local-files";
      preview: {
        path: string;
        rootLabel: string;
        currentBytes: number;
        appendBytes: number;
        nextBytes: number;
        previewText: string;
        expectedSha256: string;
        expectedMtimeMs: number;
      };
    }
  | {
      token: string;
      until: number;
      tool: "create_draft";
      service: "local-files";
      preview: {
        path: string;
        rootLabel: string;
        bytes: number;
        previewText: string;
        truncated: boolean;
      };
    }
  | {
      token: string;
      until: number;
      tool: "comment_issue";
      service: "github";
      preview: {
        repo: string;
        issueNumber: number;
        mode: "mock" | "live";
        authenticated: boolean;
        bodyPreview: string;
        bytes: number;
      };
    };
