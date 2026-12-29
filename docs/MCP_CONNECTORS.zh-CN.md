# 受控 MCP 连接器指南（只读与两阶段受控写操作）

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](MCP_CONNECTORS.md)

UnApp 通过本机回环 MCP Host（`bridge/host.ts`）统一管理所有本地与外部数据连接器。所有连接器强制执行浏览器级显式授权、严格 Zod 输入输出校验、`readOnlyHint` 声明、经 `Dataset` + `DataBinding` 通道向经典骨架注水、**撤销授权后立即清空全部受控数据与草稿/令牌**，并对写操作实施**宿主级两阶段确认（`write_preview` → `confirm`）**。

---

## 1. `local-files` — 受控本地工作区连接器

实现于 `bridge/localFiles.ts`，经 `bridge/server.ts` 以隔离 stdio 方式运行。

### 零配置默认与自定义白名单目录
- **零配置默认**：未配置时安全指向项目内置样例目录 `bridge/sample-workspace/`，开箱即用。
- **可视化运行时设置**：在 **设置 → 通用与外观 → 本地授权文件夹**（`/api/runtime/settings`）中热更新本地白名单目录（持久化至 `~/.config/unapp/runtime.json` 权限 `0600`，测试可用 `UNAPP_RUNTIME_CONFIG` 隔离）。服务端严格拒绝 `/`、系统目录、`~` 以及 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.config` 等敏感目录。
- **环境变量覆盖**：启动前设置 `UNAPP_LOCAL_FILES_ROOT=~/notes` 可覆盖配置文件中的目录。

```sh
UNAPP_LOCAL_FILES_ROOT=~/notes npm run preview
```

### 只读与两阶段受控写工具
| 工具 | 模式 | 说明 |
| --- | --- | --- |
| `list_files` | `readOnlyHint: true` | 列出白名单根目录或相对子目录下的安全文件与目录 |
| `search_text` | `readOnlyHint: true` | 在非二进制、非敏感文本文件中执行有界大小写不敏感检索 |
| `read_excerpt` | `readOnlyHint: true` | 按行号区间（`startLine`、`maxLines`）安全读取单个文本文件摘录 |
| `workspace_summary` | `readOnlyHint: true` | 统计文件数、目录数、总字节数、语言分布与最近修改文件 |
| `append_note` | 仅两阶段写确认 | 向已有 `.md` / `.txt` 笔记末尾安全追加文本；执行前复核 `mtimeMs` + `sha256` 防止静默覆盖冲突 |
| `create_draft` | 仅两阶段写确认 | 使用原子 `O_CREAT \| O_EXCL` 在白名单目录内新建 `.md` / `.txt` 草稿；严禁覆盖或删除任何已有文件 |

### 安全红线（已由单元测试全覆盖）
1. **Realpath 根目录前缀校验**：对根目录和目标路径执行 `fs.realpathSync`，强制校验 `targetReal === rootReal || targetReal.startsWith(rootReal + sep)`。
2. **拦截路径穿越与绝对路径**：在访问文件系统前直接拒绝 `..`、`.`、前导 `/`、`~`、`\\`、盘符（`C:`）及控制字符。
3. **拦截符号链接（symlink）逃逸**：逐级使用 `lstatSync` + `realpathSync` 校验，拦截失效符号链接、指向根目录外的符号链接、目录内指向敏感文件的符号链接，并**禁止通过任何符号链接执行写操作**。
4. **敏感凭据文件黑名单**：全面屏蔽 `.git`、`.env`、`.env.*`、`*.key`、`*.pem`、`*.p12`、`*.pfx`、`*.crt`、`id_rsa*`、`id_ed25519*`、`.npmrc`、`.netrc`、`.aws`、`.ssh`、`secrets.json`、`credentials.json`、`services.json`。
5. **体积、扩展名与二进制防护**：单文件上限 `256 KiB`，拒绝二进制内容，写操作严格限定 `.md` 与 `.txt`。
6. **两阶段宿主门禁**：`bridge/host.ts` 直接拒绝单次 `{ op: "call", tool: "append_note" | "create_draft" }`；必须先经 `{ op: "write_preview" }` 生成 120s 一次性令牌与完整写前预览，再由用户显式点击 `{ op: "confirm", token }` 执行。

---

## 2. `github` — 受控 GitHub Issue / PR / Repo 与评论连接器

实现于 `bridge/githubMcp.ts`，经 `bridge/server.ts` 以隔离 stdio 方式运行。

### 只读与两阶段受控写工具
| 工具 | 模式 | 说明 |
| --- | --- | --- |
| `list_issues` | `readOnlyHint: true` | 获取仓库 Issue（实连模式下自动过滤 GitHub `/issues` 返回中的 PR 条目） |
| `list_issue_comments` | `readOnlyHint: true` | 读取 Issue / PR 评论列表（离线 Mock 下可立即回读已确认提交的评论） |
| `list_prs` | `readOnlyHint: true` | 获取仓库 PR（含草稿状态、head/base 分支、作者与标签） |
| `search_repos` | `readOnlyHint: true` | 按星标排序检索公开仓库 |
| `comment_issue` | 仅两阶段写确认 | 经预览与二次确认后向 `owner/repo` 指定 Issue/PR 提交评论 |

### 两种运行模式
1. **离线模拟模式（`mode: "mock"`）**：零配置、零外网返回结构化 GitHub Issue / PR 样例，直接注水到 **`inbox`（GitHub Issue 分诊）** 与 **`board`（GitHub PR 看板）** 经典骨架；确认后的 `comment_issue` 写入进程内内存隔离态，可立即经 `list_issue_comments` / `list_issues` 回读验证。
2. **真实接口模式（`mode: "live"`）**：
   - 未设置 Token：支持公开只读查询 `https://api.github.com`（未配置 `GITHUB_TOKEN` 时禁止实连提交评论）。
   - 设置进程环境变量 `GITHUB_TOKEN`：仅在服务端附带 `Authorization: Bearer <token>`；**Token 绝不返回浏览器、绝不落盘到 `localStorage` 或 SQLite。**
   - 可选 `UNAPP_GITHUB_ALLOWED_REPOS=owner/repo1,owner/repo2`：限制实连模式下允许评论的仓库白名单。
   - 可选 `UNAPP_GITHUB_API_BASE`：便于单测通过本机 mock HTTP 服务验证真实 REST 解析、写评论与错误码，或对接 HTTPS GitHub Enterprise。
   - 完整处理 `401`、`403`（区分限流与拒绝）、`404`、`429` 状态码，错误信息绝不回显 Token。

