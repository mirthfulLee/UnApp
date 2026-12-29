# UnApp 核心架构总览

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](ARCHITECTURE.md)

UnApp 是一个意图驱动的**个人助手（Personal Agent, `PA`）**工作台，搭载基于 **OpenUI Lang 1.0**（`thesysdev/openui`，MIT）与**「最小充分界面（Minimum Sufficient UI）」**理念构建的人性化自适应交互画布。底层采用**骨相干净、零遥测的 MIT 开源 Core 运行时**架构，配合可插拔 **Extensions 扩展层**、轻量 MIT **AG-UI React 运行时**、多模型流式桥接层、宿主强制门禁的 **MCP Host**、AES-256-GCM **加密授权库**，以及支持浏览器回退与 Node 24 内置 **SQLite** 持久化的异步 `StorageAdapter`（Schema v3）。

---

## 0. 个人助手（`PA`）与 OpenUI 自适应交互画布

| 层级 | 职责定位 | 生命周期与隔离边界 |
| --- | --- | --- |
| **`UnApp`** | 统一宿主运行时与本地优先个人工作台 | 托管不可变安全内核、服务插件宿主、受管 MCP Host 与分区 SQLite 存储（Schema v3） |
| **`PA`** | 最外侧导航轨中的个人助手（Personal Agent） | 按 `paId` 严格隔离各自的任务记录、记忆、头像、暂停/恢复状态与偏好 |
| **自适应画布（`CanvasTask`）** | 基于 OpenUI Lang 1.0 或直出 Markdown 的交互画布 | 遵循**最小充分界面**：纯文本足够时直出清爽 Markdown；需要决策或执行时流式生长 **叙事层 / 视觉决策层**（`ScenarioPicks`、`ComparisonArena`、`SpatialMap`、`Chart`、`DataTable`、`Timeline`）、**可编辑状态层**（`Checklist`、`DraftEditor`、响应式 `$var` 控件）与 **行动执行、审批与成果物层**（`TaskProgress`、`TaskStep`、`ActionConfirmCard`、`ActionField`、`ComputerUseViewport`、`DeliverableCard`、`DeliverableGroup` 与受控 `Mutation(...)`），支持多轮 `mergeStatements` 增量演进、可选活画布自动更新与条件盯盘、独立详情/对比/路线/阅读子页、同后端双层并发（等待人工确认时自动释放执行槽位零阻塞）、单列表置顶、历史会话回看、可选快照/分叉、左右分屏、内容感知多格式导出（`.html`、`.md`、`.pdf`、`.xlsx`、`.csv`、`.pptx`）及带 5 秒撤销的安全删除 |

在每项任务中，用户以零 Token 延迟直接操作维度排序、地图标点、待办勾选、响应式滑块与二级详情/对比页；多轮追问自动携带精简的 `openuiContext` / `surfaceContext`，让 PA 通过 `mergeStatements` 就地增量更新画布而不冲掉用户已有交互状态。

---

## 1. Core 与 Extensions 清晰边界

```mermaid
flowchart LR
    subgraph Core["UnApp Core（MIT · ?extensions=none 独立启动）"]
        UI["纯声明式 UI 协议<br/>protocol · archetypes · datasets<br/>stream · navigation · responsive"]
        Data["Dataset 状态库与<br/>DataBinding 通道"]
        AGUI["轻量 MIT AG-UI 运行时<br/>@ag-ui/client + rxjs"]
        Storage["异步 StorageAdapter<br/>浏览器回退 / SQLite"]
    end

    subgraph Bridge["服务端桥接层（bridge/）"]
        Providers["统一后端目录与流式桥接<br/>ACP · Codex app-server · Claude<br/>AG-UI · OpenAI-Compatible · Demo"]
        Host["受管 MCP Host<br/>只读 + 两阶段写确认门禁"]
        Vault["AES-256-GCM 加密库与<br/>Fail-Closed 鉴权门禁"]
        DB["node:sqlite 工作区库<br/>乐观并发控制"]
    end

    subgraph Extensions["可插拔扩展（src/extensions/）"]
        Soul["soul<br/>个人记忆 · 场景库 · 反思"]
        MultiPA["multi-pa<br/>多助手目录 · 委派 · 收件箱"]
        Harness["harness-evolution<br/>L1/L2 规则 · Shadow Replay"]
    end

    UI --> Data
    Data --> AGUI
    AGUI --> Storage
    AGUI --> Bridge
    Storage --> DB
    Core -. "类型化 ExtensionRegistry 钩子" .-> Extensions
```

