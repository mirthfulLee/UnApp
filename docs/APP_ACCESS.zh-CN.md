# 跨 App 操控架构与安全边界指南

[README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](APP_ACCESS.md)

UnApp 通过**四层跨 App 操控架构**打通网页应用、办公 IM、macOS 原生应用与桌面端自绘软件，同时严守本地优先、MIT/Apache-2.0 许可干净以及高影响操作强制人工确认的铁律。

---

## 1. 四层跨 App 泛用路由原则

当你的个人助手（`PA`）需要跨应用读取信息或协作执行时，系统严格按照「由轻到重、由结构化到视觉」的顺序优先路由：

| 层级 | 通道 | 适用场景 | 默认权限与门禁 |
| --- | --- | --- | --- |
| **L1 · 高速 CLI / 办公 IM / 原生接口** | `Agent-Reach`（MIT）、服务市场插件、飞书/Lark（`@larksuiteoapi/lark-mcp` + OpenAPI）、Slack、Telegram、macOS 原生应用（信息 iMessage、备忘录、提醒事项、日历、邮件）与 Apple 快捷指令 | 高速只读内容检索、办公群聊搜索与讨论串上下文、本机备忘录/提醒/日程/邮件草稿、已安装快捷指令 | 只读与本地草稿自动放行（`Tier 0/1`）；外发消息与高敏快捷指令强制弹窗确认（`Tier 2`） |
| **L2 · 有状态浏览器桥接** | Chrome/Edge MV3 伴侣扩展（`extensions/unapp-browser-bridge`）、受管独立持久化 Profile 或本地 CDP 附着，兼容官方 `@playwright/mcp`（Apache-2.0） | 强登录态网页（小红书登录态搜笔记与创作者草稿、淘宝/天猫/京东真实券后价与 SKU 比价、选定规格加购或停在确认订单页） | 默认只存草稿（`Tier 1`）；正式发布强制确认（`Tier 2`）；支付操作代码级永久硬拦截（`HardPaymentBlocker`） |
| **L3 · 混合 AX + 离线 OCR 电脑操控** | 系统辅助功能树融合 100% 本地离线 OCR（macOS Vision / Windows WinRT）+ 声明式 `skills/apps/<id>/SKILL.md` | 无 API 的纯桌面端或自绘 GUI 软件（如桌面版微信） | 设置中默认关闭；自动匹配 App Skill 约束；终局发送/提交前强制 `ActionConfirmCard` 确认 |
| **L4 · 统一审批与画布闭环** | `TaskExecutionRegistry`、`OutboundConfirmationGate`、`ActionConfirmCard`、`ComputerUseViewport`、`human_handoff_required` | 画布草稿在线共创、核验收件人/标题后确认外发、登录或验证码人机接力 | 贯穿所有 HTTP 路由、服务市场插件与内置 MCP 工具，不可绕过 |

---

## 2. 有状态浏览器桥接、伴侣扩展与开源生态复用

### 2.1 三种登录态连接模式（`authenticated-browser-bridge`）
可在 **服务市场 → 已登录浏览器连接** 中查看状态并随时切换：

1. **Chrome/Edge 伴侣扩展（`extension`）**：加载仓库内零依赖 MV3 扩展目录 `extensions/unapp-browser-bridge/`（浏览器扩展管理页开启开发者模式 → 加载已解压的扩展程序）。扩展仅通过本机回环（`127.0.0.1`）与每次会话随机生成的 Bearer 令牌配对，严格拒绝恶意网页来源。
2. **受管持久登录 Profile（`persistent-profile`，默认）**：使用位于操作系统用户数据目录下的独立持久化浏览器配置（代码层严格校验绝不落入 Git 仓库）。在服务市场点击 **打开小红书 / 淘宝 / 京东登录窗口** 完成一次扫码登录，后续即可跨任务长期复用登录态，无需反复扫码。
3. **本机 CDP 调试附着（`cdp-attach`）**：连接到已开启远程调试端口的本机浏览器（强制仅允许 `127.0.0.1` / `localhost` 回环地址）。

