# 本机日常部署、桌面应用导出、移动端伴侣与常驻服务指南

[返回 README](../README.zh-CN.md) · [文档索引](README.zh-CN.md) · [English](DEPLOYMENT.md)

本文档说明如何将 UnApp 打包导出为 **macOS 与 Windows 可安装桌面应用**、如何通过**桌面主宿主 + 移动端验证配对**在局域网或 Tailscale 下跨端同步使用轻应用（PApp），以及如何配置加密授权持久化、可选多端轻量鉴权、Pinned 静默后台刷新与 macOS LaunchAgent 常驻服务。

---

## 1. 跨平台可安装桌面应用导出（macOS & Windows）

UnApp 将桌面端打包工程模块化隔离在 [`desktop/`](../desktop/package.json) 子目录，确保普通 Web 用户的 `npm ci` 与日常离线 CI 绝不下载庞大的 Electron 二进制。导出安装包时，`scripts/bundle-desktop-server.mjs` 会将服务端桥接、MCP 辅助脚本与 `dist/` 前端产物编译打包至 `desktop/app-bundle/`，并由 Electron 自身内嵌的现代 Node 运行时（原生支持 `node:sqlite`）直接启动——**普通 Mac 与 Windows 用户电脑完全无需预先安装 Node.js**。

### 一键导出与打包命令

```sh
# 可选：仅编译桌面内置服务端与校验桌面资源（跨平台秒级完成，无需 Electron）
npm run desktop:bundle

# 一键构建并导出 macOS UnApp.app、可拖拽安装的 UnApp-<version>-<arch>.dmg 与 .zip 至 desktop/release/
npm run desktop:mac

# 一键构建并导出 Windows UnApp-Setup-<version>.exe（NSIS 安装向导）与 UnApp-Portable-<version>.exe 至 desktop/release/
npm run desktop:win
```