### 纯净 Core 独立启动门禁
Core 可在**零扩展（`[]`）**模式下完整启动运行：
- URL 参数：`?extensions=none`（亦支持按需开启 `?extensions=soul`、`?extensions=multi-pa`、`?extensions=harness-evolution`；默认启用全部内置扩展）。
- 全局配置：`window.__UNAPP_EXTENSIONS__ = []`（或 `["soul"]`）。
- 编程接口：`createExtensionRegistry([])` 传入 `new LocalAgent(state, registry)`。

关闭扩展后的隔离边界：
- **关闭 `soul`**：外发请求不注入个人人格上下文、不触发反馈劫持、关闭后台反思、不挂载 `PersonalCenter` 与场景库插槽；Core 自带的 `uiChoices` 全局默认偏好照常生效。
- **关闭 `multi-pa`**：外发路由固定为 `"solo"`、不拦截 `@PA` 委派语法、不挂载 PA 切换器 / `TeamPanel` / `DecisionBoard` / 协作提示。
- **关闭 `harness-evolution`**：不采集前台结构修正轨迹、不应用 L1/L2 演化规则、不挂载懒加载 `HarnessPanel`。详见 [HARNESS_EVOLUTION.zh-CN.md](HARNESS_EVOLUTION.zh-CN.md)。
- 意图首页、全部 **8 套经典骨架**（`progress`、`budget`、`inbox`、`board`、`explore`、`schedule`、`doc`、`chart`）、流式 Op Patch、多视图导航、多端自适应、MCP 连接器、Pin 持久化与语义缓存均 100% 可用。

---

## 2. 四级界面生成阶梯与协议边界

UnApp 通过四级渐进阶梯响应用户意图——能本地瞬时完成绝不浪费推理，并在每一层强制纯声明式协议校验：

| 阶梯 | 核心机制 | 典型延迟 / 收益 | 关键模块 |
| --- | --- | --- | --- |
| **L0 · 本地零推理快路** | 确定性模板、双语 int8 语义缓存与局部增量补丁（`studioPatch`） | `~20 ms`，零模型 Token | `src/templates.ts`、`src/semanticCache.ts`、`src/studioPatch.ts` |
| **L1 · 经典骨架 + Delta** | 将版本化 `Archetype + Delta` 编译到 8 套成熟 v1 骨架 | 对比全量 JSON 载荷缩减 `-81.5%` | `src/ui/protocol.ts`、`src/ui/archetypes.ts`、`src/StudioDailyViews.tsx` |
| **L2 · 流式 Op Patch 与双模式画布演进** | SSE 逐帧 Op 渲染（`DirtyStateTracker` 保护）与显式双模式 OpenUI Lang 流式演进（`# mode: patch` 保留主体就地语句合并 vs. `# mode: redraw` 立即清屏后从零流式重绘，配合 `canvas_mode` SSE、指令剥离与过期 `$var` 状态重置） | 离线 `firstOpMs ~61 ms` | `src/ui/stream.ts`、`src/openui/modeDirective.ts`、`src/openui/runtime.ts`、`bridge/providers/*` |
| **L3 · 多视图与动态槽位** | 具名子视图、Radix 受控覆盖层（`modal`/`drawer`/`confirm`）与关闭即中止动态槽位 | 本地瞬时注水 + 按需流式扩展 | `src/ui/navigation.ts`、`src/StudioOverlays.tsx`、`src/SubSurfaceStream.tsx` |

