# 动态界面流转、受控覆盖层与按需动态子内容

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](NAVIGATION.md)

UnApp 生成的 PApp 不再局限于单页静态画布。统一的 PApp 内部多页路由与声明式导航体系为其提供**每个 PApp 独立的浏览器式后退 / 前进路由历史栈**、**独立全画布多页面流转**（`首页 → 详情页 → 路线页 / 阅读页 / 对比页`）、**零重挂载 `ViewState` 与滚动位置保留**、**受控覆盖层（`modal` / `drawer` / `confirm`）**、**跨应用带参跳转与一键返回条**，以及**按需局部动态子内容流式加载**。

## 1. 统一 PApp 内部多页路由与协议层（`src/pappRouter.ts`、`src/PAppRouteBar.tsx`、`src/ui/navigation.ts`）

核心路由与协议层零 React、DOM、浏览器存储或 i18n 副作用：

- **每 PApp 独立后退 / 前进历史栈（`routeHistory` + `index`）**：每个 PApp（以及左右分屏中的每个窗格）维护独立的内部路由历史栈。进入子界面时自动记录离场滚动位置与筛选状态并截断过期的向前分支；点击 **返回（`←`）** 或使用快捷键 **`Cmd+[` / `Alt+←`**（以及鼠标侧键后退）时保留前进历史，随后即可通过 **`→` / `Cmd+]` / `Alt+→`** 立即前进；点击任意面包屑层级可直接跳回对应页面。
- **自适应内部路由栏（`src/PAppRouteBar.tsx`）**：处于根首页且无前进历史时自动隐藏，保持单页视图极简无干扰；一旦在 PApp 内部发生页面跳转，顶部自动出现 `←` 后退、`→` 前进与多级可点击面包屑导航条。
- **交互式 PApp 真正多页面路由（`src/CrossAppBriefing.tsx`、`src/CrossAppBriefingScreens.tsx`）**：
  - **首页（`home`）**：紧凑天气/上下文摘要、`精选卡片 ⇄ 地图联动 ⇄ 已选候选` 视图切换、筛选排序与双行可扫读卡片，彻底移除页面底部追加的行内详情盒与路线盒。
  - **独立详情页（`detail`）**：整页呈现完整亮点、实用贴士、收藏切换、上下项快速切换器，以及二级路由入口 **查看地图与路线 →** 与 **阅读攻略原文 →**。
  - **独立路线规划页（`route`）**：全宽交互式 Leaflet 地图（`isolation: isolate; z-index: 0`）、零 Token 驾车/骑行/步行路线轨迹、距离与耗时统计卡片，以及高德/Google 地图外部跳转链接。
  - **独立攻略正文阅读页（`reader`）**：干净排版的应用内正文精读视图，支持瞬时摘要回退与原网页外链图标。
  - **独立方案对比页（`compare`）**：横向并排对比已选候选的距离、室内外场景、适配度、标签与亮点，支持一键进入任意项目的详情页或路线页。
- **双主体路由联动（`pappState.activeRoute` 与 `pappActions`）**：PA 可实时感知用户当前所处的内部页面（`screen`、`title`、`itemId`、`breadcrumbs`、`canGoBack`、`canGoForward`），并通过声明式动作（`open_detail`、`plan_route`、`open_compare`、`navigate_route`、`go_back`、`go_forward`）直接推动 PApp 内部页面跳转，并自动入栈供用户随时一键返回。
- **具名子视图（`ViewDefinition` / `views`）**：单个应用可声明多个具名子视图（`main`、`detail`、`compare`、`editor`、`custom`），声明受控组件槽位（`detailCard`、`compareGrid`、`triageBar`、`dynamicSlot`、`actionBar` 等）、`DataBinding` 与白名单动作。
- **白名单 `UiAction` 动作联合类型**：
  - `navigate`：`{ type: "navigate", viewId, label?, params?, dynamicPrompt? }` — 压入应用内 `navStack` 历史栈，自动保存当前层的 `ViewState`（搜索词、筛选、月份、排序、选中项与滚动位置 `scrollTop`），清空过期前进分支并生成可点击面包屑。
  - `back` / `forward`：`{ type: "back" }` / `{ type: "forward" }` — 在应用内历史栈中后退或前进，并无损恢复目标页面的筛选、排序与滚动位置，底层主视图 DOM 绝不重挂载。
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
- **主画布左右分屏与持久化**：任意两个窗口（或窗口最新态与快照）可在 **左右分屏** 中并排独立进行多级下钻与返回（`<= 720px` 窄屏自动降级为顶部左右标签切换）。多视图与覆盖层定义随 Pin、浏览器 `localStorage` 与 SQLite 工作区完整持久化，并在 `?extensions=none` 纯净 Core 模式下完整可用。
