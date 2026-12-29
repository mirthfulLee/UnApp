# 流式 UI Op Patch 与统一后端架构

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](STREAMING.md)

UnApp 实现了统一的 **OpenUI Lang 1.0 + 流式 UI Op Patch 协议**、实时 **`text_delta` 令牌流**与多轮 `mergeStatements` 增量演进、带 `dirty` 状态保护的**隔离临时树渐进渲染引擎**，以及位于 `/api/intent/stream` 之后去重收口的 **统一 Agent 注册表与分层传输桥接**。

## 1. 纯流式 Op 协议（`src/ui/stream.ts`）

`src/ui/stream.ts` 不含任何 React、浏览器存储、i18n 或工作区持久化副作用。

每条 SSE 事件都带有严格信封字段：

```json
{
  "type": "start | op | text_delta | progress | activity_step | computer_use_live | task_step | task_approval_required | task_status | commit | abort | error",
  "runId": "run-123",
  "surfaceId": "uuid",
  "baseRevision": 0,
  "seq": 1
}
```

### 实时执行进度、电脑操控遥测与持久化执行过程轨迹

在最终 Markdown / OpenUI Lang 令牌开始输出之前及流式生成期间，`/api/intent/stream` 会实时推送经过脱敏的结构化执行遥测（同时镜像至 `GET /api/tasks/runs` 与 `GET /api/computer-use/sessions`，支持页面刷新与移动端同步）：
- **`activity_step`**：结构化步骤事件（`plan`、`research`、`file`、`tool`、`reasoning`、`action`、`computer_use`、`synthesis`），包含实时耗时、下一阶段启动时自动将前置运行步骤转为已完成、阶段性具体发现（`detail`）与 1–4 个事实标签（`chips`），统一翻译多源检索、`codex app-server` 事件、ACP `session/update` 及宿主动作执行，杜绝原始 JSON 与内部提示标记泄漏（`bridge/activityTranslator.ts`、`src/liveActivity.ts`、`src/liveExecutionHelpers.ts`）。
- **`computer_use_live`**：实时电脑操控快照，携带目标窗口标题与坐标、最新内存截图地址、用于视觉高亮框叠加的目标控件边界与动作标签、带读回校验状态的操作记录及待确认提案 ID。
- **`commit` 事件实时 `contextUsage` 计量**：各后端驱动统一通过 `bridge/contextMeter.ts` 计算实测或估算的 `{ usedTokens, maxTokens, ratio, estimated? }` 并随 `commit`（及 `backendSession`）下发，实时驱动输入栏右侧默认开启的**会话上下文占用圆环**并持久化至 Schema v3 SQLite。
- **最小充分收纳、按需展开完整请求与左侧栏微进度**：活跃执行阶段将任务标题置于统一 `LiveExecutionStage` 卡片顶部，并在长文本或多行提示下提供按需展开/收起的完整请求区；单步纯问答完成后自动收起，保持界面纯净；多步骤任务（`>= 2` 个有效步骤）或包含电脑操控/人工确认的任务会在 SQLite 中持久化精简且脱敏的 `executionTrace`（完成后默认折叠停靠为顶部的 **执行过程** 摘要栏，遇到待确认或人工接管时自动展开）。左侧栏对后台运行中、待确认、暂停与人工接管中的任务在标题下方展示单行实时微进度副标题。

### 实时 `text_delta` OpenUI Lang 与 Markdown 流式渲染

全部流式后端（`codex`、`acp`、`antigravity`、`openai-compatible`、`ag-ui`）均直接输出实时 `text_delta` 片段并由前端 OpenUI 分类器（`src/openui/runtime.ts`）渐进渲染：
- **第一层（直出 Markdown）**：概念问答与代码解析通过 `SafeMarkdown` 逐字流式呈现，无多余仪表盘外壳。
- **第二 / 三层（OpenUI Lang 1.0）**：`root = ...` / `$var = ...` 或 `openui-lang` 语句直接流式送入 `@openuidev/react-lang` 的 `<Renderer publishObservability={false} />`。多轮局部编辑期间，既有 `<OpenUICanvas>` 在顶部轻量执行横幅下保持持续挂载不闪烁不白屏，`mergeLiveOpenUIStream` 自动守卫未闭合尾行并按语句级就地合并更新，最终在 `commit` 时原子落盘 `{ openuiProgram, title, contextUsage }` 并平滑应用 `mergeStatements` 增量补丁。

### 支持的纯 UI `op` 帧

