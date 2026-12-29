# 独立 Coding Agent 持久子会话指南

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](CODING_SESSIONS.md) · [核心架构](ARCHITECTURE.zh-CN.md)

UnApp 通过 **「个人助手（`PA`）↔ 独立 Coding Agent 持久子会话」** 的双层协作架构支持日常研发任务：PA 专注于需求拆解、进度可视化与交互画布编排，将具体的代码修改、测试执行与仓库操作派发给独立的持久化 `CodingSession` 子会话，并在统一 OpenUI 画布上呈现结构化 Diff、测试汇总与同会话连续追问入口。

---

## 1. 架构总览：PA ↔ 独立 Coding Agent 持久子会话

```
用户研发意图 / 持续追问
        │
        ▼
┌────────────────────────────────────────┐
│ UnApp 个人助手（PA）                    │  需求理解、最小充分界面编排、
│ （Codex / Claude / Antigravity / ACP）  │  统一画布结果呈现
└───────────────┬────────────────────────┘
                │ 内置 MCP（coding_session_start / send / inspect / list / control）
                │ 或宿主 HTTP（/api/coding-sessions*）
                ▼
┌────────────────────────────────────────┐
│ CodingSessionManager + SQLite 持久化    │  持久 codingSessionId、
│ + CodingActionGuard（三级工程安全护栏）  │  同会话串行/跨会话真并发、
│ + LiveExecutionStage 实时阶段同步       │  Tier 3 → 画布 ActionConfirmCard
└───────────────┬────────────────────────┘
                │ 复用底层 Agent 会话句柄（Codex / Claude / ACP / Antigravity）
                │ + 进程重启/句柄过期自动历史重水合
                ▼
┌────────────────────────────────────────┐
│ 授权项目目录（in-place）或               │  真实代码编辑、本地构建测试、
│ 受管 git-worktree 独立工作树             │  结构化 git diff 与测试统计提取
└────────────────────────────────────────┘
```

### 核心特性
- **持久会话句柄与崩溃自动重水合**：每个研发子会话拥有持久的 `codingSessionId`，状态、轮次摘要、分支信息、待审批操作及底层 `backendSessionRef` 全部落盘至本地 SQLite（`coding-sessions.sqlite`）。后续追问默认直接复用底层会话句柄；若后台进程重启或句柄失效，引擎自动携历史轮次摘要与当前 `git diff --stat` 无缝重水合。
- **跨会话真并发 + 同会话安全串行**：不同 `codingSessionId` 在全局信号量控制下并行推进；发往同一个 `codingSessionId` 的指令按 FIFO 安全串行（也可通过 `interruptRunning: true` 显式打断当前轮次）。
- **实时执行舞台同步**：子会话的每个运行阶段（`starting` → `worktree_ready` → `agent_running` → `extracting_diff` → `waiting_confirmation` / `completed`）实时写入 `TaskExecutionRegistry`，同步驱动主画布 `LiveExecutionStage` 与侧栏微状态。

---

## 2. 工作模式对比：`in-place` 与 `git-worktree`

| 模式 | 适用场景 | 隔离与清理机制 |
| --- | --- | --- |
| **`in-place`** | 单文件快速修复、小型改动、在当前检出目录直接跑测试 | 直接在用户授权的项目目录内执行（`cwd = repoRoot`）。 |
| **`git-worktree`** | 多文件功能开发、较大重构、同仓库多任务并行开发 | 在 `<dataDir>/worktrees/<codingSessionId>` 创建独立受管工作树与专属分支（`unapp/<shortId>`），不污染主工作区。 |

### 安全清理 worktree（`cleanup_worktree`）
调用 `coding_session_control`（`action: "cleanup_worktree"`）或 `POST /api/coding-sessions/:id/control` 时默认先做安全检查：
- **默认防误删**：若工作树存在未提交改动或未合并提交，默认阻止清理并返回提示，仅在显式传入 `force: true` 时强制移除。
- **干净回收**：对干净或已合并的工作树安全移除目录，并可按需配合 `deleteBranch: true` 清理临时分支。

---

## 3. 同会话多轮 `send` 追问闭环

每次开发任务返回的 `CodingSessionCard` 均绑定真实 `codingSessionId`（`cs_...`），支持两条无缝衔接的连续迭代路径：

