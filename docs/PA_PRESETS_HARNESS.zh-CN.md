# PA 分类角色预设与 `Harness^2` 个性化种子

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](PA_PRESETS_HARNESS.md) · [声明式 Harness 自演化](HARNESS_EVOLUTION.zh-CN.md) · [独立开发子会话](CODING_SESSIONS.zh-CN.md)

UnApp 通过清爽的**分类角色选择器**让用户几秒钟即可创建称手的**个人助手（`PA`）**，并在底层为每位角色自动注入结构化的 **`Harness^2` 个性化种子**（`Soul 人格 + L1 工具路由 + L2 画布配方`）——既能开箱即用，又能在日常使用中自然叠合用户自演化习惯，并随时支持一键恢复角色初始设定。

---

## 1. 四大分类角色体系（9 款精选角色 + 空白自定义）

点击左侧 PA 导航轨的 **+ 新建助手**，即可在零技术黑话的双语弹窗中按四大生活与工作分类挑选角色，或直接点击 **空白自定义** 从零搭建：

| 分类 | 代表角色预设 | 开箱能力与日常体验亮点 |
| --- | --- | --- |
| **研发工程** | **全栈开发搭档**（`fullstack-builder`）、**代码审查与排障专家**（`reviewer-debugger`）、**开源调研与选型雷达**（`oss-tech-scout`） | 默认联动独立持久 `git-worktree` 编码子会话、Diff 与单测矩阵实证交付、只读排障根因优先定位以及开源技术横向对比。 |
| **高效办公** | **职场协同秘书**（`executive-comms`）、**文档与汇报分析师**（`doc-deck-analyst`） | 跨应用消息与邮件梳理、严格草稿先行与外发核验、日程排期，以及将 PDF/Word/Excel/PPTX 长文档转化为指标看板与汇报大纲。 |
| **行程与生活** | **旅行规划师**（`trip-route-planner`）、**消费比价买手**（`smart-shopper`） | 真实口碑排雷、空间地图顺路动线与天气/打包清单，以及客观跨平台参数与券后价横评（严格止步加购确认，绝不代付）。 |
| **研究与创作** | **深度研究助理**（`deep-researcher`）、**内容创作搭档**（`social-content-creator`） | 多源交叉核验与出处可溯的深度研报整理，以及贴合个人语感的选题灵感、爆款结构与多平台图文草稿共创。 |
| **空白自定义** | **空白自定义**（`custom-blank`） | 保持中性温和的初始 Soul 与自适应最小充分界面基线，无预设偏好绑定。 |

创建前用户可自由微调 **卡通头像**（8 款内置头像或上传自定义图片）、**助手名称** 与 **个性偏好补充说明**；所有界面文案均经过零黑话校验，绝不向普通用户暴露内部术语。

---

## 2. `Harness^2` 三层个性化种子（`Soul + L1 + L2`）

选定角色创建 PA 时，后端引擎会为该 `paId` 的独立分区写入确定性、可审计的三层种子：

1. **Soul 人格与交互节奏种子**：
   - 初始化 `identity`（身份定位）、`tone`（表达语气）、`principles`（行为原则）、`coreMission`（核心使命）、`densityStyle`（视觉密度：`compact-dense` / `balanced` / `editorial-airy`）、`proactiveQuestionLevel`（主动追问策略）与 `preferredOutputMode`。
2. **L1 声明式通道与工具路由亲和策略**：
   - 预设执行通道优先级顺序（`coding-session`、`local-files`、`service-plugins`、`agent-reach`、`im-native`、`apple-native`、`doc-parser`、`authenticated-browser`、`computer-use-hybrid`）、服务市场插件亲和权重（`rankPluginsForPa`）、优先 MCP 工具列表（`rankToolsForPa`），以及带溯源标签 `seed:<presetId>` 的 `toolGuidance` 与 `archetypeCueRules`。
   - **与独立 Coding Agent 子会话深度联动**：研发工程预设内置专属 `codingSessionPolicy`：
     - `fullstack-builder` 默认启用持久编码子会话（`coding_session_start` / `coding_session_send`），偏好 `preferredWorktreeMode: "git-worktree"` 与自动测试验证闭环；
     - `reviewer-debugger` 默认开启 `investigateReadOnlyFirst: true`，优先只读核实代码与日志（`coding_session_inspect` / `local_files`），再给出最小可验证补丁建议。
