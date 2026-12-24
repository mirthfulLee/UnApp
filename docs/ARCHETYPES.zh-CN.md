# 经典 App 骨架（`Archetype + Delta`）与纯组件协议

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](ARCHETYPES.md)

UnApp 在无副作用的纯组件与能力协议之上，落地了四级界面生成阶梯中的 **L1（经典 App 骨架 + 局部差分 `Archetype + Delta`）**。

## 架构分层

- **纯组件与能力协议（`src/ui/protocol.ts`）**：统一定义目录元数据、受控组件/步骤注册表、能力与权限清单、`studioSpec`/`studioDefinition`、`patchOp` 及 `archetypeSelection` 契约，零 React、存储、i18n 与工作区副作用；`src/componentRegistry.ts` 保留兼容导出。
- **服务契约与流程状态分离（`src/services/contracts.ts` 与 `src/services.ts`）**：将纯 MCP 工具与 surface 契约同工作区流程状态拆分，向后兼容旧导入。
- **带版本的经典 App 骨架库（`src/ui/archetypes.ts` 与 `src/blueprints.ts`）**：将既有 `progress` / `budget` 纳入统一 v1 骨架体系，并扩展至 **8 个不绑定单一厂商的高频经典 App 骨架**：
  - **`inbox`（v1，收件箱 / 通知处理）**：状态/分类快捷筛选条 + 列表/表格视图 + 主从详情摘要面板 + 一键分诊动作（支持 `general` / `mail` / `github` / `support` / `messages` 预设）。
  - **`board`（v1，看板 / Issue 追踪）**：状态分组看板列与表格视图一键切换 + 优先级/负责人筛选与统计指标 + 一键状态流转（支持 `general` / `issues` / `project` / `research` 预设）。
  - **`explore`（v1，检索对比）**：顶部多维筛选与价格/评分快捷排序 + 卡片/表格对比网格 + 精选切换 + 指标与目标预算摘要（支持 `general` / `products` / `oss` / `hotels` 预设）。
  - **`schedule`（v1，时间线 / 日程视图）**：按日/周分组的时间轴日程流、时间段重叠自动冲突标记、状态/分类快捷筛选与受控详情抽屉（支持 `general` / `daily` / `weekly` / `meeting` / `sprint` 预设）。
  - **`doc`（v1，长文档阅读、批注与受控导出）**：纯声明式受控 Markdown/分段渲染器（零 `dangerouslySetInnerHTML`，严格防 XSS）、大纲目录平滑跳段、受 `DirtyStateTracker` 保护的本地批注草稿、一键复制纯文本/Markdown，并联动 `local-files` 两阶段确认写能力（`create_draft` / `append_note`）（支持 `general` / `markdown` / `spec` / `notes` / `brief` 预设）。
  - **`chart`（v1，轻量纯 SVG 指标对比与趋势视图）**：零外部重型图表依赖，纯 SVG 实现柱状图、折线趋势图、目标参考线、分组 KPI 卡片与数据表切换，支持维度筛选、排序切换与点击数据点打开受控详情抽屉（支持 `general` / `kpi` / `trend` / `revenue` / `metrics` 预设）。
- **懒加载高频视图子包（`src/StudioDailyViews.tsx`）**：`schedule` / `doc` / `chart` 渲染器按需懒加载拆分，保持主入口体积精炼且零 chunk 告警。
- **零持久化污染的文件拖拽路由（`src/attachments.ts`）**：向输入区拖入 `.md`/`.txt` 自动路由至 `doc` 视图、拖入 `.csv`/`.tsv`/指标 `.json` 自动路由至 `chart` 视图，数据仅驻留内存临时 Dataset，绝不写入 `localStorage`、`sessionStorage` 或 SQLite。

## `Archetype + Delta` 协议与安全回退

当需求命中成熟 App 交互心智时，模型或本地路由仅需输出紧凑的 `archetype` 选型、少量参数及 `0–8` 条复用 `studioPatch` 校验规则的局部 `delta`，无需从零拼装整棵开放式 `design` JSON：

- **严格校验**：所有载荷均经由 `archetypeSelection`、`studioPatch`、`studioDefinition` 与 `studioNodes`（仅允许 `local` 能力）联合校验；任何未知节点、非法版本、不兼容预设/预算上限、未授权能力或企图注入/篡改业务记录的字段均会被原子拒绝。
- **安全回退**：非法 `delta` 绝不改动实时工作区状态；未命中经典骨架的开放式需求平滑回退至既有 `design` 流程。
- **全链路协同**：骨架应用与 `studioPatch` 增量编辑、`undoPatch` 撤销、`uiChoices` 全局与场景外观偏好、`Pin` 固定持久化及无隐私结构缓存（`templates.2`）完全协同。

## 载荷与估算 Token 缩减对比

在 6 组覆盖 `inbox` / `board` / `explore`（含基础形态与多条 `delta` 定制）的典型场景中，`Archetype + Delta` 相比等价全量开放式 `design` JSON 缩减了 **75.2%–85.7%** 的载荷字节数与估算 Token（英文平均缩减 **81.5%**，中文平均缩减 **81.7%**）。
