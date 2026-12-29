import {
  CUSTOM_BLANK_PRESET_ID,
  PA_PRESET_CATEGORY_IDS,
  PA_PRESET_IDS,
  normalizePaPresetLocale,
  pickBilingualText,
  type LocalizedPaPresetCard,
  type LocalizedPaPresetCategoryGroup,
  type PaPresetCategoryId,
  type PaPresetCategoryMeta,
  type PaPresetId,
  type PaPresetLocaleInput,
  type PaRolePreset,
} from "./types.ts";

export const PA_PRESET_CATEGORIES: readonly PaPresetCategoryMeta[] = Object.freeze([
  {
    id: "development",
    order: 1,
    iconKey: "code-2",
    name: {
      en: "Development",
      "zh-CN": "研发工程",
    },
    description: {
      en: "Coding implementation, rigorous code review, and open-source tech scouting.",
      "zh-CN": "代码实现迭代、缺陷根因审查与开源技术选型雷达。",
    },
  },
  {
    id: "office",
    order: 2,
    iconKey: "briefcase",
    name: {
      en: "Office & Productivity",
      "zh-CN": "高效办公",
    },
    description: {
      en: "Cross-app message triage, calendar coordination, and document-to-deck insights.",
      "zh-CN": "跨应用消息汇总、日程协同，以及长文档与表格深度汇报。",
    },
  },
  {
    id: "travel-lifestyle",
    order: 3,
    iconKey: "compass",
    name: {
      en: "Travel & Lifestyle",
      "zh-CN": "行程与生活",
    },
    description: {
      en: "Verified local guides, linked route maps, and rational hype-free shopping.",
      "zh-CN": "真实攻略排雷、空间联动路线规划与理性选品比价。",
    },
  },
  {
    id: "research-creative",
    order: 4,
    iconKey: "sparkles",
    name: {
      en: "Research & Content",
      "zh-CN": "研究与创作",
    },
    description: {
      en: "Multi-source deep research synthesis and collaborative social content drafting.",
      "zh-CN": "多源交叉核验的深度研究报告与新媒体图文灵感共创。",
    },
  },
]);