### 协议安全不变量（零信任渲染）
- **数据视图分离**：`ViewSpec`、`Archetype`、`DataBinding`、`NavigationConfig` 与 `StreamOp` 绝不夹带业务数据行、授予权限或绕过宿主确认（见 [DATASETS.zh-CN.md](DATASETS.zh-CN.md)）。
- **不可变安全内核**：所有 Schema 严格拦截原型污染、内联 JS/HTML/事件处理器、危险 URL 协议与单步写指令（见 [SECURITY.md](../SECURITY.md)）。
- **一份语义跨端通用**：同一份设备无关 `ViewSpec` 在桌面、平板、手机端自动适配形态，缩放零重挂载且无需重复推理（见 [RESPONSIVE.zh-CN.md](RESPONSIVE.zh-CN.md)）。

---

## 3. 轻量 MIT AG-UI 运行时

[`src/runtime/agentContext.tsx`](../src/runtime/agentContext.tsx) 直接基于 MIT 许可的 `@ag-ui/client` + `@ag-ui/core` 与 Apache-2.0 的 `rxjs` 构建轻量 React 上下文封装：

- `<AgentProvider agents={...} agentId="personal">` 在 React 上下文中注册 `AbstractAgent` 实例。
- `useAgent({ agentId, throttleMs })` 订阅 `onStateChanged`、`onMessagesChanged` 与运行生命周期事件（`onRunInitialized`、`onRunStartedEvent`、`onRunFinishedEvent`、`onRunFailed`、`onRunFinalized`），暴露 `{ agent, state, isRunning, isReady }` 并在卸载时干净释放。
- 零第三方遥测信标、零商业提示横幅与零冗余传递依赖，使完整生产产物保持在约 `1.3 MB` 且无任何 `>500 kB` chunk 告警。

---

## 4. 多模型桥接、受管 MCP Host 与加密授权库

位于 `bridge/` 的服务端模块统一受回环边界与可选多端个人鉴权（`bridge/accessAuth.ts`）保护：

