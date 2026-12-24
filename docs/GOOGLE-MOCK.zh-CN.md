# Google 离线 Mock 适配器

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](GOOGLE-MOCK.md)

访问 **[Google 离线 Mock 面板](http://127.0.0.1:4217/#google-mock)**（或在 **MCP 服务 → Google Workspace** 中切换至 **离线 Mock**）。无需 Google 账号、OAuth 配置文件、令牌、外网连接或模型调用。它是完全独立的确定性模拟适配器，绝不会作为真实 Google 请求失败时的隐式降级。

---

## 1. 快速体验步骤

1. 点击 **重置样例** 回到 **正常** 场景（日期 `2030-04-06`，上海时间），查询 Gmail ICS 邀请查看「设计评审（10:00）」与「季度预算会（14:00）」。
2. 在 Calendar 中点击 **查忙闲 · 上海时间**：`10:00–11:00` 为忙碌状态，与「设计评审」冲突；切换至「季度预算会（14:00）」即显示无冲突，并可请求建议时段。
3. 在 Drive 中搜索样例表格（如「预算」/「交通」），选用后在 Sheets 读取 `A1:C20`。
4. 切换 **空结果**、**授权失效（模拟 401）**、**服务错误（模拟 503）** 场景，验证无外网、无跳转的确定性错误处理与一键重置恢复。

---

## 2. 隔离边界与自动化验证

- **独立接口**：前端以 `credentials: "omit"` 请求独立的 `/api/mock-google`，仅接受受校验的场景与只读查询参数，拒绝令牌、授权头与任意 URL；真实 OAuth 会话仍走 `/api/google`，互不干扰。
- **进程内完整协议栈**：`bridge/googleMock.ts` 在进程内复用官方 MCP SDK `initialize`、`tools/list`、`tools/call` 与 Schema 校验流程，零外网 DNS 与 TCP 连接。
- **自动化回归命令**：
  ```sh
  # 断网协议与故障场景单元测试（拦截全局 fetch 与 TCP）
  node --test tests/googleMock.test.ts

  # 在本地 127.0.0.1:4217 预览运行的前提下执行浏览器 Mock 回归
  npm run test:mock
  ```
