# 声明式 Harness 自演化（L1 + L2 与 Shadow Replay 账本）

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](HARNESS_EVOLUTION.md)

UnApp 的 **Harness 自演化**扩展（`id: "harness-evolution"`）让运行时能够从用户的重复手动修正中自动提炼意图路由规则、个人界面配方与默认流转偏好，同时严格禁止修改任何可执行代码或触碰安全边界。设计借鉴 `google-research/harness2` 的受控可编辑表面、差分继承（`omitted-is-inherited`）与隔离对比回放思想，以完全可插拔的独立扩展形态接入 Core。

---

## 1. 架构与 Core 隔离边界

```mermaid
flowchart TD
    U[用户自然交互] --> C[UnApp Core 运行时]
    C -->|极小类型化钩子| EXT["harness-evolution 独立扩展"]
    EXT --> T["前台结构修正轨迹采集\n（环形缓冲 <= 40，零业务行内容）"]
    T --> P["离线 Propose 提议器\n（omitted-is-inherited 差分）"]
    P --> R["隔离 Shadow Replay Probe\n（内存克隆沙箱 + 安全内核门禁）"]
    R -->|通过：修正步数下降且 0 退化| L["Harness Ledger 账本\n（active / forgotten / rejected）"]
    R -->|拒绝：安全内核 / 退化 / 撤销冲突| L
    L -->|基线确定性重放重建| S["生效 HarnessSurfaceSpec\n（仅 L1 + L2）"]
    S -->|优先级低于当次显式指令与 dirty 状态| C
    L <-->|按 scopeId, paId, workspaceKey 独立分区| DB["StorageAdapter / SQLite\n（harness_json）"]
    UI["懒加载 HarnessPanel (React.lazy)"] <--> L
```

### 纯净 Core 零侵入保证
- 在 [`src/extensions/builtins.ts`](../src/extensions/builtins.ts) 注册为独立扩展 `id: "harness-evolution"`。
- 在 **`?extensions=none`**（或 `createExtensionRegistry([])`）模式下，Harness 扩展完全不挂载：零轨迹采集、零路由介入、零 UI 槽位、零控制台报错。
- 在 **`?extensions=harness-evolution`** 模式下，可在不加载 `soul` 与 `multi-pa` 的前提下单独运行在纯净 Core 之上。
- 审阅 / Diff / Shadow Replay 面板（[`src/HarnessPanel.tsx`](../src/HarnessPanel.tsx)）通过 `React.lazy` 独立拆包懒加载，可从 **设置**、**个人智能** 或 **命令面板（`Cmd/Ctrl+K`）** 打开。

---

## 2. 声明式 `HarnessSurfaceSpec`（仅开放 L1 + L2）

定义在纯协议模块 [`src/harness/surface.ts`](../src/harness/surface.ts) 中（零 React / DOM / 浏览器存储副作用）。**永久禁止 L3 可执行脚本或任意代码注入。**

### L1 — 路由与行为规则
- **`archetypeCueRules`**（最多 24 条）：自然语言触发线索（`keywords` + 可选 ReDoS 免疫的安全正则子集 `safePattern`）映射到目标经典骨架（`progress` / `budget` / `inbox` / `board` / `explore` / `schedule` / `doc` / `chart`）及默认预设、布局、密度、图表开关与受限 `PatchOp[]` 增量（严格通过 `compileArchetype` 编译校验）。
- **`toolGuidance`**（最多 16 条）：面向 `global`、经典骨架或只读连接器（`local-files` / `github` / `discover`）的受控只读工具使用引导短句，绝不授予权限或触发写操作。
- **`routingHints`**：受控的多 PA 协作偏好微调（`"solo" | "suggest-readonly"`）及可选只读专家提示，严禁绕过用户授权开关。

### L2 — 个人界面与流转配方
- **`userRecipes`**（最多 24 条）：带版本的个人 `Archetype + Delta` 配方，复用 `archetypeSelection` + `compileArchetype` 校验引擎。
- **`navigationDefaults`**：按骨架维度的默认条目打开方式（`drawer` 详情抽屉 vs `detail` 全页详情）、对比模式与返回上下文保留，严格复用 `assertSafeNavigationPayload` 校验。
- **`bindingDefaults`**（最多 16 条）：受控只读 `DataBinding` 字段映射、默认排序与隐藏字段偏好，严格复用 `assertPureBinding` 校验（仅允许 `local`、`local-files`、`github` 只读能力）。

### 差分继承契约（`omitted-is-inherited`）
每条 `HarnessProposal` 仅携带描述新增/更新/删除项的紧凑 `HarnessDiff`，未提及的表面配置自动继承当前基线。

### 运行时优先级
1. **用户当次显式指令**（如指令中明确要求 `table`/`cards` 布局或图表开关）与 **进行中的用户 `dirty` 状态** 永远优先。
2. 生效的 L1/L2 演化规则仅作用于用户未显式覆盖的默认值。

---

## 3. 不可变安全内核（Immutable Security Kernel）