- **应用标识与双端高清图标**：App ID 为 `ai.unapp.desktop`，产品名称为 `UnApp`；多尺寸 `icon.icns`、`icon.ico`、`icon.png`、`tray.png` 与 `trayTemplate.png` 均已提交在 `desktop/build/`，Windows 与 macOS CI 可直接开箱构建。
- **免证书开源构建与签名兼容**：本地脚本默认设置 `CSC_IDENTITY_AUTO_DISCOVERY=false` 以支持免开发者证书直接导出试用；拥有签名证书的发布者可自行传入签名环境变量覆盖。
- **GitHub Actions 双平台自动打包**：[`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) 支持手动触发（`workflow_dispatch`）或推送 `v*` 发版标签，并行在 `macos-latest` 与 `windows-latest` 构建并上传双端安装包。

### Attach-or-Spawn 零冲突协同与系统托盘后台保活
- **智能启动探测（`desktop/hostCoordinator.mjs`）**：桌面应用启动时先探测本机目标端口（默认 `127.0.0.1:4217`，支持 `UNAPP_PORT` 覆盖）：
  - **附着复用模式（`attached`）**：若目标端口已有健康的 UnApp 服务运行（例如本机已装 `com.unapp.local` LaunchAgent），桌面壳直接附着复用并与之共享同一套 SQLite 数据与配置，绝不抢占端口或双进程写库，退出桌面应用时也不会误杀外部常驻服务；
  - **托管自启模式（`managed`）**：若端口空闲，则自动使用内嵌运行时（`ELECTRON_RUN_AS_NODE=1`）拉起打包好的内置服务，注入跨平台 CLI `PATH` 补齐（`bridge/crossPlatformEnv.ts`），彻底退出时干净回收托管子进程树。
- **跨平台用户数据目录**：
  - **macOS / Linux**：默认 `~/.config/unapp/`（存放 `workspace.sqlite`、`runtime.json`、`vault.enc.json`、`companion-devices.json`）；
  - **Windows**：若 `%USERPROFILE%\.config\unapp\` 已存在则优先兼容复用，否则使用 `%APPDATA%\UnApp\`。
- **菜单栏 / 系统托盘与安全加固**：点击主窗口关闭按钮时，应用默认隐藏至 macOS 菜单栏/Dock 或 Windows 系统托盘后台保活，确保已配对手机可随时连接同步；点击菜单中的 **彻底退出 / Quit UnApp**（或 `⌘Q`）才会完全关闭。渲染窗口强制启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、原生 `.html` 轻应用快照保存对话框以及严格的 `http:` / `https:` 外链协议白名单。

---

## 2. 桌面主宿主（Mac / Windows）+ 移动端伴侣配对同步

你可以将 Mac 或 Windows 桌面版作为权威主宿主运行，并通过局域网 Wi-Fi、Tailscale（`100.64.0.0/10`）或自定义 HTTPS 反向代理域名安全连接手机端，在移动端随时查看、操作并同步全部轻应用与 AI 助手。

### 手机端连接步骤
1. 在 Mac 或 Windows 上保持 UnApp 桌面版运行（最小化至托盘/菜单栏亦可）。
2. 打开 **设置 → 移动端连接（Mobile Companion）**（或从托盘菜单直接点击 **移动端连接设置**）。
3. 开启 **允许手机连接同步**：
   - 默认状态下该开关为**关闭**，UnApp 仅监听本机回环 `127.0.0.1:4217`，不暴露任何外部端口；
   - 打开后零重启热启 `0.0.0.0:<port>` 伴侣监听端口（默认 `4218`，可在 `1024–65535` 自定义），并自动发现手机可达的局域网与 Tailscale IPv4 地址（自动过滤回环、链路本地及 Docker / WSL / Hyper-V / VMware / VirtualBox 等虚拟网卡）；
   - **可选外部访问链接 / 自定义域名**：填写你的 HTTPS 反向代理域名（如 `https://unapp.example.com`）后，地址栏自动新增 **自定义域名** 胶囊，一键生成该域名的纯离线 SVG 二维码与可复制配对链接；
   - **可选远程连接密钥**：设置至少 8 位的专属远程连接密钥，方便在外出或异地无人值守时通过域名安全直连电脑。
4. 在手机端任选以下方式接入：
   - **扫码或直接访问**：用手机相机扫描离线生成的 SVG 二维码，或在手机浏览器打开 `http://<桌面IP>:<端口>`；
   - **主动填写桌面连接链接（多桌面档案切换）**：在移动端配对页或 **设置 → 移动端连接 → 添加 / 切换桌面链接** 中直接输入自然格式地址（`unapp.example.com`、`https://unapp.example.com`、`mac.tailnet.ts.net:4218`、`<桌面IP>:4218`、IPv6 `[fd7a:115c::1]:4218` 或完整 `?pair=...` 配对链接）并点击 **检测**。已连接的电脑会自动保存为桌面档案，随时一键切换且严格重置同步游标，绝不产生跨主机轻应用串写污染。
5. 可选：在 iOS Safari 或 Android Chrome 中点击 **添加到主屏幕**（内置 `public/manifest.webmanifest` 与高清图标），获得近似原生 App 的全屏体验。

### 三层连接匹配验证与安全协议说明
- **第一层 · 4 位桌面主机标识码探测（`GET /api/companion/challenge`）**：每台桌面端在 `0600` 存储中自动持久化高熵主机身份，并派生出不含易混淆字符（`0/O/1/I/L`）的固定 **4 位主机标识码**（如 `7K4P`）。移动端检测链接时先校验 `unapp-companion-v1` 协议并展示桌面名称与 4 位标识码，确认无误后再验证，严防连错或伪造主机。
- **第二层 · 三种互补连接匹配验证方式**：
  - **4 位双向会话匹配码 + 桌面点击确认（`POST /api/companion/match/request` → `decide` → `poll`）**：手机端点击 **桌面点击确认** 后，手机与电脑 **设置 → 移动端连接** 同时展示同一组 4 位数字匹配码（如 `59 · 21`，120 秒有效），核对一致后在电脑上点击 **确认匹配并允许** 即可免打字自动连入；审批结果绑定私密 `pollToken` 且仅限单次领取；
  - **一次性 6 位动态配对码与离线二维码票据（`POST /api/companion/pair`）**：有效期 **5 分钟**，首次使用后立即作废；
  - **远程连接密钥一次性挑战-响应验证**：桌面端仅以单向加盐 SHA-256 校验值落盘（绝不明文保存或回显），移动端在本地以纯 TypeScript 计算基于单次 `challengeId` + `nonce` 的 HMAC-SHA256 证明（在非 HTTPS 局域网与 HTTPS 域名下均 100% 一致可用），全程不传输明文密钥、不可重放。
- **第三层 · 防爆破限速锁止、受控跨源与桌面主宿主独占管理**：
  - **严格失败冷却锁止**：配对码或连接密钥连续验证失败 **5 次** 即刻作废当前配对/挑战并触发冷却锁止，严防公网域名暴露后被暴力穷举；
  - **SHA-256 哈希设备会话与跨源 Bearer 鉴权**：配对成功后签发 256 位随机设备令牌，桌面端仅以 SHA-256 哈希落盘于 `0600` 权限的 `companion-devices.json`。同源访问使用 `HttpOnly; SameSite=Lax` Cookie，跨源自定义链接访问统一使用 `Authorization: Bearer <token>` 与受控 CORS，彻底摆脱第三方 Cookie 限制；
  - **Fail-Closed 门禁与严格 CSRF 防护**：伴侣端口未验证请求仅放行公开握手路由，其余全部 `/api/*` 一律返回 `401`。全部高权限桌面管理接口（`PUT /api/companion/settings`、`POST /api/companion/pairing`、`POST /api/companion/match/decide`、`DELETE /api/companion/devices*`、`POST /api/runtime/settings`、`POST /api/plugins/update`、`POST /api/auth/vault/clear`）严格限定本机桌面主宿主并拒绝任何跨源调用（`403`）；
  - **精准受控吊销**：在桌面端可一键断开单台已授权设备；修改或清除 **远程连接密钥** 时会自动吊销经由旧密钥接入的会话，同时保留局域网配对设备不受影响。

---

## 3. 加密授权持久化（服务重启不掉授权）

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

## 4. 多端轻量个人鉴权与统一工作区身份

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

## 5. Pinned 轻应用后台静默刷新与未读变化角标

所有已固定（Pin）且绑定只读 MCP 连接器（`local-files`、`github`）的微应用均支持按需静默刷新（`src/pinnedRefresh.ts`）：

- **按视图配置刷新档位**：`off`（默认，零打扰）、`1m`、`5m`、`15m`，可在固定弹窗或已固定应用的 MCP 工具条中随时调整，刷新档位与脱敏的 8 位 FNV-1a 行指纹摘要随工作区持久化到 SQLite（绝不存储原始数据正文或敏感字段）。
- **页面可见性门控**：仅当 `document.visibilityState === "visible"`（以及从后台切回前台且超过间隔）时执行静默刷新。
- **零模型推理 / 零写操作**：仅复用已授权的只读 MCP 与 `Dataset` 通道，绝不触发任何 LLM 推理或写工具。
- **未读角标与一键全部刷新**：非激活状态的 Pinned 视图检测到新增/变更记录时，侧边栏项旁显示克制的 `+N`（或 `•`）角标及最近刷新时间；点开该视图后自动清零并更新基线。点击侧边栏 **已固定** 顶部的刷新按钮可一键并发刷新全部 Pinned 视图，内置防重入锁与单连接器局部容错。

---

## 6. macOS 本机常驻启动模板（LaunchAgent）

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
