# UnApp 文档索引

[返回 README](../README.zh-CN.md) · [English](README.md)

欢迎来到 **UnApp** 文档中心。现行文档均以英文（`*.md`）与简体中文（`*.zh-CN.md`）双语同步维护，并与当前代码库保持一致。

---

## 快速上手与日常运维

| 文档 | 内容概览 | English |
| --- | --- | --- |
| [工作区、Pin 与快捷键](WORKSPACE.zh-CN.md) | 动词优先界面、单列表置顶、历史会话与右侧时间轴、可选快照/分叉、左右分屏、离线 `.html` 分享、右键菜单与快捷键表。 | [Workspace & Shortcuts](WORKSPACE.md) |
| [部署、加密库与 macOS 常驻](DEPLOYMENT.zh-CN.md) | AES-256-GCM 加密授权持久化、局域网/Tailscale 多端鉴权、Pinned 静默刷新与 LaunchAgent CLI。 | [Deployment Guide](DEPLOYMENT.md) |

---

## 核心架构与 UI 协议

| 文档 | 内容概览 | English |
| --- | --- | --- |
| [核心架构总览](ARCHITECTURE.zh-CN.md) | 个人助手（`PA`）与 OpenUI Lang 1.0 自适应交互画布、Core 与 Extensions 边界、最小充分界面、AG-UI 运行时、Schema v3 SQLite 同步与 5 分钟代码库地图。 | [Architecture Overview](ARCHITECTURE.md) |
| [经典 App 骨架](ARCHETYPES.zh-CN.md) | 纯 UI 协议、8 套带版本 v1 骨架（`progress`、`budget`、`inbox`、`board`、`explore`、`schedule`、`doc`、`chart`）、`Archetype + Delta` 与拖拽路由。 | [Classic Archetypes](ARCHETYPES.md) |
| [数据与视图分离](DATASETS.zh-CN.md) | 四层分离（`ViewSpec`、`Dataset`、`DataBinding`、`ViewState`）、独立注水、局部容错与撤销即清。 | [Data-View Separation](DATASETS.md) |
| [流式协议与统一后端架构](STREAMING.zh-CN.md) | SSE Op Patch 信封、`DirtyStateTracker`、统一后端注册表（`ACP`、`codex app-server`、`claude`、`ag-ui`、`openai-compatible`）、共享只读沙箱与配置向后迁移。 | [Streaming & Unified Backends](STREAMING.md) |
| [多视图导航与受控覆盖层](NAVIGATION.zh-CN.md) | 统一画布内部后退/前进路由（`⌘[`/`⌘]`）、全画布多页面流转、`navStack`、Radix 受控覆盖层与按需动态槽位。 | [Multi-View Navigation](NAVIGATION.md) |
| [多端自适应渲染](RESPONSIVE.zh-CN.md) | 桌面/平板/手机三档断点、组件形态适配矩阵、动态缩放零重挂载、按端 `uiChoices` 分档与 `viewport` 提示。 | [Responsive Rendering](RESPONSIVE.md) |

---

## 受控 MCP 连接器与本地智能

