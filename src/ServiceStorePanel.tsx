import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { isAuthProtected, notifyAuthRequired } from "./authClient";
import { apiFetch } from "./desktopLinkClient";
import { lang, local } from "./i18n";
import {
  SERVICE_PLUGIN_CATEGORY_IDS,
  type PluginPrefValue,
  type PluginsListResponse,
  type PublicServicePlugin,
  type ServicePluginCategoryId,
} from "./servicePluginTypes";
import {
  IMAP_PRESET_ICON_FILES,
  IMAP_PRESET_OPTIONS,
  PLUGIN_FIELD_LABELS,
  categoryTitle,
  friendlyPluginTestResult,
  matchesPluginQuery,
  pluginBrandMeta,
  pluginDisplayDescription,
  pluginDisplayName,
  pluginIconSrc,
  sanitizeUserCopy,
} from "./serviceStoreCopy";
import { IconButton, Modal } from "./ui";
import "./serviceStore.css";

type CategoryFilter = "all" | "enabled" | ServicePluginCategoryId;

type GoogleServiceStatus = {
  service: "gmail" | "calendar" | "drive" | "sheets";
  state: string;
  configured: boolean;
  authorized: boolean;
};

type AppAccessStatusSnapshot = {
  ok?: boolean;
  browserBridge?: {
    mode: string;
    profileDir?: string;
    detectedBrowsers: Array<{ browser: string; path: string }>;
    companionExtensionPath: string;
    companionExtensionReady: boolean;
    extensionRelay: {
      running: boolean;
      url: string | null;
      connectedSessions: Array<{ sessionId: string; browser?: string }>;
    };
  };
  agentReach?: {
    installed: boolean;
    version?: string;
    installHint?: string;
    platforms?: Array<{
      platform: string;
      status: string;
      detail?: string;
    }>;
  } | null;
  nativeApps?: {
    platform: string;
    supported: boolean;
    status: string;
    apps: Record<string, boolean>;
    imessageDatabaseProbe?: {
      readable: boolean;
      reason?: string;
      guidanceZh?: string;
      guidance?: string;
    };
  };
};