- **统一后端目录、模型发现、Prefix-Stable 省 Token 引擎与流式桥接（`bridge/providers/catalog.ts`、`bridge/modelCatalog.ts`、`bridge/promptOptimizer.ts`、`bridge/sandboxRunner.ts`）**：以单一去重注册表收口全部 18 个正式产品后端，划分为**本地订阅 Agent**（15 个独立条目：Antigravity 以 `agy acp` 为主力、Codex 走原生 `codex app-server` 真增量流式、Claude Code 支持 ACP 与只读 `claude` CLI 回退，外加 12 个精选 ACP Agent）与**协议端点**（`openai-compatible`、基于 MIT `@ag-ui/antigravity` 的独立 `ag-ui` 端点、`acp-custom`），并配套零推理只读模型与思考强度目录接口（`GET /api/agents/models?agentId=<id>`）、前缀稳定化提示词缓存（多轮重复系统提示开销降低 `-91.6%`）、授权目录只读沙箱与全驱动 `{ agentId, modelId, effort, localDir }` 透传；底层共享只读子进程沙箱（`bridge/sandboxRunner.ts`）与 `AcpLaunchSpec` + `AcpDialect` 方言层（`bridge/acpDialect.ts`）。内部 `demo-stream` 测试桩仅在设置 `UNAPP_ENABLE_TEST_DEMO=1` 的自动化测试环境中启用，正式产品界面默认隐藏。通过 `/api/runtime/settings` 实时配置并写入 `~/.config/unapp/runtime.json`（权限 `0600`），自动无损迁移旧版配置。详见 [STREAMING.zh-CN.md](STREAMING.zh-CN.md)。
- **服务插件宿主、跨应用调研、用量账本与受管 MCP Host（`bridge/servicePlugins.ts`、`bridge/pluginDrivers/*`、`bridge/crossAppResearch.ts`、`bridge/agentUsage.ts`、`bridge/host.ts`）**：承载 7 大类 26+ 国内外内置服务插件（检索、购物比价、地图出行、新闻知识、纯 TLS 只读 IMAP 邮箱、效率协作与自定义插件），内建统一 SSRF 防护、0-Token 详情/路线富化驱动、多跳跨应用调研策展与脱敏订阅额度/本地用量接口（`GET /api/agents/usage`），并与 stdio 连接器（`local-files`、`github` 及流程示例服务）、Google OAuth + PKCE（`/api/google`）、离线 Mock（`/api/mock-google`）及部署端外部只读 HTTPS MCP 覆盖统一收口。所有写操作强制经由两阶段确认（`write_preview` → `confirm`）。详见 [MCP_CONNECTORS.zh-CN.md](MCP_CONNECTORS.zh-CN.md)。
- **三层分级执行安全护栏、活画布定时调度与多格式文档 / 成果物管线（`bridge/executionPolicy.ts`、`bridge/taskRunner.ts`、`bridge/routineScheduler.ts`、`bridge/documentIngest.ts`、`bridge/deliverables.ts`、`bridge/zipArchive.ts`、`bridge/preview.ts`）**：以消费者友好的**三层分级策略**安全释放个人助手执行能力——**Tier 0（`auto`）** 自动放行只读检索、查询与无人值守活画布检查；**Tier 1（`scoped`）** 可在 **设置 → 通用与外观 → 执行与安全** 中按需开启「允许在已关联文件夹中直接创建新草稿或成果文件」（默认关闭）；**Tier 2（`confirm`）** 对覆盖/追加/重命名已有文件、GitHub 评论/创建 Issue、Webhook 外发及后续 `computer_use.*` 操作强制弹出内联 `ActionConfirmCard` 人工确认；同时对敏感凭据路径（`.ssh`、`.gnupg`、`.aws`、`.env*`、`vault.key`、`vault.enc.json`、`companion-devices.json`）、路径穿越、符号链接逃逸与未鉴权远端来源一律硬拦截（`deny`）。`RoutineScheduler` 驱动基于 IANA 时区的活画布自动更新与条件盯盘，内置两级无变化跳过门控与 `/api/routines/events` 实时 SSE 推送；`documentIngest` 与 `deliverables` 提供零外部依赖的 `.pdf`/`.docx`/`.xlsx`/`.pptx`/`.csv` 文档解析与便携成果导出（`/api/documents/ingest`、`/api/deliverables/*`），内置防 XXE 与 Zip 炸弹限制。`TaskExecutionRegistry` 经由 `/api/tasks/*` 与 SSE（`task_step`、`task_approval_required`、`task_status`）管理多步长周期任务（`running` / `waiting_approval` / `paused` / `completed` / `cancelled` / `failed`），挂起等待确认时立即释放 `BridgeConcurrencyScheduler` 通道，绝不阻塞其他并发任务，且一次性 `proposalId` 令牌仅驻留内存、永不落盘。
- **加密授权库（`bridge/sessionVault.ts`）**：使用 Node.js 原生 AES-256-GCM 将已授权 MCP 能力与 Google OAuth 令牌加密落盘至 `~/.config/unapp/vault.enc.json`（权限 `0600`）；一次性写确认令牌绝不持久化。详见 [DEPLOYMENT.zh-CN.md](DEPLOYMENT.zh-CN.md)。
- **跨平台桌面应用壳层与按需移动端伴侣（`desktop/`、`bridge/desktopServer.ts`、`bridge/crossPlatformEnv.ts`、`bridge/mobileCompanion.ts`、`bridge/qrSvg.ts`）**：将 UnApp 打包为 macOS（`.app`/`.dmg`）与 Windows（`Setup.exe`/便携版）可安装桌面应用，直接运行在 Electron 内嵌 Node（原生 `node:sqlite`）之上，支持 `Attach-or-Spawn` 零冲突端口协同（`desktop/hostCoordinator.mjs`）、菜单栏/系统托盘后台保活，以及默认关闭、零重启热启的移动端伴侣端口（`0.0.0.0:<port>`）与 6 位码/纯离线 SVG 二维码配对、SHA-256 设备会话管理。详见 [DEPLOYMENT.zh-CN.md](DEPLOYMENT.zh-CN.md)。

