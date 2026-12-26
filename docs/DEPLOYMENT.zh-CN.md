# 本机日常部署、多端鉴权与 macOS 常驻启动指南

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](DEPLOYMENT.md)

本文档说明如何在 macOS（以及 Linux / WSL）上将 UnApp 作为日常常驻个人工作区运行，涵盖加密授权持久化、局域网 / Tailscale 多端轻量个人鉴权、Pinned 视图静默后台刷新以及 macOS LaunchAgent 模板工具。

---

## 1. 加密授权持久化（服务重启不掉授权）

UnApp 使用 Node.js 原生 **AES-256-GCM**（`bridge/sessionVault.ts`，零第三方加密依赖）将已授权的 MCP 连接（`local-files`、`github` 及外部只读 HTTPS MCP）与 Google OAuth 访问令牌加密落盘：

- **默认目录**：`~/.config/unapp/`（权限 `0700`）
- **密钥文件**：`~/.config/unapp/vault.key`（32 字节随机密钥，权限 `0600`）
- **密文文件**：`~/.config/unapp/vault.enc.json`（权限 `0600`，随机 12 字节 IV + authTag + AAD）
- **完整性 fail-closed**：当密文损坏、authTag 被篡改、文件属主或权限不符合 `0600` 时，安全记录受控告警并回退空态，绝不崩溃服务。
- **严格安全边界**：
  - 两阶段写确认的一次性 `token` / `preview` **绝不持久化**，服务重启后未完成写操作一律自动失效；
  - 撤销授权（`revoke`）或断开连接（`disconnect`）时立即同步擦除内存与加密库记录；
  - 可在 **设置 → 服务市场 → 访问与已存权限 → 清空已存授权** 一键清空全部已保存的 MCP 与 OAuth 授权。

### 环境变量隔离（测试与多实例）
- `UNAPP_VAULT_DIR=/path/to/dir`：将 `vault.key` 与 `vault.enc.json` 隔离到指定目录；
- `UNAPP_VAULT_DISABLE=1`：关闭加密库落盘，退回纯内存会话。

---

## 2. 多端轻量个人鉴权与统一工作区身份

### 默认本机回环模式（零门槛）
未设置 `UNAPP_ACCESS_TOKEN` 且绑定 `127.0.0.1` 回环地址时，保持零弹窗、零配置打扰，并默认拒绝非回环来源请求。

### 多端受保护模式（局域网 / Tailscale）
当需要用 iPhone / iPad 或其他浏览器通过 Tailscale / 局域网访问本机 Mac 上的 UnApp 工作区时：

```sh
UNAPP_BIND_HOST=0.0.0.0 \
UNAPP_ACCESS_TOKEN="$(openssl rand -hex 24)" \
UNAPP_WORKSPACE_SCOPE=owner \
npx vite preview --host 0.0.0.0 --port 4217 --strictPort
```

`bridge/accessAuth.ts` 强制执行以下安全门禁：
1. **启动期 fail-closed**：若绑定非回环地址（如 `UNAPP_BIND_HOST=0.0.0.0` 或 `--host 0.0.0.0`）却未设置 `UNAPP_ACCESS_TOKEN`，启动阶段立即拒绝暴露无鉴权服务。
2. **签名 `HttpOnly` 会话 Cookie**：`POST /api/auth/login` 使用 `crypto.timingSafeEqual` 校验口令（并带按 IP 失败速率限制），校验通过后签发 HMAC-SHA256 签名的 `HttpOnly; SameSite=Lax; Path=/` Cookie（`unapp_session`）；口令、签名密钥与令牌绝不写入 `localStorage`、`sessionStorage` 或 SQLite。
3. **全量 `/api/*` 门禁**：未认证时仅放行 `GET /api/auth/status`、`POST /api/auth/login`、`POST /api/auth/logout` 与前端静态壳，其余全部 `/api/*` 请求一律返回 `401`。
4. **Origin 与防 CSRF 校验**：自动支持回环地址、RFC1918 局域网 IP、Tailscale 网段（`100.64.0.0/10`）、`.local` / `.ts.net` 主机名及显式 `UNAPP_ALLOWED_ORIGINS`（逗号分隔 Origin 列表），严防跨站 CSRF。
5. **跨端统一工作区 Scope**：开启 `UNAPP_ACCESS_TOKEN` 登录后默认映射到稳定 `owner` scope（亦可通过 `UNAPP_WORKSPACE_SCOPE` 自定义），让 Mac Chrome/Safari 与手机浏览器共享同一份 SQLite 工作区与已持久化授权。

---

## 3. Pinned 微应用后台静默刷新与未读变化角标

所有已固定（Pin）且绑定只读 MCP 连接器（`local-files`、`github`）的微应用均支持按需静默刷新（`src/pinnedRefresh.ts`）：

- **按视图配置刷新档位**：`off`（默认，零打扰）、`1m`、`5m`、`15m`，可在固定弹窗或已固定应用的 MCP 工具条中随时调整，刷新档位与脱敏的 8 位 FNV-1a 行指纹摘要随工作区持久化到 SQLite（绝不存储原始数据正文或敏感字段）。
- **页面可见性门控**：仅当 `document.visibilityState === "visible"`（以及从后台切回前台且超过间隔）时执行静默刷新。
- **零模型推理 / 零写操作**：仅复用已授权的只读 MCP 与 `Dataset` 通道，绝不触发任何 LLM 推理或写工具。
- **未读角标与一键全部刷新**：非激活状态的 Pinned 视图检测到新增/变更记录时，侧边栏项旁显示克制的 `+N`（或 `•`）角标及最近刷新时间；点开该视图后自动清零并更新基线。点击侧边栏 **已固定** 顶部的刷新按钮可一键并发刷新全部 Pinned 视图，内置防重入锁与单连接器局部容错。

---

## 4. macOS 本机常驻启动模板（LaunchAgent）

仓库内置零个人路径硬编码的模板 [`deploy/com.unapp.local.plist.template`](../deploy/com.unapp.local.plist.template) 与管理脚本 `scripts/macos-service.mjs`：

```sh
# 1. 先构建生产产物
npm run build

# 2. 安全预览动态渲染后的 plist（不写入任何系统目录）
npm run service:print

# 3. 预览 Tailscale 多端模式（自动附带 UNAPP_ACCESS_TOKEN 安全提醒）
npm run service:print -- --tailscale

# 4. 仅输出到临时文件检查（--dry-run）
npm run service:print -- --dry-run --out /tmp/com.unapp.local.plist

# 5. 安装并启动用户级 LaunchAgent（默认本机 127.0.0.1:4217）
npm run service:install

# 6. 安装 Tailscale 多端保护模式（plist 以 0600 权限写入）
UNAPP_ACCESS_TOKEN="$(openssl rand -hex 24)" \
  npm run service:install -- --tailscale --use-env-token

# 7. 停止并卸载 LaunchAgent
npm run service:uninstall
```

默认日志输出到 `~/Library/Logs/unapp/com.unapp.local.out.log` 与 `.err.log`，进程掩码为 `Umask` `0077`（十进制 `63`）。生成的 plist 会显式写入 `HOME`、将 `UNAPP_WORKSPACE_DB` 默认固定到 `~/.config/unapp/workspace.sqlite`（与 `runtime.json` 及加密 Vault 共存于独立持久化目录，重建 `dist/` 不会丢失数据），并动态合并本机有效 CLI 目录（含 `~/.local/bin` 与当前 Node 所在目录）到 `PATH`。

Linux / WSL systemd 用户可参考 [`deploy/personal-agent-preview.service`](../deploy/personal-agent-preview.service)。
