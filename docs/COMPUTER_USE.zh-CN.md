# 跨平台电脑操控（macOS + Windows）

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](COMPUTER_USE.md)

UnApp 内置面向个人助手（`PA`）的**跨平台辅助功能优先电脑操控引擎（`bridge/computerUse/`）**，支持在 **macOS** 与 **Windows** 上安全地查看并操作桌面应用，并统一暴露给 Codex、Claude Code、Antigravity、ACP 助手与 OpenAI-Compatible 等全部后端。

---

## 1. 执行优先级（优先程序化，零抢占鼠标）

UnApp 始终按照从快到慢、从确定到视觉的顺序执行任务：

1. **程序化 / CLI / 本地文件 / 服务插件优先**：最快、最省 Token、确定性最高。
2. **系统辅助功能树后台操控（macOS `AXPress`/`AXValue`，Windows `System.Windows.Automation`）**：通过结构化控件索引在后台执行点击与填写，不抢占用户物理鼠标；写值后等待约 250ms 进行读回校验（`verified`、`unverified_noop`、`unverified_mismatch`、`unverified_synthetic`）。
3. **单窗口截图与坐标回退**：仅在自定义画布或视觉核对需要时，按目标窗口 ID / 边界**仅截取目标窗口**，存入受鉴权的纯内存 LRU 环形缓冲区（`Cache-Control: no-store`，绝不落盘到 SQLite 或 Git）。

---

## 2. 跨平台驱动实现

| 平台 | 驱动模块 | 技术实现 | Stdin 与零弹窗安全 |
| --- | --- | --- | --- |
| **macOS (`darwin`)** | `bridge/computerUse/macosDriver.ts` | 被动式权限预检（无弹窗版 `AXIsProcessTrusted()` 与 `CGPreflightScreenCaptureAccess()`）、JXA `System Events` / `CoreGraphics` 控件树遍历（上限 80 个交互元素、`2500ms` 超时）、`/usr/sbin/screencapture -x -o -l <windowId>` 写入 `0600` 临时文件读入内存后立即销毁。 | 所有动作参数与文本值均通过 **stdin JSON** 传入（绝不经由 shell argv）；打开设置页面绝不主动弹出系统权限窗，仅在用户明确点击 **打开系统设置** 时跳转。 |
| **Windows (`win32`)** | `bridge/computerUse/windowsDriver.ts` | 通过 `powershell.exe -NoProfile -NonInteractive -Command -` 运行内嵌 C# `.NET` `System.Windows.Automation`（`AutomationElement`、`TreeWalker`、`InvokePattern`、`ValuePattern`、`TogglePattern`、`ScrollPattern`）与 `User32`/`System.Drawing` 单窗口截图。 | 命令与文本均经由 **UTF-8 stdin JSON** 传入并返回读回校验结果；随 `desktop/app-bundle/` 自动打包进 macOS `.dmg` 与 Windows `Setup.exe`。 |
| **确定性 Mock 驱动** | `bridge/computerUse/mockDriver.ts` | 设置 `UNAPP_COMPUTER_USE_MOCK=1` 启用，内置 `Notes`、`WeChat`、`Safari`、人机验证测试窗口与 SVG 窗口预览帧，专供单元测试、CI 与 Playwright E2E 使用。 | 自动化测试全程零系统弹窗、零真实桌面点击。 |

---

## 3. 三层安全策略与不可变红线

可在 **设置 → 电脑操控** 中按需开启与配置（**默认关闭**）：

- **永久拒绝红线（`deny`）**：
  - 总开关 `computerUse.enabled === false` 时拒绝一切电脑操控请求（含窗口列表、控件树读取与单窗口截图）。
  - **不可变凭据与安全黑名单**：密码管理器（`1Password`、`Bitwarden`、`KeePassXC`、`LastPass`、`Dashlane`）、`钥匙串访问` / `Keychain Access` / `密码`、系统认证进程（`SecurityAgent`、`CredentialUIBroker`、UAC）、`系统设置 > 密码` 以及终端 `sudo`/密码提示永久屏蔽，即使切换至「所有常规应用」模式也无法绕过，且禁止加入白名单。
  - **应用白名单范围**：默认使用白名单模式（内置 `Safari`、`Google Chrome`、`Notes`、`Reminders`、`Calendar`，可在设置页增删应用标签）；未在白名单内的应用直接拦截。
