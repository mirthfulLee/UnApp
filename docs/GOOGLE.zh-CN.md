# Google Workspace 只读连接器

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](GOOGLE.md)

打开 **[Google Workspace 面板](http://127.0.0.1:4217/#google)**（或通过 **MCP 服务 → Google Workspace → 真实 Google** 进入）。请仅使用不含私人数据的专用测试账号，每项服务均需显式单独授权。无需账号或外网即可体验的离线模拟器请见 [Google 离线 Mock](GOOGLE-MOCK.zh-CN.md)。

---

## 1. 配置步骤

1. 在 [Google Cloud API 库](https://console.cloud.google.com/apis/library) 的非生产测试项目中，启用所需产品的 **MCP 服务及基础 API**（见下表）。按 [官方配置指南](https://developers.google.com/workspace/guides/configure-mcp-servers) 完成 Google Auth Platform 的 Branding 与 Audience 设置，并将测试账号加入 Test users。
2. 在 [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) 新建 **Web application** 类型 OAuth 客户端，勾选 **Use this client for an AI-powered agent**，并在 Authorized redirect URIs 中精确填写：
   ```text
   http://127.0.0.1:4217/api/google/callback
   ```
3. 将下载的 Web 客户端 JSON 私有保存至宿主机 `~/.config/unapp/google.json` 并设为 `0600` 权限（切勿在界面或提示词中粘贴任何密钥）：
   ```sh
   install -d -m 700 ~/.config/unapp
   chmod 600 ~/.config/unapp/google.json
   ```
4. 重启 `npm run preview`，打开 Google Workspace 面板并点击 **检查连接**（公开匿名探测，不发送 OAuth 凭据），再按需对单个服务点击 **登录授权**。
5. 点击 **断开并清除令牌** 可随时擦除会话凭据及加密库记录；如需撤销 Google 侧授权，请前往 [Google 账号连接](https://myaccount.google.com/connections) 移除。

---

## 2. 官方只读端点与最小权限

下表所有 scope 均带前缀 `https://www.googleapis.com/auth/`。每次登录仅请求单项精确 scope，拒绝含多余权限的令牌，且所有工具均须声明 `readOnlyHint: true`。

| 官方 MCP 端点 | 基础 API | 只读 Scope | 能力与限制 |
| --- | --- | --- | --- |
| `https://gmailmcp.googleapis.com/mcp/v1self` | `gmail.googleapis.com` | `gmail.messages.readonly` | `search_threads` — 仅查收件箱近 30 天含 `filename:ics` 最多 10 个会话，仅返回主题与日期（不读正文/附件、不发信）。 |
| `https://calendarmcp.googleapis.com/mcp/v1self` | `calendar-json.googleapis.com` | `calendar.freebusy` | `suggest_time` + 官方 `freeBusy.query` — 仅查询忙闲占用区间与建议时段（不获取日程标题/详情、不写入）。 |
| `https://sheetsmcp.googleapis.com/mcp/v1self` | `sheets.googleapis.com` | `spreadsheets.readonly` | `get_values` — 仅读取指定表格首个工作表的 `A1:C20` 区间。 |
| `https://drivemcp.googleapis.com/mcp/v1self` | `drive.googleapis.com` | `drive.metadata.readonly` | `search_files`（可选）— 仅检索表格标题与 ID（最多 10 条，不含正文片段）。 |

---

## 3. 安全边界与连通性自检

- **严格隔离**：查询结果仅驻留面板内存，绝不写入 `localStorage`、SQLite 或透传给任何模型提供方。
- **加密持久化**：已授权令牌由宿主机 AES-256-GCM 加密库（`~/.config/unapp/vault.enc.json`，权限 `0600`）保护，详见 [部署指南](DEPLOYMENT.zh-CN.md)。
- **可选代理**：如需通过本地代理访问 Google 固定 HTTPS 端点，可配置 `deploy/google-proxy.json`（`bridge/googleTools.ts` 仅对固定 Google 域名发起 CONNECT 并保留完整 TLS 校验）；直连环境无需代理文件。
- **无凭据连通性探测**：运行 `npm run check:google`（或 `npm run check:google -- sheets`）可在不发送任何令牌的前提下核验端点可达性与匿名 MCP `initialize` / `tools/list`。