1. **画布卡片内联追问与快捷操作**：直接在 `CodingSessionCard` 输入后续要求，或点击快捷芯片（如 **运行测试**、**审查边界情况**、**准备提交**），会自动携带 `codingSessionId`、`repo`、`branch` 与 `targetEndpoint: "/api/coding-sessions/:id/send"` 联动 PA 调用 `coding_session_send` 复用同一子会话并刷新画布。
2. **宿主直连接口（`POST /api/coding-sessions/:id/send`）**：直接向同一 `codingSessionId` 追加后续指令，轮次连续推进（`Turn 1 → Turn 2 → ...`），保留底层会话句柄上下文并实时刷新累积 Diff 与测试统计。

---

## 4. 三级工程安全边界

`CodingActionGuard` 与 UnApp 授权目录边界（`allowedLocalDirs`）完全对齐，默认 fail-closed：

| 安全等级 | 覆盖操作 | 执行策略 |
| --- | --- | --- |
| **Tier 1 — 只读检视** | 读取代码、`git status`、`git diff`、`git log`、全文搜索 | 在授权仓库边界内自动放行。 |
| **Tier 2 — 授权目录内本地研发** | 在授权仓库或其受管 `git-worktree` 内修改/创建代码文件、运行测试与构建命令、本地提交 | 边界内直接放行；越界路径及敏感凭据目录（`.ssh`、`.aws`、`.gnupg`、`.env*`、`vault.key` 等）严格拦截。 |
| **Tier 3 — 高敏感 / 远程 / 破坏性操作** | `git push`、`gh pr create/merge`、`git reset --hard`、`git clean -fd`、`git branch -D`、`npm publish`、破坏性 Shell 命令、越界写删 | 强制拦截并返回 `status: "requires_confirmation"`、绑定一次性 `confirmationToken`，同步在画布渲染 Layer 4 `ActionConfirmCard`，仅在用户显式点击 **确认执行**（`POST /api/tasks/approvals/:proposalId/decide` 或 `coding_session_control` `action: "confirm"`）后放行。 |

---

## 5. 内置 MCP 工具与宿主 REST 接口

5 个标准工具已同时挂载到 UnApp 统一内置 MCP Server（`bridge/server.ts app-access` / `mcp-server.mjs app-access` 与独立子入口 `bridge/server.ts coding-sessions`）以及宿主内置动作执行器（`coding_session.*`），确保 Codex、Claude Code、Antigravity 与 ACP 担任 PA 时均可一致调度：

| MCP 工具 | 宿主 REST 路由 | 用途 |
| --- | --- | --- |
| `coding_session_start` | `POST /api/coding-sessions` | 在授权目录启动独立开发子会话（`in-place` / `git-worktree`）并执行首轮任务。 |
| `coding_session_send` | `POST /api/coding-sessions/:id/send` | 向同一 `codingSessionId` 发送后续指令，持续迭代（Turn 2+）。 |
| `coding_session_inspect` | `GET /api/coding-sessions/:id` | 检视会话元数据、轮次历史、完整 Diff 或单文件 Diff（`?filePath=...`）。 |
| `coding_session_list` | `GET /api/coding-sessions` | 列出持久化的开发子会话（支持按 `taskId`、`status`、`limit` 过滤）。 |
| `coding_session_control` | `POST /api/coding-sessions/:id/control` | 停止当前轮次（`stop`）、确认 Tier 3 操作（`confirm`）或安全清理 worktree（`cleanup_worktree`）。 |

---

## 6. 开发画布组件与离线分享路径脱敏

全部开发画布组件注册在 `src/openui/spec.ts` 与 `src/openui/library.tsx`，随 `OpenUICanvas` 按需懒加载（零主包体积膨胀）：

- **`CodingSessionCard` + `CodingQuickAction`**：展示会话 ID、后端引擎与模型、仓库/分支/`git-worktree` 标识、当前状态与轮次、结论摘要、高敏待确认提示条、快捷操作芯片与同会话内联追问输入框。
- **`CodeDiffViewer` + `CodeDiffFile`**：展示变更文件统计条（`+新增 / -删除`）、文件状态标签（`M`/`A`/`D`/`R`）、按文件折叠展开的 Unified Diff 审阅视图、长 Diff 自动折叠与一键复制路径/补丁。
- **`TestRunSummary` + `TestRunItem`**：全部通过时自动收起为精简单行绿色条，不侵占画布空间；存在失败项时自动展开精简错误摘要。
- **离线 `.html` 分享路径自动脱敏**：导出独立 `.html` 快照时自动接入 `sanitizeCodingPathsForShare` 与 `scrubSensitiveText`，将本机个人用户目录绝对路径（macOS、Linux、Windows、WSL 与 `file://` 用户目录路径）统一脱敏为 `~/...` 或仓库相对路径，同时完整保留公开 `http(s)://` 链接。