- **人机验证 / 登录 / 2FA 自动移交人工（绝不绕过）**：
  - 当窗口检查检测到 CAPTCHA、人机验证、Cloudflare Turnstile、密码输入框或 2FA 验证码时，系统自动将当前会话切换至 **`takeover`（需要人工验证）** 并释放并发槽位，交由用户亲自完成，绝不尝试破解或绕过。
- **Tier 0（`auto`）**：允许应用内的 `list_windows`、`inspect_window`、`capture_window`。
- **Tier 1（`scoped`）**：在「仅在发送、提交、删除等关键动作前确认（推荐）」模式下，允许在授权应用内安全滚动、切换或填写草稿内容（不提交）。
- **Tier 2（`confirm` — 强制弹出 `ActionConfirmCard`）**：
  - 任何涉及不可逆终端动作的控件（`发送`、`提交`、`付款`、`支付`、`购买`、`下单`、`删除`、`移除`、`发布`、`确认发送` 及英文 `Send`、`Submit`、`Pay`、`Buy`、`Checkout`、`Delete`、`Publish`、`Confirm` 等）、按下 `Enter`/`Return` 或 `Cmd/Ctrl+Enter`、坐标回退点击，或当开启「每一步点击或输入前均需确认」时的所有写操作。
  - `ActionConfirmCard` 内联展示最新目标窗口预览图与即将操作的控件名，确认无误后再执行。

---

## 4. 一键人工接管、全局急停与 `ComputerUseViewport`

- **实时电脑操控台与目标控件高亮框（`src/LiveExecutionStage.tsx`）**：即便最终回复或 OpenUI Lang 尚未开始输出，只要收到 `computer_use_live` 实时快照，主画布即自动挂载响应式的**实时电脑操控台**——展示目标应用窗口实时预览图、按窗口坐标归一化计算的**目标控件高亮矩形框与浮动动作标签**（如 `点击：发送` / `输入：草稿`）、按时间排序的读回校验动作流（`已读回校验 ✓`）、内联 **暂停 / 我来接管**、**交回继续**、**急停 (⌘⇧.)** 控件以及内联 Tier 2 `ActionConfirmCard` 确认卡片。
- **OpenUI 第四层 `ComputerUseViewport`**：展示目标应用与窗口标题、实时状态胶囊（`操控中`、`我已接管`、`待确认`、`需要人工验证`、`已完成`、`已急停`）、单窗口预览缩略图、最近操作与读回校验徽章（`已读回校验 ✓`），以及 **我来接管**、**交回继续**、**停止** 快捷按钮。
- **零饥饿人工接管与恢复重检**：点击 **我来接管** 后立即暂停会话并释放后台推理并发槽位（绝不阻塞其他并发任务），并按需将目标应用窗口置前方便用户直接操作；点击 **交回继续** 时自动重新检查最新控件树并刷新窗口截图，让 PA 立刻看到用户刚刚修改的结果。
- **顶部/输入框实时状态条与全局急停快捷键（`Cmd+Shift+.` / `Ctrl+Shift+.`）**：当任意电脑操控会话活跃时，输入框上方显示轻量化状态条（含一键接管/继续与急停按钮）；按下 `Cmd+Shift+.`（macOS）或 `Ctrl+Shift+.`（Windows/Linux）可立即中止所有任务中的电脑操控操作。
- **全后端实时 MCP 桥接**：内置于 UnApp stdio MCP 服务（`node bridge/server.ts computer-use` / `mcp-server.mjs computer-use`），提供 `computer_list_windows`、`computer_inspect_window`（支持 `ocrMode: "auto" | "always" | "never"`）、`computer_capture_window`、`computer_use_match_skill` 与受策略门控的 `computer_act`。当由活跃的本地 Bridge 拉起并注入回环上下文（`UNAPP_INTERNAL_BRIDGE_URL` + 进程内随机 `UNAPP_INTERNAL_BRIDGE_TOKEN` + `UNAPP_ACTIVE_TASK_ID`）时，MCP 调用直接转发至进程内 `ComputerUseController` 与 `TaskExecutionRegistry`，将窗口截图、目标控件坐标框与 Tier 2 确认提案实时推送到浏览器画布（无 Bridge 地址时自动回退至本地驱动）。
- **离线 `.html` 分享隐私脱敏**：导出独立 `.html` 快照时自动剥离 `ComputerUseViewport` 与持久化 `executionTrace` 中的全部 `/api/computer-use/screenshots/*` 截图链接与 `cu_sess_*` / `cu_frame_*` 标识，仅保留安全文本回执（`已通过电脑操控完成 · 窗口画面已脱敏隐藏`）。