### 2.2 复用 `Agent-Reach`（MIT）与 `@playwright/mcp`（Apache-2.0）
- **`Agent-Reach` 多平台快检（`agent-reach-cli`）**：自动探测本机是否安装开源 MIT `agent-reach` CLI，并支持在服务市场或工具 `agent_reach_doctor` 中查看小红书、B站、YouTube、Reddit、X、微博、V2EX、GitHub 与 RSS 各通道就绪状态；未安装或单通道不可用时，`AppContentRouter` 自动无缝降级至有状态浏览器桥接。
- **`@playwright/mcp` 配置生成（`app_browser_mcp_config`）**：一键生成标准 Apache-2.0 `@playwright/mcp` stdio 挂载配置（`--extension`、`--user-data-dir <受管目录>` 且不加 `--isolated`、或 `--cdp-endpoint`），便于任意 MCP 宿主共享同一登录态。

---

## 3. 办公 IM 连接器与 macOS 原生应用生态

### 3.1 开放办公 IM（`bridge/im-connectors/`）
所有应用密钥与机器人令牌均以 AES-256-GCM 加密保存在本机授权库（`~/.config/unapp/vault.enc.json`，`0600`），绝不向前端明文回显：

- **飞书 / Lark（`feishu-lark-connector`）**：同时支持官方 `@larksuiteoapi/lark-mcp` 配置生成与纯 TypeScript 轻量 OpenAPI（兼容中国版 `open.feishu.cn` 与国际版 `open.larksuite.com`），支持查群聊、读历史、关键词检索、拟定草稿及收件人核验确认后发送。
- **Slack（`slack-connector`）**：列出频道与私信、检索历史消息、拉取 Thread 讨论串上下文、本地起草回复，发送/回复前强制经过 `ActionConfirmCard` 确认。
- **Telegram（`telegram-connector`）**：将近期机器人消息同步到本地授权会话索引并支持检索，严禁向未经授权验证的 `chatId` 发送消息。

### 3.2 macOS 原生应用与 Apple 快捷指令（`bridge/native-apps/`）
零重型原生依赖，在 macOS 上开箱可用，在 Windows/Linux 上优雅降级返回 `platform_not_supported` 绝不崩溃：

- **Apple 信息（`apple-imessage`）**：只读探测 `~/Library/Messages/chat.db`（未授权时给出清晰的「完全磁盘访问权限」设置指引）、安全检索历史消息、本地拟定回复草稿，并经收件人核验确认后发送。
- **Apple 备忘录 / 提醒事项 / 日历 / 邮件（`apple-productivity`）**：检索与新建备忘录及带截止日期的提醒事项、查询近期日历日程、检索邮件、打开可编辑的本地邮件草稿，真正外发邮件前强制确认。
- **Apple 快捷指令（`apple-shortcuts`）**：通过系统 `shortcuts list` 发现本机已安装的快捷指令，运行涉及外发或未验证的快捷指令前强制由你确认。

---

## 4. 混合离线 OCR 与声明式 App Skills（`skills/apps/<id>/SKILL.md`）

面对无开放 API 且辅助功能节点稀疏的桌面自绘软件，UnApp 将系统辅助功能树与**纯本地离线 OCR**（macOS 原生 Vision / Windows WinRT，零云端截图上传、不可变密码管理器黑名单、遇密码/验证码自动跳过）自动融合。详见 [跨平台电脑操控指南](COMPUTER_USE.zh-CN.md)。

### 声明式 App Skills 扩展规范
内置应用技能位于 `skills/apps/<skill-id>/SKILL.md`：
- `skills/apps/wechat-desktop/SKILL.md`
- `skills/apps/xiaohongshu-creator/SKILL.md`
- `skills/apps/shopping-checkout-guard/SKILL.md`

你可以在 `~/.config/unapp/skills/apps/<skill-id>/SKILL.md`（或通过 `UNAPP_APP_SKILLS_DIRS` 环境变量）新增或覆盖自定义应用技能，采用简洁的 YAML Frontmatter + Markdown 指南格式：

