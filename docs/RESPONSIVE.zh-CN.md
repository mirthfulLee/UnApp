# 多窗口尺寸自适应渲染与按端偏好分档

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](RESPONSIVE.md)

UnApp 仅生成**一份设备无关的语义界面（`ViewSpec` + 经典 App 骨架 + 声明式导航 + `Dataset` 绑定）**，并在 **桌面（Desktop）、平板（Tablet）、手机（Mobile）** 三档窗口尺寸下自动完成组件级形态适配——无需按端重复生成多套界面，也不消耗额外模型 Token。

---

## 1. 三档视口断点与纯映射规则

[`src/ui/responsive.ts`](../src/ui/responsive.ts) 提供无副作用纯函数 `classifyViewport(width)` 与 `resolveAdaptivePresentation(viewport, archetypeId, requestedLayout, overlayKind)`，[`src/useViewport.ts`](../src/useViewport.ts) 监听 `window.matchMedia`、窗口缩放与容器 resize，并在应用根容器（`.shell`）、`Studio`（`.studio`）与文档根节点暴露 `data-viewport="desktop|tablet|mobile"`。

| 设备档位 | 窗口宽度 | `inbox` 主从 | `table` 表格 | `board` 看板 | `schedule` 日程 | `doc` 长文档 | `chart` 图表 | 覆盖层（`modal`/`drawer`/`confirm`） | `filters` 多维筛选条 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Desktop** | `>= 1024px` | 左侧列表 + 右侧常驻详情（`split`） | 完整多列表格（`table`） | 横向多状态列（`columns`） | 多日分栏 + 单日切换（`multi-day`） | 左大纲 + 中正文 + 右批注三栏（`three-pane`） | 并排 KPI + 宽幅 SVG 图表（`split-kpi`） | 居中 Modal / 右侧 Drawer / Confirm | 顶部横向平铺（`inline`） |
| **Tablet** | `640px – 1023px` | 列表主视口 + 点击滑出右侧受控 `drawer` | 紧凑列宽表格（`compact-table`） | 自适应双列紧凑看板（`compact-columns`） | 日期切换条 + 单日时间流（`single-day`） | 顶部可展开大纲抽屉 + 正文（`drawer-outline`） | 紧凑双列 KPI + SVG/表格（`compact-grid`） | 居中 Modal / 右侧 Drawer / Confirm | 紧凑折行（`compact-wrap`） |
| **Mobile** | `< 640px` | 列表主视口 + 点击进入全页 `detail` 子视图（`subview`） | 堆叠摘要卡片 + 清晰字段标签（`stacked-cards`） | 顶部状态 Tab 切换 + 单列卡片（`status-tabs`） | 单日切换时间流 + 底部 Sheet 详情（`day-stream`） | 顶部大纲收起按钮 + 零溢出单栏阅读（`stacked-outline`） | 紧凑堆叠 KPI + 柱状/趋势/表格切换（`stacked-toggle`） | 底部弹层 Bottom Sheet（顶部把手 + 视口内独立滚动） | 轻量“筛选”按钮（带激活数徽标）+ 底部筛选排序抽屉（`drawer-trigger`） |

### 动态窗口缩放零重挂载与防溢出
- 同一视图从 **Desktop → Mobile → Desktop** 动态缩放时，`.studio` 与 `.stMainSurface` DOM 实例保持不重挂载，搜索词、筛选条件、表单草稿与 `Dataset` 记录完整保留。
- Mobile（`390×844` 及窄至 `320px`）下核心工作区、经典骨架、表单与弹层均无页面级横向溢出（`document.documentElement.scrollWidth <= window.innerWidth + 1`）。

---

## 2. `uiChoices` 按设备档位独立分档

[`src/uiChoices.ts`](../src/uiChoices.ts) 与 [`src/UiChoices.tsx`](../src/UiChoices.tsx) 支持按设备档位独立保存默认布局（`table` / `cards`）与密度（`compact` / `comfortable`），同时完全兼容历史全局偏好：

- **两端互不覆盖**：在 Mobile 端修改默认布局/密度写入 `byViewport.mobile`，不会覆盖 Desktop 端的 `defaults`，反之亦然；Tablet 端存入 `byViewport.tablet`，未自定义前默认继承基础偏好。
- **旧偏好无损读取**：不包含 `byViewport` 的旧版 `uiChoices` 数据可直接通过校验并作为回退默认值生效。
- **SQLite 持久化恢复**：完整 `uiChoices`（含 `byViewport`）通过 [`src/storage/`](../src/storage/index.ts) 持久化至 `node:sqlite`（`bridge/workspaceDb.ts`），清空浏览器 `localStorage` 重载后 Desktop 与 Mobile 两端偏好均可完整恢复。
- **双语档位展示**：设置面板顶部明确标示当前生效的设备档位（桌面端 / 平板端 / 手机端）。

---

## 3. 请求上下文透传轻量 `viewport` 提示

[`src/intents.ts`](../src/intents.ts)、[`src/protocol.ts`](../src/protocol.ts)、[`bridge/http.ts`](../bridge/http.ts)、[`bridge/codex.ts`](../bridge/codex.ts) 及 `bridge/providers/*`（`openaiCompatible.ts`、`demoStream.ts`）支持可选只读字段 `viewport?: "desktop" | "tablet" | "mobile"`：

- **严格向后兼容**：旧请求不传 `viewport` 仍可通过校验，非法值则被严格 Schema 拦截。
- **一份标准 `ViewSpec` 跨端通用**：从 `mobile` 发起开放式新建时，模型规则与离线 `demo-stream` 会自动选择更精炼的核心字段/指标数与紧凑的首屏卡片布局；生成的依然是标准跨端 `ViewSpec`，Pin 固定后在 Desktop 打开自然舒展，并可随时通过增量 Patch 补充更多细节。

---

## 4. 自动化验证

- 单元测试：`tests/responsive.test.ts`（三档断点、五大组件降级映射、`uiChoices` 分档隔离与旧偏好迁移、`viewport` 协议校验与 `demo-stream` 感知）。
- 离线多视口 Playwright 回归：`tests/responsive.spec.ts` 实测 `1280×800`、`820×1180`、`390×844` 三档视口，验证五大形态降级、动态 resize 零重挂载、`?storage=sqlite` 清库恢复两端偏好，以及手机端流式新建后 Pin 切回桌面端舒展展示。