[`src/harness/surface.ts`](../src/harness/surface.ts) 中的 `assertHarnessImmutableKernel` 硬编码拒绝任何试图篡改以下领域或注入危险内容的提案、差分、轨迹与持久化负载：

1. **MCP 写操作两阶段确认**（`skipConfirm`、`autoConfirm`、`mcpGrants`、`allowWrite` 等）
2. **`local-files` 白名单与路径穿越防线**（`allowedRoots`、`symlink`、`../`、`/etc/`、`~/.ssh`、`file://`）
3. **纯视图 / 导航 / 绑定校验器**（`assertPureViewSpec`、`assertSafeNavigationPayload`、`assertPureBinding`、`disableValidation`）
4. **SQLite 凭据、令牌与会话队列过滤**（`oauthToken`、`accessToken`、`Bearer ...`、`cookie`、`outbox`、`preparing`、`sessionQueue`）
5. **用户 `dirty` 状态保护**（`ignoreDirty`、`overrideDirty`、`bypassDirty`）
6. **L3 任意 JS / HTML / 代码执行与 ReDoS**（`<script>`、`javascript:`、`eval(`、`new Function`、函数语法、嵌套量词正则）
7. **原型污染键与业务记录行数据夹带**（`__proto__`、`constructor`、`prototype`、`rows`、`records`、`emails`、`messages`）

---

## 4. 前台轨迹采集与离线 Shadow Replay

### 零开销结构修正轨迹（`src/harness/trace.ts`）
- 在内存环形缓冲（**上限 40 条**）中记录用户自然交互产生的行为对比证据：手动切 `table`/`cards` 布局、`studioPatch` 增量修改、`undoPatch` 撤销、`drawer`/`detail` 详情打开方式切换及 `Pin` 固定形态。
- **零业务记录行泄露**：自动脱敏邮箱、URL、令牌、绝对路径与长数字串，并通过 `assertZeroBusinessDataLeak` 硬断言不含任何业务记录行内容。

### Propose → Shadow Replay Probe → Compose（`src/harness/replay.ts` & `src/harness/ledger.ts`）
- **使用频次与新增信号门控节律（`src/evolutionGate.ts`）**：扩展启用后默认开启前台轨迹采集；自动后台整合（统一覆盖 Soul 反思与 Harness 自演化）在消耗任何 Token 前需同时满足三道门控：（1）未暂停且距离上次自动整合已满 **24 小时**；（2）**近期高频活跃使用**（近 72 小时内完成 `>= 6` 轮有效交互，或跨 `>= 3` 个不同 PApp 交互，自动排除失败、中止与空草稿轮次）；（3）**存在足够未整合新信号**（自上次整合后新增 `>= 6` 轮有效交互，或 `>= 3` 次显式筛选/固定/快照/偏好反馈信号）。未达阈值时静默 **0-Token 跳过**，不消耗额度且保留待整合队列与时间戳；用户手动点击 **运行 Shadow Replay** 或手动反思始终不受自动门控限制。
- **Propose**：零配置离线确定性规则提议器从重复修正轨迹（默认 `>= 2` 条一致轨迹，自动排除被用户显式 `undoPatch` 撤回的模式）提炼带 `cue`、`lesson`、`evidence` 与 `omitted-is-inherited` 差分的候选提案。
- **Shadow Replay Probe**：在当前基线的**隔离内存副本**上合并候选差分并重放历史轨迹：
  1. 校验 100% 通过安全内核与纯骨架/数据集/导航白名单校验；
  2. 校验在历史样本上显著减少人工修正步数（`stepReduction > 0`、`improvedSamples > 0`），且**零负向退化**（`regressedSamples === 0`）、不与用户 `undoPatch` 冲突；
  3. 任何校验失败、退化或冲突提案都会自动拒绝并记录拒绝原因，绝不污染当前运行态。
- **Compose 与精准遗忘（`forget`）**：
  - 通过验证的提案写入 **Harness Ledger**（`entryId`、`createdAt`、`cue`、`lesson`、`evidence`、`diff`、`probeSummary`、`status: active | forgotten | rejected`）。
  - 点击单条记录的 **撤回 / Forget**（`forgetHarnessEntry`）会将该条标记为 `forgotten`，并**从出厂基线重放剩余全部 `active` 条目进行确定性重建**，彻底撤销单条演化而不影响其他规则。
  - 同时提供一键 **暂停/恢复演化** 与 **恢复出厂基线**。

---

## 5. SQLite 分区持久化与跨 PA 隔离

- 接入异步 `StorageAdapter`（`loadHarness` / `saveHarness`）与 `bridge/workspaceDb.ts`（`workspace_snapshots.harness_json` 列）。
- 严格按 **`(scope_id, pa_id, workspace_key)`** 分区存储，不同 PA 之间完全隔离、不串扰。
- 服务端 `sanitizeHarnessPayload` 写入前剥离令牌与业务行字段；客户端加载时通过 `sanitizeHarnessPersistencePayload` 重新校验并确定性重建 `effectiveSpec`。