---

## 5. 混合无障碍 + 本地极速离线窗口 OCR（`ocrEngine.ts` 与 `hybridFusion.ts`）

针对微信 Mac 4.x 及诸多 Qt / Electron 自绘桌面应用隐藏或残缺暴露原生控件树的痛点，UnApp 在零外部依赖的前提下提供系统级离线 OCR 融合感知：

- **macOS 原生 `Vision.framework` OCR**：基于 `VNRecognizeTextRequest`（`.accurate` 高精度模式、`usesLanguageCorrection = true`、`recognitionLanguages = ["zh-Hans", "en-US"]`）按需编译并缓存于用户临时缓存目录（绝不提交编译产物到 Git），自动将 Vision 左下角归一化 `boundingBox` 精确转换为与截图及 `ComputerUseViewport` 一致的左上角原点像素坐标并兼容 Retina 缩放。
- **Windows 原生 `Windows.Media.Ocr` OCR**：通过 PowerShell / WinRT（`Windows.Media.Ocr.OcrEngine` 与 `BitmapDecoder`）经 UTF-8 stdin 传入截图路径，返回完全一致的 `{ text, confidence, bounds }[]` JSON 结构。
- **混合快照融合（`ocrMode: "auto" | "always" | "never"`，默认 `"auto"`）**：
  - 当目标窗口有效业务 AX 节点稀少（自动过滤系统关闭/最小化/缩放等窗口边框按钮）或显式指定 `"always"` 时，自动对单窗口截图执行本地 OCR。
  - 自动去重与已有明确标签 AX 控件高度重叠的 OCR 文本块，同时保留自绘容器内部的联系人、搜索框、聊天消息气泡等文本。
  - 融合输出 `source: "ocr"`、`role: "ocr_text"`、`text`、`confidence`、屏幕绝对 `bounds` 与窗口相对 `relativeBounds`，支持直接按语义点击 OCR 控件并在 `ComputerUseViewport` 中高亮框选该包围盒。
- **安全黑名单严格继承**：OCR 在截图与识别前同样执行不可变密码/钥匙串黑名单校验（钥匙串访问、1Password、Bitwarden、系统设置密码页、`sudo` 密码终端一律禁止），检测到密码门控自动跳过 OCR，若自绘画面内通过 OCR 识别出人机验证或登录挑战则同样自动转入人工接管（`takeover`）。

---

## 6. 声明式 App Skills 导航手册引擎（`skills/apps/*/SKILL.md` 与 `appSkills.ts`）

UnApp 严守通用引擎与业务解耦原则，不向电脑操控核心硬编码任何具体应用的 `if/else` 逻辑，而是通过通用声明式 `skills/apps/<skill-id>/SKILL.md`（并支持通过 `UNAPP_USER_SKILLS_DIR` 或 `~/.unapp/skills/apps` 加载用户自定义技能）驱动应用导航与核验：

- **YAML Frontmatter 规范**：包含 `id`、`title`、`match`（`appNames` / `bundleIds` / `processNames` / `domains`）、`preferredStrategy`（`hybrid-ax-ocr` / `browser-bridge` / `native-api`）、`shortcuts`、`verificationInvariants`、`confirmRequiredActions`、`blockedActions`。
- **首批内置高频技能**：
  - `skills/apps/wechat-desktop/SKILL.md`（微信桌面端）：声明后台混合 OCR 读取会话与未读摘要流程，以及发消息安全流（`Cmd/Ctrl+F` 搜索 → **右侧顶部聊天标题区 OCR 强制核验目标联系人/群名一致** → 填入草稿并读回核对 → 弹出附最新窗口预览截图的 `ActionConfirmCard` 确认后才发送）。
  - `skills/apps/xiaohongshu-creator/SKILL.md`（小红书网页与创作者中心）：优先走有状态浏览器桥接，默认草稿优先预填（`存草稿`），发布前强制人工确认。
  - `skills/apps/shopping-checkout-guard/SKILL.md`（电商比价与加购守卫）：核验精确 SKU 与价格，严格止步购物车或确认订单预览页，硬禁止触碰任何支付控件。
- **全后端自动感知**：`computer_inspect_window` 会自动附带匹配到的 `matchedSkill` 摘要与不变量提示，同时提供 `computer_use_match_skill` 工具按应用名、Bundle ID、进程名或域名检索完整操作手册与安全红线。
