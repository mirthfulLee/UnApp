# 流式 UI Op Patch 与多 `ModelProvider` 架构

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](STREAMING.md)

UnApp 实现了统一的 **流式 UI Op Patch 协议**、带 `dirty` 状态保护的 **隔离临时树渐进渲染引擎**，以及位于 `/api/intent/stream` 之后的服务端 **多 `ModelProvider` 抽象**。

## 1. 纯流式 Op 协议（`src/ui/stream.ts`）

`src/ui/stream.ts` 不含任何 React、浏览器存储、i18n 或工作区持久化副作用。

每条 SSE 事件都带有严格信封字段：

```json
{
  "type": "start | op | commit | abort | error",
  "runId": "run-123",
  "surfaceId": "uuid",
  "baseRevision": 0,
  "seq": 1
}
```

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

## 3. 多 `ModelProvider` 抽象（`bridge/providers/`）

所有服务端适配器统一实现 `ModelProvider` 接口（`id`、`capabilities: { streamingOps: boolean }`、`status`、`infer`、`inferStream`）：

| Provider | `streamingOps` | 行为与诚实边界 |
| --- | --- | --- |
| **`codex`**（默认） | `false` | 封装现有 `bridge/codex.ts` 本地 macOS/Linux/WSL CLI。**诚实标注 `streamingOps: false`**，不把 `codex exec --json` 进程事件误当作 token 级流式 UI 输出；在其整包 `agent_message` 校验通过后封装为合法的 `start -> op... -> commit` 序列，同时保持 `/api/intent` 完全向后兼容。 |
| **`antigravity`** | `true` | 一等双模式适配器（`bridge/antigravity.ts` + `bridge/providers/antigravity.ts`）。**本机 `agy` CLI 模式**（默认）在隔离临时空目录中执行 `-p ... --output-format stream-json --json-schema <schema> --sandbox --disable-slash-commands`，复用本机已登录订阅并逐行流式推送 UI Op 帧；**AG-UI 端点模式**直接复用 MIT 官方 `@ag-ui/antigravity`（`AntigravityAgent`）消费标准 `ag-ui-antigravity` HTTP SSE 事件流（`RUN_STARTED`、`TEXT_MESSAGE_CONTENT`、`STATE_DELTA`、`STATE_SNAPSHOT`、`RUN_FINISHED`、`RUN_ERROR`），强制校验 `http(s)` 协议与 Bearer 令牌仅写不回显。 |
| **`acp`** | `true` | 通用 ACP 订阅通道（`bridge/acp.ts`、`bridge/acpRegistry.ts`、`bridge/providers/acp.ts`），直接复用官方 Apache-2.0 **`@agentclientprotocol/sdk`**。内置 14 个官方 ACP Registry 精选预设与受控自定义本地 ACP 命令，采用严格只读隔离（`fs: { readTextFile: false, writeTextFile: false }`、`terminal: false`、`session/request_permission` 永远 fail-closed 拒绝、独立空 `mkdtemp` 目录、裁剪环境变量、中止时发送 `session/cancel` 并按进程组 `SIGKILL` 回收）。实时将 `agent_message_chunk` 文本增量喂给 `StreamOpCollector` 产出流式 UI Op 帧，探测过程 100% 离线本地扫描（绝不执行 `npx`/`uvx`），并在 `claude-acp` 未安装 `claude-agent-acp` 时无缝回退至本机只读沙箱 `claude` CLI（`--tools ""`）。 |
| **`openai-compatible`** | `true` | 仅在通过设置面板或环境变量（`UNAPP_PROVIDER=openai-compatible`、`UNAPP_API_BASE`、`UNAPP_MODEL`，可选 `UNAPP_API_KEY`）显式配置时激活。向上游 `/v1/chat/completions`（`stream: true`）发起流式请求，**按行增量解析 NDJSON UI `op` 帧**并即时校验推送给前端；若上游返回整包 `{ "intent": ... }` JSON 也可自动兼容提交。 |
| **`demo-stream`** | `true` | 内置零配置离线可控流式适配器，零外网请求、零 API Key，按可控 `delayMs` 节奏发出多帧 `start -> op... -> commit` SSE 流，并支持 `out_of_order` / `malicious` / `abort` / `error` 确定性故障注入用于开源展示与浏览器回归。 |

### 配置 `antigravity`

**模式 A — 本机 `agy` CLI 直连（零配置复用本机订阅）：**

```bash
export UNAPP_PROVIDER=antigravity
export UNAPP_ANTIGRAVITY_MODE=cli
# 可选指定模型与思考档位（留空使用 CLI 默认值）：
export UNAPP_ANTIGRAVITY_MODEL=gemini-4-neon-high
export UNAPP_ANTIGRAVITY_EFFORT=high
# 可选覆盖可执行文件路径（默认自动查找 ~/.local/bin/agy 与 PATH）：
export UNAPP_AGY_BIN=~/.local/bin/agy
```

**模式 B — 复用 `@ag-ui/antigravity` 对接 `ag-ui-antigravity` 服务端：**