- `initSkeleton`：初始化标题、布局、可选带版本经典骨架及初始字段
- `setTitle`、`setLayout`
- `addField`、`updateField`
- `setFilters`、`addFilter`
- `addMetric`、`setChart`、`setLimit`、`setProgress`
- `setBlockVisible`、`setFieldVisible`
- `setViewState`：默认搜索/筛选/月份/排序/密度/上限（严格服从用户 `dirty` 保护）
- `bindDataset`：经 `assertPureBinding` 校验的纯 `DataBinding`（`src/ui/datasets.ts`）
- `applyPatch`：复用 `src/ui/protocol.ts` 的受控增量 `PatchOp`
- `setSpec`、`setArchetype`：用于整包适配层封装的完整校验定义/骨架

### 渲染与校验铁律

1. **乱序、去重与过期防护**：`runId` 不匹配、`surfaceId` 不匹配、过期 `baseRevision` 或非严格递增 `seq <= lastSeq` 的帧一律安全忽略，绝不污染当前草稿树。
2. **零业务数据 / 零越权红线**：每一帧 `op` 均通过 `assertPureViewSpec` 与 `streamOpSchema`（`bindDataset` 额外经 `assertPureBinding`）校验，任何夹带 `rows`、`data`、`items`、`grant`、`permissions`、`allowWrite` 或直接写操作指令的帧均会被原子拒绝。
3. **隔离临时树 + 原子提交**：流式过程中所有 `op` 仅作用于隔离临时草稿树并投影渲染；**在收到 `commit` 且通过 `finalizeStreamSpec`、`tree()`、`rebase()` / `commitRun()` 与工作区持久化前，绝不写入 `personal-agent.templates.2` 或 `personal-agent.semantic.1`**。遇到 `abort`、`error` 或用户点击停止时干净回滚，不留残缺缓存。

## 2. `DirtyStateTracker` 与稳定 `nodeId` 就地 Merge

渐进生长期间，临时 `Mini` 视图使用预分配的稳定 `surfaceId`（`data-surface-id`）与稳定区块容器（`data-node-id="filters" | "metrics" | "limit" | "chart" | "records" | "form"`）挂载一次。

`DirtyStateTracker` 轻量记录用户在流式生长期间已触碰的交互状态：

- `search`、`filter:<fieldId>`、`month`、`order`、`layout`、`limit`、`density`
- `selectedId` 及已打开弹窗中的表单草稿 `draft:<fieldId>`

后续流式 `op` 与最终 `commit` 均在同一个 React 组件实例（`key={surfaceId}`）上就地 Merge：**绝不整树重挂载**、**绝不覆盖用户已标为 `dirty` 的状态**，也**不打断或清空 `Dataset` 通道已注水的数据**。

## 3. 统一 Agent 注册表与分层传输（`bridge/providers/catalog.ts`）

UnApp 使用**单一权威注册表**（`bridge/providers/catalog.ts`）收口全部后端，每个本地订阅 Agent 与协议端点在目录与产品 UI 中**仅出现一次**，并显式声明能力矩阵 `capabilities`：

```ts
type AgentCapabilities = {
  streaming: boolean;
  jsonSchema: boolean;
  attachments: boolean;
  readOnlyIsolation: "protocol" | "sandbox" | "endpoint" | "offline";
};
```

`/api/status` 返回规范化的 `agents[]` 列表以及 `enabledAgentIds`（全局启用的候选 Agent 池，首次启动自动收录本机全部已就绪后端）与 `defaultAgentId`（与旧字段 `activeAgentId`、`provider` / `providers` 保持同步兼容）。每个窗口各自持久化独立的 `agentId`，并在发起 `/api/intent`、`/api/intent/stream` 及按需局部动态子视图流（`SubSurfaceStream`）时显式携带该窗口的 `agentId`；若对应候选后续被移出候选池或不可用，前后端均平滑回退至当前有效默认候选。

### 分组一 — 本地订阅 Agent（`category: "subscription"`）