```markdown
---
id: my-custom-app
title: 我的桌面应用
preferred_strategy: hybrid-ax-ocr
match:
  apps: ["MyApp"]
  bundle_ids: ["com.example.myapp"]
  domains: ["app.example.com"]
shortcuts:
  search: "Cmd+K"
verification_invariants:
  - "输入前先核对当前窗口标题与目标会话一致"
confirm_required_actions:
  - "发送"
  - "发布"
blocked_actions:
  - "立即支付"
  - "转账"
---

## 操作指引
1. 先调用 `computer_use_match_skill` 匹配策略。
2. 结合混合 AX + 离线 OCR 定位目标控件。
```

MCP 工具 `computer_use_match_skill` 与接口 `POST /api/app-access/skills/match` 会自动检索并在 `computer_inspect_window` 中附带命中的规则约束。

---

## 5. 三级安全权限边界与硬红线

| 等级 | 策略 | 覆盖动作 |
| --- | --- | --- |
| **Tier 0（自动放行）** | 只读与体检自动执行 | `agent_reach_doctor`、跨平台搜索/正文读取/比价、IM 历史与讨论串检索、iMessage/备忘录/提醒/日历/邮件查询、快捷指令列表、`computer_use_match_skill` |
| **Tier 1（范围受控）** | 本地非终局准备动作 | 小红书/IM/邮件本地草稿、打开可见登录窗口、新建本地备忘录/提醒事项、电商选定 SKU 加购或停在确认订单预览页 |
| **Tier 2（强制确认）** | **必须经 `ActionConfirmCard` 确认**，携带绑定单次确认令牌 | 小红书笔记正式发布、飞书/Slack/Telegram/iMessage/邮件外发、运行外发或未验证快捷指令、桌面 GUI 点击发送/提交/删除 |
| **代码级硬拦截（`deny`）** | **永久禁止**（任何提示词、配置或确认令牌均无法绕过） | `HardPaymentBlocker`（禁止点击立即支付/免密支付/输入支付密码/支付宝微信京东收银台付款）、密码管理器/钥匙串/网银类黑名单应用、敏感路径（`.ssh`、`.aws`、`.env`、`vault.key`）、禁止任何验证码自动绕过 |

### 登录态与验证码人机接力（`human_handoff_required`）
当目标平台弹出未登录、扫码、滑块或图形验证码时，UnApp 会立即中止自动化并返回 `human_handoff_required`。画布与服务市场会提供友好的一键 **打开登录 / 验证窗口** 按钮，交由你在真实浏览器中亲自完成，绝不包含任何绕过验证码的逻辑。

---

## 6. 统一内置 MCP Server 与宿主 HTTP API

### 统一内置 MCP Server（`unapp-app-access`）
通过单入口 stdio MCP Server 同时挂载全部 36 个跨 App 操控工具（有状态浏览器桥接与快检 + 办公 IM 连接器 + macOS 原生应用与快捷指令 + 电脑操控/混合 OCR/App Skills），供 Codex、Antigravity、Claude Code 及任意 ACP/MCP 后端直接调用：

```sh
# 源码运行模式
node bridge/server.ts app-access

# 桌面端打包产物模式
node desktop/app-bundle/mcp-server.mjs app-access
```

同时也支持按域单独启动：`computer-use`、`browser-bridge`、`im-connectors`、`native-apps`。当传入 `UNAPP_INTERNAL_BRIDGE_URL` 与 `UNAPP_INTERNAL_BRIDGE_TOKEN` 时，工具调用会自动通过受鉴权的本机回环 HTTP 转发到运行中的宿主，实时将执行进展与 `ActionConfirmCard` 确认卡同步至主画布。

### 宿主 HTTP 接口
所有接口统一受同源/回环宿主校验、`X-Personal-Agent: 1`（或内部回环令牌）与访问口令鉴权保护：
- `GET /api/app-access/status`（附加 `?doctor=1` 同步返回 `agent-reach doctor` 通道体检结果）
- `POST /api/app-access/browser/open-login`（仅限本机桌面宿主调用）
- `POST /api/app-access/browser/tool`
- `POST /api/app-access/im/tool`
- `POST /api/app-access/native/tool`
- `POST /api/app-access/skills/match`
- `POST /api/computer-use/inspect`（支持 `ocrMode: "auto" | "always" | "never"` 透传）
