# 跨服务工作流与外部 HTTPS MCP 扩展

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](MCP.md)

UnApp 通过本机回环 MCP Host（`bridge/host.ts`）编排跨服务工作流。关于 `local-files` 与 `github` 连接器，请参阅 [受控 MCP 连接器](MCP_CONNECTORS.zh-CN.md)；关于 Google Workspace 接入，请参阅 [Google 只读连接器](GOOGLE.zh-CN.md)。

---

## 1. 入口与体验步骤

可通过侧栏 **规划参会**、**新任务 → 手动组合服务**，或在主输入框提交如「从邮件邀请规划参会，查冲突、比较路线并加入日历」发起跨服务工作流。模型仅提出受限结构化步骤，界面上的实际工具调用全部经由 MCP SDK 执行，绝不由模型直接越权执行。

1. 打开 **MCP 服务**，查看内置本地 stdio 示例服务（邮件邀请、示例 SQLite 日历、`bridge/meeting.csv` 预算表格，以及可选的 OSRM 真实驾车路线），按最小权限逐项连接与授权。
2. 读取会议邀请、检查日程冲突、选择出发地并对比路线。内置公交/地铁数据为离线样例；开启真实驾车路线时仅向公开 OSRM 端点发送预设公共地标坐标（不含实时路况，绝不发送会议、人员或邮箱信息）。
3. 点击 **预览加入示例日历** 核对冲突与路线，确认后方可通过限时一次性令牌写入本地示例 SQLite 日历（`~/.local/share/unapp/<browser-uuid>.sqlite`），事务内会二次复核冲突与去重。本流程绝不发送邮件或写入外部真实日历。

---

## 2. 技术实现与安全边界

- **受管 MCP Host（`bridge/host.ts`）**：基于官方 `@modelcontextprotocol/sdk`（`1.32.2`）按注册项拉起隔离 stdio 服务（`bridge/server.ts`），执行真实握手、`listTools`、`callTool` 与 `readResource`。
- **沙箱 MCP Apps 资源**：预算表格通过 `@modelcontextprotocol/ext-apps`（`1.7.5`）的 `registerAppTool` / `registerAppResource` 渲染在空 sandbox、无脚本的受控 iframe 内，不加载任意第三方应用或开放消息桥。
- **受控视图协议**：通过校验的工作流计划生成 [A2UI v0.9.1](https://a2ui.org/specification/v0.9.1-a2ui/) 受限子集（`Column`、`inbox`、`agenda`、`routes`、`sheet`、`save`），全部复用 React 原生控件渲染。
- **模型隔离**：严禁为了接入本应用而在外部 CLI（如 Codex CLI）配置中注册 MCP 服务；推理环境与受控工具执行保持严格隔离。

---

## 3. 外部只读 HTTPS MCP 覆盖

部署者可在宿主机私有配置文件 `~/.config/unapp/services.json`（权限 `0600`，切勿提交到仓库或前端）中，将任意内置服务 ID 映射为可信的只读 HTTPS Streamable HTTP 端点，修改后重启预览服务生效。

格式样例（占位地址，非真实服务）：

```json
{
  "calendar": {
    "url": "https://calendar.example.invalid/mcp",
    "tool": "busy_slots"
  }
}
```

宿主强制执行以下安全约束：
- 拒绝内嵌凭据的 URL、查询参数及 HTTP 重定向。
- 可选 `bearer` 字段仅驻留服务端，绝不返回浏览器。
- 外部工具必须声明 `readOnlyHint: true`，并符合 `src/services/contracts.ts` 中的结构化输入输出契约。
- 外部邮件或日历覆盖模式仅限只读，不支持写入日历事件。
- 切换界面语言不会改写已保存的服务数据或用户文本；如需刷新内置样例的语言版本，重新连接即可。
