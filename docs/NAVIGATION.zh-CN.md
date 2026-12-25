# 动态界面流转、受控覆盖层与按需动态子内容

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](NAVIGATION.md)

UnApp 生成的微应用不再局限于单页静态画布。声明式导航与覆盖层体系为其提供**纯声明式多视图跳转**、**零重挂载返回栈与 `ViewState` 保留**、**受控覆盖层（`modal` / `drawer` / `confirm`）**、**跨应用带参跳转与一键返回条**，以及**按需局部动态子内容流式加载**。

## 1. 纯声明式协议层（`src/ui/navigation.ts`）

零 React、DOM、浏览器存储或 i18n 副作用：

- **具名子视图（`ViewDefinition` / `views`）**：单个应用可声明多个具名子视图（`main`、`detail`、`compare`、`editor`、`custom`），声明受控组件槽位（`detailCard`、`compareGrid`、`triageBar`、`dynamicSlot`、`actionBar` 等）、`DataBinding` 与白名单动作。
- **白名单 `UiAction` 动作联合类型**：
  - `navigate`：`{ type: "navigate", viewId, label?, params?, dynamicPrompt? }` — 压入应用内 `navStack` 返回栈，自动保存当前层的 `ViewState`（搜索词、筛选、月份、排序、选中项与滚动位置 `scrollTop`），并生成可点击面包屑。
  - `back`：`{ type: "back" }` — 弹出返回栈并恢复上一层视图的筛选、排序与滚动位置，底层主视图 DOM 绝不重挂载。
  - `openOverlay`：`{ type: "openOverlay", kind: "modal" | "drawer" | "confirm", title, viewId?, body?, params?, confirmHostAction?, dynamicPrompt? }` — 基于 Radix Dialog 打开受控模态窗、右侧滑出抽屉或二次确认弹窗，不改动 `navStack`、绝不重挂载底层主视图。
  - `closeOverlay`：`{ type: "closeOverlay" }` — 关闭当前覆盖层（同时支持 ESC、遮罩点击与关闭按钮）。
  - `openWorkspaceTask`：`{ type: "openWorkspaceTask", targetTaskId?, targetPinName?, params? }` — 跨应用带只读参数（如预设搜索词、筛选值）跳转到工作区中已有或已 Pinned 应用，并在目标应用顶部展示一键「返回上一应用」跨应用返回条。
- **流式与增量编辑扩展**：
  - `src/ui/stream.ts` 新增 `defineView`、`defineOverlay`、`setViewAction` 流式 `op`，同样执行严格校验与零数据红线。
  - `src/studioPatch.ts` 新增符合 OpenAI 严格 JSON Schema 的 `upsertView`、`upsertOverlay`、`setViewAction` 增量补丁，并完整纳入 `undoPatch` 撤销历史。

## 2. 安全红线

所有导航配置、子视图、覆盖层、动作、流式 op 与补丁均经 `assertSafeNavigationPayload` + `assertPureViewSpec` + Zod `strictObject` 全严格校验：

1. **原型污染防护**：逐层拒绝 `__proto__`、`constructor`、`prototype` 及一切 `Object.prototype` 键。
2. **禁止任意 JS 回调与外部 URL 注入**：拒绝回调/脚本/链接键（`onClick`、`handler`、`callback`、`eval`、`script`、`code`、`href`、`url`、`src`、`redirect`、`innerHTML` 等）以及 `javascript:`、`vbscript:`、`data:`、`blob:`、`file:`、`http://`、`https://`、`//...` 和内联 JS 片段。
3. **严禁夹带业务数据或越权授权**：继承数据视图分离红线，拒绝 `rows`、`data`、`items`、`payload`、`records`、`grant`、`allowWrite`、`saveRow`、`deleteRow` 等键。
4. **写入必须经由宿主受控回调**：`confirm` 弹窗必须声明白名单 `confirmHostAction`（`"saveRow" | "removeRow" | "undoPatch" | "triageRow" | "mcpConfirm"`），声明式动作绝不能绕过宿主直接修改数据。

## 3. 按需局部动态子内容加载（`src/SubSurfaceStream.tsx`）

- 打开详情/对比子视图或弹窗时，优先由本地骨架子视图 + `Dataset` 通道即时注水（零延迟）。
- 当视图或弹窗带有 `dynamicPrompt`（例如在 `explore` 对比弹窗或对比子页点击「展开动态对比分析」），仅在目标子槽位内局部调用 `/api/intent/stream`（使用当前已配置后端；自动化测试环境下可通过 `UNAPP_ENABLE_TEST_DEMO=1` 走内部测试桩）逐帧长出动态分析区块。
- **零重挂载与中止不污染缓存**：外层主视图绝不重挂载；加载中途关闭弹窗或点返回时立即触发 `AbortController.abort()` 取消请求、丢弃后续帧，且**绝不写入** `personal-agent.templates.2` 或 `personal-agent.semantic.1`。

## 4. 经典骨架流转与原生 App 级零 Token 多级下钻

- **`inbox`**：保留行内详情预览的同时，新增右侧**详情抽屉（`drawer`）**、**全页详情（`detail` 子视图 + 面包屑/返回）**与受控删除确认弹窗（`confirm`）。
- **`board`**：点击任务卡片打开右侧受控详情抽屉（`drawer`），支持状态推进、独立草稿受控编辑模态框（`modal`）、全页详情与删除二次确认（`confirm`），关闭后底层看板筛选与滚动位置不丢失。
- **`explore`**：支持多选勾选并打开**对比子视图（`compare`）**或**对比弹窗（`modal`）**，内置离线零配置的「展开动态对比分析」局部流式加载入口。
- **原生 App 级 0-Token 多级页面下钻（`src/AppDrilldownViews.tsx`、`src/Navigation.tsx`）**：
  - **商品购物（`shop`）**：商品列表卡片墙 → 0-Token 秒开商品规格参数与优缺点详情页（支持按需追问 AI 选购建议）→ 2–4 款横向比价矩阵，点返回无损恢复筛选、排序与滚动位置。
  - **地图与路线（`nav`）**：三层共享同一张常驻 Leaflet 交互地图——地点列表标记 → 店铺详情 + 目的地实时天气 → 同图驾车/骑行/步行真实折线路线轨迹与地图点击选起点。
  - **资讯精读与只读邮箱（`web`、`mail`）**：点击检索结果进入清爽正文精读页，或在只读邮箱中点击邮件直接展开正文与返回列表。
  - **`StudioView` 普适记录下钻**：卡片、表格、日程、文档与图表视图均支持点击记录顺滑下钻至完整详情视图。
- **主画布左右分屏与持久化**：任意两个窗口（或窗口最新态与书签）可在 **左右分屏** 中并排独立进行多级下钻与返回（`<= 720px` 窄屏自动降级为顶部左右标签切换）。多视图与覆盖层定义随 Pin、浏览器 `localStorage` 与 SQLite 工作区完整持久化，并在 `?extensions=none` 纯净 Core 模式下完整可用。