```bash
export UNAPP_PROVIDER=antigravity
export UNAPP_ANTIGRAVITY_MODE=ag-ui
export UNAPP_ANTIGRAVITY_URL=http://127.0.0.1:8009/agentic_chat
# 可选 Bearer 鉴权令牌（通过运行时设置保存时仅写不回显）：
export UNAPP_ANTIGRAVITY_TOKEN=your-bearer-token
```

以上双模式均可在界面 **设置 → 运行时与连接器设置** 中实时切换与保存（写入本机 `~/.config/unapp/runtime.json`，权限 `0600`）。

### 配置 `acp`（通用 ACP 订阅通道）

UnApp 拒绝为每家编程工具手写脆弱的专属壳，而是直接基于标准 **Agent Client Protocol（`@agentclientprotocol/sdk`，Apache-2.0）** 统一接入主流带订阅本地 Agent，并将其严格隔离为只读 UI 规划引擎：

```bash
export UNAPP_PROVIDER=acp
# 选择任意内置预设 ID 或 "custom"（留空自动选用首个本机已就绪预设）：
export UNAPP_ACP_AGENT=antigravity-acp
# 可选指定模型覆盖（在目标 Agent 支持时透传）：
export UNAPP_ACP_MODEL=sonnet
# 可选覆盖本地 ACP 可执行文件路径（严禁通过 npx/uvx 自动拉包）：
export UNAPP_ACP_BIN=/usr/local/bin/my-acp-agent
```

#### 内置官方 ACP Registry 精选预设（14 项）

| 预设 ID | Agent 名称 | 厂商 | 本地探测命令 / 回退路径 |
| --- | --- | --- | --- |
| `claude-acp` | Claude Code | Anthropic | `claude-agent-acp`（若未装则无缝回退至本机 `claude -p --output-format stream-json --verbose --tools ""` 只读沙箱） |
| `antigravity-acp` | Google Antigravity | Google | `agy acp` |
| `codex-acp` | Codex | OpenAI | `codex-acp` |
| `cursor` | Cursor | Cursor | `cursor-agent acp` / `cursor acp` |
| `grok-build` | Grok Build | xAI | `grok agent stdio` |
| `muse-code` | Muse Code | Muse | `muse-code acp` |
| `opencode` | OpenCode | Anomaly | `opencode acp` |
| `minimax-code` | MiniMax Code | MiniMax | `mcode acp` / `minimax-code acp` |
| `amp-acp` | Amp | Sourcegraph | `amp acp` |
| `qwen-code` | Qwen Code | Alibaba | `qwen --acp` |
| `codebuddy-code` | CodeBuddy Code | Tencent | `codebuddy --acp` |
| `kimi-code` | Kimi Code | Moonshot AI | `kimi acp` |
| `gemini` | Gemini CLI | Google | `gemini --acp` |
| `github-copilot-cli` | GitHub Copilot CLI | GitHub | `copilot --acp` |

- **严格只读隔离**：`initialize` 仅声明 `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`；一切入站 `session/request_permission`、`fs/*` 或 `terminal/*` 请求均永远 fail-closed 拒绝，杜绝底层 Agent 绕过 UnApp MCP Host 修改本机文件。每次运行均在全新空 `mkdtemp` 临时目录中启动，并仅透传裁剪后的 `HOME`/`PATH`/`LANG` 基线环境变量（绝不透传 UnApp 密钥）。
- **零静默拉包探测**：`/api/status` 与运行时设置仅做本地路径存在性探测（`PATH`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`UNAPP_ACP_BIN`），绝不触发模型推理，也绝不通过 `npx`/`uvx` 静默下载外部包。
- **暂未入驻官方 ACP Registry 的工具（如 `ZCode`、`Mimo Code`）**：在其提供标准 ACP stdio 后可直接通过「自定义 ACP 命令（`agentId: "custom"`，无 shell `spawn` 且严禁元字符与 `..` 路径穿越）」接入，或直接使用 `openai-compatible` 通道。

### 配置 `openai-compatible`

```bash
export UNAPP_PROVIDER=openai-compatible
export UNAPP_API_BASE=http://127.0.0.1:11434/v1
export UNAPP_MODEL=your-model-name
# 仅在需要鉴权的上游配置（切勿硬编码密钥到仓库）：
export UNAPP_API_KEY=your-secret-key
```

### `/api/intent/stream` 安全边界

- 与 `/api/intent` 保持一致的回环同源校验（`127.0.0.1`、`host`、`origin`、`sec-fetch-site: same-origin`、`x-personal-agent: 1`）
- 严格保留 24 KiB 请求体限额（`maxBytes`）、前台并发互斥、60 秒超时及客户端断连 `AbortSignal` 即时清理
- 前端在遇到 `404` / `405` / `501` 时平滑回退到 `/api/intent`

## 4. 分段性能指标（`src/uiMetrics.ts`）

在保留 `queue` / `route` / `model` / `apply` / `render` 与 Token 实测基础上，新增向后兼容的可选流式指标：

- `firstOpMs`：首个合法模型 `op` 到达耗时
- `firstBindMs`：首个数据绑定结果到达耗时
- `commitMs`：最终 `commit` 定型耗时
- `opCount`：累计接收的合法流式 `op` 帧数
