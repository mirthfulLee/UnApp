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
        local("Showcase · Multi-view Compare", "范式演示 · 多视图对比"),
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
            "Lightweight local workspace, classic app layouts, live data binding, progressive generation, and local storage.",
            "轻量本地工作区，经典应用布局 + 实时数据联动 + 渐进式生成 + 本地自动保存。",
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
              "Review daily app layouts and multi-turn conversation context.",
              "评审日常高频应用布局与多轮对话上下文。",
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
              "UnApp builds **8 classic app layouts** tailored to your request in seconds.\n\n> Reuse familiar app ergonomics, break rigid app silos.\n\n- Safe local rendering\n- ==Attachments stay in memory only==",
              "UnApp 按需构建 **8 大经典应用布局**。\n\n> 复用成熟 App 交互体验，打破僵化 App 孤岛。\n\n- 安全本地渲染\n- ==附件仅驻留内存，不写入持久存储==",
            ),
            annotation: local("Key talking point for release notes.", "发布说明核心亮点。"),
          },
          {
            heading: local("2. Confirm Before Saving", "2. 写入前确认流程"),
            level: levels[1] ?? "H2",
            status: statuses[1] ?? "Review",
            tag: tags[2] ?? "Code",
            content: local(
              "All local file exports preview changes first and wait for your confirmation before saving.",
              "所有本地文件导出都会先展示预览，经你确认后才会保存。",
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
            notes: local("Compact layout templates cut response latency.", "精简布局模板显著降低响应延迟。"),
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
            title={local("1. Classic App Layouts", "1. 经典应用布局")}
            tag={local("8 layouts", "8 种布局")}
            desc={local(
              "Generate 8 familiar everyday layouts (Inbox, Board, Compare, Schedule, Document, Chart, Progress, Budget) tailored directly to your request.",
              "按需生成 8 种熟悉的日常应用布局（收件箱、看板、对比、日程时间线、长文档阅读、图表、进度与预算），开箱即用。",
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
            title={local("2. Progressive Generation", "2. 渐进式界面生成")}
            tag={local("Live build", "渐进呈现")}
            desc={local(
              "Watch sections appear progressively as your app builds. Filters and drafts you edit along the way are automatically preserved.",
              "观察界面按模块逐步呈现，生成过程中修改筛选或填写草稿也会自动保留，不会被覆盖。",
            )}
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
                    "Build a Q4 Release Tracker app",
                    "创建一个 Q4 发布追踪应用",
                  ),
                );
              }}
            >
              <Wand2 size={14} />
              {local("Try progressive generation", "体验渐进式生成")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="navigation"
            icon={<Split size={16} />}
            title={local(
              "3. Multi-View, Overlays & Dynamic Analysis",
              "3. 多视图切换与按需动态分析",
            )}
            tag={local("Seamless", "无刷新切换")}
            desc={local(
              "Launch a pre-populated Compare app, open side-by-side comparisons, and expand on-demand analysis right where you need it.",
              "一键打开预置对比视图，体验并排对比与按需展开的动态分析（关闭即自动停止）。",
            )}
          >
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              data-showcase-action="multiview-explore"
              onClick={launchPrepopulatedExplore}
            >
              {local("Launch Compare view", "打开多视图对比演示")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="mcp"
            icon={<Plug size={16} />}
            title={local(
              "4. Connected Services & Instant Revoke",
              "4. 服务连接与随时撤销授权",
            )}
            tag={local("Controlled", "受控访问")}
            desc={local(
              "Load local workspace files or GitHub Issues/PRs directly into familiar views. Revoking access immediately clears loaded data.",
              "将本地工作区文件或 GitHub Issue/PR 直接加载到熟悉的应用视图中，随时撤销授权并立即清空数据。",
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
              {local("Manage connections", "管理服务连接")}
            </button>
          </ShowcaseCard>

          <ShowcaseCard
            step="core"
            icon={<Database size={16} />}
            title={local(
              "5. Pin Apps & Local Auto-Save",
              "5. 固定常用应用与本地自动保存",
            )}
            tag={
              storageState.mode === "server"
                ? local("Saved locally", "本地自动保存")
                : local("Browser", "浏览器")
            }
            desc={local(
              `Pin any view as a reusable app saved locally on your device. Active extensions: ${extText}.`,
              `将任意视图固定为个人常用应用并自动保存在本机。当前已加载扩展：${extText}。`,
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