async function apiGetAppAccessStatus(opts?: {
  doctor?: boolean;
  refresh?: boolean;
}): Promise<AppAccessStatusSnapshot> {
  const params = new URLSearchParams();
  if (opts?.doctor) params.set("doctor", "1");
  if (opts?.refresh) params.set("refresh", "1");
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await apiFetch(`/api/app-access/status${qs}`, {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as AppAccessStatusSnapshot;
  if (!res.ok) {
    throw new Error(local("Failed to check local connector status.", "无法检测本机连接状态。"));
  }
  return data;
}

async function apiOpenBrowserLogin(
  platform: "xiaohongshu" | "taobao" | "jd" | "bilibili" | "x",
): Promise<{ ok: boolean; instructions?: string; instructionsZh?: string; detail?: string }> {
  const res = await apiFetch("/api/app-access/browser/open-login", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify({ platform }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    instructions?: string;
    instructionsZh?: string;
    detail?: string;
  };
  return { ok: Boolean(res.ok && data.ok !== false), ...data };
}

async function apiGetPlugins(): Promise<PluginsListResponse> {
  const res = await apiFetch("/api/plugins", {
    method: "GET",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as PluginsListResponse & {
    detail?: string;
  };
  if (!res.ok || !Array.isArray(data.plugins)) {
    throw new Error(
      sanitizeUserCopy(
        data.detail || local("Failed to load services.", "无法读取服务市场列表。"),
      ),
    );
  }
  return data;
}

async function apiUpdatePlugins(
  payload: Record<string, unknown>,
): Promise<PluginsListResponse> {
  const res = await apiFetch("/api/plugins/update", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const data = (await res.json().catch(() => ({}))) as PluginsListResponse & {
    detail?: string;
  };
  if (!res.ok || !Array.isArray(data.plugins)) {
    throw new Error(
      friendlyPluginTestResult(data.detail, lang),
    );
  }
  return data;
}

async function apiInvokePlugin(
  pluginId: string,
  method: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: boolean; data?: unknown; detail?: string }> {
  const res = await apiFetch("/api/plugins/invoke", {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      "X-Personal-Agent": "1",
      "X-UnApp-Language": lang,
    },
    body: JSON.stringify({ pluginId, method, op: "invoke", args }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new Error(local("Authentication required.", "需要口令鉴权。"));
  }
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    data?: unknown;
    detail?: string;
  };
  if (!res.ok || body.ok === false) {
    return {
      ok: false,
      detail: friendlyPluginTestResult(body.detail, lang),
    };
  }
  return { ok: true, data: body.data };
}

function ServiceBrandIcon({ plugin }: { plugin: PublicServicePlugin }) {
  const [broken, setBroken] = useState(false);
  const meta = useMemo(() => pluginBrandMeta(plugin), [plugin.id, plugin.name, plugin.nameZh]);
  const src = useMemo(() => pluginIconSrc(plugin), [plugin.id, plugin.name, plugin.nameZh]);
  const title = pluginDisplayName(plugin, lang);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (broken) {
    return (
      <span
        className="ssBrandFallback"
        style={{ backgroundColor: meta.bg }}
        aria-hidden="true"
        data-plugin-icon-fallback={plugin.id}
      >
        {meta.monogram}
      </span>
    );
  }

  return (
    <img
      className="ssBrandImg"
      src={src}
      alt={title}
      width={38}
      height={38}
      data-plugin-icon={plugin.id}
      onError={() => setBroken(true)}
    />
  );
}

function GoogleAccountInline({ onStatusChange }: { onStatusChange?: () => void }) {
  const [items, setItems] = useState<GoogleServiceStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyService, setBusyService] = useState("");
  const [msg, setMsg] = useState("");

  const callGoogle = useCallback(async (action: Record<string, unknown>) => {
    const res = await apiFetch("/api/google", {
      method: "POST",
      credentials: isAuthProtected() ? "same-origin" : "same-origin",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Personal-Agent": "1",
        "X-UnApp-Language": lang,
      },
      body: JSON.stringify(action),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401) {
      notifyAuthRequired();
      throw new Error(local("Authentication required.", "需要口令鉴权。"));
    }
    if (!res.ok) throw new Error("google_error");
    return (await res.json()) as {
      list?: GoogleServiceStatus[];
      login?: string;
      message?: string;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void callGoogle({ op: "status" })
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data.list)) setItems(data.list);
        if (data.message) setMsg(sanitizeUserCopy(data.message));
      })
      .catch(() => {
        if (!cancelled) {
          setMsg(
            local(
              "Google account connection is not set up on this device yet.",
              "本机暂未配置 Google 账号连接。",
            ),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [callGoogle]);

  const handleAction = async (
    service: GoogleServiceStatus["service"],
    op: "login" | "disconnect",
  ) => {
    setBusyService(service);
    setMsg("");
    try {
      const data = await callGoogle({ op, service });
      if (data.login) {
        const u = new URL(data.login);
        if (u.origin === "https://accounts.google.com") {
          location.assign(u.href);
          return;
        }
      }
      if (Array.isArray(data.list)) setItems(data.list);
      setMsg(
        op === "disconnect"
          ? local("Disconnected Google service.", "已断开该 Google 服务连接。")
          : sanitizeUserCopy(data.message || ""),
      );
      onStatusChange?.();
    } catch {
      setMsg(
        local(
          "Could not reach Google service right now.",
          "暂时无法连接 Google 服务，请稍后重试。",
        ),
      );
    } finally {
      setBusyService("");
    }
  };

  const serviceLabels: Record<GoogleServiceStatus["service"], string> = {
    gmail: "Gmail",
    calendar: local("Google Calendar", "Google 日历"),
    drive: local("Google Drive", "Google 云盘"),
    sheets: local("Google Sheets", "Google 表格"),
  };

  if (loading) {
    return (
      <p className="ssConfigHint">
        {local("Checking Google account status…", "正在检查 Google 账号连接状态…")}
      </p>
    );
  }

  return (
    <div className="ssGoogleBox" data-google-inline-config="">
      {items.length > 0 ? (
        <div className="ssGoogleList">
          {items.map((item) => (
            <div key={item.service} className="ssGoogleRow">
              <div className="ssGoogleMeta">
                <strong>{serviceLabels[item.service]}</strong>
                <span className={"ssTag" + (item.authorized ? " ready" : "")}>
                  {item.authorized
                    ? local("Connected", "已连接")
                    : item.configured
                      ? local("Not signed in", "未登录")
                      : local("Unavailable on this device", "本机未配置")}
                </span>
              </div>
              {item.authorized ? (
                <button
                  type="button"
                  className="secondary ssMiniBtn"
                  disabled={busyService === item.service}
                  onClick={() => void handleAction(item.service, "disconnect")}
                >
                  {local("Disconnect", "断开连接")}
                </button>
              ) : (
                <button
                  type="button"
                  className="primary ssMiniBtn"
                  disabled={!item.configured || busyService === item.service}
                  onClick={() => void handleAction(item.service, "login")}
                >
                  <ShieldCheck size={13} />
                  {local("Sign in", "登录连接")}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {msg && <p className="ssConfigHint">{msg}</p>}
    </div>
  );
}

function BrowserBridgeInlineStatus({ pluginId }: { pluginId: string }) {
  const [status, setStatus] = useState<AppAccessStatusSnapshot["browserBridge"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState("");
  const [msg, setMsg] = useState("");

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await apiGetAppAccessStatus();
      setStatus(snap.browserBridge ?? null);
    } catch {
      setMsg(local("Could not read local browser bridge status.", "暂时无法读取浏览器连接状态。"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleOpenLogin = async (platform: "xiaohongshu" | "taobao" | "jd") => {
    setOpening(platform);
    setMsg("");
    try {
      const res = await apiOpenBrowserLogin(platform);
      const text =
        lang === "zh"
          ? res.instructionsZh || res.detail || "已打开登录窗口，请在浏览器中完成扫码登录。"
          : res.instructions || res.detail || "Opened login window. Please sign in inside your browser.";
      setMsg(sanitizeUserCopy(text));
    } catch (err) {
      setMsg(
        sanitizeUserCopy(
          err instanceof Error
            ? err.message
            : local("Failed to open login window.", "未能打开登录窗口。"),
        ),
      );
    } finally {
      setOpening("");
    }
  };

  if (loading) {
    return (
      <p className="ssConfigHint">
        {local("Checking local browser and companion extension status…", "正在检查本机浏览器与伴侣扩展状态…")}
      </p>
    );
  }

  const pairedCount = status?.extensionRelay?.connectedSessions?.length ?? 0;

  return (
    <div className="ssGoogleBox" data-browser-bridge-status={pluginId}>
      <div className="ssGoogleList">
        <div className="ssGoogleRow">
          <div className="ssGoogleMeta">
            <strong>{local("Companion Extension Folder", "浏览器伴侣扩展目录")}</strong>
            <span className={"ssTag" + (status?.companionExtensionReady ? " ready" : "")}>
              {pairedCount > 0
                ? local(`Paired (${pairedCount})`, `已配对 (${pairedCount})`)
                : status?.companionExtensionReady
                  ? local("Ready to load in Chrome/Edge", "可在 Chrome/Edge 加载")
                  : local("Not found", "未找到")}
            </span>
          </div>
          {status?.companionExtensionPath && (
            <code className="ssConfigHint" style={{ wordBreak: "break-all" }}>
              {status.companionExtensionPath}
            </code>
          )}
        </div>
        <div className="ssGoogleRow">
          <div className="ssGoogleMeta">
            <strong>{local("Detected Local Browsers", "已检测到的本机浏览器")}</strong>
            <span className="ssTag ready">
              {status?.detectedBrowsers?.length
                ? status.detectedBrowsers.map((b) => b.browser).join(" / ")
                : local("None detected", "未检测到")}
            </span>
          </div>
        </div>
      </div>

      <p className="ssConfigHint">
        {pluginId === "ecommerce-authenticated-bridge"
          ? local(
              "Sign in once with a dedicated login profile to compare real post-coupon prices or add to cart. Automated payment is permanently blocked.",
              "在独立持久登录窗口完成一次扫码登录即可提取真实券后价与加购；代码层永久禁止自动支付或输入支付密码。",
            )
          : pluginId === "xiaohongshu-creator-bridge"
            ? local(
                "Sign in once to search notes and pre-fill drafts. Publishing always opens a confirmation card for you to review first.",
                "完成一次扫码登录即可检索笔记并预填创作者草稿；正式发布前始终弹出确认卡片由你核对。",
              )
            : local(
                "Launch a visible dedicated login window once to keep your session signed in across tasks without repeated QR scans.",
                "一键打开可见的独立登录窗口，首次扫码登录后可跨任务长期复用登录态，无需反复扫码。",
              )}
      </p>

      <div className="ssConfigActions">
        <button
          type="button"
          className="secondary ssMiniBtn"
          disabled={Boolean(opening)}
          data-open-login-platform="xiaohongshu"
          onClick={() => void handleOpenLogin("xiaohongshu")}
        >
          <ExternalLink size={13} />
          {opening === "xiaohongshu"
            ? local("Opening…", "正在打开…")
            : local("Sign in to Xiaohongshu", "打开小红书登录窗口")}
        </button>
        <button
          type="button"
          className="secondary ssMiniBtn"
          disabled={Boolean(opening)}
          data-open-login-platform="taobao"
          onClick={() => void handleOpenLogin("taobao")}
        >
          <ExternalLink size={13} />
          {opening === "taobao"
            ? local("Opening…", "正在打开…")
            : local("Sign in to Taobao", "打开淘宝登录窗口")}
        </button>
        <button
          type="button"
          className="secondary ssMiniBtn"
          disabled={Boolean(opening)}
          data-open-login-platform="jd"
          onClick={() => void handleOpenLogin("jd")}
        >
          <ExternalLink size={13} />
          {opening === "jd"
            ? local("Opening…", "正在打开…")
            : local("Sign in to JD", "打开京东登录窗口")}
        </button>
      </div>
      {msg && <p className="ssConfigHint" data-browser-login-feedback="">{msg}</p>}
    </div>
  );
}

function AgentReachInlineStatus() {
  const [doctor, setDoctor] = useState<AppAccessStatusSnapshot["agentReach"] | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDoctor = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const snap = await apiGetAppAccessStatus({ doctor: true, refresh });
      setDoctor(snap.agentReach ?? null);
    } catch {
      setDoctor({ installed: false, platforms: [] });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDoctor(false);
  }, [loadDoctor]);

  return (
    <div className="ssGoogleBox" data-agent-reach-doctor="">
      <div className="ssGoogleRow">
        <div className="ssGoogleMeta">
          <strong>{local("Fast Reader Engine Status", "快检通道就绪状态")}</strong>
          <span className={"ssTag" + (doctor?.installed ? " ready" : "")}>
            {loading
              ? local("Checking…", "检测中…")
              : doctor?.installed
                ? local(`Ready ${doctor.version ?? ""}`.trim(), `已就绪 ${doctor.version ?? ""}`.trim())
                : local("Not installed (browser fallback active)", "未安装（自动走浏览器读取）")}
          </span>
        </div>
        <button
          type="button"
          className="secondary ssMiniBtn"
          disabled={loading}
          data-agent-reach-refresh=""
          onClick={() => void loadDoctor(true)}
        >
          <RefreshCw size={13} />
          {local("Re-check", "重新体检")}
        </button>
      </div>
      {doctor?.platforms && doctor.platforms.length > 0 && (
        <div className="ssGoogleList" style={{ marginTop: 8 }}>
          {doctor.platforms.slice(0, 10).map((ch) => (
            <div key={ch.platform} className="ssGoogleRow">
              <span>{ch.platform}</span>
              <span className={"ssTag" + (ch.status === "ready" ? " ready" : "")}>
                {ch.status === "ready"
                  ? local("Ready", "就绪")
                  : local("Browser fallback", "走浏览器回退")}
              </span>
            </div>
          ))}
        </div>
      )}
      {!loading && !doctor?.installed && (
        <p className="ssConfigHint">
          {local(
            "Optional speed-up: install the open-source agent-reach tool locally for faster reads, or keep using the Logged-In Browser Bridge automatically.",
            "可选加速：在终端安装开源 agent-reach 工具可加快多平台只读检索；未安装时会自动降级到已登录浏览器读取。",
          )}
        </p>
      )}
    </div>
  );
}

function NativeAppsInlineStatus({ pluginId }: { pluginId: string }) {
  const [nativeInfo, setNativeInfo] = useState<AppAccessStatusSnapshot["nativeApps"] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void apiGetAppAccessStatus()
      .then((snap) => {
        if (!cancelled) setNativeInfo(snap.nativeApps ?? null);
      })
      .catch(() => {
        if (!cancelled) setNativeInfo(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <p className="ssConfigHint">
        {local("Checking Mac system app permissions…", "正在检查 Mac 原生应用权限状态…")}
      </p>
    );
  }

  const supported = Boolean(nativeInfo?.supported);
  const imsgProbe = nativeInfo?.imessageDatabaseProbe;

  return (
    <div className="ssGoogleBox" data-native-apps-status={pluginId}>
      <div className="ssGoogleRow">
        <div className="ssGoogleMeta">
          <strong>{local("Mac Native Support", "Mac 原生连接状态")}</strong>
          <span className={"ssTag" + (supported ? " ready" : "")}>
            {supported
              ? local("Supported on this Mac", "当前 Mac 已支持")
              : local("Mac only", "仅支持 macOS")}
          </span>
        </div>
      </div>
      {supported && pluginId === "apple-imessage" && imsgProbe && (
        <p className="ssConfigHint">
          {imsgProbe.readable
            ? local(
                "Messages history is readable in read-only mode. Sending any message still requires your confirmation card.",
                "已具备只读查看信息历史权限；外发任何信息前仍会弹出确认卡片由你核对收件人。",
              )
            : sanitizeUserCopy(
                lang === "zh"
                  ? imsgProbe.guidanceZh ||
                      "请在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许 UnApp 或终端以只读查看信息历史。"
                  : imsgProbe.guidance ||
                      "Grant Full Disk Access in System Settings -> Privacy & Security to enable read-only Messages search.",
              )}
        </p>
      )}
      {supported && pluginId === "apple-productivity" && (
        <p className="ssConfigHint">
          {local(
            "Supports Notes, Reminders, Calendar, and Mail drafts directly on Mac. On first run, macOS will ask you to allow Automation access.",
            "支持直接检索与新建备忘录、提醒事项、日历和邮件草稿；首次调用时 macOS 会弹出「自动化」权限授权提示。",
          )}
        </p>
      )}
      {supported && pluginId === "apple-shortcuts" && (
        <p className="ssConfigHint">
          {local(
            "Lists your installed Mac Shortcuts. Sensitive or outbound shortcuts always ask for your confirmation before running.",
            "可发现并运行本机已安装的快捷指令；涉及外发或敏感流程前强制由你确认。",
          )}
        </p>
      )}
    </div>
  );
}

function getTestInvocation(
  plugin: PublicServicePlugin,
  prefsDraft: Record<string, PluginPrefValue>,
): { method: string; args: Record<string, unknown> } | null {
  switch (plugin.id) {
    case "imap-mail":
      return { method: "test_connection", args: {} };
    case "google-workspace":
      return { method: "status", args: {} };
    case "weather":
      return {
        method: "current",
        args: {
          city:
            typeof prefsDraft.defaultCity === "string" && prefsDraft.defaultCity.trim()
              ? prefsDraft.defaultCity.trim()
              : "Shanghai",
          unit: prefsDraft.tempUnit === "F" ? "F" : "C",
        },
      };
    case "exchange-rates":
      return {
        method: "rates",
        args: {
          base:
            typeof prefsDraft.baseCurrency === "string" && prefsDraft.baseCurrency
              ? prefsDraft.baseCurrency
              : "CNY",
        },
      };
    case "amap":
      return {
        method: "deep_link",
        args: {
          query:
            typeof prefsDraft.defaultCity === "string" && prefsDraft.defaultCity.trim()
              ? prefsDraft.defaultCity.trim()
              : "上海外滩",
        },
      };
    case "google-maps":
      return { method: "deep_link", args: { query: "Tokyo Station" } };
    case "maps-routing":
      return { method: "search_places", args: { query: "Shanghai", limit: 1 } };
    case "wikipedia":
      return { method: "search", args: { query: "Shanghai", limit: 1 } };
    case "rss-feeds":
      return { method: "list_feeds", args: {} };
    case "apple-mail-calendar":
      return { method: "list_events", args: { days: 1 } };
    case "github":
      return { method: "search", args: { query: "unapp", limit: 1 } };
    case "notion":
      return { method: "search", args: { query: "", limit: 1 } };
    case "linear":
      return { method: "search", args: { limit: 1 } };
    case "slack-telegram":
      return { method: "list_messages", args: {} };
    case "agent-reach-cli":
      return { method: "doctor", args: {} };
    case "authenticated-browser-bridge":
      return { method: "status", args: {} };
    case "feishu-lark-connector":
      return { method: "list_conversations", args: { pageSize: 5 } };
    case "slack-connector":
      return { method: "list_channels", args: { limit: 5 } };
    case "telegram-connector":
      return { method: "list_conversations", args: {} };
    case "apple-imessage":
      return { method: "probe_access", args: {} };
    case "apple-productivity":
      return { method: "list_calendar_events", args: { days: 1 } };
    case "apple-shortcuts":
      return { method: "list_shortcuts", args: {} };
    default:
      if (plugin.isCustom) {
        return { method: "search", args: { query: "ping" } };
      }
      if (plugin.methods.some((m) => m.name === "search" && m.mode === "read")) {
        return { method: "search", args: { query: "test", limit: 1 } };
      }
      return null;
  }
}

function hasConfigurableOptions(plugin: PublicServicePlugin): boolean {
  if (plugin.isCustom) return true;
  if (
    plugin.id === "google-workspace" ||
    plugin.id === "shopping-compare" ||
    plugin.id === "agent-reach-cli" ||
    plugin.id === "authenticated-browser-bridge" ||
    plugin.id === "xiaohongshu-creator-bridge" ||
    plugin.id === "ecommerce-authenticated-bridge" ||
    plugin.id === "apple-imessage" ||
    plugin.id === "apple-productivity" ||
    plugin.id === "apple-shortcuts"
  ) {
    return true;
  }
  return plugin.configFields.length > 0;
}

type PluginConfigCardProps = {
  plugin: PublicServicePlugin;
  saving: boolean;
  onSave: (
    pluginId: string,
    prefs: Record<string, PluginPrefValue>,
    secrets: Record<string, string>,
    clearSecrets: string[],
    autoEnable?: boolean,
  ) => Promise<boolean>;
  onRemoveCustom?: (pluginId: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  autoEnableOnSave?: boolean;
};

function PluginConfigCard({
  plugin,
  saving,
  onSave,
  onRemoveCustom,
  onRefresh,
  autoEnableOnSave = false,
}: PluginConfigCardProps) {
  const [prefsDraft, setPrefsDraft] = useState<Record<string, PluginPrefValue>>(() => ({
    ...plugin.prefs,
  }));
  const [secretsDraft, setSecretsDraft] = useState<Record<string, string>>({});
  const [clearedSecrets, setClearedSecrets] = useState<string[]>([]);
  const [localMsg, setLocalMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setPrefsDraft({ ...plugin.prefs });
    setSecretsDraft({});
    setClearedSecrets([]);
  }, [plugin.id, JSON.stringify(plugin.prefs), JSON.stringify(plugin.secretFields)]);

  const fieldLabel = (key: string, fallbackEn: string, fallbackZh: string) => {
    const mapped = PLUGIN_FIELD_LABELS[plugin.id]?.[key];
    if (mapped) return lang === "zh" ? mapped.label.zh : mapped.label.en;
    return sanitizeUserCopy(lang === "zh" ? fallbackZh : fallbackEn);
  };

  const fieldPlaceholder = (key: string, fallback?: string) => {
    const mapped = PLUGIN_FIELD_LABELS[plugin.id]?.[key]?.placeholder;
    if (mapped) return lang === "zh" ? mapped.zh : mapped.en;
    return fallback ? sanitizeUserCopy(fallback) : "";
  };

  const secretPlaceholder = (key: string, fallback?: string) => {
    const isSaved = Boolean(plugin.secretFields[key]) && !clearedSecrets.includes(key);
    if (isSaved) {
      return local("•••••••• (Saved securely)", "••••••••（已安全保存）");
    }
    return fieldPlaceholder(key, fallback);
  };

  const handleSave = async () => {
    setLocalMsg(null);
    const cleanedSecrets: Record<string, string> = {};
    for (const [k, v] of Object.entries(secretsDraft)) {
      if (v.trim()) cleanedSecrets[k] = v.trim();
    }
    const ok = await onSave(
      plugin.id,
      prefsDraft,
      cleanedSecrets,
      clearedSecrets,
      autoEnableOnSave || (!plugin.enabled && plugin.authMode === "credentials"),
    );
    if (ok) {
      setSecretsDraft({});
      setClearedSecrets([]);
      setLocalMsg({
        kind: "ok",
        text: local("Settings saved.", "配置已安全保存。"),
      });
    }
  };

  const handleTest = async () => {
    const spec = getTestInvocation(plugin, prefsDraft);
    if (!spec) return;
    setTesting(true);
    setLocalMsg(null);
    try {
      const res = await apiInvokePlugin(plugin.id, spec.method, spec.args);
      if (res.ok) {
        setLocalMsg({
          kind: "ok",
          text: local("Connection verified!", "连接测试通过，服务工作正常！"),
        });
      } else {
        setLocalMsg({
          kind: "err",
          text:
            res.detail ||
            local("Connection test failed.", "连接测试未通过，请检查配置。"),
        });
      }
    } catch (err) {
      setLocalMsg({
        kind: "err",
        text: friendlyPluginTestResult(
          err instanceof Error ? err.message : undefined,
          lang,
        ),
      });
    } finally {
      setTesting(false);
    }
  };

  const testSpec = getTestInvocation(plugin, prefsDraft);

  // Special tailored view: Universal Email (imap-mail)
  if (plugin.id === "imap-mail") {
    const currentPreset =
      (typeof prefsDraft.imapPreset === "string" &&
        IMAP_PRESET_OPTIONS.some((o) => o.id === prefsDraft.imapPreset)
        ? prefsDraft.imapPreset
        : "qq") as (typeof IMAP_PRESET_OPTIONS)[number]["id"];
    const activePresetMeta =
      IMAP_PRESET_OPTIONS.find((o) => o.id === currentPreset) ??
      IMAP_PRESET_OPTIONS[0];
    const hasSavedPassword =
      Boolean(plugin.secretFields.password) && !clearedSecrets.includes("password");

    return (
      <div className="ssConfigBody" data-plugin-config="imap-mail">
        <div className="ssPresetBar" role="group" aria-label={local("Email provider", "选择邮箱")}>
          {IMAP_PRESET_OPTIONS.map((preset) => {
            const presetIcon = IMAP_PRESET_ICON_FILES[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                className={"ssPresetPill" + (currentPreset === preset.id ? " active" : "")}
                data-imap-preset={preset.id}
                aria-pressed={currentPreset === preset.id}
                onClick={() =>
                  setPrefsDraft((prev) => ({
                    ...prev,
                    imapPreset: preset.id,
                    imapHost: preset.host,
                    imapPort: preset.port,
                  }))
                }
              >
                {presetIcon && (
                  <img
                    className="ssPresetIcon"
                    src={`/plugin-icons/${presetIcon}`}
                    alt=""
                    width={16}
                    height={16}
                    aria-hidden="true"
                  />
                )}
                <span>{lang === "zh" ? preset.label.zh : preset.label.en}</span>
              </button>
            );
          })}
        </div>

        <div className="ssFormGrid">
          <label>
            <span>{fieldLabel("imapUser", "Email address", "邮箱地址")}</span>
            <input
              className="field"
              type="email"
              autoComplete="off"
              data-plugin-field="imapUser"
              placeholder={activePresetMeta.placeholderEmail}
              value={String(prefsDraft.imapUser ?? "")}
              disabled={saving}
              onChange={(e) =>
                setPrefsDraft((prev) => ({ ...prev, imapUser: e.target.value }))
              }
            />
          </label>
          <label>
            <span className="ssFieldHead">
              <span>
                <KeyRound size={12} />{" "}
                {fieldLabel("password", "Password / Authorization code", "密码 / 授权码")}
              </span>
              {hasSavedPassword && (
                <span className="ssTag ready" data-plugin-secret-saved="password">
                  {local("Saved securely", "已安全保存")}
                </span>
              )}
            </span>
            <input
              className="field"
              type="password"
              autoComplete="off"
              data-plugin-field="password"
              placeholder={secretPlaceholder("password")}
              value={secretsDraft.password ?? ""}
              disabled={saving}
              onChange={(e) => {
                setClearedSecrets((prev) => prev.filter((k) => k !== "password"));
                setSecretsDraft((prev) => ({ ...prev, password: e.target.value }));
              }}
            />
          </label>
          {currentPreset === "custom" && (
            <div className="ssTwoCol">
              <label>
                <span>{fieldLabel("imapHost", "Mail server address", "收件服务器地址")}</span>
                <input
                  className="field"
                  type="text"
                  data-plugin-field="imapHost"
                  placeholder="imap.example.com"
                  value={String(prefsDraft.imapHost ?? "")}
                  disabled={saving}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({ ...prev, imapHost: e.target.value }))
                  }
                />
              </label>
              <label>
                <span>{fieldLabel("imapPort", "Server port", "安全端口")}</span>
                <input
                  className="field"
                  type="number"
                  min={1}
                  max={65535}
                  data-plugin-field="imapPort"
                  value={Number(prefsDraft.imapPort ?? 993)}
                  disabled={saving}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      imapPort: Number(e.target.value) || 993,
                    }))
                  }
                />
              </label>
            </div>
          )}
        </div>

        <p className="ssConfigHint">
          {local(
            "Read-only mode: your assistant can read recent emails but will never mark them read or delete anything.",
            "只读保护模式：助手仅读取近期邮件，绝不会更改未读状态或删除任何邮件。",
          )}
        </p>

        <div className="ssConfigActions">
          <button
            type="button"
            className="primary ssMiniBtn"
            disabled={saving}
            data-plugin-save="imap-mail"
            onClick={() => void handleSave()}
          >
            <Check size={13} />
            {local("Save", "保存")}
          </button>
          {hasSavedPassword && (
            <button
              type="button"
              className="secondary ssMiniBtn"
              disabled={saving}
              data-plugin-clear-secret="password"
              onClick={() => {
                setClearedSecrets((prev) =>
                  prev.includes("password") ? prev : [...prev, "password"],
                );
                setSecretsDraft((prev) => {
                  const copy = { ...prev };
                  delete copy.password;
                  return copy;
                });
              }}
            >
              {local("Clear saved password", "清除已存授权码")}
            </button>
          )}
          <button
            type="button"
            className="secondary ssMiniBtn"
            disabled={saving || testing}
            data-plugin-test="imap-mail"
            onClick={() => void handleTest()}
          >
            <FlaskConical size={13} />
            {testing ? local("Testing…", "测试中…") : local("Test connection", "测试连接")}
          </button>
        </div>

        {localMsg && (
          <p
            className={localMsg.kind === "ok" ? "ssMsgOk" : "ssMsgErr"}
            role={localMsg.kind === "err" ? "alert" : "status"}
            data-plugin-feedback="imap-mail"
          >
            {localMsg.text}
          </p>
        )}
      </div>
    );
  }

  // Special tailored view: Google Mail & Calendar
  if (plugin.id === "google-workspace") {
    return (
      <div className="ssConfigBody" data-plugin-config="google-workspace">
        <GoogleAccountInline onStatusChange={() => void onRefresh()} />
      </div>
    );
  }

  // Special tailored views: Cross-App Access Stage 2A connectors
  if (plugin.id === "agent-reach-cli") {
    return (
      <div className="ssConfigBody" data-plugin-config="agent-reach-cli">
        <AgentReachInlineStatus />
      </div>
    );
  }

  if (
    plugin.id === "xiaohongshu-creator-bridge" ||
    plugin.id === "ecommerce-authenticated-bridge"
  ) {
    return (
      <div className="ssConfigBody" data-plugin-config={plugin.id}>
        <BrowserBridgeInlineStatus pluginId={plugin.id} />
      </div>
    );
  }

  if (
    plugin.id === "apple-imessage" ||
    plugin.id === "apple-productivity" ||
    plugin.id === "apple-shortcuts"
  ) {
    return (
      <div className="ssConfigBody" data-plugin-config={plugin.id}>
        <NativeAppsInlineStatus pluginId={plugin.id} />
      </div>
    );
  }

  // Standard & tailored fields for remaining plugins (including GitHub, Weather, AMap, Shopping, Feishu, Notion, Custom)
  const extraPrefFields: Array<{
    key: string;
    type: "text" | "select";
    options?: ReadonlyArray<{ value: string; label: string }>;
  }> = [];
  if (plugin.id === "amap") {
    extraPrefFields.push({ key: "defaultCity", type: "text" });
  }
  if (plugin.id === "shopping-compare") {
    extraPrefFields.push({
      key: "defaultCurrency",
      type: "select",
      options: [
        { value: "CNY", label: "CNY (人民币 ¥)" },
        { value: "USD", label: "USD (美元 $)" },
        { value: "EUR", label: "EUR (欧元 €)" },
        { value: "JPY", label: "JPY (日元 ¥)" },
        { value: "HKD", label: "HKD (港币 HK$)" },
      ],
    });
  }

  return (
    <div className="ssConfigBody" data-plugin-config={plugin.id}>
      {plugin.id === "authenticated-browser-bridge" && (
        <BrowserBridgeInlineStatus pluginId={plugin.id} />
      )}
      {(plugin.id === "feishu-lark-connector" ||
        plugin.id === "slack-connector" ||
        plugin.id === "telegram-connector") && (
        <p className="ssConfigHint">
          {local(
            "Safety guard active: reading and drafting run smoothly, while sending any outbound message always opens a confirmation card showing the verified recipient.",
            "安全门禁已启用：查消息与拟定草稿自动运行，任何外发消息前均会弹出确认卡片展示核验后的收件人与群聊名称。",
          )}
        </p>
      )}
      {plugin.isCustom && plugin.endpointUrl && (
        <div className="ssCustomUrlRow">
          <ExternalLink size={13} />
          <code title={plugin.endpointUrl}>{plugin.endpointUrl}</code>
        </div>
      )}

      <div className="ssFormGrid">
        {extraPrefFields.map((extra) => (
          <label key={extra.key}>
            <span>{fieldLabel(extra.key, extra.key, extra.key)}</span>
            {extra.type === "select" ? (
              <select
                className="field"
                data-plugin-field={extra.key}
                value={String(prefsDraft[extra.key] ?? extra.options?.[0]?.value ?? "")}
                disabled={saving}
                onChange={(e) =>
                  setPrefsDraft((prev) => ({ ...prev, [extra.key]: e.target.value }))
                }
              >
                {(extra.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="field"
                type="text"
                data-plugin-field={extra.key}
                placeholder={fieldPlaceholder(extra.key)}
                value={String(prefsDraft[extra.key] ?? "")}
                disabled={saving}
                onChange={(e) =>
                  setPrefsDraft((prev) => ({ ...prev, [extra.key]: e.target.value }))
                }
              />
            )}
          </label>
        ))}

        {plugin.configFields.map((field) => {
          const label = fieldLabel(field.key, field.label, field.labelZh);
          if (field.type === "boolean") {
            const checked = Boolean(prefsDraft[field.key] ?? field.defaultValue ?? false);
            return (
              <label key={field.key} className="ssBoolRow">
                <span>{label}</span>
                <span className="ssSwitch">
                  <input
                    type="checkbox"
                    role="switch"
                    data-plugin-field={field.key}
                    checked={checked}
                    disabled={saving}
                    onChange={(e) =>
                      setPrefsDraft((prev) => ({
                        ...prev,
                        [field.key]: e.target.checked,
                      }))
                    }
                  />
                  <span className="ssSwitchTrack" aria-hidden="true" />
                </span>
              </label>
            );
          }

          if (field.type === "select") {
            const val = String(
              prefsDraft[field.key] ??
                field.defaultValue ??
                field.options?.[0]?.value ??
                "",
            );
            return (
              <label key={field.key}>
                <span>{label}</span>
                <select
                  className="field"
                  data-plugin-field={field.key}
                  value={val}
                  disabled={saving}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                >
                  {(field.options ?? []).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {sanitizeUserCopy(opt.label)}
                    </option>
                  ))}
                </select>
              </label>
            );
          }

          if (field.type === "secret") {
            const isSaved =
              Boolean(plugin.secretFields[field.key]) &&
              !clearedSecrets.includes(field.key);
            return (
              <label key={field.key}>
                <span className="ssFieldHead">
                  <span>
                    <KeyRound size={12} /> {label}
                  </span>
                  {isSaved && (
                    <span className="ssTag ready" data-plugin-secret-saved={field.key}>
                      {local("Saved securely", "已安全保存")}
                    </span>
                  )}
                </span>
                <input
                  className="field"
                  type="password"
                  autoComplete="off"
                  data-plugin-field={field.key}
                  placeholder={secretPlaceholder(field.key, field.placeholder)}
                  value={secretsDraft[field.key] ?? ""}
                  disabled={saving}
                  onChange={(e) => {
                    setClearedSecrets((prev) => prev.filter((k) => k !== field.key));
                    setSecretsDraft((prev) => ({ ...prev, [field.key]: e.target.value }));
                  }}
                />
              </label>
            );
          }

          if (field.type === "number") {
            return (
              <label key={field.key}>
                <span>{label}</span>
                <input
                  className="field"
                  type="number"
                  data-plugin-field={field.key}
                  value={Number(prefsDraft[field.key] ?? field.defaultValue ?? 0)}
                  disabled={saving}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      [field.key]: Number(e.target.value),
                    }))
                  }
                />
              </label>
            );
          }

          return (
            <label key={field.key}>
              <span>{label}</span>
              <input
                className="field"
                type={field.type === "url" ? "url" : "text"}
                autoComplete="off"
                data-plugin-field={field.key}
                placeholder={fieldPlaceholder(field.key, field.placeholder)}
                value={String(prefsDraft[field.key] ?? "")}
                disabled={saving}
                onChange={(e) =>
                  setPrefsDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
              />
            </label>
          );
        })}
      </div>

      <div className="ssConfigActions">
        <button
          type="button"
          className="primary ssMiniBtn"
          disabled={saving}
          data-plugin-save={plugin.id}
          onClick={() => void handleSave()}
        >
          <Check size={13} />
          {local("Save", "保存")}
        </button>
        {testSpec && (
          <button
            type="button"
            className="secondary ssMiniBtn"
            disabled={saving || testing}
            data-plugin-test={plugin.id}
            onClick={() => void handleTest()}
          >
            <FlaskConical size={13} />
            {testing ? local("Testing…", "测试中…") : local("Test", "测试连接")}
          </button>
        )}
        {plugin.isCustom && onRemoveCustom && (
          <button
            type="button"
            className="secondary ssMiniBtn ssDangerBtn"
            disabled={saving}
            data-plugin-remove={plugin.id}
            onClick={() => void onRemoveCustom(plugin.id)}
          >
            <Trash2 size={13} />
            {local("Remove", "移除")}
          </button>
        )}
      </div>

      {localMsg && (
        <p
          className={localMsg.kind === "ok" ? "ssMsgOk" : "ssMsgErr"}
          role={localMsg.kind === "err" ? "alert" : "status"}
          data-plugin-feedback={plugin.id}
        >
          {localMsg.text}
        </p>
      )}
    </div>
  );
}

export type ServiceStorePanelProps = {
  compact?: boolean;
};

export function ServiceStorePanel({ compact = false }: ServiceStorePanelProps) {
  const [data, setData] = useState<PluginsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingEnableId, setPendingEnableId] = useState<string | null>(null);

  // Add custom service form state
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customCategory, setCustomCategory] =
    useState<ServicePluginCategoryId>("developer-custom");
  const [customUrl, setCustomUrl] = useState("");
  const [customToken, setCustomToken] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiGetPlugins();
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? sanitizeUserCopy(err.message)
          : local("Failed to load services.", "无法读取服务市场。"),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const plugins = data?.plugins ?? [];
  const enabledCount = useMemo(
    () => plugins.filter((p) => p.enabled).length,
    [plugins],
  );

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {
      all: plugins.length,
      enabled: enabledCount,
    };
    for (const id of SERVICE_PLUGIN_CATEGORY_IDS) {
      map[id] = plugins.filter((p) => p.category === id).length;
    }
    return map;
  }, [plugins, enabledCount]);

  const filteredPlugins = useMemo(() => {
    return plugins.filter((p) => {
      if (category === "enabled" && !p.enabled) return false;
      if (category !== "all" && category !== "enabled" && p.category !== category) {
        return false;
      }
      return matchesPluginQuery(p, query);
    });
  }, [plugins, category, query]);

  const handleToggle = async (plugin: PublicServicePlugin, nextEnabled: boolean) => {
    if (!plugin.platformSupported) return;
    // If enabling a credential/sign-in plugin that isn't configured yet, expand its config drawer!
    if (
      nextEnabled &&
      !plugin.configured &&
      (plugin.authMode === "credentials" || plugin.authMode === "oauth")
    ) {
      setExpandedId(plugin.id);
      setPendingEnableId(plugin.id);
      setNotice(
        local(
          `Fill in ${pluginDisplayName(plugin, lang)} details below to enable it.`,
          `请先在下方填写「${pluginDisplayName(plugin, lang)}」配置并保存即可启用。`,
        ),
      );
      return;
    }

    // Optimistic update
    const prev = data;
    setData((cur) =>
      cur
        ? {
            ...cur,
            plugins: cur.plugins.map((p) =>
              p.id === plugin.id ? { ...p, enabled: nextEnabled } : p,
            ),
          }
        : cur,
    );
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await apiUpdatePlugins({
        toggle: { pluginId: plugin.id, enabled: nextEnabled },
      });
      setData(updated);
      setNotice(
        nextEnabled
          ? local(
              `Enabled ${pluginDisplayName(plugin, lang)}.`,
              `已开启「${pluginDisplayName(plugin, lang)}」。`,
            )
          : local(
              `Turned off ${pluginDisplayName(plugin, lang)}.`,
              `已关闭「${pluginDisplayName(plugin, lang)}」。`,
            ),
      );
    } catch (err) {
      setData(prev);
      setError(
        err instanceof Error
          ? sanitizeUserCopy(err.message)
          : local("Failed to update service.", "更新服务状态失败。"),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveConfig = async (
    pluginId: string,
    prefs: Record<string, PluginPrefValue>,
    secrets: Record<string, string>,
    clearSecrets: string[],
    autoEnable = false,
  ): Promise<boolean> => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload: Record<string, unknown> = {
        configure: {
          pluginId,
          ...(Object.keys(prefs).length > 0 ? { prefs } : {}),
          ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          ...(clearSecrets.length > 0 ? { clearSecrets } : {}),
        },
      };
      if (autoEnable) {
        payload.toggle = { pluginId, enabled: true };
      }
      const updated = await apiUpdatePlugins(payload);
      setData(updated);
      if (pendingEnableId === pluginId) setPendingEnableId(null);
      return true;
    } catch (err) {
      setError(
        err instanceof Error
          ? sanitizeUserCopy(err.message)
          : local("Failed to save configuration.", "保存配置失败。"),
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = customName.trim();
    const trimmedUrl = customUrl.trim();
    if (!trimmedName || !trimmedUrl) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await apiUpdatePlugins({
        addCustomPlugin: {
          name: trimmedName,
          category: customCategory,
          endpointUrl: trimmedUrl,
          kind: "json",
          ...(customToken.trim() ? { bearerToken: customToken.trim() } : {}),
        },
      });
      setData(updated);
      setCustomName("");
      setCustomUrl("");
      setCustomToken("");
      setCustomOpen(false);
      setCategory("all");
      setNotice(
        local(
          `Added custom service "${trimmedName}".`,
          `已添加自定义服务「${trimmedName}」。`,
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? sanitizeUserCopy(err.message)
          : local("Could not add custom service.", "添加自定义服务失败，请检查 HTTPS 地址。"),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveCustom = async (pluginId: string) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const updated = await apiUpdatePlugins({
        removeCustomPluginId: pluginId,
      });
      setData(updated);
      if (expandedId === pluginId) setExpandedId(null);
      setNotice(local("Custom service removed.", "已移除该自定义服务。"));
    } catch (err) {
      setError(
        err instanceof Error
          ? sanitizeUserCopy(err.message)
          : local("Could not remove custom service.", "移除自定义服务失败。"),
      );
    } finally {
      setSaving(false);
    }
  };

  const thresholdBadge = (plugin: PublicServicePlugin) => {
    if (!plugin.platformSupported) {
      return (
        <span className="ssTag muted" data-plugin-badge="mac-only">
          {local("Mac only", "仅支持 Mac")}
        </span>
      );
    }
    if (plugin.authMode === "local_os") {
      return (
        <span className="ssTag info" data-plugin-badge="local-os">
          {local("System permission", "本机系统授权")}
        </span>
      );
    }
    if (plugin.authMode === "none" || plugin.authMode === "optional_key") {
      return (
        <span className="ssTag ready" data-plugin-badge="ready">
          {local("Ready to use", "免配置")}
        </span>
      );
    }
    if (plugin.configured) {
      return (
        <span className="ssTag ready" data-plugin-badge="configured">
          {local("Configured", "已配置")}
        </span>
      );
    }
    return (
      <span className="ssTag warn" data-plugin-badge="setup-required">
        {local("Setup required", "需填写账号")}
      </span>
    );
  };

  return (
    <div
      className={"ssPanel" + (compact ? " compact" : "")}
      data-service-store=""
    >
      <div className="ssHeader">
        <div className="ssHeaderTitle">
          <h3>
            <Store size={16} />
            {local("Service Market", "服务市场")}
          </h3>
          <span className="ssCountPill" data-service-enabled-count={String(enabledCount)}>
            {local(
              `${enabledCount} of ${plugins.length} enabled`,
              `已开启 ${enabledCount} / ${plugins.length} 项`,
            )}
          </span>
        </div>
        <div className="ssHeaderActions">
          <button
            type="button"
            className="secondary ssMiniBtn"
            data-toggle-add-custom=""
            onClick={() => setCustomOpen((v) => !v)}
          >
            <Plus size={14} />
            <span>{local("Add custom service", "添加自定义服务")}</span>
          </button>
          <IconButton
            label={local("Refresh services", "刷新服务列表")}
            disabled={loading || saving}
            onClick={() => void load()}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
      </div>

      <p className="ssSubtitle">
        {local(
          "Services enabled here are shared across all your assistants. Turn on what you use most—free tools work right away.",
          "在这里开启的服务会被你的所有助手共用。常用生活工具免配置一点即用。",
        )}
      </p>

      {customOpen && (
        <form
          className="ssCustomForm"
          data-add-custom-form=""
          onSubmit={(e) => void handleAddCustom(e)}
        >
          <div className="ssCustomFormHead">
            <strong>{local("Add custom service", "添加自定义服务")}</strong>
            <IconButton
              label={local("Close form", "收起表单")}
              onClick={() => setCustomOpen(false)}
            >
              <X size={14} />
            </IconButton>
          </div>
          <div className="ssTwoCol">
            <label>
              <span>{local("Service name", "服务名称")}</span>
              <input
                className="field"
                type="text"
                required
                maxLength={64}
                data-custom-plugin-name=""
                placeholder={local("e.g. Company News Feed", "例如：团队早报接口")}
                value={customName}
                disabled={saving}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </label>
            <label>
              <span>{local("Category", "所属分类")}</span>
              <select
                className="field"
                data-custom-plugin-category=""
                value={customCategory}
                disabled={saving}
                onChange={(e) =>
                  setCustomCategory(e.target.value as ServicePluginCategoryId)
                }
              >
                {SERVICE_PLUGIN_CATEGORY_IDS.map((catId) => (
                  <option key={catId} value={catId}>
                    {categoryTitle(catId, lang)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            <span>{local("Service URL (HTTPS)", "服务地址（HTTPS）")}</span>
            <input
              className="field"
              type="url"
              required
              data-custom-plugin-url=""
              placeholder="https://api.example.com/feed"
              value={customUrl}
              disabled={saving}
              onChange={(e) => setCustomUrl(e.target.value)}
            />
          </label>
          <label>
            <span>{local("Access key (optional)", "访问密钥（可选）")}</span>
            <input
              className="field"
              type="password"
              autoComplete="off"
              data-custom-plugin-token=""
              placeholder={local("Optional key (stored securely)", "可选密钥（安全加密保存）")}
              value={customToken}
              disabled={saving}
              onChange={(e) => setCustomToken(e.target.value)}
            />
          </label>
          <div className="ssConfigActions">
            <button
              type="submit"
              className="primary ssMiniBtn"
              disabled={saving || !customName.trim() || !customUrl.trim()}
              data-custom-plugin-submit=""
            >
              <Plus size={13} />
              {local("Add service", "确认添加")}
            </button>
          </div>
        </form>
      )}

      <div className="ssFilterBar">
        <div className="ssSearchBox">
          <Search size={15} />
          <input
            type="search"
            className="ssSearchInput"
            data-service-search=""
            aria-label={local("Search services", "搜索服务")}
            placeholder={local(
              "Search maps, weather, QQ mail, Feishu, Bilibili…",
              "搜索高德、小红书、QQ邮箱、飞书、天气、B站…",
            )}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ssSearchClear"
              aria-label={local("Clear search", "清空搜索")}
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div
          className="ssCategoryBar"
          role="tablist"
          aria-label={local("Service categories", "服务分类")}
          data-service-categories=""
        >
          <button
            type="button"
            role="tab"
            className={"ssCatPill" + (category === "all" ? " active" : "")}
            aria-selected={category === "all"}
            data-service-cat="all"
            onClick={() => setCategory("all")}
          >
            <span>{local("All", "全部")}</span>
            <small>{categoryCounts.all ?? 0}</small>
          </button>
          <button
            type="button"
            role="tab"
            className={"ssCatPill" + (category === "enabled" ? " active" : "")}
            aria-selected={category === "enabled"}
            data-service-cat="enabled"
            onClick={() => setCategory("enabled")}
          >
            <span>{local("Enabled", "已启用")}</span>
            <small>{categoryCounts.enabled ?? 0}</small>
          </button>
          {SERVICE_PLUGIN_CATEGORY_IDS.map((catId) => (
            <button
              key={catId}
              type="button"
              role="tab"
              className={"ssCatPill" + (category === catId ? " active" : "")}
              aria-selected={category === catId}
              data-service-cat={catId}
              onClick={() => setCategory(catId)}
            >
              <span>{categoryTitle(catId, lang)}</span>
              <small>{categoryCounts[catId] ?? 0}</small>
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <p className="ssMsgOk" role="status" data-service-notice="">
          {notice}
        </p>
      )}
      {error && (
        <p className="ssMsgErr" role="alert" data-service-error="">
          {error}
        </p>
      )}

      {loading && !data ? (
        <p className="ssEmpty">{local("Loading services…", "正在加载服务市场…")}</p>
      ) : filteredPlugins.length === 0 ? (
        <p className="ssEmpty" data-service-empty="">
          {local(
            "No matching services found. Try another keyword or switch category.",
            "没有找到匹配的服务，可以换个关键词或切换分类查看。",
          )}
        </p>
      ) : (
        <div className="ssGrid" data-service-grid="">
          {filteredPlugins.map((plugin) => {
            const title = pluginDisplayName(plugin, lang);
            const desc = pluginDisplayDescription(plugin, lang);
            const configurable = hasConfigurableOptions(plugin);
            const isExpanded = expandedId === plugin.id;

            return (
              <div
                key={plugin.id}
                className={
                  "ssCard" +
                  (plugin.enabled ? " enabled" : "") +
                  (isExpanded ? " expanded" : "") +
                  (!plugin.platformSupported ? " unsupported" : "")
                }
                data-plugin-card={plugin.id}
                data-plugin-category={plugin.category}
                data-plugin-enabled={String(plugin.enabled)}
                data-plugin-configured={String(plugin.configured)}
              >
                <div className="ssCardTop">
                  <div className="ssCardIdentity">
                    <ServiceBrandIcon plugin={plugin} />
                    <div className="ssCardMeta">
                      <div className="ssCardTitleRow">
                        <strong>{title}</strong>
                      </div>
                      <p className="ssCardDesc">{desc}</p>
                    </div>
                  </div>
                  <label
                    className="ssSwitch"
                    title={
                      !plugin.platformSupported
                        ? local("Only available on Mac", "仅支持 Mac")
                        : plugin.enabled
                          ? local("Turn off", "停用")
                          : local("Turn on", "启用")
                    }
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={local("Enable ", "启用 ") + title}
                      checked={plugin.enabled}
                      disabled={saving || !plugin.platformSupported}
                      data-plugin-toggle={plugin.id}
                      onChange={(e) => void handleToggle(plugin, e.target.checked)}
                    />
                    <span className="ssSwitchTrack" aria-hidden="true" />
                  </label>
                </div>

                <div className="ssCardFoot">
                  <div className="ssBadges">
                    {thresholdBadge(plugin)}
                    {plugin.isCustom && (
                      <span className="ssTag info">{local("Custom", "自定义")}</span>
                    )}
                  </div>
                  {configurable && (
                    <button
                      type="button"
                      className="ssConfigToggle"
                      aria-expanded={isExpanded}
                      data-plugin-configure-btn={plugin.id}
                      onClick={() =>
                        setExpandedId((cur) => (cur === plugin.id ? null : plugin.id))
                      }
                    >
                      <Settings2 size={12} />
                      <span>
                        {isExpanded
                          ? local("Hide", "收起")
                          : local("Configure", "配置")}
                      </span>
                      {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    </button>
                  )}
                </div>

                {isExpanded && configurable && (
                  <PluginConfigCard
                    plugin={plugin}
                    saving={saving}
                    autoEnableOnSave={pendingEnableId === plugin.id}
                    onSave={handleSaveConfig}
                    onRemoveCustom={plugin.isCustom ? handleRemoveCustom : undefined}
                    onRefresh={load}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ServiceStoreModal({ close }: { close: () => void }) {
  return (
    <Modal
      title={local("Service Market", "服务市场")}
      kind="serviceStoreModal"
      close={close}
    >
      <div className="ssModalScroll">
        <ServiceStorePanel />
      </div>
    </Modal>
  );
}
