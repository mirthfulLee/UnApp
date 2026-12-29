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

**UnApp** 是一个基于 MIT 许可、本地优先（Local-first）、意图驱动的**个人助手（Personal Agent, `PA`）**工作台，搭载基于 **OpenUI Lang 1.0**（`thesysdev/openui`，MIT）与**「最小充分界面（Minimum Sufficient UI）」**理念构建的人性化自适应交互画布：

- **`UnApp`** —— 统一宿主运行时与本地优先个人工作台。
- **`PA`** —— 位于最外侧导航轨中的各位**个人助手（Personal Agent）**，拥有严格隔离的任务记录、记忆与偏好。
- **自适应交互画布** —— 每项任务按需匹配最轻盈的呈现形态：当文字或代码足以回答时直接输出清爽 **Markdown**；当对比决策、地图出行、图表分析、待办清单、实时算式或多步人工确认执行需要交互界面时，即时流式生长紧凑的 **OpenUI Lang** 交互组件（覆盖叙事层、视觉决策层、可编辑状态层与行动执行审批层）。

它既不把个人事务锁死在几十个僵化的 SaaS 孤岛里，也不把简单问答硬塞进臃肿的仪表盘壳子里；而是从空白意图入口（或拖入 `.pdf`/`.docx`/`.xlsx`/`.pptx`/`.md`/`.csv` 文件、粘贴截图）出发，直接流式生成高密度 OpenUI Lang 交互画布并通过 `mergeStatements` 多轮增量演进，支持带零噪声无变化跳过门控的**活画布自动更新与条件盯盘**，结合受控 MCP 数据连接器，在本地 SQLite 中支持单列表一键置顶、历史会话回看、左右分屏对比、内容感知多格式导出（`.html`、`.md`、`.pdf`、`.xlsx`、`.csv`、`.pptx`）以及带 5 秒撤销的安全删除。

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
| **界面生成** | 每轮从零生成脆弱页面；延迟高、Token 浪费大 | 人工硬编码；无法按需加字段、改布局或拼子视图 | **OpenUI Lang 1.0 + 最小充分界面**：纯文本足够时直出 Markdown；需要交互时流式生成高紧凑 OpenUI 组件 + `mergeStatements` 增量补丁 |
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
- **桌面主宿主 + 移动端自定义连接链接与三层匹配验证**：在 Mac 或 Windows 上打开 **设置 → 移动端连接（Mobile Companion）** 即可零重启动态开启移动端连接端口（默认关闭，仅监听本机回环），支持配置可选外部自定义域名（如 `https://unapp.example.com`）与远程连接密钥；手机端既可扫码直连，也可主动填写域名、Tailscale 地址或 `<桌面IP>:<端口>` 并保存切换多台电脑。连接前先核验桌面 **4 位主机标识码**，并支持 **4 位双向匹配码桌面点击确认**、**一次性 6 位配对码 / 离线二维码** 以及 **远程连接密钥一次性挑战校验** 三种互补验证方式，随时实时同步全部任务并按需单点断开授权。详见 [桌面应用导出与移动端伴侣指南](docs/DEPLOYMENT.zh-CN.md#2-桌面主宿主mac-windows-移动端伴侣配对同步)。

### 开箱即用亮点
- **动词优先极简壳层、分类 PA 角色预设与单列表置顶侧栏**：最左侧 PA 侧轨支持按四大分类（**研发工程 / 高效办公 / 行程与生活 / 研究与创作**，9 款精选角色 + 空白自定义，新建 PA 时自动注入初始 `Harness^2` `Soul + L1 + L2` 个性化种子并随日常使用持续自演化，详见 [PA 分类角色预设指南](docs/PA_PRESETS_HARNESS.zh-CN.md)）快速创建跨助手严格隔离的个人助手，搭配 8 款内置卡通头像、上传自定义头像及右键**编辑资料 / 暂停或恢复 PA / 确认删除 PA**；内置 **服务市场**（7 大分类、36 款内置服务覆盖搜索出行、有状态浏览器桥接、办公 IM、macOS 原生应用与自定义插件）；中栏采用干净的**单列表置顶**结构（`+ 新建`、一键 **置顶 / 取消置顶** 浮至顶部并带精巧置顶图标、统一的 `⋯` 与右键菜单、删除确认弹窗及 5 秒撤销提示条）；主画布无顶栏干扰、全高通透。
- **OpenUI Lang 1.0 自适应交互画布与「最小充分界面」**：基于 MIT 协议 `@openuidev/lang-core` + `@openuidev/react-lang`（`publishObservability={false}`、`OPENUI_TELEMETRY_DISABLED=1`、`DO_NOT_TRACK=1`，零遥测），按任务复杂度自动匹配最合适的交互层级：
  - **第一层（叙事层）**：概念问答与代码解析直出清爽排版 Markdown（`SafeMarkdown`、`Callout`、`CodeBlock`），绝不硬套多余卡片或仪表盘外壳。
  - **第二层（视觉决策层）**：高紧凑流式渲染 `ScenarioPicks`、`ComparisonArena`（`Spec` 参数胶囊、主题色 `Rating` 评分条、动态维度排序、二级详情与并排对比页）、`MetricBento`、纯 SVG `Chart`（柱状/折线/面积/环形图）、`DataTable`、`Timeline` 及具备四向地名防重叠标签与触控板/移动端双指捏合放缩的 Leaflet `SpatialMap`。配图经 `/api/media/image` 校验，无图或加载失败时 `0px` 自动收起。
  - **第三层（可编辑状态层）**：持久化可勾选 `Checklist`、`DraftEditor`、响应式 `$var` `Slider`/`Switch`/`Form` 计算器，以及多轮追问的**显式双模式画布演进**——局部微调默认采用 `# mode: patch`，保持既有画布主体持续可见并在顶部轻量横幅下原地流式更新（`mergeLiveOpenUIStream` / `mergeStatements`）；需要彻底重绘时声明 `# mode: redraw`，先立即清空旧画布再从零流式绘制全新界面并清理过期 `$var` 状态（旧轮次画面始终保留在右侧时间轴预览中，开启快照后自动留存重绘前里程碑快照）。
  - **第四层（行动执行、人工审批、电脑操控与可下载成果物）**：可折叠的多步里程碑进度卡 `TaskProgress`（支持暂停/继续/取消）、支持确认前就地编辑与目标窗口预览的内联确认卡 `ActionConfirmCard`、实时 `ComputerUseViewport` 桌面操控视窗，以及可直接下载并按需保存到关联文件夹的 `DeliverableCard` / `DeliverableGroup` 成果卡（`.xlsx`、`.pptx`、`.pdf`、`.md`、`.csv`）；底层由**三层执行安全策略**、非阻塞槽位释放引擎以及默认关闭的 macOS/Windows 辅助功能优先[跨平台电脑操控](docs/COMPUTER_USE.zh-CN.md)（不可变凭据黑名单、人机验证自动移交人工与 `Cmd/Ctrl+Shift+.` 全局急停）统一保护。
- **活画布自动更新与条件盯盘**：只需自然语言一句（如 *“每天早上 8:30 帮我更新今日天气和 AI 要闻”* 或 *“每 6 小时盯一下价格跌破 1200 元提醒我”*）或从菜单打开 **自动更新…**（纯自然语言频率芯片，零 cron 表达式），即可让任意画布持续保鲜。普通任务保持 `0px` 零视觉干扰；活画布顶部展示轻巧状态胶囊，后台严格受限于只读安全边界并通过两级无变化跳过门控避免刷屏，仅在确实有新变化时原地更新画布、追加时间轴节点，并在侧栏显示未读变更摘要与系统提醒。
- **多格式办公文档 / PDF 解析与内容感知便携导出**：直接在输入栏拖入或选择 `.pdf`、`.docx`、`.xlsx`、`.pptx`、`.csv`、`.tsv`、Markdown、代码与图片，本机零外部依赖解析工作表、数值统计、页面与幻灯片结构（含扫描件友好提示），直接转化为可交互 OpenUI 画布。普通问答界面绝不堆砌导出按钮栏；点击 **分享** 即弹出内容感知导出菜单——始终提供 `.html`、`.md`、`.pdf`，并在画布包含表格/对比/指标/清单时动态展示 `.xlsx`/`.csv`，在多模块结构化画布下动态展示 `.pptx`。
- **按任务严格隔离运行进度与同后端多任务真并发**：双层并发调度允许同一 Agent 后端并行处理多项独立任务（零 `busy` 冲突），同时将运行进度条、队列与忙态控制严格限定在当前聚焦任务内；点击 `+ 新建` 或切换到空闲任务时始终保持干净发送态，后台完成静默落盘不抢焦点。
- **PA 非阻塞主动提问与亲切陪伴附言**：确实存在关键分叉偏好时，PA 仅在输入框上方展示单行轻提示胶囊（绝不自动弹窗）并点亮柔和待答小圆点；开放式探索则改为一句带 PA 迷你头像的亲切附言（零待办红点）。
- **纯净零任务首屏、零刷新中英文切换与服务端权威 SQLite 同步（Schema v3）**：新配置默认从清爽无样板任务的英文欢迎页起步，可在 **设置 → 通用与外观** 随时零刷新切换简体中文；后台按 `paId` 严格分区启用 Schema v3 本地 SQLite 服务端权威水合与脏检查去重保存，内建 `ErrorBoundary` 与热更新容错保护。
- **每窗口 `AI 助手 · 模型 · 思考强度 · 本地文件夹` 独立控制栏、默认开启的上下文占用圆环与用量看板**：在 **设置 → AI 助手** 管理就绪后端，在 **设置 → 用量** 实时查看订阅额度窗口与 `今日 / 近 7 天 / 近 30 天` 用量统计，并在每项任务底部独立选择 AI 助手、模型、思考强度与只读目录；输入栏右侧默认展示精巧的**会话上下文占用圆环**，实时呈现上下文比例（支持悬停/点击查看 Token 明细及保留当前画布的一键 **重置上下文**，可在 **设置 → 通用与外观** 中随时关闭），配置刷新持久保留。
- **顶部标题对齐的统一实时执行阶段、按需展开完整请求与零重复悬停预览**：执行阶段将任务标题置于统一进度卡上方，顺序步骤自动将前置步骤切换为已完成对勾仅保留当前活动步旋转；长文本或多行提示支持按需点击 **查看完整请求** 展开/收起；输入栏上方的运行与排队条目仅在文本发生横向截断或包含换行时才弹出完整预览气泡，避免短单行请求出现重复弹窗。
- **常开的历史会话预览、可选快照与分叉、左右分屏与独立 `.html` 分享**：桌面端活跃画布右侧边缘提供轻量刻度轨（或通过 `⋯` 菜单与 `⌘K` 打开 **历史会话**）随时无损预览历史轮次；**启用快照** 与 **启用分叉** 默认关闭，可按需在 **设置 → 通用** 中开启，并支持左右分屏与脱敏独立 `.html` 分享（`由 UnApp 生成`）。
- **看看示例与拖入文件即刻查看**：在空白首页点击 **看看示例**（或按 `Cmd/Ctrl + K`）体验交互样例，或直接拖入 `.md`/`.csv` 文件在内存中即时展开阅读与图表分析。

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
- **画布内部零 Token 多级下钻与多页路由**：交互画布与内置视图支持无需再次调用大模型的瞬时多页面流转与浏览器式后退/前进历史栈（`⌘[`/`⌘]`、`Alt+←`/`Alt+→`）——精选卡片 → 独立详情页 → Leaflet 交互地图与路线规划、正文精读、多款横向对比矩阵与纯 TLS 只读邮箱浏览。
- **流式 Op Patch 与 Prefix-Stable 省 Token 引擎**：区块在稳定 `nodeId` 容器上按帧就地生长且由 `DirtyStateTracker` 保护用户编辑；同时通过前缀稳定化提示词缓存显著压缩多轮系统提示开销（实测多轮可降低 `-91.6%` 重复上下文开销）。
- **多视图导航、左右分屏与受控覆盖层**：声明式 `navStack` 返回栈与面包屑（无损恢复 `ViewState` 与滚动位置）、Radix `modal` / `drawer` / `confirm` 受控弹层、桌面/平板可拖拽宽度的 **主画布左右分屏**（窄屏 `<=720px` 自动降级为双标签切换）、跨应用带参跳转返回条与按需局部动态分析槽位。
- **三端响应式自适应**：一份设备无关 `ViewSpec` 在 **桌面端（`>=1024px`）**、**平板端（`640–1023px`）** 与 **手机端（`<640px`）** 自动完成组件级形态适配，动态缩放零重挂载、移动端零横向溢出，且 `uiChoices` 按设备档位独立分档持久化。

### 3. 多模态附件与有界活跃界面上下文
- **零持久化污染的多模态与办公文档 / PDF 解析**：支持粘贴图片（单张 `<=2 MB`、最多 4 张）、拖入/选择办公文档与 PDF（`.pdf`、`.docx`、`.xlsx`、`.pptx`，上限 `15 MB`，本机桥接内置防 XXE 与 Zip 炸弹限制，自动提取工作表、页数与数值统计）以及文本与代码文件（`.md`、`.txt`、`.csv`、`.tsv`、`.json` 等）；原始二进制与 base64 绝不写入 `localStorage`、`sessionStorage` 或 SQLite。
- **活跃界面上下文注入**：在已有应用内多轮追问时，自动注入有界脱敏的当前骨架、子视图/覆盖层、选中项、生效筛选、`uiChoices` 偏好及最近最多 4 轮精简对话，覆盖所有支持的后端，不污染 `semanticCache` 且零原始行/凭据泄露。

### 4. 服务市场、本地授权目录与受控 MCP 连接器
- **内置服务市场（7 大类 · 36 款国内外服务插件）与四层跨 App 操控**：按需懒加载的服务市场除覆盖全网检索、地图出行、邮箱只读（纯 TLS IMAP）外，全面集成 **有状态浏览器桥接**（零依赖 Chrome/Edge MV3 伴侣扩展、独立持久化登录 Profile、MIT `Agent-Reach` 快检与 Apache-2.0 `@playwright/mcp` 复用、小红书草稿与淘宝/京东比价加购及代码级 `HardPaymentBlocker` 支付硬锁）、**开放办公 IM 连接器**（飞书/Lark `lark-mcp` + OpenAPI、Slack、Telegram）、**macOS 原生应用与快捷指令**（iMessage、备忘录、提醒事项、日历、邮件、快捷指令）以及 **混合 AX + 离线 OCR 电脑操控与声明式 App Skills（`skills/apps/*/SKILL.md`）**，详见 [跨 App 操控指南](docs/APP_ACCESS.zh-CN.md)。
- **本地授权文件夹与独立 Coding Agent 持久子会话**：在设置中白名单授权本机目录供 PA 只读查阅，或由 PA 通过内置 MCP（`coding_session_start / send / inspect / list / control`）在授权仓库内派发独立持久化开发子会话（支持 `in-place` 与 `git-worktree` 隔离），在画布渲染 `CodingSessionCard` / `CodeDiffViewer` / `TestRunSummary` 并支持同会话多轮追问与 Tier 3 `ActionConfirmCard` 安全审批，详见 [独立开发子会话指南](docs/CODING_SESSIONS.zh-CN.md)。
- **`local-files` 与 `github` 受控 MCP 连接器**：强制 `realpath` 边界校验与敏感文件黑名单拦截（`.env*`、`*.key`、`*.pem`、`.ssh`、`.git`、符号链接），支持离线 Mock + 真实 REST（`GITHUB_TOKEN` 仅驻留服务端），所有写操作（`append_note`、`create_draft`、`comment_issue`）强制经由两阶段宿主确认（`write_preview` → `confirm`）并支持撤销即清。
- **Google Workspace 与外部 HTTPS MCP**：完整支持 Google OAuth + PKCE（`/api/google`）、离线 Mock（`/api/mock-google`）及部署端只读 Streamable HTTP 覆盖（`~/.config/unapp/services.json`，`0600`）。

### 5. 快照版本、离线网页分享与本地日用运维
- **常开的历史会话预览与可选进阶快照 / 分叉（Fork）**：每项任务默认自动滚动保留最近 12 步轻量历史节点，开箱即支持通过右侧刻度轨或 **历史会话** 面板随时无损预览任意历史轮次；如需命名快照、PA 自动快照、`⌘K` 快照检索或独立分支分叉，可随时在 **设置 → 通用** 中开启 **启用快照** 与 **启用分叉**。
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
| **连接器与偏好缓存** | [跨 App 操控指南](docs/APP_ACCESS.zh-CN.md) · [独立开发子会话](docs/CODING_SESSIONS.zh-CN.md) · [受控 MCP 连接器](docs/MCP_CONNECTORS.zh-CN.md) · [跨平台电脑操控](docs/COMPUTER_USE.zh-CN.md) · [服务流程](docs/MCP.zh-CN.md) · [Google 连接器](docs/GOOGLE.zh-CN.md) · [Google 离线 Mock](docs/GOOGLE-MOCK.zh-CN.md) · [显示偏好](docs/UI-CHOICES.zh-CN.md) · [本地语义缓存](docs/SEMANTIC-CACHE.zh-CN.md) | [Cross-App Access](docs/APP_ACCESS.md) · [Coding Agent Sessions](docs/CODING_SESSIONS.md) · [Managed MCP Connectors](docs/MCP_CONNECTORS.md) · [Cross-Platform Computer Use](docs/COMPUTER_USE.md) · [Service Workflows](docs/MCP.md) · [Google Connector](docs/GOOGLE.md) · [Google Mock](docs/GOOGLE-MOCK.md) · [Display Preferences](docs/UI-CHOICES.md) · [Semantic Cache](docs/SEMANTIC-CACHE.md) |
| **可选扩展与自演化** | [PA 分类角色预设](docs/PA_PRESETS_HARNESS.zh-CN.md) · [Harness 自演化](docs/HARNESS_EVOLUTION.zh-CN.md) · [多位个人助手](docs/MULTI-PA.zh-CN.md) · [任务对话记录](docs/CONVERSATION.zh-CN.md) | [PA Role Presets & `Harness^2` Seeds](docs/PA_PRESETS_HARNESS.md) · [Harness Self-Evolution](docs/HARNESS_EVOLUTION.md) · [Multi-PA Collaboration](docs/MULTI-PA.md) · [Task Conversations](docs/CONVERSATION.md) |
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
- **[OpenUI](https://github.com/thesysdev/openui)**（`@openuidev/lang-core`、`@openuidev/react-lang`，MIT）提供高紧凑流式 OpenUI Lang 1.0 渲染与增量 `mergeStatements` 能力
- **[AG-UI](https://github.com/ag-ui-protocol/ag-ui)**（`@ag-ui/client`、`@ag-ui/core`、`@ag-ui/antigravity`）提供 Agent 与 UI 之间的事件流协议
- **[Agent Client Protocol (ACP)](https://agentclientprotocol.com/)**（`@agentclientprotocol/sdk`，Apache-2.0）提供通用本地订阅编程 Agent 接入协议
- **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)**（`@modelcontextprotocol/sdk`、`@modelcontextprotocol/ext-apps`）提供受控工具与资源边界
- **[Radix UI](https://www.radix-ui.com/)** 提供无障碍对话框、抽屉、下拉菜单与提示原语
- **[Leaflet](https://leafletjs.com/)** 与 **[Lucide](https://lucide.dev/)** 提供轻量地图与清晰矢量图标