| 文档 | 内容概览 | English |
| --- | --- | --- |
| [跨 App 操控架构与安全指南](APP_ACCESS.zh-CN.md) | 四层跨 App 路由、MV3 伴侣扩展与独立持久登录 Profile、`Agent-Reach` 与 `@playwright/mcp` 复用、飞书/Slack/Telegram 与 macOS 原生应用/快捷指令、混合离线 OCR、声明式 `skills/apps/*/SKILL.md` 及三级安全边界。 | [Cross-App Access Guide](APP_ACCESS.md) |
| [独立 Coding Agent 持久子会话](CODING_SESSIONS.zh-CN.md) | PA ↔ 独立持久化开发子会话（`in-place` / `git-worktree` 隔离）、同会话多轮 `send` 追问闭环、三级工程安全护栏、内置 MCP/HTTP 接口以及 `CodingSessionCard` / `CodeDiffViewer` / `TestRunSummary` 开发画布组件。 | [Independent Coding Agent Sessions](CODING_SESSIONS.md) |
| [受控 MCP 连接器](MCP_CONNECTORS.zh-CN.md) | 7 大类 36 款服务市场、本机授权只读目录、`local-files` 与 `github` 连接器、两阶段写确认与撤销即清。 | [Managed MCP Connectors](MCP_CONNECTORS.md) |
| [跨平台电脑操控](COMPUTER_USE.zh-CN.md) | macOS 与 Windows 辅助功能优先后台桌面操控、三层安全策略与不可变凭据黑名单、人机验证自动人工接管、`Cmd/Ctrl+Shift+.` 全局急停、内置 MCP 工具与 OpenUI `ComputerUseViewport`。 | [Cross-Platform Computer Use](COMPUTER_USE.md) |
| [跨服务工作流与外部 MCP](MCP.zh-CN.md) | 多服务工作流编排、内置 stdio 示例服务、OSRM 实测驾车路线与 `~/.config/unapp/services.json` 外部只读 HTTPS 覆盖。 | [Service Workflows](MCP.md) |
| [Google Workspace 只读连接器](GOOGLE.zh-CN.md) | Google Workspace 官方只读 MCP 端点、Web OAuth + PKCE 配置、最小权限范围与会话令牌边界。 | [Google Connector](GOOGLE.md) |
| [Google 离线 Mock](GOOGLE-MOCK.zh-CN.md) | 零外网确定性模拟适配器（`/api/mock-google`）与故障场景回放。 | [Google Offline Mock](GOOGLE-MOCK.md) |
| [界面显示偏好（`uiChoices`）](UI-CHOICES.zh-CN.md) | 按设备分档的全局默认值、相似应用偏好学习、生效优先级与重置控制。 | [Display Preferences](UI-CHOICES.md) |
| [本地语义缓存](SEMANTIC-CACHE.zh-CN.md) | 零隐私双语 int8 向量召回、独立校验器、作用域摘要与离线基准测试。 | [Local Semantic Cache](SEMANTIC-CACHE.md) |

---

## 可插拔扩展

| 文档 | 内容概览 | English |
| --- | --- | --- |
| [声明式 Harness 自演化](HARNESS_EVOLUTION.zh-CN.md) | L1/L2 可编辑表面、不可变安全内核、结构修正轨迹、离线 Shadow Replay 校验与按条精准遗忘（`forget`）。 | [Harness Self-Evolution](HARNESS_EVOLUTION.md) |
| [PA 分类角色预设与 `Harness^2` 种子](PA_PRESETS_HARNESS.zh-CN.md) | 四大分类 9 款角色预设与空白自定义、新建 PA 初始 `Soul + L1 + L2` 个性化种子、开发子会话联动路由与持续自演化叠加。 | [PA Role Presets & Harness^2 Seeds](PA_PRESETS_HARNESS.md) |
| [多位个人助手协作](MULTI-PA.zh-CN.md) | 可选 `multi-pa` 扩展：PA 目录、共享风格/习惯默认值、每日计划、委派收件箱与隔离边界。 | [Multi-PA Collaboration](MULTI-PA.md) |
| [任务对话记录](CONVERSATION.zh-CN.md) | 按任务归档的对话历史、历史区只读回看与操作回执。 | [Task Conversations](CONVERSATION.md) |

---

## 开源治理与社区规范

- [贡献指南](../CONTRIBUTING.md) — 环境要求、目录边界、离线验证命令与 PR 检查清单。
- [安全策略](../SECURITY.md) — 信任模型、安全不变量与私有漏洞反馈通道。
- [社区行为准则](../CODE_OF_CONDUCT.md) — 社区互动规范与执行说明。
- [变更日志](../CHANGELOG.md) — 公开版本里程碑记录。
- [MIT 开源许可](../LICENSE) — 许可条款。
