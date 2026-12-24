# 数据与视图分离（`Dataset` + `Binding` 通道）

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](DATASETS.md)

UnApp 将 `Mini`、`Flow`、`Discover` 三类交互任务彻底拆分为四个清晰层次：**ViewSpec（视图声明）**、**Dataset（受控业务数据集）**、**DataBinding（节点/槽位绑定）** 与 **ViewState（局部交互状态）**。

## 四层架构

1. **ViewSpec（`src/ui/protocol.ts`、`src/ui/archetypes.ts`、`src/services/contracts.ts`）**：无副作用的纯界面声明（`StudioSpec`、`ArchetypeSelection`、`PatchOp`、`FlowSurface`），只描述受控节点、字段、指标与布局。
2. **Dataset（`src/ui/datasets.ts`、`src/data/store.ts`）**：按受控 `datasetId` 存储的业务数据快照（如 `local:records`、`mcp:mail:invites`、`mcp:calendar:events`、`mcp:map:compare`、`mcp:road:driving`、`mcp:files:table`、`discover:live:*`、`discover:mock:*`）。每条 `DatasetRecord` 包含 `datasetId`、`source`、`schema`、`revision`（单调递增版本号）、`status`（`idle` | `loading` | `ready` | `error` | `revoked`）、`updatedAt`、`readKey?`、`requiredCapability?`、`data` 与 `error?`。
3. **DataBinding（`src/ui/datasets.ts`）**：节点/槽位到 `datasetId` 的纯声明式绑定（`bindingId`、`nodeId`、`slot`、`datasetId`、`fieldMap?`、`readKey?`、`refreshable?`、`requiredCapability?`），视图仅消费绑定数据而不携带业务行。
4. **ViewState（`extractViewState`）**：局部交互状态（筛选词、排序、搜索词、选中项、草稿、阈值覆盖等），与数据刷新解耦。

## 独立注水、局部容错与撤销即清

- **独立注水（`src/data/channel.ts`）**：`StudioView`、`FlowBoard`、`Explorer` 按 `DataBinding` 消费对应 `Dataset`。单个数据源在 `idle → loading → ready` 切换时只更新该绑定区块，不整树重挂载，保留其他区块的输入草稿、筛选词与焦点。
- **局部容错（`failDataset`）**：当某个 `Dataset` 刷新失败（`error`）时，仅在匹配同一 `readKey` 且未撤销的前提下保留上次快照，并在该绑定区块就地显示错误与重试按钮，不影响其他正常数据源。
- **撤销即清（`revokeCapabilityInWorkspace`）**：用户撤销（`revoke`）或断开（`disconnect`）某个 MCP 服务授权时，工作区内所有依赖该能力的 `Dataset` 立即切换为 `revoked`，版本号递增并清空受控数据载荷与 `readKey`（含表格沙箱 HTML），已确认写入的回执与无关数据源不受影响。

## 安全与权限红线

- **视图声明零数据、零越权**：`assertPureViewSpec` 与 `parsePureIntent`（`src/ui/datasets.ts`、`src/protocol.ts`、`src/intents.ts`、`bridge/codex.ts`）拒绝任何夹带业务数据行、授予 MCP 权限、绕过 `readKey` 校验或直接写入数据的视图/骨架/补丁载荷。
- **宿主独占 I/O 与两阶段写确认**：所有真实查询（`host.invoke`、`lookup`）、授权/撤销与写入确认（`preview` + 一次性 `token` + `confirm` / `saveRow`）仍完全由宿主控制。
- **无损迁移与零泄露缓存**：`scenes.migrate` 在加载默认工作区（`personal-agent.workspace.1`）及非默认 PA 分区时自动幂等执行 `migrateWorkspaceDatasets`，无损迁移历史任务、Pin 固定视图、历史记录与偏好；`templates.2` 与 `semantic.1` 始终零业务数据泄露。