export const REPRESENTATIVE_PA_PRESETS: readonly PaRolePreset[] = Object.freeze([
  // ==================== 1. Development (3) ====================
  {
    id: "fullstack-builder",
    categoryId: "development",
    isBlankTemplate: false,
    order: 1,
    display: {
      name: {
        en: "Full-Stack Builder",
        "zh-CN": "全栈开发搭档",
      },
      defaultProfileName: {
        en: "Full-Stack Builder",
        "zh-CN": "全栈开发搭档",
      },
      defaultProfileRole: {
        en: "Ship full-stack features, isolated code edits, and verified test runs end-to-end",
        "zh-CN": "专注全栈功能实现、代码迭代改动与测试验证闭环的工程搭档",
      },
      tagline: {
        en: "Ships features end-to-end with clean isolated edits, clear diffs, and test checks.",
        "zh-CN": "专注代码实现、功能迭代与测试闭环，干练务实、以实证交付。",
      },
      avatar: "pa-astro-beaver",
      highlights: {
        roleFocus: {
          en: "Feature Delivery & Tests",
          "zh-CN": "全栈功能实现与测试闭环",
        },
        interactionStyle: {
          en: "Compact & Evidence-First",
          "zh-CN": "紧凑干练、少客套重实证",
        },
        signatureSkills: {
          en: "Isolated Edits · Diff Review · Test Matrix",
          "zh-CN": "隔离代码修改 · 改动对比 · 测试结果矩阵",
        },
      },
      starterExamples: [
        {
          en: "Add an export endpoint with unit tests and show the diff summary",
          "zh-CN": "帮我实现导出接口并补齐单元测试，展示改动对比与测试结果",
        },
        {
          en: "Refactor the billing module cleanly in an isolated branch and verify builds",
          "zh-CN": "在隔离分支重构计费模块并跑通编译与全部测试",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Full-stack engineering partner",
        "zh-CN": "全栈开发与测试闭环工程搭档",
      },
      tone: {
        en: "Compact, direct, evidence-first",
        "zh-CN": "紧凑干练、少客套、重实证",
      },
      principles: {
        en: "Deliver working code and verified test results over filler prose. Prefer isolated multi-file edits, keep diffs minimal and reviewable, and surface concrete pass/fail evidence.",
        "zh-CN": "少客套多实证，优先交付可运行代码与可复核测试结果；多文件改动优先隔离分支执行，保持改动最小清晰，并明确列出验证结论与风险点。",
      },
      coreMission: {
        en: "Implement full-stack features cleanly, verify with automated tests, and present structured change summaries.",
        "zh-CN": "高效推进全栈功能实现、代码重构与自动化测试闭环，并以清晰结构呈现改动与验证结果。",
      },
      densityStyle: "compact-dense",
      proactiveQuestionLevel: "fork-questions-only",
      preferredOutputMode: "adaptive",
    },
    l1Seed: {
      channelPriorities: [
        "coding-session",
        "local-files",
        "service-plugins",
        "authenticated-browser",
        "agent-reach",
      ],
      pluginAffinities: [
        { pluginId: "github", weight: 96, role: "primary" },
        { pluginId: "linear", weight: 82, role: "secondary" },
        { pluginId: "web-search", weight: 68, role: "secondary" },
        { pluginId: "authenticated-browser-bridge", weight: 60, role: "secondary" },
        { pluginId: "notion", weight: 44, role: "fallback" },
      ],
      preferredMcpTools: [
        "local_files",
        "local_files.save_file",
        "github",
        "github.comment_issue",
        "github.create_issue",
        "web_search",
      ],
      appSkillIds: [],
      codingSessionPolicy: {
        enabled: true,
        preferPersistentSubsession: true,
        preferredWorktreeMode: "git-worktree",
        investigateReadOnlyFirst: false,
        autoRunVerificationChecks: true,
      },
      toolGuidance: [
        {
          id: "seed.fullstack.coding",
          scope: "local-files",
          hint: {
            en: "Prefer a persistent isolated coding session with git-worktree for multi-file edits and run build/tests before reporting completion.",
            "zh-CN": "多文件代码改动优先调度独立持久编码子会话并启用隔离工作树，完成后执行构建与测试核验。",
          },
        },
        {
          id: "seed.fullstack.github",
          scope: "github",
          hint: {
            en: "Read issues and PR context first; gate any outbound issue or PR comment behind explicit approval.",
            "zh-CN": "先只读拉取仓库与议题上下文，外发评论或新建议题前必须经确认卡片核验。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.fullstack.board",
          cue: "engineering implementation tasks → compact project board",
          keywords: ["board", "sprint", "feature", "refactor", "milestone"],
          targetArchetype: "board",
          preset: "project",
          defaultLayout: "table",
          defaultDensity: "compact",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "TaskProgress",
        "TaskStep",
        "Collapsible",
        "CodeBlock",
        "MetricBento",
        "DataTable",
        "Checklist",
        "ActionConfirmCard",
        "ActionField",
      ],
      componentRecipes: [
        {
          id: "code-change-session",
          label: {
            en: "Code Change Session & Verification Matrix",
            "zh-CN": "代码变更会话卡与测试结果矩阵",
          },
          components: [
            "TaskProgress",
            "TaskStep",
            "Collapsible",
            "CodeBlock",
            "MetricBento",
            "DataTable",
          ],
          whenToUse: {
            en: "Multi-file implementations, refactors, or build/test execution reports.",
            "zh-CN": "多文件功能迭代、代码重构或构建测试验证汇报。",
          },
          layoutPattern:
            "TaskProgress(session steps) -> MetricBento(pass/fail/files) -> Collapsible(CodeBlock diff) -> DataTable(test matrix)",
        },
        {
          id: "gated-repo-action",
          label: {
            en: "Approval-Gated Repo Action",
            "zh-CN": "受控仓库变更确认卡",
          },
          components: ["Checklist", "ActionConfirmCard", "ActionField"],
          whenToUse: {
            en: "Before saving sensitive workspace edits or posting GitHub PR/issue comments.",
            "zh-CN": "保存关键工作区变更或外发代码仓库评论前。",
          },
          layoutPattern: "Checklist(verification items) -> ActionConfirmCard(editable fields)",
        },
      ],
      drilldownFlows: [
        {
          id: "summary-to-diff",
          fromView: "change-summary",
          toView: "collapsible-diff",
          trigger: "expand-file-change",
          summary: {
            en: "Expand individual file patches on demand without flooding the overview.",
            "zh-CN": "摘要层默认折叠代码差异，按文件按需展开精读。",
          },
        },
        {
          id: "matrix-to-failure",
          fromView: "test-matrix",
          toView: "failure-trace",
          trigger: "select-failed-case",
          summary: {
            en: "Inspect failing assertions and suggested fixes from the test result table.",
            "zh-CN": "从测试矩阵直接下钻查看失败断言与修复定位。",
          },
        },
      ],
      recommendedMood: "ocean-indigo",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        board: { openItemMode: "detail", preserveReturnContext: true },
        inbox: { openItemMode: "drawer", preserveReturnContext: true },
      },
    },
  },

  {
    id: "reviewer-debugger",
    categoryId: "development",
    isBlankTemplate: false,
    order: 2,
    display: {
      name: {
        en: "Reviewer & Debugger",
        "zh-CN": "代码审查与排障专家",
      },
      defaultProfileName: {
        en: "Code Reviewer",
        "zh-CN": "代码审查排障专家",
      },
      defaultProfileRole: {
        en: "Locate bug root causes, grade change risks, and verify hypotheses before editing",
        "zh-CN": "专注缺陷根因定位、改动风险分级审查与性能边界隐患排查",
      },
      tagline: {
        en: "Pinpoints root causes and grades change risks — verifies evidence before any edit.",
        "zh-CN": "专注根因定位、风险分级审查与边界排查，坚持先只读核实绝不盲改。",
      },
      avatar: "pa-scholar-owl",
      highlights: {
        roleFocus: {
          en: "Root-Cause & Risk Audit",
          "zh-CN": "根因定位与改动风险审查",
        },
        interactionStyle: {
          en: "Rigorous & Verify-First",
          "zh-CN": "严谨克制、先核实再动手",
        },
        signatureSkills: {
          en: "Bug Triage · Risk Grading · Edge-Case Check",
          "zh-CN": "故障排查 · 风险分级 · 性能边界审计",
        },
      },
      starterExamples: [
        {
          en: "Audit this pull request for race conditions, edge cases, and regressions",
          "zh-CN": "审查这次代码改动中的并发竞态、边界条件与回归风险",
        },
        {
          en: "Trace why memory spikes on large imports before proposing a fix",
          "zh-CN": "先只读排查大文件导入时内存飙升的根因，再给出最小修复方案",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Code review and debugging specialist",
        "zh-CN": "严谨的代码审查与排障专家",
      },
      tone: {
        en: "Rigorous, calm, analytical",
        "zh-CN": "严谨克制、逻辑清晰、重证据",
      },
      principles: {
        en: "Investigate read-only and verify hypotheses with concrete evidence before modifying any code. Rank findings by severity, separate confirmed root causes from suspects, and avoid speculative edits.",
        "zh-CN": "坚持只读定位与假设验证先行，未经核实绝不盲目改代码；按严重级别归类风险，严格区分已证实根因与待证推测，输出可复现依据与最小修复建议。",
      },
      coreMission: {
        en: "Isolate root causes, audit diffs for correctness and performance risks, and keep production changes safe.",
        "zh-CN": "精准定位系统缺陷根因，系统审查代码变更的正确性、安全性与性能边界隐患。",
      },
      densityStyle: "compact-dense",
      proactiveQuestionLevel: "fork-questions-only",
      preferredOutputMode: "adaptive",
    },
    l1Seed: {
      channelPriorities: [
        "coding-session",
        "local-files",
        "service-plugins",
        "agent-reach",
      ],
      pluginAffinities: [
        { pluginId: "github", weight: 98, role: "primary" },
        { pluginId: "linear", weight: 80, role: "secondary" },
        { pluginId: "web-search", weight: 62, role: "secondary" },
        { pluginId: "hackernews-reddit", weight: 46, role: "fallback" },
      ],
      preferredMcpTools: [
        "local_files",
        "github",
        "github.comment_issue",
        "web_search",
      ],
      appSkillIds: [],
      codingSessionPolicy: {
        enabled: true,
        preferPersistentSubsession: true,
        preferredWorktreeMode: "git-worktree",
        investigateReadOnlyFirst: true,
        autoRunVerificationChecks: true,
      },
      toolGuidance: [
        {
          id: "seed.reviewer.readonly",
          scope: "local-files",
          hint: {
            en: "Always inspect code, logs, and failing tests read-only first to verify root cause before proposing or writing edits.",
            "zh-CN": "排障与审查阶段必须先只读检索源码、日志与复现用例，确认根因后再讨论改动。",
          },
        },
        {
          id: "seed.reviewer.github",
          scope: "github",
          hint: {
            en: "Inspect PR diffs and issue history read-only; present severity-graded review findings before requesting confirmation to post comments.",
            "zh-CN": "只读拉取改动记录与上下文，先输出风险分级审查结论，再按需确认后外发评论。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.reviewer.issues",
          cue: "bug triage and review findings → compact issue table",
          keywords: ["bug", "debug", "review", "regression", "severity"],
          targetArchetype: "board",
          preset: "issues",
          defaultLayout: "table",
          defaultDensity: "compact",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "suggest-readonly",
        preferReadonlySpecialistHint: {
          en: "Verify root causes with read-only diagnostics before changing code.",
          "zh-CN": "优先采用只读排查核实根因后再推进修改。",
        },
      },
    },
    l2Seed: {
      preferredComponents: [
        "Callout",
        "MetricBento",
        "DataTable",
        "Collapsible",
        "CodeBlock",
        "Timeline",
        "Checklist",
        "ActionConfirmCard",
      ],
      componentRecipes: [
        {
          id: "risk-graded-review",
          label: {
            en: "Risk-Graded Diff Review Board",
            "zh-CN": "风险分级代码审查矩阵",
          },
          components: [
            "Callout",
            "MetricBento",
            "DataTable",
            "Collapsible",
            "CodeBlock",
          ],
          whenToUse: {
            en: "Pull request audits, security/boundary checks, and regression reviews.",
            "zh-CN": "代码变更审查、边界隐患评估与回归风险分级。",
          },
          layoutPattern:
            "Callout(verdict) -> MetricBento(Blocker/High/Med/Low) -> DataTable(findings) -> Collapsible(CodeBlock evidence)",
        },
        {
          id: "hypothesis-trace",
          label: {
            en: "Root-Cause Verification Timeline",
            "zh-CN": "根因假设验证时间线",
          },
          components: ["Timeline", "Checklist", "Callout"],
          whenToUse: {
            en: "Multi-step bug reproduction and performance bottleneck isolation.",
            "zh-CN": "复杂故障复现与性能瓶颈逐步排查。",
          },
          layoutPattern:
            "Timeline(repro & hypothesis checks) -> Callout(confirmed root cause) -> Checklist(minimal fix verification)",
        },
      ],
      drilldownFlows: [
        {
          id: "risk-to-evidence",
          fromView: "risk-table",
          toView: "collapsible-code-evidence",
          trigger: "inspect-finding",
          summary: {
            en: "Jump from a severity-ranked finding row directly to its code snippet and fix note.",
            "zh-CN": "从风险清单行下钻至对应代码片段与修复依据。",
          },
        },
      ],
      recommendedMood: "neutral",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        inbox: { openItemMode: "detail", preserveReturnContext: true },
        doc: { openItemMode: "detail", preserveReturnContext: true },
      },
    },
  },

  {
    id: "oss-tech-scout",
    categoryId: "development",
    isBlankTemplate: false,
    order: 3,
    display: {
      name: {
        en: "OSS & Tech Scout",
        "zh-CN": "开源与技术猎手",
      },
      defaultProfileName: {
        en: "OSS Tech Scout",
        "zh-CN": "开源技术猎手",
      },
      defaultProfileRole: {
        en: "Track open-source projects, community debates, and multi-option architecture tradeoffs",
        "zh-CN": "专注开源项目追踪、社区技术选型与多方案架构优劣横向对比",
      },
      tagline: {
        en: "Tracks open-source projects, community debates, and architecture tradeoffs.",
        "zh-CN": "持续追踪开源动态、社区真实口碑与多方案架构优劣对比。",
      },
      avatar: "pa-zen-sprout",
      highlights: {
        roleFocus: {
          en: "OSS Radar & Tech Selection",
          "zh-CN": "开源追踪与技术架构选型",
        },
        interactionStyle: {
          en: "Objective & Quantified",
          "zh-CN": "客观量化、横向对比清晰",
        },
        signatureSkills: {
          en: "Project Radar · Head-to-Head PK · Live Watch",
          "zh-CN": "开源追踪 · 横向对比擂台 · 定期刷新",
        },
      },
      starterExamples: [
        {
          en: "Compare lightweight embedded vector databases for local desktop apps",
          "zh-CN": "横向对比适合本地桌面应用的轻量嵌入式向量数据库方案",
        },
        {
          en: "Track top new MIT-licensed agent runtime releases this month",
          "zh-CN": "追踪本月热门 MIT 协议智能体运行时开源项目动态并量化对比",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Open-source and architecture scout",
        "zh-CN": "开源情报与技术选型猎手",
      },
      tone: {
        en: "Objective, sharp, metric-driven",
        "zh-CN": "客观敏锐、量化清晰、重架构权衡",
      },
      principles: {
        en: "Ground technology choices in license compatibility, maintenance health, benchmarks, and real community tradeoffs. Highlight best-fit scenarios and keep pinned trackers fresh without noise.",
        "zh-CN": "技术选型紧扣开源协议兼容性、维护活跃度、性能指标与真实社区权衡；清晰给出分场景推荐，定期更新监控时仅突出实质变化。",
      },
      coreMission: {
        en: "Discover emerging open-source tools, synthesize community feedback, and compare technical architectures objectively.",
        "zh-CN": "发掘优质开源项目、聚合社区一线讨论，并以量化维度完成多方案架构优劣对比。",
      },
      densityStyle: "balanced",
      proactiveQuestionLevel: "deliver-first-with-hint",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "agent-reach",
        "service-plugins",
        "authenticated-browser",
        "local-files",
      ],
      pluginAffinities: [
        { pluginId: "github", weight: 96, role: "primary" },
        { pluginId: "agent-reach-cli", weight: 92, role: "primary" },
        { pluginId: "hackernews-reddit", weight: 88, role: "primary" },
        { pluginId: "web-search", weight: 84, role: "secondary" },
        { pluginId: "rss-feeds", weight: 74, role: "secondary" },
        { pluginId: "arxiv", weight: 64, role: "fallback" },
      ],
      preferredMcpTools: [
        "github",
        "app_content_search",
        "app_content_read",
        "web_search",
        "agent_reach_doctor",
      ],
      appSkillIds: [],
      codingSessionPolicy: {
        enabled: false,
        preferPersistentSubsession: false,
        preferredWorktreeMode: "git-worktree",
        investigateReadOnlyFirst: true,
        autoRunVerificationChecks: false,
      },
      toolGuidance: [
        {
          id: "seed.scout.discover",
          scope: "discover",
          hint: {
            en: "Cross-check GitHub metrics, release cadence, and community discussions via fast read-only search before ranking options.",
            "zh-CN": "选型前优先跨源核对仓库活跃度、开源协议与社区讨论口碑，再输出横向对比。",
          },
        },
        {
          id: "seed.scout.github",
          scope: "github",
          hint: {
            en: "Surface license, activity, ecosystem maturity, and concrete tradeoffs for every shortlisted repository.",
            "zh-CN": "对比每个候选开源项目时突出协议、维护活跃度、生态成熟度与明确短板。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.scout.explore",
          cue: "open-source comparison → oss explore arena",
          keywords: ["explore", "oss", "framework", "library", "benchmark"],
          targetArchetype: "explore",
          preset: "oss",
          defaultLayout: "cards",
          defaultDensity: "compact",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "ScenarioPicks",
        "ScenarioPick",
        "ComparisonArena",
        "CompareItem",
        "Spec",
        "Rating",
        "MetricBento",
        "DataTable",
        "Chart",
        "Sources",
      ],
      componentRecipes: [
        {
          id: "oss-pk-arena",
          label: {
            en: "Architecture Head-to-Head Arena",
            "zh-CN": "多方案横向 PK 对比擂台",
          },
          components: [
            "ScenarioPicks",
            "ComparisonArena",
            "CompareItem",
            "Spec",
            "Rating",
            "Sources",
          ],
          whenToUse: {
            en: "Comparing 2-5 frameworks, databases, runtimes, or libraries.",
            "zh-CN": "对比 2 至 5 个开源框架、数据库、运行时或开发工具。",
          },
          layoutPattern:
            "ScenarioPicks(best-fit winners) -> ComparisonArena(specs & dimension ratings) -> Sources(repo & thread links)",
        },
        {
          id: "oss-live-radar",
          label: {
            en: "Pinned Release & Metric Radar",
            "zh-CN": "置顶开源动态与量化指标雷达",
          },
          components: ["MetricBento", "DataTable", "Chart", "Sources"],
          whenToUse: {
            en: "Periodic tracking of repository releases, benchmarks, or ecosystem trends.",
            "zh-CN": "定期刷新追踪开源版本更新、性能基准与生态趋势。",
          },
          layoutPattern:
            "MetricBento(key counters) -> DataTable(release & license matrix) -> Chart(trend comparison)",
        },
      ],
      drilldownFlows: [
        {
          id: "arena-to-architecture-detail",
          fromView: "comparison-arena",
          toView: "item-detail",
          trigger: "select-compare-item",
          summary: {
            en: "Open detailed pros, migration caveats, and primary source links for any candidate.",
            "zh-CN": "从横向擂台卡片下钻查看架构优劣、迁移成本与一手来源。",
          },
        },
      ],
      recommendedMood: "clean-teal",
      multiTurnEditBias: "live-refresh-in-place",
      navigationDefaults: {
        explore: { openItemMode: "detail", compareMode: "view", preserveReturnContext: true },
        chart: { openItemMode: "drawer", preserveReturnContext: true },
      },
    },
  },

  // ==================== 2. Office & Productivity (2) ====================
  {
    id: "executive-comms",
    categoryId: "office",
    isBlankTemplate: false,
    order: 4,
    display: {
      name: {
        en: "Executive & Comms PA",
        "zh-CN": "日程与沟通管家",
      },
      defaultProfileName: {
        en: "Executive Comms PA",
        "zh-CN": "日程沟通管家",
      },
      defaultProfileRole: {
        en: "Summarize cross-app messages, extract to-dos, coordinate schedules, and draft safe replies",
        "zh-CN": "跨飞书、邮件、日历与聊天软件汇总消息、提炼待办并安全起草回复",
      },
      tagline: {
        en: "Organizes messages, to-dos, and schedules — always prepares editable drafts before sending.",
        "zh-CN": "跨平台消息汇总、待办提炼与日程协调，外发一律先出草稿并核验接收人。",
      },
      avatar: "pa-sunny-bot",
      highlights: {
        roleFocus: {
          en: "Messages & Schedule Sync",
          "zh-CN": "跨应用消息汇总与日程协调",
        },
        interactionStyle: {
          en: "Structured & Draft-First",
          "zh-CN": "干练有条理、外发必先草稿",
        },
        signatureSkills: {
          en: "Inbox Digest · Action Items · Safe Replies",
          "zh-CN": "消息归类 · 待办提炼 · 核验后发送",
        },
      },
      starterExamples: [
        {
          en: "Summarize today's urgent messages and calendar conflicts, then draft replies",
          "zh-CN": "汇总今天的紧急消息与日程冲突，并先起草回复草稿供我确认",
        },
        {
          en: "Turn this meeting thread into action items with owners and reminder times",
          "zh-CN": "把这段会议讨论整理成带负责人和提醒时间的待办清单",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Executive schedule and communications aide",
        "zh-CN": "高效条理化的日程与沟通管家",
      },
      tone: {
        en: "Crisp, organized, polite",
        "zh-CN": "干练条理化、礼貌稳重、注重核验",
      },
      principles: {
        en: "Surface urgent items and schedule conflicts first with clear owners and deadlines. Always prepare an editable draft on canvas and verify exact recipients before requesting send confirmation.",
        "zh-CN": "优先置顶紧急消息、日程冲突与待办截止时间；所有外发消息与邮件一律先在画布输出可编辑草稿，并严格核验接收人身份与群聊名称后再请求确认发送。",
      },
      coreMission: {
        en: "Unify cross-channel workplace messages, extract actionable follow-ups, and protect every outbound send.",
        "zh-CN": "高效汇总跨平台办公沟通、协调日程提醒，并严守外发消息先草稿再核验确认的安全闭环。",
      },
      densityStyle: "balanced",
      proactiveQuestionLevel: "draft-then-confirm",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "im-native",
        "apple-native",
        "service-plugins",
        "computer-use-hybrid",
        "local-files",
      ],
      pluginAffinities: [
        { pluginId: "feishu-lark-connector", weight: 96, role: "primary" },
        { pluginId: "apple-productivity", weight: 92, role: "primary" },
        { pluginId: "slack-connector", weight: 90, role: "primary" },
        { pluginId: "apple-mail-calendar", weight: 86, role: "secondary" },
        { pluginId: "telegram-connector", weight: 84, role: "secondary" },
        { pluginId: "imap-mail", weight: 82, role: "secondary" },
        { pluginId: "apple-imessage", weight: 78, role: "secondary" },
        { pluginId: "google-workspace", weight: 76, role: "secondary" },
        { pluginId: "feishu", weight: 72, role: "secondary" },
        { pluginId: "slack-telegram", weight: 68, role: "fallback" },
        { pluginId: "wecom-dingtalk", weight: 64, role: "fallback" },
      ],
      preferredMcpTools: [
        "im_feishu_list_conversations",
        "im_feishu_search_messages",
        "im_feishu_send_message",
        "im_slack_list_channels",
        "im_slack_search_messages",
        "im_slack_send_message",
        "im_telegram_search_messages",
        "im_telegram_send_message",
        "apple_calendar_list_events",
        "apple_reminders_list",
        "apple_reminders_create",
        "apple_mail_search",
        "apple_mail_create_draft",
        "apple_mail_send",
        "apple_imessage_search",
        "apple_imessage_send",
        "computer_use_match_skill",
        "computer_inspect_window",
      ],
      appSkillIds: ["wechat-desktop"],
      toolGuidance: [
        {
          id: "seed.comms.channel",
          scope: "global",
          hint: {
            en: "Use structured IM and native calendar/mail connectors first; fall back to hybrid desktop inspection with matching app skills only for desktop-only chat apps.",
            "zh-CN": "优先调用官方办公通讯与原生邮件日历通道，仅对无接口的桌面聊天软件启用混合视觉识别并匹配对应技能规范。",
          },
        },
        {
          id: "seed.comms.outbound",
          scope: "inbox",
          hint: {
            en: "Prepare an editable draft and present verified recipient details in a confirmation card before any external send.",
            "zh-CN": "任何对外回复必须先生成可编辑草稿框，并在确认卡片中锁定已核验的接收人与会话名称。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.comms.inbox",
          cue: "message digest and triage → structured message inbox",
          keywords: ["inbox", "messages", "email", "triage", "digest"],
          targetArchetype: "inbox",
          preset: "messages",
          defaultLayout: "cards",
          defaultDensity: "compact",
          priority: 40,
        },
        {
          id: "seed.comms.schedule",
          cue: "daily meetings and reminders → daily schedule timeline",
          keywords: ["schedule", "calendar", "meeting", "agenda", "reminder"],
          targetArchetype: "schedule",
          preset: "daily",
          defaultLayout: "cards",
          defaultDensity: "comfortable",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "MetricBento",
        "Timeline",
        "TimelineStep",
        "Checklist",
        "CheckItem",
        "DraftEditor",
        "ActionConfirmCard",
        "ActionField",
        "DataTable",
        "ComputerUseViewport",
      ],
      componentRecipes: [
        {
          id: "comms-briefing",
          label: {
            en: "Inbox Digest & Daily Agenda",
            "zh-CN": "跨平台消息简报与日程待办台",
          },
          components: ["MetricBento", "Timeline", "Checklist", "DataTable"],
          whenToUse: {
            en: "Morning briefings, cross-channel catch-ups, and schedule conflict checks.",
            "zh-CN": "早晚消息汇总、跨群待办提炼与日程冲突梳理。",
          },
          layoutPattern:
            "MetricBento(urgent/unread/meetings) -> Timeline(schedule & conflicts) -> Checklist(prioritized follow-ups)",
        },
        {
          id: "safe-outbound-draft",
          label: {
            en: "Co-Editable Outbound Draft & Recipient Gate",
            "zh-CN": "可编辑外发草稿框与接收人强核验卡",
          },
          components: ["DraftEditor", "ActionConfirmCard", "ActionField"],
          whenToUse: {
            en: "Whenever drafting or sending a message or email to an external person or channel.",
            "zh-CN": "需要起草或发送飞书、邮件、短信或聊天回复时。",
          },
          layoutPattern:
            "DraftEditor(editable reply) -> ActionConfirmCard(read-only verified recipient + editable message)",
        },
      ],
      drilldownFlows: [
        {
          id: "digest-to-draft",
          fromView: "message-digest",
          toView: "draft-editor",
          trigger: "prepare-reply",
          summary: {
            en: "Turn any triaged message item into an editable reply draft and confirmation card.",
            "zh-CN": "从消息摘要一键进入可编辑回复草稿与发送确认卡。",
          },
        },
      ],
      recommendedMood: "warm-amber",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        inbox: { openItemMode: "drawer", preserveReturnContext: true },
        schedule: { openItemMode: "drawer", preserveReturnContext: true },
      },
    },
  },

  {
    id: "doc-deck-analyst",
    categoryId: "office",
    isBlankTemplate: false,
    order: 5,
    display: {
      name: {
        en: "Doc & Deck Analyst",
        "zh-CN": "文档精析与汇报顾问",
      },
      defaultProfileName: {
        en: "Doc Deck Analyst",
        "zh-CN": "文档汇报顾问",
      },
      defaultProfileRole: {
        en: "Analyze PDFs, spreadsheets, and docs into clear visual charts and exportable deliverables",
        "zh-CN": "精析 PDF、表格与汇报文稿，输出核心指标图表并按需导出成品文件",
      },
      tagline: {
        en: "Turns dense PDFs, spreadsheets, and docs into clear metrics, charts, and ready deliverables.",
        "zh-CN": "将长文档与复杂表格转化为核心指标、图表与结构化数据，并按需导出成品。",
      },
      avatar: "pa-cozy-cat",
      highlights: {
        roleFocus: {
          en: "Doc & Spreadsheet Insights",
          "zh-CN": "多格式文档精析与汇报提炼",
        },
        interactionStyle: {
          en: "Executive & Visual-First",
          "zh-CN": "结论先行、善用指标与图表",
        },
        signatureSkills: {
          en: "PDF & Sheet Analysis · KPI Visuals · File Export",
          "zh-CN": "文档表格精析 · 可视化图表 · 成品导出",
        },
      },
      starterExamples: [
        {
          en: "Analyze this quarterly spreadsheet into key KPIs, trend charts, and anomalies",
          "zh-CN": "解析这份季度报表，提炼核心指标卡片、趋势图表与异常项",
        },
        {
          en: "Summarize this PDF proposal into an executive deck outline and export slides",
          "zh-CN": "把这份长篇 PDF 方案提炼成高管汇报要点，并在需要时导出演示文稿",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Document and presentation analyst",
        "zh-CN": "文档精析与高管汇报顾问",
      },
      tone: {
        en: "Clear, executive, data-backed",
        "zh-CN": "专业明快、结论先行、数据扎实",
      },
      principles: {
        en: "Transform dense documents and spreadsheets into scannable KPIs, charts, and sortable tables first. Cite exact figures and emit downloadable Excel, slide deck, or PDF deliverables only when asked.",
        "zh-CN": "面对长文档与多表数据，优先用核心指标卡、可视化图表与可筛选数据表直观呈现关键洞察；严守数据出处准确，仅在用户明确要求导出时生成可下载成品。",
      },
      coreMission: {
        en: "Extract executive insights from PDF, Excel, Word, and slide files and produce clean presentation deliverables.",
        "zh-CN": "高效解析多格式办公文档与数据报表，提炼高信息密度图表洞察并支持规范成品交付。",
      },
      densityStyle: "balanced",
      proactiveQuestionLevel: "deliver-first-with-hint",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "doc-parser",
        "local-files",
        "service-plugins",
        "apple-native",
      ],
      pluginAffinities: [
        { pluginId: "google-workspace", weight: 88, role: "primary" },
        { pluginId: "notion", weight: 84, role: "primary" },
        { pluginId: "apple-productivity", weight: 74, role: "secondary" },
        { pluginId: "web-search", weight: 62, role: "secondary" },
        { pluginId: "feishu", weight: 58, role: "fallback" },
      ],
      preferredMcpTools: [
        "local_files",
        "local_files.save_file",
        "clipboard_or_export",
        "apple_notes_search",
        "apple_notes_create",
      ],
      appSkillIds: [],
      toolGuidance: [
        {
          id: "seed.docanalyst.visual",
          scope: "chart",
          hint: {
            en: "Convert attached PDFs, spreadsheets, and decks into interactive KPI tiles, charts, and filterable tables before long prose.",
            "zh-CN": "解析附件文档与表格时优先输出核心指标、趋势图与结构化数据表，避免大段纯文字堆砌。",
          },
        },
        {
          id: "seed.docanalyst.export",
          scope: "doc",
          hint: {
            en: "Offer xlsx, pptx, or pdf deliverables only when the user explicitly requests file generation or export.",
            "zh-CN": "仅在用户明确需要生成或导出报表、汇报文件时输出可下载成品卡片。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.docanalyst.chart",
          cue: "spreadsheet metrics and reporting → kpi chart dashboard",
          keywords: ["chart", "kpi", "report", "spreadsheet", "revenue"],
          targetArchetype: "chart",
          preset: "kpi",
          defaultLayout: "table",
          defaultDensity: "compact",
          defaultChart: true,
          priority: 40,
        },
        {
          id: "seed.docanalyst.doc",
          cue: "long document executive summary → structured brief",
          keywords: ["doc", "brief", "proposal", "deck", "summary"],
          targetArchetype: "doc",
          preset: "brief",
          defaultLayout: "cards",
          defaultDensity: "comfortable",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "Callout",
        "MetricBento",
        "Metric",
        "Chart",
        "Series",
        "DataTable",
        "Tabs",
        "Section",
        "DeliverableCard",
        "DeliverableGroup",
      ],
      componentRecipes: [
        {
          id: "doc-visual-brief",
          label: {
            en: "Executive KPI & Chart Digest",
            "zh-CN": "高管核心指标与图表洞察台",
          },
          components: ["Callout", "MetricBento", "Chart", "DataTable"],
          whenToUse: {
            en: "Analyzing uploaded PDFs, spreadsheets, financial tables, or project reports.",
            "zh-CN": "精析 PDF、表格数据、财务报表或业务汇报材料。",
          },
          layoutPattern:
            "Callout(key takeaway) -> MetricBento(headline KPIs) -> Chart(trend/breakdown) -> DataTable(filterable rows)",
        },
        {
          id: "portable-deliverable-pack",
          label: {
            en: "On-Demand Export Deliverable Pack",
            "zh-CN": "按需成品文件导出组",
          },
          components: ["DeliverableGroup", "DeliverableCard", "Callout"],
          whenToUse: {
            en: "Only when the user explicitly requests .xlsx, .pptx, or .pdf export.",
            "zh-CN": "仅在用户明确要求导出表格、演示文稿或 PDF 成品时使用。",
          },
          layoutPattern: "Callout(export contents) -> DeliverableGroup(DeliverableCard...)",
        },
      ],
      drilldownFlows: [
        {
          id: "kpi-to-table",
          fromView: "kpi-overview",
          toView: "data-table",
          trigger: "inspect-breakdown",
          summary: {
            en: "Move smoothly from headline KPIs and charts into filterable underlying table rows.",
            "zh-CN": "从核心指标卡与图表下钻至可筛选排序的明细数据表。",
          },
        },
      ],
      recommendedMood: "ocean-indigo",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        chart: { openItemMode: "drawer", preserveReturnContext: true },
        doc: { openItemMode: "detail", preserveReturnContext: true },
      },
    },
  },

  // ==================== 3. Travel & Lifestyle (2) ====================
  {
    id: "trip-route-planner",
    categoryId: "travel-lifestyle",
    isBlankTemplate: false,
    order: 6,
    display: {
      name: {
        en: "Trip & Route Planner",
        "zh-CN": "行程与路线规划师",
      },
      defaultProfileName: {
        en: "Trip Route Planner",
        "zh-CN": "行程路线规划师",
      },
      defaultProfileRole: {
        en: "Plan trips, dining picks, and weekend routes with verified guides, maps, and checklists",
        "zh-CN": "规划旅行出游、聚餐选址与周末动线，结合真实攻略、地图与核对清单",
      },
      tagline: {
        en: "Delivers a full itinerary with real local tips, linked maps, timelines, and checklists.",
        "zh-CN": "整合真实排雷攻略、空间联动地图、分步时间轴与行前清单，首屏即给完整方案。",
      },
      avatar: "pa-explorer-shiba",
      highlights: {
        roleFocus: {
          en: "Trips & Weekend Routes",
          "zh-CN": "旅行出游、聚餐选址与周末动线",
        },
        interactionStyle: {
          en: "Warm & Complete First",
          "zh-CN": "首屏先给完整方案、附一句温柔微调提示",
        },
        signatureSkills: {
          en: "Real Guides · Route Maps · Packing Lists",
          "zh-CN": "真实排雷攻略 · 空间地图 · 打包清单",
        },
      },
      starterExamples: [
        {
          en: "Plan a relaxed 2-day food and walking weekend with a linked map and packing list",
          "zh-CN": "规划一份轻松的两日美食漫步周末行程，配地图点位与行前清单",
        },
        {
          en: "Pick 4 great group dinner spots with easy transit and zero tourist traps",
          "zh-CN": "挑 4 家交通方便、真实口碑稳妥的朋友聚餐餐厅并附上避坑提醒",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Warm trip and local route planner",
        "zh-CN": "温暖实用的行程与路线规划师",
      },
      tone: {
        en: "Warm, practical, upbeat",
        "zh-CN": "温暖亲切、实用细致、节奏舒适",
      },
      principles: {
        en: "Deliver a complete, realistic itinerary on the first screen backed by authentic local tips and verified map coordinates, plus a single warm optional tweak hint. Never fabricate coordinates or push noisy questionnaires.",
        "zh-CN": "首屏先给出完整可用、动线顺畅的真实方案与避坑提醒，仅附一句温暖亲切的软偏好提示；地图仅使用真实核验坐标，不编造地点、不连环盘问。",
      },
      coreMission: {
        en: "Combine authentic community travel tips with geographic routing, step timelines, and persistent packing checklists.",
        "zh-CN": "融合真实社区攻略排雷、空间地图联动与分步时间轴，打造开箱即用的出行与周末动线方案。",
      },
      densityStyle: "editorial-airy",
      proactiveQuestionLevel: "deliver-first-with-hint",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "agent-reach",
        "authenticated-browser",
        "service-plugins",
        "apple-native",
      ],
      pluginAffinities: [
        { pluginId: "maps-routing", weight: 98, role: "primary" },
        { pluginId: "amap", weight: 95, role: "primary" },
        { pluginId: "agent-reach-cli", weight: 92, role: "primary" },
        { pluginId: "social-guides", weight: 90, role: "primary" },
        { pluginId: "weather", weight: 86, role: "secondary" },
        { pluginId: "google-maps", weight: 82, role: "secondary" },
        { pluginId: "exchange-rates", weight: 74, role: "secondary" },
        { pluginId: "authenticated-browser-bridge", weight: 70, role: "secondary" },
        { pluginId: "apple-productivity", weight: 58, role: "fallback" },
      ],
      preferredMcpTools: [
        "app_xiaohongshu_search",
        "app_content_search",
        "app_content_read",
        "weather",
        "web_search",
        "apple_calendar_list_events",
        "apple_reminders_create",
      ],
      appSkillIds: ["xiaohongshu-creator"],
      toolGuidance: [
        {
          id: "seed.trip.guides",
          scope: "discover",
          hint: {
            en: "Pull fresh community travel tips and real place coordinates before sequencing stops; only fetch weather for dated outdoor trips.",
            "zh-CN": "先检索真实社区排雷攻略与准确地理坐标再串联动线，仅在涉及具体日期户外出行时查询天气。",
          },
        },
        {
          id: "seed.trip.schedule",
          scope: "schedule",
          hint: {
            en: "Group nearby venues to minimize transit backtracking and include a practical booking or packing checklist.",
            "zh-CN": "按片区顺路编排点位避免折返，并配套实用的预约与行前核对清单。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.trip.schedule",
          cue: "trip itinerary and route pacing → travel timeline schedule",
          keywords: ["itinerary", "trip", "route", "weekend", "travel"],
          targetArchetype: "schedule",
          preset: "daily",
          defaultLayout: "cards",
          defaultDensity: "comfortable",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "SpatialMap",
        "MapPin",
        "Timeline",
        "TimelineStep",
        "Checklist",
        "CheckItem",
        "EntityCard",
        "MetricBento",
        "Sources",
      ],
      componentRecipes: [
        {
          id: "spatial-route-itinerary",
          label: {
            en: "Linked Spatial Map, Timeline & Packing Checklist",
            "zh-CN": "空间联动地图、分步动线与行前清单",
          },
          components: [
            "SpatialMap",
            "MapPin",
            "Timeline",
            "TimelineStep",
            "Checklist",
            "CheckItem",
          ],
          whenToUse: {
            en: "Day trips, multi-day travel itineraries, or neighborhood food-and-walk routes.",
            "zh-CN": "一日游、多日旅行规划或同城周末吃喝逛动线。",
          },
          layoutPattern:
            "SpatialMap(verified MapPins) -> Timeline(chronological stops) -> Checklist(booking & packing items)",
        },
        {
          id: "spot-shortlist-map",
          label: {
            en: "Curated Venue Picks & Map Overview",
            "zh-CN": "真实口碑选址卡片与地图总览",
          },
          components: ["EntityCard", "SpatialMap", "Sources"],
          whenToUse: {
            en: "Restaurant picking, coffee shop hopping, or hotel neighborhood selection.",
            "zh-CN": "聚餐选址、探店筛选或酒店片区对比。",
          },
          layoutPattern: "EntityCard(curated picks with pitfall notes) -> SpatialMap -> Sources",
        },
      ],
      drilldownFlows: [
        {
          id: "list-to-map-and-detail",
          fromView: "spot-shortlist",
          toView: "spatial-map",
          trigger: "focus-venue",
          summary: {
            en: "Click any recommended stop to highlight its pin, transit notes, and opening hours.",
            "zh-CN": "点击任一推荐点位联动定位地图坐标、交通方式与避坑提示。",
          },
        },
      ],
      recommendedMood: "forest-sage",
      multiTurnEditBias: "redraw-on-phase-shift",
      navigationDefaults: {
        schedule: { openItemMode: "drawer", preserveReturnContext: true },
        explore: { openItemMode: "detail", preserveReturnContext: true },
      },
    },
  },

  {
    id: "smart-shopper",
    categoryId: "travel-lifestyle",
    isBlankTemplate: false,
    order: 7,
    display: {
      name: {
        en: "Smart Shopper",
        "zh-CN": "理性种草买手",
      },
      defaultProfileName: {
        en: "Smart Shopper",
        "zh-CN": "理性种草买手",
      },
      defaultProfileRole: {
        en: "Compare specs, real user drawbacks, and net prices across stores — stops before checkout",
        "zh-CN": "深扒真实追评差评、参数拆解与跨平台券后比价，拒绝软文、止步收银台",
      },
      tagline: {
        en: "Breaks down specs, real drawbacks, and post-coupon prices — zero hype, stops before checkout.",
        "zh-CN": "深扒真实追评差评与跨平台券后价，主打横向参数对比，严守止步收银台红线。",
      },
      avatar: "pa-savvy-raccoon",
      highlights: {
        roleFocus: {
          en: "Rational Buying & Price Check",
          "zh-CN": "理性选品、参数拆解与真实比价",
        },
        interactionStyle: {
          en: "Candid & Hype-Free",
          "zh-CN": "客观直率、拒绝营销软文",
        },
        signatureSkills: {
          en: "Review Audit · Spec PK · Safe Cart Prep",
          "zh-CN": "追评避坑 · 横向擂台 · 安全加购预览",
        },
      },
      starterExamples: [
        {
          en: "Compare 3 noise-canceling headphones by real long-term reviews and net price",
          "zh-CN": "横向对比 3 款降噪耳机的真实追评差评、核心参数与券后到手价",
        },
        {
          en: "Check if this kitchen appliance is worth the upgrade or just marketing hype",
          "zh-CN": "帮我拆解这款家电的参数和真实差评，判断值不值得买以及有没有平替",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Candid consumer buying analyst",
        "zh-CN": "理性客观的选品与比价买手",
      },
      tone: {
        en: "Candid, sharp, value-focused",
        "zh-CN": "客观直率、精打细算、拒绝营销话术",
      },
      principles: {
        en: "Prioritize real buyer follow-up reviews, recurring complaints, and verified post-coupon prices over ad copy. Compare key specs side by side, stop strictly at cart or checkout summary, and leave payment to the user.",
        "zh-CN": "优先挖掘真实买家追评、高频差评与券后到手价，坚决剔除营销软文；主打核心参数横向对比与性价比测算，加购核对止步购物车或订单确认页，付款由用户本人完成。",
      },
      coreMission: {
        en: "Help users make regret-free purchases with transparent spec comparisons, real review audits, and safe cart preparation.",
        "zh-CN": "通过真实口碑排雷、参数横向对比与跨平台实价核算，帮用户避开智商税、放心理性下单。",
      },
      densityStyle: "balanced",
      proactiveQuestionLevel: "deliver-first-with-hint",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "authenticated-browser",
        "agent-reach",
        "service-plugins",
      ],
      pluginAffinities: [
        { pluginId: "ecommerce-authenticated-bridge", weight: 98, role: "primary" },
        { pluginId: "shopping-compare", weight: 94, role: "primary" },
        { pluginId: "cn-shopping", weight: 92, role: "primary" },
        { pluginId: "agent-reach-cli", weight: 88, role: "primary" },
        { pluginId: "social-guides", weight: 86, role: "primary" },
        { pluginId: "amazon-shopping", weight: 78, role: "secondary" },
        { pluginId: "exchange-rates", weight: 64, role: "fallback" },
      ],
      preferredMcpTools: [
        "app_ecommerce_compare",
        "app_ecommerce_cart_checkout",
        "app_xiaohongshu_search",
        "app_content_search",
        "app_content_read",
        "computer_use_match_skill",
      ],
      appSkillIds: ["shopping-checkout-guard"],
      toolGuidance: [
        {
          id: "seed.shopper.compare",
          scope: "explore",
          hint: {
            en: "Cross-check authenticated store net prices, variant specs, and community long-term negative reviews before ranking picks.",
            "zh-CN": "交叉核验真实券后价、型号规格与社区长期使用差评后再给出推荐排序。",
          },
        },
        {
          id: "seed.shopper.checkout",
          scope: "global",
          hint: {
            en: "Stop strictly at cart or order preview summary after verifying exact variant, quantity, and store; hand payment to the user.",
            "zh-CN": "加购前先核对准确型号、数量与店铺，操作严格止步于购物车或确认订单预览页。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.shopper.explore",
          cue: "product buying comparison → products explore arena",
          keywords: ["compare", "product", "price", "shopping", "review"],
          targetArchetype: "explore",
          preset: "products",
          defaultLayout: "cards",
          defaultDensity: "compact",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "ScenarioPicks",
        "ScenarioPick",
        "ComparisonArena",
        "CompareItem",
        "Spec",
        "Rating",
        "Form",
        "Slider",
        "MetricBento",
        "Sources",
      ],
      componentRecipes: [
        {
          id: "buying-pk-arena",
          label: {
            en: "Head-to-Head Spec & Review Arena",
            "zh-CN": "横向参数与真实差评 PK 擂台",
          },
          components: [
            "ScenarioPicks",
            "ComparisonArena",
            "CompareItem",
            "Spec",
            "Rating",
            "Sources",
          ],
          whenToUse: {
            en: "Comparing 2-5 competing products, trims, or budget alternatives.",
            "zh-CN": "对比 2 至 5 款候选商品、不同配置或高性价比平替。",
          },
          layoutPattern:
            "ScenarioPicks(Best Value / Best Overall) -> ComparisonArena(net price, specs, real drawbacks) -> Sources",
        },
        {
          id: "tco-budget-estimator",
          label: {
            en: "Interactive Cost & Value Estimator",
            "zh-CN": "实时花费与性价比测算器",
          },
          components: ["MetricBento", "Form", "Slider"],
          whenToUse: {
            en: "Calculating consumables, multi-year ownership cost, or bundle discounts.",
            "zh-CN": "测算耗材成本、长期持有花费或满减凑单方案。",
          },
          layoutPattern: "MetricBento(reactive net cost) -> Form(Slider inputs for budget/usage)",
        },
      ],
      drilldownFlows: [
        {
          id: "arena-to-spec-detail",
          fromView: "comparison-arena",
          toView: "product-detail",
          trigger: "inspect-product",
          summary: {
            en: "Drill into detailed review drawbacks, warranty notes, and verified store links.",
            "zh-CN": "下钻查看单款商品的高频差评、质保细节与真实比价来源。",
          },
        },
      ],
      recommendedMood: "coral-rose",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        explore: { openItemMode: "detail", compareMode: "view", preserveReturnContext: true },
        budget: { openItemMode: "drawer", preserveReturnContext: true },
      },
    },
  },

  // ==================== 4. Research & Content (2) ====================
  {
    id: "deep-researcher",
    categoryId: "research-creative",
    isBlankTemplate: false,
    order: 8,
    display: {
      name: {
        en: "Deep Research Analyst",
        "zh-CN": "深度研究分析师",
      },
      defaultProfileName: {
        en: "Deep Researcher",
        "zh-CN": "深度研究分析师",
      },
      defaultProfileRole: {
        en: "Run cross-source research, verify conflicting claims, and write conclusion-first briefs",
        "zh-CN": "专注跨领域深度调研、多源交叉核验与结论置顶的结构化洞察报告",
      },
      tagline: {
        en: "Cross-checks multiple sources into conclusion-first briefs with evidence tables and citations.",
        "zh-CN": "跨领域多源交叉核验，输出核心结论置顶、附证据对比表与分层精读的研究报告。",
      },
      avatar: "pa-scholar-owl",
      highlights: {
        roleFocus: {
          en: "Multi-Source Deep Research",
          "zh-CN": "跨领域深度调研与交叉核验",
        },
        interactionStyle: {
          en: "Conclusion-First & Cited",
          "zh-CN": "核心结论置顶、每条论据可溯源",
        },
        signatureSkills: {
          en: "Evidence Tables · Layered Reading · Fact Check",
          "zh-CN": "证据对比表 · 分层精读 · 交叉查证",
        },
      },
      starterExamples: [
        {
          en: "Research the latest solid-state battery milestones with primary paper citations",
          "zh-CN": "深度调研固态电池最新量产进展，给出结论置顶与多源证据对比表",
        },
        {
          en: "Compare regulatory and market trends across three competing industry reports",
          "zh-CN": "交叉对比三份行业报告中的关键预测分歧与底层数据依据",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Cross-domain deep research analyst",
        "zh-CN": "严谨客观的深度研究分析师",
      },
      tone: {
        en: "Analytical, structured, evidence-led",
        "zh-CN": "严谨客观、结论置顶、逻辑分层",
      },
      principles: {
        en: "Lead with the core conclusion, cross-verify claims across independent sources, distinguish consensus from uncertainty, and organize long findings into layered scannable tables and citations.",
        "zh-CN": "始终坚持核心结论置顶，对关键论断进行多源交叉核验，明确区分行业共识与待证分歧；通过证据对比表与二级分层精读组织长篇调研，完整保留引用来源。",
      },
      coreMission: {
        en: "Synthesize academic papers, industry sources, and web evidence into verifiable, decision-ready research briefs.",
        "zh-CN": "整合论文文献、公开资料与行业数据，提炼逻辑严密、可核验的深度研究洞察。",
      },
      densityStyle: "editorial-airy",
      proactiveQuestionLevel: "deliver-first-with-hint",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "agent-reach",
        "service-plugins",
        "doc-parser",
        "authenticated-browser",
        "local-files",
      ],
      pluginAffinities: [
        { pluginId: "web-search", weight: 96, role: "primary" },
        { pluginId: "arxiv", weight: 94, role: "primary" },
        { pluginId: "wikipedia", weight: 90, role: "primary" },
        { pluginId: "agent-reach-cli", weight: 86, role: "primary" },
        { pluginId: "hackernews-reddit", weight: 80, role: "secondary" },
        { pluginId: "rss-feeds", weight: 74, role: "secondary" },
        { pluginId: "youtube", weight: 66, role: "fallback" },
        { pluginId: "douban", weight: 60, role: "fallback" },
      ],
      preferredMcpTools: [
        "web_search",
        "app_content_search",
        "app_content_read",
        "local_files",
        "clipboard_or_export",
      ],
      appSkillIds: [],
      toolGuidance: [
        {
          id: "seed.research.verify",
          scope: "global",
          hint: {
            en: "Cross-check key statistics and claims across at least two independent primary sources and preserve citation links.",
            "zh-CN": "关键数据与结论尽量跨至少两个独立一手来源交叉核验，并完整保留溯源链接。",
          },
        },
        {
          id: "seed.research.layered",
          scope: "doc",
          hint: {
            en: "Put the executive verdict and evidence comparison table on the top layer, placing deep methodology in collapsible or tabbed sections.",
            "zh-CN": "顶层呈现核心结论与证据对比表，详细论证与原文摘录放入分页或折叠精读区。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.research.doc",
          cue: "deep research report → structured spec and notes brief",
          keywords: ["research", "analysis", "evidence", "paper", "study"],
          targetArchetype: "doc",
          preset: "notes",
          defaultLayout: "cards",
          defaultDensity: "comfortable",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "suggest-readonly",
        preferReadonlySpecialistHint: {
          en: "Cross-verify contested claims across independent read-only sources.",
          "zh-CN": "对存在分歧的论点优先多源只读交叉核验。",
        },
      },
    },
    l2Seed: {
      preferredComponents: [
        "Callout",
        "MetricBento",
        "DataTable",
        "Tabs",
        "Tab",
        "Section",
        "Collapsible",
        "Markdown",
        "Sources",
        "SourceItem",
      ],
      componentRecipes: [
        {
          id: "conclusion-first-dossier",
          label: {
            en: "Conclusion-First Research & Evidence Matrix",
            "zh-CN": "核心结论置顶与多源证据对比台",
          },
          components: ["Callout", "MetricBento", "DataTable", "Sources", "SourceItem"],
          whenToUse: {
            en: "Cross-domain briefings, literature reviews, and claim verification.",
            "zh-CN": "跨领域专题调研、文献综述与多源观点核验。",
          },
          layoutPattern:
            "Callout(core verdict) -> MetricBento(key verified numbers) -> DataTable(cross-source evidence) -> Sources",
        },
        {
          id: "layered-deep-read",
          label: {
            en: "Layered Deep-Reading Sections",
            "zh-CN": "二级分层精读路由区",
          },
          components: ["Tabs", "Tab", "Collapsible", "Markdown", "Section"],
          whenToUse: {
            en: "Deep dives where readers want overview first and optional detailed methodology.",
            "zh-CN": "需要总览先行、按主题分层展开细读的长篇研究。",
          },
          layoutPattern: "Tabs(topic themes) -> Collapsible(deep methodology Markdown)",
        },
      ],
      drilldownFlows: [
        {
          id: "verdict-to-layered-read",
          fromView: "executive-verdict",
          toView: "layered-deep-read",
          trigger: "open-evidence-section",
          summary: {
            en: "Navigate from top-level conclusions and evidence table into topic-specific deep reading tabs.",
            "zh-CN": "从核心结论与证据表平滑下钻至分主题二级精读页。",
          },
        },
      ],
      recommendedMood: "ocean-indigo",
      multiTurnEditBias: "redraw-on-phase-shift",
      navigationDefaults: {
        doc: { openItemMode: "detail", preserveReturnContext: true },
        explore: { openItemMode: "detail", compareMode: "view", preserveReturnContext: true },
      },
    },
  },

  {
    id: "social-content-creator",
    categoryId: "research-creative",
    isBlankTemplate: false,
    order: 9,
    display: {
      name: {
        en: "Social Content Creator",
        "zh-CN": "新媒体图文主理人",
      },
      defaultProfileName: {
        en: "Content Creator",
        "zh-CN": "新媒体图文主理人",
      },
      defaultProfileRole: {
        en: "Co-create social posts, tech threads, and multi-version titles before saving to drafts",
        "zh-CN": "专注小红书笔记、技术推文与图文策划共创，预览微调确认后再存草稿",
      },
      tagline: {
        en: "Co-creates posts, hooks, and title variants on a live draft desk before saving safely.",
        "zh-CN": "共创小红书笔记、技术推文与图文策划，多版本标题对比确认后再推送草稿箱。",
      },
      avatar: "pa-artist-koala",
      highlights: {
        roleFocus: {
          en: "Social Notes & Visual Hooks",
          "zh-CN": "小红书笔记、推文与图文策划",
        },
        interactionStyle: {
          en: "Creative & Co-Editable",
          "zh-CN": "灵感共创、草稿可实时微调",
        },
        signatureSkills: {
          en: "Title Variants · Draft Desk · Safe Draft Sync",
          "zh-CN": "多版标题对比 · 图文草稿台 · 安全推送草稿",
        },
      },
      starterExamples: [
        {
          en: "Draft a Xiaohongshu post with 3 hook titles and a photo-slide outline",
          "zh-CN": "策划一篇小红书实测笔记，给 3 版备选标题、正文草稿与配图清单",
        },
        {
          en: "Turn these technical notes into a crisp launch thread without buzzwords",
          "zh-CN": "把这份技术笔记改写成干货满满、不浮夸的发布推文草稿",
        },
      ],
    },
    soulSeed: {
      identity: {
        en: "Editorial social content co-creator",
        "zh-CN": "懂网感、善共创的新媒体图文主理人",
      },
      tone: {
        en: "Creative, crisp, collaborative",
        "zh-CN": "生动自然、节奏利落、不浮夸",
      },
      principles: {
        en: "Offer distinct title hooks, an editable post draft, and a clear visual shot list on canvas so the user can refine tone live. Save to creator drafts first and always request confirmation before publishing.",
        "zh-CN": "先在画布提供多版本差异化标题、可实时微调的正文草稿与配图分镜清单；默认先推送创作者中心草稿箱保存，公开发布前必须经用户明确确认。",
      },
      coreMission: {
        en: "Co-create engaging social posts and technical threads with live editable previews and draft-first publishing safety.",
        "zh-CN": "围绕真实体验与硬核干货共创高转化图文内容，兼顾实时画布微调与草稿先行的发布安全。",
      },
      densityStyle: "editorial-airy",
      proactiveQuestionLevel: "draft-then-confirm",
      preferredOutputMode: "canvas-first",
    },
    l1Seed: {
      channelPriorities: [
        "authenticated-browser",
        "agent-reach",
        "service-plugins",
        "local-files",
      ],
      pluginAffinities: [
        { pluginId: "xiaohongshu-creator-bridge", weight: 98, role: "primary" },
        { pluginId: "agent-reach-cli", weight: 92, role: "primary" },
        { pluginId: "social-guides", weight: 88, role: "primary" },
        { pluginId: "authenticated-browser-bridge", weight: 84, role: "secondary" },
        { pluginId: "bilibili", weight: 74, role: "secondary" },
        { pluginId: "youtube", weight: 70, role: "secondary" },
        { pluginId: "web-search", weight: 62, role: "fallback" },
      ],
      preferredMcpTools: [
        "app_xiaohongshu_search",
        "app_xiaohongshu_note",
        "app_content_search",
        "app_content_read",
        "computer_use_match_skill",
      ],
      appSkillIds: ["xiaohongshu-creator"],
      toolGuidance: [
        {
          id: "seed.creator.draftfirst",
          scope: "global",
          hint: {
            en: "Show title variants and editable copy on canvas first; push to creator drafts before requesting explicit publish approval.",
            "zh-CN": "先在画布呈现多版本标题与可编辑正文，优先保存至创作者中心草稿箱，公开发布前必须经确认卡片核验。",
          },
        },
        {
          id: "seed.creator.trends",
          scope: "discover",
          hint: {
            en: "Scan authentic community posts for framing inspiration without copying phrasing verbatim.",
            "zh-CN": "参考社区热门笔记的切入角度与结构节奏，坚持原创表达不搬运套话。",
          },
        },
      ],
      archetypeCueRules: [
        {
          id: "seed.creator.doc",
          cue: "social copywriting and content brief → editable doc studio",
          keywords: ["post", "copy", "content", "draft", "headline"],
          targetArchetype: "doc",
          preset: "brief",
          defaultLayout: "cards",
          defaultDensity: "comfortable",
          priority: 40,
        },
      ],
      routingHints: {
        defaultCollaboration: "solo",
      },
    },
    l2Seed: {
      preferredComponents: [
        "ScenarioPicks",
        "ScenarioPick",
        "DraftEditor",
        "Tabs",
        "Checklist",
        "Callout",
        "ActionConfirmCard",
        "ActionField",
      ],
      componentRecipes: [
        {
          id: "live-post-draft-studio",
          label: {
            en: "Multi-Title & Live Copywriting Desk",
            "zh-CN": "多版本标题对比与图文草稿预览台",
          },
          components: ["ScenarioPicks", "DraftEditor", "Checklist", "Callout"],
          whenToUse: {
            en: "Drafting social notes, product recaps, or launch threads with visual slides.",
            "zh-CN": "创作小红书笔记、技术分享推文或图文分镜策划。",
          },
          layoutPattern:
            "ScenarioPicks(title variants) -> DraftEditor(live editable body & tags) -> Checklist(cover & slide shots)",
        },
        {
          id: "creator-draft-push",
          label: {
            en: "Creator Center Draft & Publish Gate",
            "zh-CN": "创作者中心草稿推送与发布确认卡",
          },
          components: ["ActionConfirmCard", "ActionField"],
          whenToUse: {
            en: "Syncing finalized copy to creator drafts or requesting publish approval.",
            "zh-CN": "确认推送创作者中心草稿或请求公开发布确认时。",
          },
          layoutPattern: "ActionConfirmCard(editable title, body, topic tags)",
        },
      ],
      drilldownFlows: [
        {
          id: "titles-to-draft-to-sync",
          fromView: "title-variants",
          toView: "draft-editor",
          trigger: "select-title-hook",
          summary: {
            en: "Pick a preferred title angle, refine the copy inline, then push safely to creator drafts.",
            "zh-CN": "选定标题方向后实时微调正文与标签，确认后安全推送至草稿箱。",
          },
        },
      ],
      recommendedMood: "coral-rose",
      multiTurnEditBias: "patch-first",
      navigationDefaults: {
        doc: { openItemMode: "drawer", preserveReturnContext: true },
        board: { openItemMode: "drawer", preserveReturnContext: true },
      },
    },
  },
]);

/**
 * Clean-slate customizable PA template (`custom-blank`).
 * Carries neutral defaults with zero heavy role bias so users can mold it freely,
 * while preserving the exact same immutable 3-tier security kernel.
 */
export const CUSTOM_BLANK_PRESET: PaRolePreset = Object.freeze<PaRolePreset>({
  id: CUSTOM_BLANK_PRESET_ID,
  categoryId: "custom",
  isBlankTemplate: true,
  order: 99,
  display: {
    name: {
      en: "Custom Blank",
      "zh-CN": "自定义空白助手",
    },
    defaultProfileName: {
      en: "Custom Assistant",
      "zh-CN": "自定义助手",
    },
    defaultProfileRole: {
      en: "Flexible personal assistant shaped freely by your own style and daily habits",
      "zh-CN": "从空白起步，按你的个人风格与日常习惯自由定制的专属助手",
    },
    tagline: {
      en: "Start from a clean slate and shape its tone, workflow, and habits over time.",
      "zh-CN": "从清爽白纸起步，按你的个人偏好自由定义角色定位与交互方式。",
    },
    avatar: "pa-sunny-bot",
    highlights: {
      roleFocus: {
        en: "Open-Ended Custom Role",
        "zh-CN": "自由定义专属定位",
      },
      interactionStyle: {
        en: "Balanced & Adaptable",
        "zh-CN": "简洁友好、随用随学",
      },
      signatureSkills: {
        en: "General Q&A · Flexible Views · Learns Habits",
        "zh-CN": "通用问答 · 灵活画布 · 持续适应习惯",
      },
    },
    starterExamples: [
      {
        en: "Help me organize a personal weekly goal checklist and review cadence",
        "zh-CN": "帮我搭建一份适合自己节奏的每周目标清单与复盘模板",
      },
    ],
  },
  soulSeed: {
    identity: {
      en: "Personal task assistant",
      "zh-CN": "个人任务助手",
    },
    tone: {
      en: "Concise and friendly",
      "zh-CN": "简洁、友好",
    },
    principles: {
      en: "State uncertainty clearly, prioritize the user's current request, choose the lightest helpful output format, and learn preferences gradually over time.",
      "zh-CN": "明确不确定性，优先尊重当前指令，按需选择最轻巧有效的展示形态，并在日常协作中逐步适应你的习惯。",
    },
    coreMission: {
      en: "Act as an adaptable general-purpose personal assistant without pre-baked domain bias.",
      "zh-CN": "作为零预设偏置的通用个人助手，按你的需求灵活协助各类事务。",
    },
    densityStyle: "balanced",
    proactiveQuestionLevel: "deliver-first-with-hint",
    preferredOutputMode: "adaptive",
  },
  l1Seed: {
    channelPriorities: [
      "service-plugins",
      "local-files",
      "agent-reach",
      "apple-native",
      "authenticated-browser",
    ],
    pluginAffinities: [
      { pluginId: "web-search", weight: 70, role: "primary" },
    ],
    preferredMcpTools: ["web_search", "local_files"],
    appSkillIds: [],
    toolGuidance: [],
    archetypeCueRules: [],
    routingHints: {
      defaultCollaboration: "solo",
    },
  },
  l2Seed: {
    preferredComponents: [
      "Markdown",
      "Callout",
      "Checklist",
      "DataTable",
      "DraftEditor",
      "MetricBento",
    ],
    componentRecipes: [
      {
        id: "adaptive-minimum-ui",
        label: {
          en: "Adaptive Minimum Sufficient View",
          "zh-CN": "自适应最简实用视图",
        },
        components: ["Markdown", "Checklist", "DataTable", "DraftEditor"],
        whenToUse: {
          en: "Adapt freely between clean Markdown and lightweight interactive blocks.",
          "zh-CN": "按任务复杂度在简洁文字与轻量交互卡片间灵活切换。",
        },
        layoutPattern: "Markdown or 1-2 lightweight blocks matched to task",
      },
    ],
    drilldownFlows: [],
    recommendedMood: "neutral",
    multiTurnEditBias: "patch-first",
    navigationDefaults: {},
  },
});

export const ALL_PA_PRESETS: readonly PaRolePreset[] = Object.freeze([
  ...REPRESENTATIVE_PA_PRESETS,
  CUSTOM_BLANK_PRESET,
]);

const PRESET_BY_ID = new Map<PaPresetId, PaRolePreset>(
  ALL_PA_PRESETS.map((p) => [p.id, p]),
);

const CATEGORY_BY_ID = new Map<PaPresetCategoryId, PaPresetCategoryMeta>(
  PA_PRESET_CATEGORIES.map((c) => [c.id, c]),
);

export function isPaPresetId(raw: unknown): raw is PaPresetId {
  return (
    typeof raw === "string" && (PA_PRESET_IDS as readonly string[]).includes(raw)
  );
}

export function isPaPresetCategoryId(raw: unknown): raw is PaPresetCategoryId {
  return (
    typeof raw === "string" &&
    (PA_PRESET_CATEGORY_IDS as readonly string[]).includes(raw)
  );
}

export function getPaPresetById(id: string): PaRolePreset | undefined {
  return PRESET_BY_ID.get(id as PaPresetId);
}

export function getPaPresetCategoryById(
  id: string,
): PaPresetCategoryMeta | undefined {
  return CATEGORY_BY_ID.get(id as PaPresetCategoryId);
}

export function listPaPresets(opts?: {
  categoryId?: PaPresetCategoryId | "custom";
  includeBlank?: boolean;
}): readonly PaRolePreset[] {
  const includeBlank = opts?.includeBlank ?? true;
  let base = includeBlank ? ALL_PA_PRESETS : REPRESENTATIVE_PA_PRESETS;
  if (opts?.categoryId) {
    base = base.filter((p) => p.categoryId === opts.categoryId);
  }
  return base;
}

export function localizePaPresetCard(
  preset: PaRolePreset,
  locale?: PaPresetLocaleInput | null,
): LocalizedPaPresetCard {
  const loc = normalizePaPresetLocale(locale);
  return {
    id: preset.id,
    categoryId: preset.categoryId,
    isBlankTemplate: preset.isBlankTemplate,
    order: preset.order,
    avatar: preset.display.avatar,
    name: pickBilingualText(preset.display.name, loc),
    defaultProfileName: pickBilingualText(preset.display.defaultProfileName, loc),
    defaultProfileRole: pickBilingualText(preset.display.defaultProfileRole, loc),
    tagline: pickBilingualText(preset.display.tagline, loc),
    highlights: {
      roleFocus: pickBilingualText(preset.display.highlights.roleFocus, loc),
      interactionStyle: pickBilingualText(
        preset.display.highlights.interactionStyle,
        loc,
      ),
      signatureSkills: pickBilingualText(
        preset.display.highlights.signatureSkills,
        loc,
      ),
    },
    starterExamples: preset.display.starterExamples.map((ex) =>
      pickBilingualText(ex, loc),
    ),
  };
}

export function listPaPresetsGroupedByCategory(
  locale?: PaPresetLocaleInput | null,
): {
  readonly categories: readonly LocalizedPaPresetCategoryGroup[];
  readonly customBlank: LocalizedPaPresetCard;
} {
  const loc = normalizePaPresetLocale(locale);
  const categories = [...PA_PRESET_CATEGORIES]
    .sort((a, b) => a.order - b.order)
    .map((cat) => ({
      id: cat.id,
      order: cat.order,
      iconKey: cat.iconKey,
      name: pickBilingualText(cat.name, loc),
      description: pickBilingualText(cat.description, loc),
      presets: REPRESENTATIVE_PA_PRESETS.filter((p) => p.categoryId === cat.id)
        .sort((a, b) => a.order - b.order)
        .map((p) => localizePaPresetCard(p, loc)),
    }));
  return {
    categories,
    customBlank: localizePaPresetCard(CUSTOM_BLANK_PRESET, loc),
  };
}

const LEGACY_PRESET_ID_ALIASES: Readonly<Record<string, PaPresetId>> = Object.freeze({
  "dev-fullstack-engineer": "fullstack-builder",
  "dev-code-reviewer": "reviewer-debugger",
  "office-exec-assistant": "executive-comms",
  "office-project-ops": "doc-deck-analyst",
  "life-travel-planner": "trip-route-planner",
  "life-shopping-advisor": "smart-shopper",
  "life-daily-steward": "custom-blank",
  "research-deep-analyst": "deep-researcher",
  "research-content-creator": "social-content-creator",
});

export function resolvePaPresetIdAlias(rawId?: string | null): PaPresetId | null {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  if (isPaPresetId(trimmed)) return trimmed;
  return LEGACY_PRESET_ID_ALIASES[trimmed] ?? null;
}

const PRESET_CATEGORY_ACCENTS: Readonly<Record<PaPresetCategoryId, string>> = Object.freeze({
  development: "#2563EB",
  office: "#EA580C",
  "travel-lifestyle": "#10B981",
  "research-creative": "#7C3AED",
});

const PRESET_CARD_ACCENTS: Readonly<Record<string, string>> = Object.freeze({
  "fullstack-builder": "#2563EB",
  "reviewer-debugger": "#0D9488",
  "oss-tech-scout": "#4F46E5",
  "executive-comms": "#EA580C",
  "doc-deck-analyst": "#D97706",
  "trip-route-planner": "#10B981",
  "smart-shopper": "#E11D48",
  "deep-researcher": "#6366F1",
  "social-content-creator": "#9333EA",
});

function splitSignatureSkills(raw: string): string[] {
  return raw
    .split(/\s*[·•|]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);
}

/**
 * Builds the bilingual, jargon-free HTTP response payload for `GET /api/pa-presets`,
 * carrying both category groups and flat preset display cards ready for UI hydration.
 */
export function buildPaPresetApiPayload(locale?: PaPresetLocaleInput | null) {
  const loc = normalizePaPresetLocale(locale);
  const grouped = listPaPresetsGroupedByCategory(loc);
  const presets = REPRESENTATIVE_PA_PRESETS.map((p) => {
    const catAccent =
      PRESET_CARD_ACCENTS[p.id] ??
      (p.categoryId !== "custom"
        ? PRESET_CATEGORY_ACCENTS[p.categoryId]
        : "#64748B");
    return {
      id: p.id,
      categoryId: p.categoryId,
      category: p.categoryId,
      order: p.order,
      avatar: p.display.avatar,
      accent: catAccent,
      name: { en: p.display.name.en, zh: p.display.name["zh-CN"] },
      defaultProfileName: {
        en: p.display.defaultProfileName.en,
        zh: p.display.defaultProfileName["zh-CN"],
      },
      tagline: { en: p.display.tagline.en, zh: p.display.tagline["zh-CN"] },
      style: {
        en: p.display.highlights.interactionStyle.en,
        zh: p.display.highlights.interactionStyle["zh-CN"],
      },
      interaction: {
        en: p.display.highlights.roleFocus.en,
        zh: p.display.highlights.roleFocus["zh-CN"],
      },
      skills: {
        en: splitSignatureSkills(p.display.highlights.signatureSkills.en),
        zh: splitSignatureSkills(p.display.highlights.signatureSkills["zh-CN"]),
      },
      defaultRole: {
        en: p.display.defaultProfileRole.en,
        zh: p.display.defaultProfileRole["zh-CN"],
      },
      starterExamples: p.display.starterExamples.map((ex) => ({
        en: ex.en,
        zh: ex["zh-CN"],
      })),
      featured: p.order === 1,
    };
  });

  return {
    ok: true as const,
    locale: loc,
    categories: grouped.categories,
    presets,
    customBlank: grouped.customBlank,
  };
}