---

## 5. 异步 `StorageAdapter` 与分区 SQLite 持久化

[`src/storage/adapter.ts`](../src/storage/adapter.ts) 定义统一异步 `StorageAdapter` 接口，整合工作区快照、`uiChoices`、数据集与可选 Harness 账本：

| 实现 | 模块 | 行为 |
| --- | --- | --- |
| `BrowserStorageAdapter` | `src/storage/browser.ts` | 同步 `localStorage` 离线/回退适配器，100% 兼容纯浏览器模式与单元测试。 |
| `ServerStorageAdapter` | `src/storage/server.ts` | 回环 `/api/workspace/*` 客户端，具备写入序列化与乐观锁校验（`expectedVersion`），遇到 `404` 或网络异常平滑回退浏览器存储。 |

### 服务端 SQLite 工作区库与 Schema v3 同步（`bridge/workspaceDb.ts`、`src/storage/index.ts`）
- **驱动**：Node.js 24 内置 `node:sqlite`（`DatabaseSync`），与示例日历 SQLite 库完全独立。
- **默认路径**：`~/.local/share/unapp/workspace.sqlite`（测试或独立部署可通过 `UNAPP_WORKSPACE_DB=/path/to/file.sqlite` 隔离；macOS LaunchAgent 默认固定至 `~/.config/unapp/workspace.sqlite`）。
- **分区主键**：**`(scope_id, pa_id, workspace_key)`** — 严格按作用域、PA 与工作区键隔离任务、置顶项、快照、记录、场景、`uiChoices`、`datasets` 与 `harness_json`。
- **Workspace Schema v3（`UNAPP_WORKSPACE_SCHEMA_VERSION = 3`）**：全新配置与重置工作区均从零样板任务的纯净欢迎页启动（`blankWorkspace()`）；`boot()` 与 `WorkspaceDatabase.readState()` 会自动识别不兼容的旧版数据并干净重置为 v3 空态。
- **服务端权威水合与脏检查去重自动保存**：启动时（`StorageController.connectAndHydrate()`），若服务端 SQLite 已存在有效分区快照（`exists === true && version > 0`），新打开的浏览器上下文以服务端数据为权威来源，绝不反向覆盖已有记录；写入前通过规范摘要（`computeSaveDigest`）比对，内容无变化时自动跳过冗余的 `PUT /api/workspace/state` 写入。
- **乐观并发控制**：`PUT /api/workspace/state` 在 `BEGIN IMMEDIATE` 事务中校验 `expectedVersion`，版本冲突返回 HTTP `409 Conflict` 与 `{ error: "conflict", currentVersion, updatedAt, state }`。
- **HTTP 接口**：
  - `GET /api/workspace/status` — 健康与启用状态检查（`200 OK`）
  - `GET /api/workspace/state` — 读取分区 v3 快照、`uiChoices`、`datasets`、`harness` 与 `version`
  - `PUT /api/workspace/state` — 乐观锁写入（`200 OK` 或 `409 Conflict`）
  - `DELETE /api/workspace/state` — 彻底清理已删除 PA 的分区工作区状态
  - `POST /api/workspace/mode` — 切换当前作用域的 SQLite 持久化模式

### 持久化范围与密钥红线
- **写入 SQLite**：PA 分区下的 v3 工作区状态（任务、置顶项、快照、记录、场景、数据集）、`uiChoices` 与可选 `harness` 账本。
- **本地按需重建**：易失缓存（`templates.2`、`semantic.1`）仅保留在本地并按需重建。
- **严禁写入 SQLite**：OAuth 令牌、Cookie、API Key、MCP 临时授权状态、写预览一次性 token、纯内存附件以及 `sessionStorage` 临时发送队列（`outbox.1`、`preparing.1`）。