```sh
GITHUB_TOKEN=ghp_your_readonly_token npm run preview
```

---

## 3. Dataset 注水与撤销即清闭环

1. 打开 **工作区文件（`local-files`）**、**GitHub Issue 分诊（`inbox`）** 或 **GitHub PR 看板（`board`）** 时，前端经 MCP Host 获取只读授权，并通过 `hydrateMiniMcpDataset`（`src/data/store.ts`）以受控 `datasetId`（`mcp:local-files:list_files`、`mcp:github:list_issues`、`mcp:github:list_prs`）注水到经典骨架。
2. 在应用顶部的受控连接器栏或 **MCP 服务** 面板点击 **撤销授权** 时：
   - 向 MCP Host 发送 `{ op: "revoke", id }` 并执行 `revokeCapabilityInWorkspace`。
   - 受控数据集状态立刻置为 `"revoked"`，删除 `data` 与 `readKey`，清空 `task.rows`。
   - 通过 `dataChannel` 广播 `capability:revoked`，立即清除内存中打开的 `local-files` 检索结果与文件摘录。
   - 后续工具调用被服务端拒绝，直至用户重新显式授权。

---

## 4. 服务市场（7 大类 · 26+ 插件）、本机授权目录与既有兼容

- **内置服务市场（`bridge/servicePlugins.ts`、`bridge/pluginDrivers/*`、`src/ServiceStorePanel.tsx`）**：可从最左侧 PA 侧轨与 **设置 → 服务市场** 双入口打开，按需懒加载呈现 7 大类 26+ 国内外内置服务插件（检索、购物比价、地图出行、新闻知识、邮箱只读、效率协作与自定义服务插件），内建 0-Token 双层详情/路线富化、纯 TLS 只读 IMAP 客户端（QQ 邮箱、163 邮箱、Gmail、iCloud、Outlook，严格只读）与统一 SSRF 防护。
- **多目录本机只读授权（`allowedLocalDirs` / `localDir`）**：在 **设置 → 通用与外观** 管理多个白名单本机目录（沿用与 `local-files` 同等 `realpath` 边界与敏感目录黑名单），并在每项任务底部输入栏一键关联只读文件夹供本机 Agent 直接只读检索。
- **Google Workspace OAuth + PKCE 与离线 Mock**：在 **设置 → 服务市场**（或直接访问 `#google` / `#google-mock` 锚点，对应 `/api/google` 与 `/api/mock-google`）中完整保留，见 [GOOGLE.zh-CN.md](GOOGLE.zh-CN.md) 与 [GOOGLE-MOCK.zh-CN.md](GOOGLE-MOCK.zh-CN.md)。
- **外部只读 HTTPS MCP 覆盖**：部署者仍可通过 `~/.config/unapp/services.json`（权限 `0600`）为任意受管服务配置外部 Streamable HTTP HTTPS 端点与仅驻留服务端的 Bearer 凭据，见 [MCP.zh-CN.md](MCP.zh-CN.md)。