| Agent ID | 名称 | 驱动 `kind` | 主力传输与回退 |
| --- | --- | --- | --- |
| `antigravity` | Google Antigravity | `acp` | `agy acp --stdio --sandbox --disable-telemetry`（若旧版 `agy` 暂缺 `acp` 子命令则平滑回退至只读沙箱 `agy -p --output-format stream-json --sandbox`） |
| `codex` | Codex | `codex` | 原生 `codex app-server --stdio` JSON-RPC 真增量流式（兼容检测 `codex-acp`，仅在缺失 `app-server` 时回退 `codex exec`） |
| `claude` | Claude Code | `claude` | 优先探测官方 `claude-agent-acp`；未安装时无缝走本机 `claude -p --output-format stream-json --verbose --tools ""` 只读流式 |
| `cursor` | Cursor | `acp` | `cursor-agent acp` / `cursor acp` |
| `grok-build` | Grok Build | `acp` | `grok agent stdio` |
| `muse-code` | Muse Code | `acp` | `muse-code acp` |
| `opencode` | OpenCode | `acp` | `opencode acp` |
| `minimax-code` | MiniMax Code | `acp` | `mcode acp` / `minimax-code acp` |
| `mimo-code` | MiMo Code | `acp` | `mimo-code acp` / `mimo acp`（仅探测本地二进制，严禁静默下载） |
| `amp` | Amp | `acp` | `amp acp` |
| `qwen-code` | Qwen Code | `acp` | `qwen --acp` |
| `codebuddy-code` | CodeBuddy Code | `acp` | `codebuddy --acp` |
| `kimi-code` | Kimi Code | `acp` | `kimi acp` |
| `gemini` | Gemini CLI | `acp` | `gemini --acp` |
| `github-copilot-cli` | GitHub Copilot CLI | `acp` | `copilot --acp` |

### 分组二 — 协议端点（`category: "protocol"`）

| Agent ID | 名称 | 驱动 `kind` | 传输与行为 |
| --- | --- | --- | --- |
| `openai-compatible` | OpenAI-Compatible API | `openai-compatible` | 标准 `/v1/chat/completions`（`stream: true`）HTTP/SSE 逐行流式推送至 `StreamOpCollector`，兼容整包 JSON 回退 |
| `ag-ui` | AG-UI 端点 | `ag-ui` | 独立抽离的 MIT `@ag-ui/antigravity`（`AntigravityAgent`）HTTP SSE 客户端（`RUN_STARTED`、`TEXT_MESSAGE_CONTENT`、`STATE_DELTA`、`STATE_SNAPSHOT`、`RUN_FINISHED`、`RUN_ERROR`），强制 `http(s)` 校验与 Bearer 令牌仅写不回显 |
| `acp-custom` | 自定义 ACP 命令 | `acp-custom` | 用户指定的本地只读 ACP 可执行文件与安全参数数组（无 shell `spawn`，严格拒绝 shell 元字符、`..` 与 `npx`/`uvx`） |

### 自动化测试内部桩（仅测试环境启用）

正式产品界面与默认 `/api/status` 仅暴露上述 18 个真实后端（分组一与分组二）。仅在隔离的离线单元测试或 Playwright E2E 测试环境中显式设置 `UNAPP_ENABLE_TEST_DEMO=1` 时，才启用内部 `demo-stream` 测试桩（支持可控 `delayMs` 与 `out_of_order`、`malicious`、`abort`、`error` 确定性故障注入）。正式部署与 LaunchAgent 绝不开启该环境变量；若旧配置指向 `demo-stream`，运行时会自动回退到首个可用的真实后端。

## 4. 共享只读沙箱、ACP 方言层与 Codex `app-server`

### 共享只读子进程沙箱（`bridge/sandboxRunner.ts`）
所有本地子进程通道（`acp`、`codex`、`claude` 及回退 CLI）共用同一治理底座：
- 每次请求创建独立空 `mkdtemp` 临时目录，`finally` 中保证销毁。
- 最小环境变量白名单（`HOME`、`PATH`、`LANG`），绝不透传 UnApp API Key、OAuth 令牌、`GITHUB_TOKEN` 或 `UNAPP_ACCESS_TOKEN`。
- 中止、超时或结束时按进程组执行 `SIGKILL`（`process.kill(-pid, "SIGKILL")`），杜绝僵尸进程。
- 统一限制输出字节上限并对 `stderr` 执行密钥脱敏与截断。

### `AcpLaunchSpec` + 薄 `AcpDialect` 方言层（`bridge/acpDialect.ts`、`bridge/acp.ts`）
服务端直接复用官方 Apache-2.0 `@agentclientprotocol/sdk`（前端零新增体积）：
- `initialize` 仅声明 `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`。
- 一切入站 `session/request_permission`、`fs/*`、`terminal/*`、`elicitation/*` 请求一律 fail-closed 拒绝。
- 薄方言钩子负责各 Agent 差异化的启动参数（如 `agy acp --stdio --sandbox --disable-telemetry`）、零额度能力探测（`agy acp --help`）、鉴权/配额错误分类与用量提取。
- 探测全程 100% 离线本地路径扫描，绝不通过 `npx`/`uvx` 自动拉包。

