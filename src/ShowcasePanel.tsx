import { useState, type ReactNode } from "react";
import {
  Database,
  FolderSearch,
  GitBranch,
  Layers,
  Pin,
  Plug,
  Sparkles,
  Split,
  Wand2,
  Zap,
} from "lucide-react";
import { lang, local } from "./i18n.ts";
import { iso, openTask, uid, type Task, type Workspace } from "./model.ts";
import { isTestDemoUiEnabled } from "./protocol.ts";
import { openHome } from "./workspace.ts";
import { compile, install, saveRow, type Mini } from "./studio.ts";
import { compileArchetype, makeArchetypeSelection } from "./ui/archetypes.ts";
import { defaultNavigationForArchetype } from "./ui/navigation.ts";
import { Modal, type Update } from "./ui.tsx";
import type { StorageControllerState } from "./storage/index.ts";

function ShowcaseCard({
  step,
  icon,
  title,
  tag,
  desc,
  children,
  note,
}: {
  step: string;
  icon: ReactNode;
  title: string;
  tag: string;
  desc: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <section className="showcaseCard" data-showcase-step={step}>
      <header>
        {icon}
        <h3>{title}</h3>
        <span className="showcaseTag">{tag}</span>
      </header>
      <p>{desc}</p>
      <div className="showcaseBtns">{children}</div>
      {note && (
        <small role="status" className="showcaseNote">
          {note}
        </small>
      )}
    </section>
  );
}

