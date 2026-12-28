<div align="center">

# UnApp

**意图驱动的个人 Agent 工作台 — 复用成熟 App 交互骨架，打破 App 孤岛，流式生长可交互界面。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933.svg)](https://nodejs.org/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](tsconfig.json)
[![Protocols: AG-UI, ACP & MCP](https://img.shields.io/badge/Protocols-AG--UI%20%7C%20ACP%20%7C%20MCP-6E56CF.svg)](docs/ARCHITECTURE.zh-CN.md)
[![Docs: English | 简体中文](https://img.shields.io/badge/Docs-English%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0A7EA4.svg)](README.md)

[**English**](README.md) · [**文档索引**](docs/README.zh-CN.md) · [**核心架构**](docs/ARCHITECTURE.zh-CN.md) · [**MCP 连接器**](docs/MCP_CONNECTORS.zh-CN.md) · [**部署与常驻**](docs/DEPLOYMENT.zh-CN.md) · [**安全边界**](SECURITY.md)

</div>

---

**UnApp** 是一个基于 MIT 许可、本地优先（Local-first）、意图驱动的可塑性 UI 运行时，围绕清晰的三层核心概念模型——**`UnApp → PA → 轻应用（PApp）`** 构建：

- **`UnApp`** —— 统一宿主运行时与本地优先个人工作台。
- **`PA`** —— 位于最外侧导航轨中的各位**个人助手（Personal Agent）**，拥有严格隔离的空间、记忆与偏好。
- **轻应用（`PApp`，*Personal Agent App*）** —— 由 PA 融合跨服务数据与个人偏好即时生成、并**由用户与 PA 共同操作（Dual-Actor）**的交互式应用，本质上区别于传统 Chatbot 的线性「会话（Session）」和外部第三方「服务插件（Service Plugin）」。

它既不把个人事务锁死在几十个僵化的 SaaS 孤岛里，也不让大模型每轮从零拼接脆弱 HTML；而是从空白意图入口（或拖入 `.md`/`.csv` 文件、粘贴截图）出发，以极简版本化差分（`Archetype + Delta`）编译 **8 大经典 App 骨架**，通过受控 MCP 数据集注水，将跨服务调研编排为可交互的**双主体轻应用**，流式渐进生长界面，并支持在本地 SQLite 中对任意轻应用一键固定、分叉、分屏对比、离线网页分享或快速删除与撤销。

---

## 支持的后端 Agent 与协议

直接复用你本机已登录的 Agent 订阅，或对接任意标准流式协议端点——在 **设置 → AI 助手** 中随时一键切换（详细配置与传输架构见 [流式协议与后端指南](docs/STREAMING.zh-CN.md)）：

<p>
  <a href="https://docs.anthropic.com/en/docs/claude-code/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=anthropic.com&sz=64" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="https://www.google.com/s2/favicons?domain=antigravity.google&sz=64" alt="Antigravity logo" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" alt="Cursor logo" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=x.ai&sz=64" alt="Grok Build logo" width="16" valign="middle" /> Grok Build</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" alt="GitHub Copilot logo" width="16" valign="middle" /> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://github.com/google-gemini/gemini-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=gemini.google.com&sz=64" alt="Gemini CLI logo" width="16" valign="middle" /> Gemini CLI</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="https://www.google.com/s2/favicons?domain=meta.ai&sz=64" alt="Muse Code logo" width="16" valign="middle" /> Muse Code</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" alt="OpenCode logo" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="https://www.google.com/s2/favicons?domain=mimo.xiaomi.com&sz=64" alt="MiMo Code logo" width="16" valign="middle" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://agent.minimax.io/download"><kbd><img src="https://www.google.com/s2/favicons?domain=minimax.io&sz=64" alt="MiniMax Code logo" width="16" valign="middle" /> MiniMax Code</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" alt="Amp logo" width="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="https://www.google.com/s2/favicons?domain=qwenlm.github.io&sz=64" alt="Qwen Code logo" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuddy.ai&sz=64" alt="CodeBuddy logo" width="16" valign="middle" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="https://www.google.com/s2/favicons?domain=moonshot.cn&sz=64" alt="Kimi Code logo" width="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <kbd>+ 任意 ACP / AG-UI / OpenAI-Compatible</kbd>
</p>

---

## 为什么选择 UnApp？

| 维度 | 传统对话式 Chatbot | 独立 SaaS / 原生 App | **UnApp** |
| --- | --- | --- | --- |
| **交互范式** | 线性纯文本对话；难以筛选、排序、对比或批量分诊 | 控件丰富，但锁死在固定页面与厂商流程内 | **交互优先**：自然语言意图直接编译为可操作、可塑性演进的工作视图 |
| **界面生成** | 每轮从零生成脆弱页面；延迟高、Token 浪费大 | 人工硬编码；无法按需加字段、改布局或拼子视图 | **经典骨架 + 局部 Delta**：复用 8 套成熟 App 骨架（载荷缩减 `-81.5%`）+ 流式 Op Patch |
| **数据与视图边界** | Prompt 混杂原始业务数据与文本；重写易丢失状态 | 数据与权限割裂在各自 App 孤岛中 | **数据视图分离**：纯声明式 `ViewSpec` + 受控 `Dataset`/`DataBinding` + 撤销即清 |
| **本地优先与安全** | 云端托管聊天记录；工具权限不透明 | 默认云端账号、强绑定与遥测 | **零遥测 MIT Core**：本地 SQLite、AES-256-GCM 加密库、两阶段写确认、`?extensions=none` |

完整系统设计、Core 与 Extensions 解耦边界以及四级界面生成阶梯（`L0 → L3`），请查阅 **[核心架构总览](docs/ARCHITECTURE.zh-CN.md)**。

---

## 60 秒零配置快速启动

**环境要求**：**Node.js 24+**（直接使用内置 `node:sqlite` 与原生 TypeScript 执行，无需任何原生模块编译）。

```sh
npm ci
npm run build
npm run preview
```

打开浏览器访问 **[http://127.0.0.1:4217/](http://127.0.0.1:4217/)** 即可体验。

### 跨平台可安装桌面应用（macOS / Windows）与移动端伴侣连接
- **一键导出可安装桌面应用（终端用户电脑无需预装 Node.js）**：通过独立隔离的 `desktop/` 打包层将前端产物与服务端打包为自包含桌面应用（App ID：`ai.unapp.desktop`），直接依托 Electron 内嵌 Node 运行时原生 `node:sqlite` 启动，具备 **Attach-or-Spawn 零端口冲突协同** 与 **菜单栏 / 系统托盘后台保活**：
  - **macOS（`.app` / `.dmg` / `.zip`）**：运行 `npm run desktop:mac`，产物导出至 `desktop/release/`
  - **Windows（`Setup.exe` 安装向导与 `Portable.exe` 免安装版）**：运行 `npm run desktop:win`，产物导出至 `desktop/release/`
  - **GitHub Actions 双端云打包**：支持在 Actions 页面手动触发 `.github/workflows/desktop-release.yml`，或推送 `v*` 版本标签自动构建 macOS 与 Windows 安装包。
- **桌面主宿主 + 移动端自定义连接链接与三层匹配验证**：在 Mac 或 Windows 上打开 **设置 → 移动端连接（Mobile Companion）** 即可零重启动态开启移动端连接端口（默认关闭，仅监听本机回环），支持配置可选外部自定义域名（如 `https://unapp.example.com`）与远程连接密钥；手机端既可扫码直连，也可主动填写域名、Tailscale 地址或 `<桌面IP>:<端口>` 并保存切换多台电脑。连接前先核验桌面 **4 位主机标识码**，并支持 **4 位双向匹配码桌面点击确认**、**一次性 6 位配对码 / 离线二维码** 以及 **远程连接密钥一次性挑战校验** 三种互补验证方式，随时实时同步全部轻应用并按需单点断开授权。详见 [桌面应用导出与移动端伴侣指南](docs/DEPLOYMENT.zh-CN.md#2-桌面主宿主mac-windows-移动端伴侣配对同步)。

### 开箱即用亮点
- **三层无顶栏空间壳层（`UnApp → PA → 轻应用`）与服务市场**：最左侧 PA 侧轨以 8 款内置卡通头像（支持上传自定义裁剪图片、5 款一键场景预设，以及右键快捷菜单一键**编辑资料 / 暂停或恢复 PA / 二次确认删除 PA**）实现 3 秒建助手与跨助手严格空间隔离，内置 **服务市场**（7 大生活/效率分类、26+ 国内外内置插件与自定义插件接入）；中栏以极简清爽的**「常用 / 最近」**管理当前 PA 专属的**轻应用**（`+ 新建轻应用` 0ms 乐观进入实时构建阶段、统一的 `⋯` 与右键菜单、强制删除确认弹窗防护）；主画布彻底移除顶栏、全高通透。
- **「问题回答优先」极简轻应用、宁缺毋滥配图与智能防重叠交互地图**：用户与 PA 共享并共同操作同一份活的轻应用——以 **1–2 个核心组件块（最多 3 块）**直达答案，彻底拆除门户式双排筛选/排序/视图切换栏、卡片正面按钮排与概览地图上的出行方式按钮，并在 `StudioView` 中严格区分推荐指南与个人台账（小规模指南自动隐藏 `+ 新增记录` 与筛选条）。配图坚持「有参考价值才展示、宁缺毋滥」，通过跨领域质量门禁自动剔除站点 Logo、图标、校徽/徽章与细条图；无图或加载异常时媒体槽位直接 `0px` 收起（零装饰占位图，含离线 `.html` 导出）。全站交互地图内建**四向地名标签碰撞避让**与原生级 **Mac 触控板双指捏合/滑动放缩**及移动端双指捏合放缩；点击任意卡片直接进入独立全画布二级详情、路线规划（含驾车/骑行/步行切换）、攻略精读或方案对比页，支持 `⌘[`/`⌘]` 或 `Alt+←`/`Alt+→` 自由后退前进。
- **按轻应用严格隔离运行进度、输入栏忙态控制与后台零焦点抢夺**：输入栏上方的运行进度条、排队列表与右下角 `停止 / 打断 / 排队` 按钮严格绑定当前聚焦的轻应用；后台有轻应用正在生成时，切回 `+ 新建轻应用` 欢迎页或切换到另一空闲轻应用均保持干净空闲的发送态（`↑`），可 `0ms` 并发创建新的轻应用，侧栏为每个运行/排队中的轻应用展示独立转圈，且后台完成时静默落盘、绝不抢夺焦点或清空未发送草稿。
- **实质内容优先、PA 非阻塞主动提问与零压迫感亲切附言**：新建轻应用默认经过实质内容反空壳门禁与全链路零复读文案去重，首轮即交付充实清爽的轻应用（大标题下不再复读用户原提问、卡片徽标与标签零重复）。需要补充 1–3 个关键偏好时，仅在输入栏上方呈现克制的单行独立提问轻提示胶囊（绝不自动弹窗）并点亮柔和待答小圆点；无需选择偏好时，则改为一句亲切自然的 PA 陪伴附言（附 PA 迷你卡通头像与悬停淡入关闭图标，**零待办红点、零按钮催促**）。
- **纯净零任务首屏、零刷新中英文切换与服务端权威 SQLite 同步（Schema v2）**：新配置默认从清爽无样板任务的英文欢迎页起步，在左下角全局唯一 **设置（⚙️ / `⌘,`）→ 通用与外观** 中随时零刷新热切换简体中文；后台按 `paId` 严格分区启用 Schema v2 本地 SQLite 服务端权威水合与脏检查去重自动保存，并内建 `ErrorBoundary` 与热更新分块容错保护。
- **每窗口 `AI 助手 · 模型 · 思考强度 · 本地文件夹` 独立控制栏与用量额度看板**：在 **设置 → AI 助手** 管理本机就绪助手，点击左下角用量入口、**设置 → 用量** 或输入栏助手下拉项实时查看各助手订阅额度窗口与 `今日 / 近 7 天 / 近 30 天` 本地用量统计，并在每个窗口底部独立选择 AI 助手、模型（`/api/agents/models`）、思考强度与关联只读目录；多窗口互不干扰、刷新保留。
- **常开的历史会话预览与可选开启的快照/分叉、左右分屏与独立 `.html` 分享**：在桌面端活跃轻应用右侧边缘通过清爽刻度轨（或在右上角 `⋯` 菜单、侧栏菜单与 `⌘K` 中打开 **历史会话**）随时无损预览任意历史轮次的轻应用界面；更进阶的 **启用快照**（手动/PA 自动快照、彩色刻度高亮与 `⌘K` 快照检索）与 **启用分叉**（多粒度分支克隆）默认关闭，可随时在 **设置 → 通用** 中按需开启，配合主画布 **左右分屏** 与脱敏离线单文件 `.html` 导出。
- **看看示例与拖入文件即生轻应用**：在空白首页点击 **看看示例**（或按 `Cmd/Ctrl + K`）一键体验 8 大经典骨架、渐进式生成与已连接服务；也可直接拖入 `.md`/`.csv` 文件在内存中即时生成交互式阅读或图表界面。

---

## 核心能力矩阵

### 1. 八大高频经典 App 骨架（`Archetype + Delta`）
通过极简版本化差分（相比完整 JSON 载荷平均缩减 **-81.5%**）编译 **8 套不绑定单一厂商的 v1 骨架**：
- **`progress` 与 `budget`**：进度追踪、月度预算上限、图表统计与公式指标。
- **`inbox`**：状态/分类筛选条、列表/表格切换、主从详情摘要与一键分诊。
- **`board`**：按状态分组的看板列、表格视图一键切换与快捷状态流转。
- **`explore`**：多维筛选、价格/评分排序、精选收藏与并排对比。
- **`schedule`**：按日/周分组时间轴、自动时间重叠冲突检测与详情抽屉。
- **`doc`**：零 XSS 声明式 Markdown 阅读器（零 `dangerouslySetInnerHTML`）、大纲目录跳转、`DirtyStateTracker` 本地批注草稿与两阶段 `local-files` 导出。
- **`chart`**：零外部依赖纯内联 SVG 柱状/趋势图、目标参考线、分组 KPI 与交互数据表切换。

### 2. 原生 App 级零 Token 多级下钻、流式渐进生长与三端自适应
- **原生多级页面下钻与轻应用内部多页路由（0-Token）**：内置高频场景与交互式简报支持无需再次调用大模型的瞬时多页面流转与浏览器式后退/前进历史栈（`⌘[`/`⌘]`、`Alt+←`/`Alt+→`）——精选卡片墙 → 独立详情页 → Leaflet 交互地图与驾车/骑行/步行折线轨迹规划、无广告攻略/正文精读、多款横向比价矩阵、纯 TLS 只读邮箱正文浏览以及 `StudioView` 普适记录下钻。
- **流式 Op Patch 与 Prefix-Stable 省 Token 引擎**：区块在稳定 `nodeId` 容器上按帧就地生长且由 `DirtyStateTracker` 保护用户编辑；同时通过前缀稳定化提示词缓存显著压缩多轮系统提示开销（实测多轮可降低 `-91.6%` 重复上下文开销）。
- **多视图导航、左右分屏与受控覆盖层**：声明式 `navStack` 返回栈与面包屑（无损恢复 `ViewState` 与滚动位置）、Radix `modal` / `drawer` / `confirm` 受控弹层、桌面/平板可拖拽宽度的 **主画布左右分屏**（窄屏 `<=720px` 自动降级为双标签切换）、跨应用带参跳转返回条与按需局部动态分析槽位。
- **三端响应式自适应**：一份设备无关 `ViewSpec` 在 **桌面端（`>=1024px`）**、**平板端（`640–1023px`）** 与 **手机端（`<640px`）** 自动完成组件级形态适配，动态缩放零重挂载、移动端零横向溢出，且 `uiChoices` 按设备档位独立分档持久化。

### 3. 多模态附件与有界活跃界面上下文
- **零持久化污染的多模态附件**：支持剪贴板粘贴图片（单张 `<=2 MB`、最多 4 张）与拖拽/选择文本及数据文件（`.md`、`.txt`、`.csv`、`.tsv`、`.json` 及代码文件，`64 KB` 读取上限与截断提示）；附件正文与 base64 绝不写入 `localStorage`、`sessionStorage` 或 SQLite。
- **活跃界面上下文注入**：在已有应用内多轮追问时，自动注入有界脱敏的当前骨架、子视图/覆盖层、选中项、生效筛选、`uiChoices` 偏好及最近最多 4 轮精简对话，覆盖所有支持的后端，不污染 `semanticCache` 且零原始行/凭据泄露。

### 4. 服务市场、本地授权目录与受控 MCP 连接器
- **内置服务市场（7 大类 · 26+ 国内外服务插件）**：按需懒加载的服务市场覆盖全网检索、商品比价、地图出行、新闻知识、邮箱只读（纯 TLS IMAP 支持 QQ 邮箱、163 邮箱、Gmail、iCloud、Outlook）、效率协作与自定义服务插件，统一内建 SSRF 防护与 0-Token 详情/路线富化驱动。
- **本地授权文件夹只读直读**：在设置中白名单授权多个本机目录，并在窗口输入栏一键关联只读文件夹，让本机 Agent 在安全沙箱内直接阅读真实项目或笔记目录。
- **`local-files` 与 `github` 受控 MCP 连接器**：强制 `realpath` 边界校验与敏感文件黑名单拦截（`.env*`、`*.key`、`*.pem`、`.ssh`、`.git`、符号链接），支持离线 Mock + 真实 REST（`GITHUB_TOKEN` 仅驻留服务端），所有写操作（`append_note`、`create_draft`、`comment_issue`）强制经由两阶段宿主确认（`write_preview` → `confirm`）并支持撤销即清。
- **Google Workspace 与外部 HTTPS MCP**：完整支持 Google OAuth + PKCE（`/api/google`）、离线 Mock（`/api/mock-google`）及部署端只读 Streamable HTTP 覆盖（`~/.config/unapp/services.json`，`0600`）。

### 5. 快照版本、离线网页分享与本地日用运维
- **常开的历史会话预览与可选进阶快照 / 分叉（Fork）**：每个轻应用默认自动滚动保留最近 12 步轻量历史节点，开箱即支持通过右侧刻度轨或 **历史会话** 面板随时无损预览任意历史轮次；如需版本管理式的命名快照、PA 自动快照、`⌘K` 快照检索或多粒度独立分支分叉，可随时在 **设置 → 通用** 中开启 **启用快照** 与 **启用分叉**。
- **一键脱敏打包独立可交互 `.html` 小网页**：按需动态加载导出模块，生成零后端依赖的单文件 `.html`（内置离线关键词检索、分类筛选、排序、卡片/表格切换与点击下钻二级详情及返回），严格剥离本机路径、模型配置、对话原文、令牌与不安全链接。
- **加密授权库与多端轻量鉴权**：已授权能力、插件凭据与 Google OAuth 令牌以 AES-256-GCM 加密存储于 `~/.config/unapp/vault.enc.json`（`0600`）；配置 `UNAPP_ACCESS_TOKEN` 与 `UNAPP_WORKSPACE_SCOPE=owner` 即可安全跨局域网/Tailscale 访问。
- **Pinned 后台刷新、助手用量额度与使用频次门控自演化**：已固定 MCP 微应用支持可见性门控只读刷新（`off` / `1m` / `5m` / `15m`）与 `+N` 未读角标，内置跨助手实时订阅额度与本地用量看板、零硬编码路径 macOS LaunchAgent CLI，以及按真实使用频次与新增信号门控的 Soul 反思与 `harness-evolution` 自演化（低频静默零 Token 跳过，附带 Shadow Replay 与精准回滚）。

---

## 实测工程指标

| 指标 | 实测结果 | 说明 |
| --- | --- | --- |
| 开源许可与遥测 | **MIT · 零遥测** | 基于 `@ag-ui/client` 自研轻量 React 运行时，零第三方企业告警 |
| 生产产物总大小（`dist/`） | **约 1.3 MB** | **0 TS 错误**、**0 循环 chunk 告警**、**0 个 `>500 kB` chunk 告警** |
| Archetype + Delta 载荷缩减 | **-81.5%** | 对比等价完整开放式 `design` JSON 体积 |
| L0 零推理快路延迟 | **~20 ms** | 本地语义缓存、模板复用与确定性局部 Patch |
| 流式基准首包延迟（`firstOpMs`） | **~61 ms** | 自动化测试内部 SSE Op Patch 测试桩（`UNAPP_ENABLE_TEST_DEMO=1`） |
| 纯净 Core 独立启动门禁 | **`?extensions=none`** | 零扩展加载下完整支持骨架、流式、多视图、MCP、Pin 与 SQLite |

---

## 文档导航索引

浏览完整 **[中文文档索引](docs/README.zh-CN.md)**（[English Docs Index](docs/README.md)），或按角色直达：

| 分类 | 中文文档 | English |
| --- | --- | --- |
| **快速上手与日常部署** | [工作区与快捷键](docs/WORKSPACE.zh-CN.md) · [部署、加密库与 LaunchAgent](docs/DEPLOYMENT.zh-CN.md) | [Workspace & Shortcuts](docs/WORKSPACE.md) · [Deployment, Vault & LaunchAgent](docs/DEPLOYMENT.md) |
| **核心架构与协议** | [核心架构（Core + Extensions）](docs/ARCHITECTURE.zh-CN.md) · [经典骨架](docs/ARCHETYPES.zh-CN.md) · [数据视图分离](docs/DATASETS.zh-CN.md) · [流式协议与模型提供方](docs/STREAMING.zh-CN.md) · [多视图导航](docs/NAVIGATION.zh-CN.md) · [多端自适应](docs/RESPONSIVE.zh-CN.md) | [Architecture](docs/ARCHITECTURE.md) · [Classic Archetypes](docs/ARCHETYPES.md) · [Data-View Separation](docs/DATASETS.md) · [Streaming & Providers](docs/STREAMING.md) · [Multi-View Navigation](docs/NAVIGATION.md) · [Responsive Rendering](docs/RESPONSIVE.md) |
| **连接器与偏好缓存** | [受控 MCP 连接器](docs/MCP_CONNECTORS.zh-CN.md) · [服务流程](docs/MCP.zh-CN.md) · [Google 连接器](docs/GOOGLE.zh-CN.md) · [Google 离线 Mock](docs/GOOGLE-MOCK.zh-CN.md) · [显示偏好](docs/UI-CHOICES.zh-CN.md) · [本地语义缓存](docs/SEMANTIC-CACHE.zh-CN.md) | [Managed MCP Connectors](docs/MCP_CONNECTORS.md) · [Service Workflows](docs/MCP.md) · [Google Connector](docs/GOOGLE.md) · [Google Mock](docs/GOOGLE-MOCK.md) · [Display Preferences](docs/UI-CHOICES.md) · [Semantic Cache](docs/SEMANTIC-CACHE.md) |
| **可选扩展与自演化** | [Harness 自演化](docs/HARNESS_EVOLUTION.zh-CN.md) · [多位个人助手](docs/MULTI-PA.zh-CN.md) · [任务对话记录](docs/CONVERSATION.zh-CN.md) | [Harness Self-Evolution](docs/HARNESS_EVOLUTION.md) · [Multi-PA Collaboration](docs/MULTI-PA.md) · [Task Conversations](docs/CONVERSATION.md) |
| **开源治理与安全** | [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [变更日志](CHANGELOG.md) | — |

---

## 公开路线图（Roadmap）

- [x] 四级界面生成阶梯（`L0 → L3`）、8 套经典 App 骨架与四层数据视图分离
- [x] 统一后端目录与流式桥接（15 个本地订阅 Agent + OpenAI-Compatible、AG-UI 与自定义 ACP）
- [x] 受控 `local-files` 与 `github` MCP 连接器及两阶段写确认门禁
- [x] AES-256-GCM 加密授权库、局域网/Tailscale 多端鉴权、Pinned 主动刷新与 macOS 常驻脚本
- [x] 跨平台可安装桌面应用（macOS `.app`/`.dmg` 与 Windows `Setup.exe`/便携版）、移动端自定义桌面链接（域名 / Tailscale / IP+端口）及三层连接匹配验证机制
- [x] 声明式 L1/L2 Harness 自演化与 Shadow Replay 账本
- [ ] 面向社区的自定义骨架与只读 MCP 连接器 SDK 模板
- [ ] 可选加密 SQLite 备份/导出与多工作区档案切换
- [ ] 扩展更多高频经典骨架（如结构化对比矩阵与月历网格）

---

## 贡献与安全

- **参与贡献**：请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，了解环境要求、Core/Extensions 目录边界、离线验证命令（`npm run build`、`npm test`、隔离 Playwright 回归）与 PR 提交清单。
- **安全策略**：UnApp 强制宿主控制安全边界，绝不将密钥、令牌或一次性写确认凭据写入浏览器存储或 SQLite。安全信任模型与私有漏洞反馈通道详见 [SECURITY.md](SECURITY.md)。
- **社区行为准则**：所有社区互动均遵循 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

---

## 开源许可与致谢

本项目基于 **[MIT License](LICENSE)** 开源（`Copyright (c) 2026 UnApp Contributors`）。

衷心致谢以下优秀开源项目与生态标准：
- **[AG-UI](https://github.com/ag-ui-protocol/ag-ui)**（`@ag-ui/client`、`@ag-ui/core`、`@ag-ui/antigravity`）提供 Agent 与 UI 之间的事件流协议
- **[Agent Client Protocol (ACP)](https://agentclientprotocol.com/)**（`@agentclientprotocol/sdk`，Apache-2.0）提供通用本地订阅编程 Agent 接入协议
- **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)**（`@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`）提供受控工具与资源边界
- **[Radix UI](https://www.radix-ui.com/)** 提供无障碍对话框、抽屉、下拉菜单与提示原语
- **[Leaflet](https://leafletjs.com/)** 与 **[Lucide](https://lucide.dev/)** 提供轻量地图与清晰矢量图标