---

## 6. 五分钟代码库地图

| 目录 / 模块 | 职责说明 |
| --- | --- |
| `src/ui/` | 无副作用纯协议层（`protocol.ts`、`archetypes.ts`、`datasets.ts`、`stream.ts`、`navigation.ts`、`responsive.ts`、`guards.ts`）。 |
| `src/data/` | 数据集状态库（`store.ts`）与响应式 `DataBinding` 事件通道（`channel.ts`）。 |
| `src/runtime/` | 轻量 MIT AG-UI React 上下文与钩子（`agentContext.tsx`、`agentSubscription.ts`）。 |
| `src/storage/` | 异步 `StorageAdapter` 契约、`BrowserStorageAdapter`、`ServerStorageAdapter` 与 `StorageController`（服务端权威水合与摘要去重自动保存）。 |
| `src/extensions/` | `ExtensionRegistry` 与三大内置扩展（`soul`、`multi-pa`、`harness-evolution`）。 |
| `src/harness/` | 声明式 L1/L2 `HarnessSurfaceSpec`、不可变安全内核、结构轨迹缓冲与离线 Shadow Replay 账本。 |
| `src/StudioView.tsx`、`src/StudioDailyViews.tsx`、`src/StudioOverlays.tsx`、`src/AppDrilldownViews.tsx` | 核心可塑性微应用渲染器、懒加载高频骨架（`schedule`/`doc`/`chart`）、Radix 受控覆盖层与 0-Token 多级页面下钻视图（商品/资讯/邮件）。 |
| `src/openui/*`、`src/taskRunnerClient.ts`、`src/pappMedia.ts`、`src/mapLabelLayout.ts`、`src/pappRouter.ts`、`src/PAppRouteBar.tsx`、`src/leafletMap.ts` | 统一 OpenUI Lang 1.0 自适应交互画布（`OpenUICanvas.tsx`、同构 `spec.ts`、流式 `runtime.ts` 与 `mergeStatements`、四层 `library.tsx` 含第四层 `TaskProgress` 与 `ActionConfirmCard` 及 `toolProvider.ts` `Mutation` 桥接、纯 SVG `ChartSvg.tsx`、`ComparisonArenaView.tsx`、四向防重叠标签与双指捏合放缩 `SpatialMapView.tsx` 及独立 `detail`/`compare`/`route`/`reader` 子页）、安全 `/api/media/image` 解析器以及统一画布内部后退/前进路由器。 |
| `src/PAppBuildingStage.tsx`、`src/PAppTimelineRail.tsx`、`src/pappEvolution.ts`、`src/evolutionGate.ts`、`src/SidebarContextMenus.tsx` | 0ms 乐观实时构建舞台、桌面端右侧交互与彩色快照时间轴、跨阶段形态演进、三门控使用频次自演化策略与统一侧栏及 `PA` 右键快捷菜单。 |
| `src/checkpoints.ts`、`src/BookmarkHistoryModal.tsx`、`src/shareSnapshot.ts`、`src/ServiceStorePanel.tsx`、`src/AgentUsagePanel.tsx`、`src/ErrorBoundary.tsx` | 有界检查点、纯快照与 PA 自动快照管理、多粒度分叉（Fork）、懒加载独立可交互 `.html` 分享导出、7 大类服务市场界面、实时订阅用量与额度看板及双语错误边界（配合 `src/main.tsx` 中的 `vite:preloadError` 热更新分块恢复）。 |
| `src/routines.ts`、`src/routinesClient.ts`、`src/RoutinePopover.tsx`、`src/deliverables.ts`、`src/deliverablesClient.ts`、`src/ShareExportModal.tsx` | 活画布自动更新与条件盯盘 Schema、实时 SSE 客户端、懒加载自然语言 **自动更新…** 弹层、内容感知导出格式检测（`detectCanvasExportFormats`）、便携成果下载/保存至关联文件夹客户端以及懒加载 **分享与导出** 弹窗。 |
| `src/attachments.ts`、`src/surfaceContext.ts`、`src/pinnedRefresh.ts` | 纯内存多模态与办公文档 / PDF 附件、有界活跃界面上下文与可见性门控 Pinned 后台刷新。 |
| `bridge/openuiPrompt.ts`、`bridge/servicePlugins.ts`、`bridge/pluginDrivers/`、`bridge/crossAppResearch.ts`、`bridge/agentUsage.ts`、`bridge/promptOptimizer.ts` | 前缀缓存稳定的 OpenUI Lang 1.0 系统提示与续写构造器、7 大类 26+ 服务插件宿主与驱动、高速纯证据跨应用检索资料汇总及只读订阅额度探测与 `0600` 用量账本。 |
| `bridge/providers/`、`bridge/sandboxRunner.ts`、`bridge/codexAppServer.ts`、`bridge/acp*.ts`、`bridge/sessionContext.ts` | 统一 Agent 注册表（`catalog.ts`）、共享只读子进程沙箱（`sandboxRunner.ts`）、任务级热会话复用与无感重水合（`codexAppServer.ts`、`acp.ts`、`sessionContext.ts`）、`AcpLaunchSpec` + `AcpDialect`（`acpDialect.ts`、`acpRegistry.ts`）、独立 `ag-ui`（`agUi.ts`）、`openaiCompatible.ts`、`demoStream.ts` 与实时 `text_delta` / Op 流式解析（`streamOps.ts`）。 |
| `bridge/executionPolicy.ts`、`bridge/taskRunner.ts`、`bridge/routineScheduler.ts`、`bridge/documentIngest.ts`、`bridge/deliverables.ts`、`bridge/zipArchive.ts`、`bridge/computerUse/*`、`bridge/host.ts`、`bridge/localFiles.ts`、`bridge/githubMcp.ts` | 三层分级执行策略引擎、非阻塞多步 `TaskExecutionRegistry`、`RoutineScheduler`（两级无变化跳过门控 + 实时 SSE）、纯 TS 办公文档 / PDF 解析与 `.xlsx`/`.pptx`/`.pdf`/`.md`/`.csv` 成果存储、跨平台辅助功能优先[电脑操控引擎](COMPUTER_USE.zh-CN.md)（`macosDriver.ts`、`windowsDriver.ts`、`mockDriver.ts`、内存单窗口截图环、一键接管、全局急停与内置 MCP 服务）、受管 MCP Host 与两阶段写确认门禁。 |
| `bridge/workspaceDb.ts`、`bridge/sessionVault.ts`、`bridge/accessAuth.ts`、`bridge/runtimeConfig.ts` | Schema v3 SQLite 持久化、AES-256-GCM 加密库、Fail-Closed 多端鉴权与 `0600` 运行时配置。 |
| `bridge/crossPlatformEnv.ts`、`bridge/mobileCompanion.ts`、`bridge/qrSvg.ts`、`bridge/desktopServer.ts` | 跨平台桌面 CLI `PATH` 补齐与局域网/Tailscale 地址发现、动态按需移动端伴侣服务与 SHA-256 设备会话、纯离线 SVG 二维码生成器以及独立桌面 HTTP 服务入口。 |
| `desktop/`、`scripts/bundle-desktop-server.mjs`、`scripts/generate-desktop-icons.mjs` | 独立隔离的 Electron 桌面壳（`ai.unapp.desktop`）、`Attach-or-Spawn` 协调器、双端图标（`icon.icns`、`icon.ico`、托盘模板）以及 `esbuild` 桌面服务端预打包脚本。 |
| `scripts/macos-service.mjs`、`deploy/` | 零硬编码路径 macOS LaunchAgent CLI 与模板，以及 Linux/WSL systemd 配置。 |
| `tests/` | 离线 Node 单元测试（`*.test.ts`）与确定性 Playwright 浏览器回归（`*.spec.ts`）。 |