export function ShowcasePanel({
  close,
  task,
  busy,
  extensionsIds,
  storageState,
  onEnableSqlite,
  onRunPrompt,
  onRunDemoStream,
  onOpenServices,
  onOpenPin,
  update,
}: {
  close: () => void;
  task?: Task;
  busy: boolean;
  extensionsIds: string[];
  storageState: StorageControllerState;
  onEnableSqlite: () => Promise<boolean>;
  onRunPrompt: (prompt: string) => void;
  onRunDemoStream: (prompt: string) => void;
  onOpenServices: () => void;
  onOpenPin: () => void;
  update: Update;
}) {
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const [sqliteMsg, setSqliteMsg] = useState("");

  async function runConnector(key: string, fn: () => Promise<void>) {
    setLoading(key);
    setError("");
    try {
      await fn();
      close();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Showcase action failed.", "演示启动失败。"),
      );
    } finally {
      setLoading("");
    }
  }

  function runArchetype(prompt: string) {
    close();
    update(openHome);
    onRunPrompt(prompt);
  }

  function launchPrepopulatedExplore() {
    const selection = makeArchetypeSelection({
      id: "explore",
      title: local("Runtime Compare", "运行时方案对比"),
      params: { preset: "oss" },
    });
    const compiled = compileArchetype(selection, lang);
    const opts = (id: string) =>
      compiled.spec.fields.find((f) => f.id === id)?.options ?? [];
    const [statuses, categories] = [opts("status"), opts("category")];
    const taskId = uid();
    update((s: Workspace) => {
      install(
        s,
        compiled.spec,
        local("Showcase · W5 Explore", "范式演示 · W5 多视图对比"),
        undefined,
        selection.title ?? "Runtime Compare",
        "demo",
        taskId,
      );
      const created = s.tasks.find(
        (t): t is Mini => t.kind === "mini" && t.id === taskId,
      )!;
      created.archetype = { id: compiled.id, version: compiled.version };
      created.surface = compile(created.id, compiled.spec);
      const samples = [
        [
          "UnApp Core (MIT)",
          categories[0] ?? "Framework",
          statuses[0] ?? "Shortlist",
          "0",
          "96",
          local(
            "1.3 MB bundle, classic archetypes, Dataset separation, streaming Op Patch, SQLite.",
            "1.3 MB 轻量产物，经典骨架 + 数据视图分离 + 流式 Op Patch + SQLite。",
          ),
        ],
        [
          "Monolithic SaaS App",
          categories[3] ?? "Platform",
          statuses[1] ?? "Candidate",
          "290",
          "72",
          local(
            "Rigid siloed views, fixed schemas, high recurring seat cost.",
            "孤岛化固定视图，字段不可塑性扩展，订阅成本高。",
          ),
        ],
        [
          "Full-Codegen Prompt UI",
          categories[2] ?? "Tool",
          statuses[1] ?? "Candidate",
          "120",
          "81",
          local(
            "Re-generates full layout from scratch on every turn; higher token latency.",
            "每轮从零生成完整界面，Token 开销与延迟较高。",
          ),
        ],
      ] as const;
      for (const [name, category, status, price, score, notes] of samples)
        saveRow(created, { name, category, status, price, score, notes });
      openTask(s, created.id);
    });
    close();
  }

  function launchPrepopulatedDaily(kind: "schedule" | "doc" | "chart") {
    const preset =
      kind === "schedule" ? "weekly" : kind === "doc" ? "markdown" : "kpi";
    const title =
      kind === "schedule"
        ? local("Weekly Timeline", "周日程时间线")
        : kind === "doc"
          ? local("UnApp Design Brief", "UnApp 设计文档")
          : local("Q4 Growth KPIs", "Q4 核心指标趋势");
    const selection = makeArchetypeSelection({
      id: kind,
      title,
      params: { preset },
    });
    const compiled = compileArchetype(selection, lang);
    const opts = (id: string) =>
      compiled.spec.fields.find((f) => f.id === id)?.options ?? [];
    const taskId = uid();
    update((s: Workspace) => {
      install(
        s,
        compiled.spec,
        local(`Showcase · ${kind}`, `范式演示 · ${kind}`),
        undefined,
        title,
        "demo",
        taskId,
      );
      const created = s.tasks.find(
        (t): t is Mini => t.kind === "mini" && t.id === taskId,
      )!;
      created.archetype = { id: compiled.id, version: compiled.version };
      created.navigation = defaultNavigationForArchetype(
        compiled.id,
        compiled.spec,
        lang,
      );
      created.surface = compile(created.id, compiled.spec);
      const today = iso();
      const tomorrowDate = new Date(Date.now() + 86400_000);
      const tomorrow = iso(tomorrowDate);

      if (kind === "schedule") {
        created.month = "";
        const [statuses, cats] = [opts("status"), opts("category")];
        const rows = [
          {
            title: local("Architecture Sync", "架构同步评审"),
            date: today,
            time: "09:30-10:30",
            status: statuses[0] ?? "In Progress",
            category: cats[0] ?? "Meeting",
            attendees: "Lin, Alex, Maya",
            notes: local(
              "Review W11 daily archetypes and active surface context caps.",
              "评审 W11 日常高频骨架与多轮上下文裁剪边界。",
            ),
          },
          {
            title: local("Security Audit Prep", "安全红线复核"),
            date: today,
            time: "10:00-11:00",
            status: statuses[2] ?? "Conflict",
            category: cats[1] ?? "Milestone",
            attendees: "Alex, SecOps",
            notes: local(
              "Overlaps with Architecture Sync — suggest shifting to 11:00.",
              "与架构同步评审时间冲突，建议顺延至 11:00。",
            ),
          },
          {
            title: local("Deep Focus: SVG Charts", "深度专注：纯 SVG 图表"),
            date: tomorrow,
            time: "14:00-16:00",
            status: statuses[1] ?? "Upcoming",
            category: cats[2] ?? "Focus",
            attendees: local("Solo", "个人专注"),
            notes: local(
              "Zero external charting dependencies; verify mobile zero overflow.",
              "零外部图表库实现，验证移动端零横向溢出。",
            ),
          },
        ];
        for (const r of rows) saveRow(created, r);
      } else if (kind === "doc") {
        const [levels, statuses, tags] = [opts("level"), opts("status"), opts("tag")];
        const rows = [
          {
            heading: local("1. Executive Summary", "1. 架构概览"),
            level: levels[0] ?? "H1",
            status: statuses[2] ?? "Pinned",
            tag: tags[0] ?? "Overview",
            content: local(
              "UnApp compiles **8 classic archetypes** via compact `Archetype + Delta` payloads.\n\n> Reuse familiar app ergonomics, break rigid app silos.\n\n- Zero `dangerouslySetInnerHTML`\n- ==Memory-only attachment handling==",
              "UnApp 通过紧凑的 `Archetype + Delta` 协议编译 **8 大经典骨架**。\n\n> 复用成熟 App 交互骨架，打破僵化 App 孤岛。\n\n- 零 `dangerouslySetInnerHTML`\n- ==附件仅驻留内存，零持久化污染==",
            ),
            annotation: local("Key talking point for release notes.", "发布说明核心亮点。"),
          },
          {
            heading: local("2. Controlled Export Flow", "2. 两阶段受控导出"),
            level: levels[1] ?? "H2",
            status: statuses[1] ?? "Review",
            tag: tags[2] ?? "Code",
            content: local(
              "All writes flow through `local-files` host confirmation:\n\n```ts\nconst preview = await previewMcpWrite('create_draft', { path, content });\nawait confirmMcpWrite('create_draft', preview.token);\n```",
              "所有本地文件写入严格经过 `local-files` 宿主两阶段确认：\n\n```ts\nconst preview = await previewMcpWrite('create_draft', { path, content });\nawait confirmMcpWrite('create_draft', preview.token);\n```",
            ),
            annotation: "",
          },
        ];
        for (const r of rows) saveRow(created, r);
      } else {
        const [cats, statuses] = [opts("category"), opts("status")];
        const rows = [
          {
            label: local("W1 Activation", "W1 激活率"),
            category: cats[0] ?? "Growth",
            period: "W1",
            value: "420",
            target: "400",
            status: statuses[0] ?? "On Track",
            notes: local("Exceeded weekly onboarding target.", "超出周度激活目标。"),
          },
          {
            label: local("W2 Retention", "W2 留存指标"),
            category: cats[2] ?? "Retention",
            period: "W2",
            value: "510",
            target: "500",
            status: statuses[0] ?? "On Track",
            notes: local("Pinned micro-apps boosted return visits.", "Pin 固定微应用提升回访。"),
          },
          {
            label: local("W3 Revenue", "W3 转化营收"),
            category: cats[1] ?? "Revenue",
            period: "W3",
            value: "365",
            target: "480",
            status: statuses[2] ?? "Alert",
            notes: local("Below target — review checkout drop-off.", "低于目标值，需复盘转化漏斗。"),
          },
          {
            label: local("W4 Efficiency", "W4 响应效率"),
            category: cats[3] ?? "Efficiency",
            period: "W4",
            value: "640",
            target: "600",
            status: statuses[0] ?? "On Track",
            notes: local("L1 Archetype + Delta cut latency.", "L1 骨架压缩显著降低延迟。"),
          },
        ];
        for (const r of rows) saveRow(created, r);
      }
      openTask(s, created.id);
    });
    close();
  }

  const disabled = busy || Boolean(loading);
  const archetypes = [
    [
      "archetype-inbox",
      "Inbox",
      local(
        "Create a GitHub notifications inbox with priority filter",
        "创建一个 GitHub 通知收件箱，加优先级筛选",
      ),
    ],
    [
      "archetype-board",
      "Board",
      local("Create a project board with cards layout", "创建一个项目看板，卡片视图"),
    ],
    [
      "archetype-explore",
      "Explore",
      local("Create an OSS comparison explore board", "创建一个开源项目筛选对比视图"),
    ],
  ] as const;
  const dailyArchetypes = [
    ["archetype-schedule", local("Schedule", "Schedule 日程"), "schedule"],
    ["archetype-doc", local("Doc", "Doc 长文档"), "doc"],
    ["archetype-chart", local("Chart", "Chart 图表"), "chart"],
  ] as const;
  const connectors = [
    {
      key: "local-files",
      action: "mcp-local-files",
      icon: <FolderSearch size={14} />,
      label: local("local-files (Inbox)", "local-files（工作区文件）"),
      run: async () => {
        await (await import("./connectors")).launchLocalFilesInbox(update);
      },
    },
    {
      key: "gh-issues",
      action: "mcp-github-issues",
      icon: <GitBranch size={14} />,
      label: local("GitHub Issues (Inbox)", "GitHub Issues（分诊）"),
      run: async () => {
        await (
          await import("./connectors")
        ).launchGitHubIssuesInbox(update, { mode: "mock" });
      },
    },
    {
      key: "gh-prs",
      action: "mcp-github-prs",
      icon: <GitBranch size={14} />,
      label: local("GitHub PRs (Board)", "GitHub PRs（看板）"),
      run: async () => {
        await (
          await import("./connectors")
        ).launchGitHubPrBoard(update, { mode: "mock" });
      },
    },
  ];
  const extText = extensionsIds.length
    ? extensionsIds.join(", ")
    : local("none (Pure Core)", "无（纯净 Core）");

  return (
    <Modal
      title={local("1-Minute Zero-Config Showcase", "1 分钟零配置范式体验")}
      kind="showcaseModal"
      close={close}
    >
      <div className="showcasePanel" data-showcase-panel="">
        <p className="showcaseIntro">
          {local(
            "Reuse familiar app ergonomics, break rigid app silos. Everything below runs locally with zero API keys or external billing.",
            "复用成熟 App 交互骨架，打破僵化 App 孤岛。以下全部体验均零密钥、零计费、本地即时运行。",
          )}
        </p>
        <div className="showcaseGrid">
          <ShowcaseCard
            step="archetypes"
            icon={<Layers size={16} />}
            title={local("1. Classic Archetypes + Delta", "1. L1 经典骨架 + 局部 Delta")}
            tag="-81.5% payload"
            desc={local(
              "Generate all 8 familiar v1 archetypes (Inbox, Board, Explore, Schedule, Doc, Chart, Progress, Budget) from compact versioned deltas instead of bloated full-page JSON.",
              "通过极简版本化 Delta 生成全部 8 个经典 v1 骨架（收件箱、看板、对比、日程时间线、长文档阅读、纯 SVG 图表、进度与预算），大幅压缩载荷与延迟。",
            )}
          >
            {archetypes.map(([action, label, prompt]) => (
              <button
                key={action}
                type="button"
                className="secondary"
                disabled={disabled}
                data-showcase-action={action}
                onClick={() => runArchetype(prompt)}
              >
                {label}
              </button>
            ))}
            {dailyArchetypes.map(([action, label, kind]) => (
              <button
                key={action}
                type="button"
                className="secondary"
                disabled={disabled}
                data-showcase-action={action}
                onClick={() => launchPrepopulatedDaily(kind)}
              >
                {label}
              </button>
            ))}
          </ShowcaseCard>

          <ShowcaseCard
            step="streaming"
            icon={<Zap size={16} />}
            title={local("2. Streaming Op Patch Growth", "2. W3 流式 Op Patch 渐进生长")}
            tag={isTestDemoUiEnabled() ? "demo-stream" : "Op Stream"}
            desc={
              isTestDemoUiEnabled()
                ? local(
                    "Watch sections stream in op-by-op via offline demo-stream. Edit filters or open a draft mid-stream to verify dirty-state protection.",
                    "使用离线 demo-stream 观察界面按 Op 渐进长出，边长边改筛选/草稿可验证 dirty 保护不被回滚。",
                  )
                : local(
                    "Watch sections stream in op-by-op via /api/intent/stream using your active backend. Edit filters or open a draft mid-stream to verify dirty-state protection.",
                    "通过当前后端的 /api/intent/stream 观察界面按 Op 渐进长出，边长边改筛选/草稿可验证 dirty 保护不被回滚。",
                  )
            }
          >
            <button
              type="button"
              className="primary"
              disabled={disabled}
              data-showcase-action="stream-demo"
              onClick={() => {
                close();
                onRunDemoStream(
                  local(
                    "Build a Q4 Release Stream Tracker app",
                    "创建一个 Q4 发布流式追踪应用",
                  ),
                );
              }}
            >
              <Wand2 size={14} />
              {local("Run live Op Patch stream", "启动流式渐进生长")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="navigation"
            icon={<Split size={16} />}
            title={local(
              "3. Multi-View, Overlays & Dynamic Analysis",
              "3. W5 多视图导航、受控覆盖层与按需动态分析",
            )}
            tag="Zero remount"
            desc={local(
              "Launch a pre-populated Explore app, open Compare view or Compare modal, and expand on-demand dynamic analysis.",
              "一键打开预置对比视图，体验并排对比子视图/弹窗与按需局部流式动态分析（关闭即中止）。",
            )}
          >
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              data-showcase-action="multiview-explore"
              onClick={launchPrepopulatedExplore}
            >
              {local("Launch Explore + Compare demo", "打开多视图对比演示")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="mcp"
            icon={<Plug size={16} />}
            title={local(
              "4. Controlled MCP Connectors & Revoke-to-Clear",
              "4. W6 受控只读 MCP 连接器与撤销即清",
            )}
            tag="Read-only"
            desc={local(
              "Hydrate classic archetypes from real local-files (with symlink/secret guards) or GitHub Issues/PRs via W2 Datasets. Revoking access clears data immediately.",
              "通过 W2 Dataset 将真实 local-files（防路径穿越/符号链接/敏感文件）与 GitHub Issue/PR 注水到经典骨架，撤销授权即刻清空。",
            )}
          >
            {connectors.map((c) => (
              <button
                key={c.key}
                type="button"
                className="secondary"
                disabled={disabled}
                data-showcase-action={c.action}
                onClick={() => void runConnector(c.key, c.run)}
              >
                {c.icon}
                {loading === c.key ? local("Loading…", "加载中…") : c.label}
              </button>
            ))}
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => {
                close();
                onOpenServices();
              }}
            >
              {local("MCP Services", "MCP 服务管理")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="core"
            icon={<Database size={16} />}
            title={local(
              "5. Pin Micro-App, SQLite & Pure Core",
              "5. W4 Pin 微应用、SQLite 持久化与纯净 Core",
            )}
            tag={
              storageState.mode === "server"
                ? `SQLite v${storageState.version}`
                : local("Browser", "浏览器")
            }
            desc={local(
              `Pin any view into a durable micro-app backed by loopback SQLite. Active extensions: ${extText}.`,
              `将任意视图固定为个人微应用并由本地 SQLite 持久化。当前已加载扩展：${extText}。`,
            )}
            note={sqliteMsg || undefined}
          >
            <button
              type="button"
              className="secondary"
              disabled={!task || busy}
              data-showcase-action="pin-current"
              onClick={() => {
                close();
                onOpenPin();
              }}
            >
              <Pin size={14} />
              {local("Pin current app", "固定当前应用")}
            </button>
            {storageState.serverAvailable && (
              <button
                type="button"
                className="secondary"
                disabled={busy || storageState.mode === "server"}
                data-showcase-action="enable-sqlite"
                onClick={() =>
                  void onEnableSqlite().then((ok) => {
                    if (ok)
                      setSqliteMsg(
                        local("SQLite persistence active", "SQLite 持久化已启用"),
                      );
                  })
                }
              >
                <Database size={14} />
                {storageState.mode === "server"
                  ? local("SQLite active", "SQLite 已启用")
                  : local("Enable SQLite persistence", "启用 SQLite 持久化")}
              </button>
            )}
            <a
              className="secondary showcaseLink"
              href="/?extensions=none"
              data-showcase-action="pure-core-link"
            >
              <Sparkles size={14} />
              {local("Open ?extensions=none", "打开 ?extensions=none 纯净 Core")}
            </a>
          </ShowcaseCard>
        </div>
        {error && (
          <p className="stMcpError" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