---

## 5. 三层分级执行安全策略与多步任务审批

除经典两阶段 MCP 写入外，UnApp 提供统一的**三层执行策略引擎**（`bridge/executionPolicy.ts`）与**后台多步任务执行器**（`bridge/taskRunner.ts`），通过 `/api/tasks/*` 与 OpenUI 第四层组件（`TaskProgress`、`ActionConfirmCard` 及 `Mutation(...)`）原生衔接：

| 层级 | 策略 | 典型动作 | 人工确认要求 |
| --- | --- | --- | --- |
| **Tier 0 · 只读检索** | `auto` | `weather`、`web_search`、只读 `github`、读取已关联文件夹内文件 | 自动执行 |
| **Tier 1 · 限定范围新草稿** | `scoped` | 在已关联文件夹内创建不重名新草稿（`local_files.save_file` / `local_files.create_draft`），由 **设置 → 通用与外观 → 执行与安全 → 允许在已关联文件夹中直接创建新草稿** 控制（默认关闭） | 仅在开启开关且目标文件不存在时直接执行 |
| **Tier 2 · 高影响 / 外部写入** | `confirm` | 覆盖/追加/重命名已有本地文件、`github.comment_issue`、`github.create_issue`、`webhook_post` 及可扩展 `computer_use.*` 动作 | **强制**经内联 `ActionConfirmCard`（支持确认前就地微调参数与一次性随机 `proposalId`）人工确认 |
| **安全红线硬拦截** | `deny` | `.ssh`、`.gnupg`、`.aws`、`.env*`、`vault.key`、`vault.enc.json`、`companion-devices.json`、路径穿越、符号链接逃逸或未鉴权远端来源 | 一律拒绝（`403`） |

全部 `/api/tasks/*` 接口均强制执行同源与 `accessAuth` / 移动端伴侣鉴权；任务进入 `waiting_approval` 或 `paused` 等待确认时立即释放 `BridgeConcurrencyScheduler` 执行槽位，且一次性 `proposalId` 仅驻留内存、绝不落盘。