### 原生 `codex app-server` 真增量流式（`bridge/codexAppServer.ts`）
Codex 通过 `codex app-server --stdio` JSON-RPC 2.0 协议实现真增量流式输出：
- 标准握手流程：`initialize` → `initialized` → `thread/start`（强制 `sandbox: "read-only"`、`approvalPolicy: "never"`、`ephemeral: true`）→ `turn/start`（强制 `sandboxPolicy: { type: "readOnly", networkAccess: false }`）。
- 实时监听 `item/agentMessage/delta` 增量文本并喂入 `StreamOpCollector` → `/api/intent/stream` SSE Op Patch（具备真实 `firstOpMs` / `firstBindMs` / `commitMs` 渐进体验），并归一化 `thread/tokenUsage/updated`。
- 对服务端发起的所有命令执行、文件修改、权限申请与工具调用请求（`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`、`item/tool/call` 等）一律 fail-closed 拒绝；若出现非消息工具完成项立刻中止并判非法。
- 完整保留 macOS 桌面内置 MCP 探测与禁用逻辑（`codex mcp list` → `-c mcp_servers.<name>.enabled=false`），Linux/WSL 保持 fail-closed。
- 收到 `AbortSignal` 时发送 `turn/interrupt` 并按进程组可靠回收子进程。

## 5. 配置与向后兼容迁移（`bridge/runtimeConfig.ts`）

所有后端与端点均可在 **设置 → AI 助手** 实时切换保存（私有落盘于 `~/.config/unapp/runtime.json`，权限 `0600`，密钥仅写不回显），也可通过环境变量覆盖；零推理只读模型目录通过 `GET /api/agents/models?agentId=<id>`（`bridge/modelCatalog.ts`）提供，只读订阅额度窗口与 `0600` 本地用量账本（`今日 / 近 7 天 / 近 30 天`）通过 `GET /api/agents/usage`（`bridge/agentUsage.ts`）提供：

```bash
# 直接指定统一注册表中的任意 Agent ID：
export UNAPP_AGENT=antigravity   # 或 codex、claude、opencode、ag-ui、openai-compatible 等

# OpenAI-Compatible 端点：
export UNAPP_API_BASE=http://127.0.0.1:11434/v1
export UNAPP_MODEL=your-model-name
export UNAPP_API_KEY=your-secret-key

# 独立 AG-UI 协议端点（@ag-ui/antigravity）：
export UNAPP_AGUI_URL=http://127.0.0.1:8009/agentic_chat
export UNAPP_AGUI_TOKEN=your-bearer-token

# 自定义本地 ACP 可执行文件覆盖（严禁 npx/uvx）：
export UNAPP_ACP_BIN=/usr/local/bin/my-acp-agent
export UNAPP_ACP_MODEL=optional-model
```

读取旧版 `runtime.json`（如旧的 `activeProvider: "antigravity"` + `mode: "ag-ui" | "cli"`、`activeProvider: "acp"` + `acp.agentId` 或 `activeProvider: "codex"`）时会在内存中自动无损映射到新结构，不破坏既有配置、密钥与 `0600` 文件权限。

### `/api/intent/stream` 安全边界与双层并发调度（`bridge/concurrencyScheduler.ts`）

- 与 `/api/intent` 保持一致的回环同源校验（`127.0.0.1`、`host`、`origin`、`sec-fetch-site: same-origin`、`x-personal-agent: 1`），非回环部署启用 fail-closed 口令鉴权。
- 严格保留 24 KiB 请求体限额（`maxBytes`）、**双层同后端并发调度**（第一层按单任务/单会话 FIFO 互斥确保同一持久化后端线程不竞态；第二层跨任务按 `UNAPP_MAX_CONCURRENT_PER_AGENT`（默认 `4`）并行执行，溢出请求进入可中止 FIFO 队列并发送 SSE `queue` 进度事件而非返回 `409 busy`）、单请求独立 `AbortSignal` 即时清理及空闲额外子进程回收。
- 前端在遇到 `404` / `405` / `501` 时平滑回退到 `/api/intent`。

## 6. 分段性能指标（`src/uiMetrics.ts`）

在保留 `queue` / `route` / `model` / `apply` / `render` 与 Token 实测基础上，记录流式分段指标：

- `firstOpMs`：首个合法模型 `op` 到达耗时
- `firstBindMs`：首个数据绑定结果到达耗时
- `commitMs`：最终 `commit` 定型耗时
- `opCount`：累计接收的合法流式 `op` 帧数