3. **L2 声明式画布骨架与下钻流转配方**：
   - 声明优先使用的 OpenUI 四层组件集合（经 `UNAPP_COMPONENT_NAMES` 白名单校验）、常见任务画布组合配方、画布内多级下钻路径、推荐氛围色板 `recommendedMood` 以及多轮演进倾向 `multiTurnEditBias`（`patch-first` / `redraw-on-phase-shift` / `live-refresh-in-place`）。

三层种子通过 `compilePaHarnessPromptFragment` 确定性编译为 **Prefix-Cache 友好**的紧凑提示词片段（零时间戳、零随机 ID、零业务私密数据），在 `bridge/openuiPrompt.ts` 中自动按活跃 `paId` 注入。

---

## 3. 用户自演化叠加与一键恢复初始设定

角色预设是**高质量起点，而非僵化牢笼**：

- **自然优先级叠加**：角色初始种子账本条目（`provenance: "seed:<presetId>"`）优先级为 `40`，低于用户日常使用中通过 Shadow Replay 习得的自演化偏好（`provenance: "user-evolved"`，优先级 `60`），因此你的真实纠偏永远优先生效。
- **按条精准遗忘**：通过 `forgetPaHarnessEntry` 可精准撤销任意单条自演化规则或初始基线规则，并从剩余生效条目确定性重建 `effectiveSpec`。
- **编辑态一键恢复角色初始设定**：打开基于角色创建的 PA 的 **编辑当前助手** 弹窗时，可点击 **恢复该角色初始设定**（`POST /api/pas/:id/reset-preset`），确认后调用 `resetPaHarnessToPreset` 干净回滚 Soul、L1 与 L2 种子至该角色出厂基线，同时 **100% 保留该 PA 下的全部任务数据、日程与对话历史**。

---

## 4. 全角色统一锁死的不可变安全内核

所有角色预设、创建前微调覆盖项与后续自演化提案均受 `IMMUTABLE_SECURITY_KERNEL` 代码级强制约束：
- 外发消息与社媒发布一律草稿先行，并强制通过 `ActionConfirmCard` 核验接收人后方可执行；
- 电商选品与比价止步购物车或确认订单摘要，严禁自动触发支付（`forbidAutoPayment: true`）；
- 严禁触碰密码框与敏感凭据路径（`.ssh`、`.aws`、`.gnupg`、`.env`、`vault.key`），遇登录墙或人机验证码立即交由人工接管。

---

## 5. 宿主 HTTP 接口一览

| 接口路径 | 方法 | 说明 |
| --- | --- | --- |
| `/api/pa-presets` | `GET` | 返回四大分类与 9 款精选角色的双语、零黑话展示卡片元数据（支持 `?lang=en\|zh`）。 |
| `/api/pas` | `GET` | 列出当前工作区作用域内所有已注入种子的 PA 记录。 |
| `/api/pas` | `POST` | 按 `presetId` 及用户微调项（`name`、`role`、`avatar`、`soul`）调用 `seedPaFromPreset` 初始化 PA 种子并持久化至本地 SQLite。 |
| `/api/pas/:id` | `GET` | 查询指定 PA 的 `PaSeedRecord` 与编译后的 `Harness^2` 提示词片段。 |
| `/api/pas/:id/reset-preset` | `POST` | 调用 `resetPaHarnessToPreset` 将指定 PA 恢复至其初始角色基线（保留全部任务与日程）。 |
| `/api/pas/:id` | `DELETE` | 删除已移除 PA 对应的持久化种子记录。 |
