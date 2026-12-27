import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Laptop,
  Link2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unlink,
  Wifi,
  X,
} from "lucide-react";
import { local } from "./i18n.ts";
import {
  createCompanionPairing,
  decideCompanionMatch,
  disconnectSelfCompanion,
  fetchCompanionInfo,
  fetchCompanionStatus,
  revokeCompanionDevice,
  updateCompanionSettings,
  type CompanionAuthMethodItem,
  type CompanionInfoResponse,
  type CompanionStatusResponse,
} from "./companionClient.ts";
import {
  getActiveDesktopLink,
  listSavedDesktopLinks,
  removeSavedDesktopLink,
  type SavedDesktopLink,
} from "./desktopLinkClient.ts";

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

function formatDeviceTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function authMethodLabel(method?: CompanionAuthMethodItem): string {
  if (method === "approval_match") return local("Desktop confirm", "桌面确认");
  if (method === "access_key") return local("Connection key", "连接密钥");
  if (method === "ticket") return local("QR code", "二维码");
  if (method === "pairing_code") return local("6-digit code", "配对码");
  return "";
}

export type MobileCompanionSettingsProps = {
  isRemoteCompanion?: boolean;
  onDisconnectedSelf?: () => void;
  onOpenConnectGate?: (prefillUrl?: string) => void;
  onSwitchSavedLink?: (link: SavedDesktopLink) => void;
};

export function MobileCompanionSettings({
  isRemoteCompanion,
  onDisconnectedSelf,
  onOpenConnectGate,
  onSwitchSavedLink,
}: MobileCompanionSettingsProps) {
  const [info, setInfo] = useState<CompanionInfoResponse | null>(null);
  const [status, setStatus] = useState<CompanionStatusResponse | null>(null);
  const [portInput, setPortInput] = useState("4218");
  const [externalUrlInput, setExternalUrlInput] = useState("");
  const [accessKeyInput, setAccessKeyInput] = useState("");
  const [savedLinks, setSavedLinks] = useState<SavedDesktopLink[]>(() =>
    listSavedDesktopLinks(),
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const portDirtyRef = useRef(false);
  const extUrlDirtyRef = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError("");
      }
      try {
        const activeLink = getActiveDesktopLink();
        const nextInfo = await fetchCompanionInfo(
          activeLink?.origin ?? null,
          activeLink?.deviceToken ?? null,
        );
        const remote =
          Boolean(isRemoteCompanion) ||
          Boolean(activeLink) ||
          (nextInfo !== null && !nextInfo.isDesktopHost);
        if (remote) {
          setInfo(nextInfo);
          setSavedLinks(listSavedDesktopLinks());
        } else {
          const st = await fetchCompanionStatus();
          setInfo(nextInfo);
          setStatus(st);
          setSavedLinks(listSavedDesktopLinks());
          if (!portDirtyRef.current) {
            setPortInput(String(st.port));
          }
          if (!extUrlDirtyRef.current) {
            setExternalUrlInput(st.externalUrl ?? "");
          }
        }
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof Error
              ? err.message
              : local(
                  "Could not load mobile connection status.",
                  "无法读取移动端连接状态。",
                ),
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isRemoteCompanion],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const activePairing = status?.activePairing ?? null;

  useEffect(() => {
    if (!activePairing) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activePairing?.id]);

  const remoteView =
    Boolean(isRemoteCompanion) ||
    Boolean(getActiveDesktopLink()) ||
    (info !== null && !info.isDesktopHost);

  // Live poll desktop status every 2s while companion is enabled so incoming 4-digit match requests pop up immediately
  useEffect(() => {
    if (remoteView || !status?.enabled || !status?.listening) return;
    const timer = setInterval(() => {
      void load(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [remoteView, status?.enabled, status?.listening, load]);

  if (loading && !status && !info) {
    return (
      <div className="rtPanel" data-companion-settings="">
        <div className="rtSection">
          <p className="rtHint">
            {local("Loading mobile connection status…", "正在读取移动端连接状态…")}
          </p>
        </div>
      </div>
    );
  }

  // Remote mobile device view: connected desktop card + multi-desktop switcher + self-disconnect
  if (remoteView) {
    const activeLink = getActiveDesktopLink();
    const displayDesktopName =
      info?.desktopName || activeLink?.desktopName || local("Desktop UnApp", "桌面端 UnApp");
    const displayOrigin =
      activeLink?.origin ||
      (typeof location !== "undefined" ? location.origin : "");
    const displayHostTag = info?.hostTag || activeLink?.hostTag || "";

    return (
      <div className="rtPanel" data-companion-settings="remote">
        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <Smartphone size={15} />
              {local("Connected to Desktop UnApp", "已连接至桌面端 UnApp")}
            </h3>
            <span className="rtBadge ok">{local("Connected", "已连接")}</span>
          </div>
          <p className="rtHint">
            {local(
              "This device is synced in real time with your desktop UnApp. All your assistants and PApps run securely on your computer.",
              "当前手机正与桌面端 UnApp 实时同步，所有个人助手与轻应用均安全运行在你的电脑上。",
            )}
          </p>
          <div className="rtConnectors">
            <div className="rtConnectorRow">
              <span>
                <Laptop
                  size={13}
                  style={{ verticalAlign: "-2px", marginRight: 6 }}
                />
                <strong>{local("Desktop computer", "桌面端电脑")}</strong>
              </span>
              <span data-companion-remote-desktop="">
                {displayDesktopName}
                {displayHostTag ? ` · ${displayHostTag}` : ""}
              </span>
            </div>
            {displayOrigin && (
              <div className="rtConnectorRow">
                <span>
                  <Link2
                    size={13}
                    style={{ verticalAlign: "-2px", marginRight: 6 }}
                  />
                  <strong>{local("Connection link", "连接地址")}</strong>
                </span>
                <span
                  className="rtCompanionRemoteOrigin"
                  data-companion-remote-origin=""
                >
                  {displayOrigin}
                </span>
              </div>
            )}
            {info?.device && (
              <div className="rtConnectorRow">
                <span>
                  <Smartphone
                    size={13}
                    style={{ verticalAlign: "-2px", marginRight: 6 }}
                  />
                  <strong>{local("This device", "当前设备")}</strong>
                </span>
                <span>{info.device.name}</span>
              </div>
            )}
          </div>
          <div className="rtInline">
            {onOpenConnectGate && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                data-companion-add-desktop=""
                onClick={() => onOpenConnectGate()}
              >
                <Plus size={14} />
                <span>{local("Add or switch link", "添加 / 切换桌面链接")}</span>
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-companion-self-disconnect=""
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await disconnectSelfCompanion(
                    activeLink?.origin ?? null,
                    activeLink?.deviceToken ?? null,
                  );
                  onDisconnectedSelf?.();
                } catch {
                  setError(
                    local("Failed to disconnect device.", "断开设备失败。"),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              <LogOut size={14} />
              <span>{local("Disconnect this device", "断开此设备")}</span>
            </button>
          </div>
          {error && (
            <p className="rtError" role="alert">
              {error}
            </p>
          )}
        </div>

        {savedLinks.length > 0 && (
          <div className="rtSection" data-companion-saved-links="">
            <div className="rtSectionHead">
              <h3>
                <Laptop size={15} />
                {local("Saved computers", "已保存的桌面端")}
              </h3>
              <span className="rtBadge">{savedLinks.length}</span>
            </div>
            <div className="rtCompanionDeviceList">
              {savedLinks.map((item) => {
                const isCurrent = activeLink?.id === item.id;
                return (
                  <div
                    key={item.id}
                    className="rtCompanionDeviceRow"
                    data-companion-saved-item={item.id}
                  >
                    <div className="rtCompanionDeviceInfo">
                      <strong>
                        {item.desktopName}
                        {item.hostTag ? ` · ${item.hostTag}` : ""}
                      </strong>
                      <small>{item.origin}</small>
                    </div>
                    <div className="rtInline">
                      {isCurrent ? (
                        <span className="rtBadge ok">
                          {local("Active", "当前连接")}
                        </span>
                      ) : (
                        onSwitchSavedLink && (
                          <button
                            type="button"
                            className="secondary rtCompanionDisconnectBtn"
                            disabled={busy}
                            data-companion-switch-link={item.id}
                            onClick={() => onSwitchSavedLink(item)}
                          >
                            {local("Switch", "切换")}
                          </button>
                        )
                      )}
                      {!isCurrent && (
                        <button
                          type="button"
                          className="secondary rtCompanionDisconnectBtn"
                          aria-label={local("Remove", "移除")}
                          onClick={() => {
                            setSavedLinks(removeSavedDesktopLink(item.id));
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  const enabled = Boolean(status?.enabled);
  const listening = Boolean(status?.listening);
  const addresses = status?.addresses ?? [];
  const pendingMatches = status?.pendingMatches ?? [];
  const remainingMs = activePairing
    ? Math.max(0, activePairing.expiresAtMs - nowMs)
    : 0;
  const pairingExpired = Boolean(activePairing && remainingMs <= 0);
  const selectedAddress =
    addresses.find((a) => a.id === activePairing?.selectedAddressId) ??
    addresses[0] ??
    null;

  const handleToggleEnabled = async (nextEnabled: boolean) => {
    const parsedPort = Number(portInput.trim());
    if (
      nextEnabled &&
      (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)
    ) {
      setError(
        local(
          "Please enter a valid port number between 1024 and 65535.",
          "请输入 1024 到 65535 之间的有效端口号。",
        ),
      );
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await updateCompanionSettings({
        enabled: nextEnabled,
        ...(Number.isInteger(parsedPort) &&
        parsedPort >= 1024 &&
        parsedPort <= 65535
          ? { port: parsedPort }
          : {}),
      });
      setStatus(next);
      portDirtyRef.current = false;
      setPortInput(String(next.port));
      setNowMs(Date.now());
      setNotice(
        nextEnabled
          ? local(
              "Mobile connection is now active. Scan the QR code, enter the code, or confirm from this computer.",
              "已开启手机连接同步，可使用手机扫码、输入配对码或直接在此确认匹配。",
            )
          : local(
              "Mobile connection turned off. New mobile connections are closed.",
              "已关闭手机连接端口。",
            ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to update setting.", "更新设置失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSavePort = async () => {
    const parsedPort = Number(portInput.trim());
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setError(
        local(
          "Please enter a valid port number between 1024 and 65535.",
          "请输入 1024 到 65535 之间的有效端口号。",
        ),
      );
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await updateCompanionSettings({ enabled, port: parsedPort });
      setStatus(next);
      portDirtyRef.current = false;
      setPortInput(String(next.port));
      setNowMs(Date.now());
      setNotice(
        local(
          `Connection port updated to ${next.port}.`,
          `连接端口已更新为 ${next.port}。`,
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to update port.", "更新端口失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveExternalUrl = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const cleaned = externalUrlInput.trim();
      const next = await updateCompanionSettings({
        externalUrl: cleaned ? cleaned : null,
      });
      setStatus(next);
      extUrlDirtyRef.current = false;
      setExternalUrlInput(next.externalUrl ?? "");
      setNotice(
        cleaned
          ? local(
              "External connection link saved.",
              "已保存外部访问链接，现可在地址切换中生成专属二维码。",
            )
          : local("External connection link cleared.", "已清除外部访问链接。"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local(
              "Please enter a valid http:// or https:// link.",
              "请输入有效的 http:// 或 https:// 链接。",
            ),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAccessKey = async () => {
    const trimmed = accessKeyInput.trim();
    if (trimmed.length < 8) {
      setError(
        local(
          "Connection key must be at least 8 characters.",
          "远程连接密钥至少需要 8 位字符。",
        ),
      );
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await updateCompanionSettings({ accessKey: trimmed });
      setStatus(next);
      setAccessKeyInput("");
      setNotice(
        local(
          "Remote connection key saved. Phones can now verify remotely with this key.",
          "已保存远程连接密钥，手机端现可通过该密钥远程安全验证连接。",
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to save connection key.", "保存连接密钥失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClearAccessKey = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await updateCompanionSettings({ clearAccessKey: true });
      setStatus(next);
      setAccessKeyInput("");
      setNotice(
        local(
          "Remote connection key cleared.",
          "已清除远程连接密钥，并断开通过旧密钥连接的设备。",
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to clear connection key.", "清除连接密钥失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDecideMatch = async (
    requestId: string,
    decision: "approve" | "deny",
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await decideCompanionMatch({ requestId, decision });
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              pendingMatches: res.pendingMatches,
              devices: res.devices,
            }
          : prev,
      );
      setNotice(
        decision === "approve"
          ? local(
              "Match confirmed and device connected.",
              "已确认匹配并允许该设备连接。",
            )
          : local("Connection request declined.", "已拒绝该连接匹配请求。"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Failed to process request.", "处理匹配请求失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPairing = async (addressId?: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await createCompanionPairing({
        addressId: addressId ?? selectedAddress?.id,
      });
      setStatus((prev) =>
        prev
          ? { ...prev, activePairing: res.pairing, addresses: res.addresses }
          : prev,
      );
      setNowMs(Date.now());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local("Could not refresh pairing code.", "刷新配对码失败。"),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectDevice = async (
    deviceId: string,
    deviceName: string,
  ) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const nextDevices = await revokeCompanionDevice(deviceId);
      setStatus((prev) => (prev ? { ...prev, devices: nextDevices } : prev));
      setNotice(
        local(`Disconnected ${deviceName}.`, `已断开设备「${deviceName}」。`),
      );
    } catch {
      setError(local("Failed to disconnect device.", "断开设备失败。"));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyLink = async () => {
    const link = activePairing?.pairUrl || selectedAddress?.url;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(
        local(
          "Copy failed. Please select and copy manually.",
          "复制失败，请手动复制链接。",
        ),
      );
    }
  };

  const qrDataUri = activePairing?.qrSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(activePairing.qrSvg)}`
    : null;

  return (
    <div className="rtPanel" data-companion-settings="desktop">
      {pendingMatches.length > 0 && (
        <div
          className="rtSection rtCompanionMatchAlert"
          data-companion-pending-matches=""
        >
          <div className="rtSectionHead">
            <h3>
              <ShieldCheck size={15} />
              {local(
                "Pending connection match requests",
                "待确认的连接匹配请求",
              )}
            </h3>
            <span className="rtBadge ok">{pendingMatches.length}</span>
          </div>
          <p className="rtHint">
            {local(
              "Verify that the 4-digit match code matches the code shown on your phone before allowing access.",
              "请核对下方 4 位匹配码与手机端显示的完全一致，再点击「确认匹配并允许」。",
            )}
          </p>
          <div className="rtCompanionDeviceList">
            {pendingMatches.map((req) => (
              <div
                key={req.id}
                className="rtCompanionMatchCard"
                data-companion-match-item={req.id}
              >
                <div className="rtCompanionMatchCardInfo">
                  <strong>{req.deviceName}</strong>
                  <small>{req.sourceAddress}</small>
                </div>
                <div
                  className="rtCompanionMatchCodeBadge"
                  data-companion-match-code={req.matchCode}
                >
                  {req.matchCodeFormatted}
                </div>
                <div className="rtInline">
                  <button
                    type="button"
                    className="primary rtCompanionDisconnectBtn"
                    disabled={busy}
                    data-companion-match-approve={req.id}
                    onClick={() => void handleDecideMatch(req.id, "approve")}
                  >
                    <Check size={13} />
                    <span>{local("Allow", "确认匹配并允许")}</span>
                  </button>
                  <button
                    type="button"
                    className="secondary rtCompanionDisconnectBtn"
                    disabled={busy}
                    data-companion-match-deny={req.id}
                    onClick={() => void handleDecideMatch(req.id, "deny")}
                  >
                    <X size={13} />
                    <span>{local("Decline", "拒绝")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rtSection">
        <div className="rtSectionHead">
          <h3>
            <Smartphone size={15} />
            {local("Mobile Connection", "手机连接同步")}
          </h3>
          <div className="rtInline">
            {status?.hostTag && (
              <span
                className="rtBadge rtCompanionHostTagBadge"
                data-companion-host-tag={status.hostTag}
              >
                {local(
                  `Host ID · ${status.hostTag}`,
                  `本机标识 · ${status.hostTag}`,
                )}
              </span>
            )}
            <span
              className={"rtBadge" + (listening ? " ok" : "")}
              data-companion-listening={String(listening)}
            >
              {listening
                ? local(
                    `Active · Port ${status?.actualPort ?? status?.port}`,
                    `已开启 · 端口 ${status?.actualPort ?? status?.port}`,
                  )
                : local("Off", "未开启")}
            </span>
          </div>
        </div>

        <p className="rtHint">
          {local(
            "Your phone doesn't need to run AI tools locally. Connect via QR code, 6-digit code, 4-digit desktop confirmation, or your personal connection key to sync all assistants and PApps in real time.",
            "手机无需运行 AI 后端，支持扫码、6 位配对码、4 位双向匹配确认或远程连接密钥，随时与本机实时同步全部个人助手与轻应用。",
          )}
        </p>

        <div className="rtCompanionToggleRow">
          <div className="rtCompanionToggleLabel">
            <strong>
              {local("Allow mobile connection", "允许手机连接同步")}
            </strong>
            <small>
              {local(
                "Only verified phones can connect. Turn off anytime to close the port immediately.",
                "仅通过配对验证的手机可连接，随时关闭即可立即停止端口监听。",
              )}
            </small>
          </div>
          <label className="rtSwitch">
            <input
              type="checkbox"
              role="switch"
              aria-label={local("Allow mobile connection", "允许手机连接同步")}
              checked={enabled}
              disabled={busy}
              data-companion-toggle=""
              onChange={(e) => void handleToggleEnabled(e.target.checked)}
            />
            <span className="rtSwitchTrack" aria-hidden="true" />
          </label>
        </div>

        <div className="rtCompanionPortRow">
          <label className="rtCompanionPortField">
            <span>{local("Connection port", "连接端口")}</span>
            <input
              className="field"
              type="number"
              min={1024}
              max={65535}
              value={portInput}
              disabled={busy}
              data-companion-port-input=""
              onChange={(e) => {
                portDirtyRef.current = true;
                setPortInput(e.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            disabled={busy || portInput.trim() === String(status?.port ?? "")}
            data-companion-save-port=""
            onClick={() => void handleSavePort()}
          >
            {local("Apply port", "应用端口")}
          </button>
        </div>

        <div className="rtCompanionPortRow">
          <label className="rtCompanionPortField">
            <span>
              {local(
                "External link / custom domain (optional)",
                "外部访问链接 / 自定义域名（可选）",
              )}
            </span>
            <input
              className="field"
              type="url"
              placeholder="https://unapp.example.com"
              value={externalUrlInput}
              disabled={busy}
              data-companion-external-url-input=""
              onChange={(e) => {
                extUrlDirtyRef.current = true;
                setExternalUrlInput(e.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            disabled={
              busy || externalUrlInput.trim() === (status?.externalUrl ?? "")
            }
            data-companion-save-external-url=""
            onClick={() => void handleSaveExternalUrl()}
          >
            {local("Save link", "保存链接")}
          </button>
        </div>

        {enabled && listening && (
          <div className="rtCompanionPairBox" data-companion-pairing-box="">
            {addresses.length > 0 && (
              <div className="rtCompanionAddrBar" data-companion-addresses="">
                {addresses.map((addr) => {
                  const isSelected = addr.id === selectedAddress?.id;
                  const kindLabel =
                    addr.kind === "custom"
                      ? local("Custom link", "自定义域名")
                      : addr.kind === "tailscale"
                        ? local("Tailscale remote", "Tailscale 远程")
                        : local("Same Wi-Fi", "同一 Wi-Fi");
                  return (
                    <button
                      key={addr.id}
                      type="button"
                      className={
                        "rtCompanionAddrPill" + (isSelected ? " active" : "")
                      }
                      aria-pressed={isSelected}
                      disabled={busy}
                      data-companion-addr={addr.id}
                      onClick={() => void handleRefreshPairing(addr.id)}
                    >
                      {addr.kind === "custom" ? (
                        <Link2 size={13} />
                      ) : addr.kind === "tailscale" ? (
                        <Globe size={13} />
                      ) : (
                        <Wifi size={13} />
                      )}
                      <span>{kindLabel}</span>
                      <small>{addr.ip}</small>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="rtCompanionPairGrid">
              <div className="rtCompanionQrWrap" data-companion-qr-wrap="">
                {qrDataUri && !pairingExpired ? (
                  <img
                    src={qrDataUri}
                    alt={local("Mobile pairing QR code", "手机配对二维码")}
                    className="rtCompanionQrImg"
                    width={176}
                    height={176}
                    data-companion-qr=""
                  />
                ) : (
                  <div className="rtCompanionQrPlaceholder">
                    <span>{local("Code expired", "配对码已过期")}</span>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void handleRefreshPairing()}
                    >
                      {local("Generate new code", "生成新配对码")}
                    </button>
                  </div>
                )}
              </div>

              <div className="rtCompanionCodeSide">
                <div className="rtCompanionCodeMeta">
                  <span className="rtAcpGroupLabel">
                    {local("6-digit pairing code", "6 位配对码")}
                  </span>
                  {activePairing && !pairingExpired && (
                    <span className="rtBadge" data-companion-countdown="">
                      {local("Valid for ", "剩余 ")}
                      {formatRemaining(remainingMs)}
                    </span>
                  )}
                </div>

                <div
                  className="rtCompanionCodeValue"
                  data-companion-code={activePairing?.code ?? ""}
                >
                  {activePairing && !pairingExpired
                    ? activePairing.codeFormatted
                    : "--- ---"}
                </div>

                <div className="rtCompanionUrlRow">
                  <code className="rtCompanionUrl" data-companion-url="">
                    {selectedAddress?.url ??
                      `http://127.0.0.1:${status?.actualPort ?? status?.port}`}
                  </code>
                </div>

                <div className="rtInline">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    data-companion-refresh-code=""
                    onClick={() => void handleRefreshPairing()}
                  >
                    <RefreshCw size={13} />
                    <span>{local("Refresh code", "刷新配对码")}</span>
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      busy || (!activePairing?.pairUrl && !selectedAddress?.url)
                    }
                    data-companion-copy-link=""
                    onClick={() => void handleCopyLink()}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    <span>
                      {copied
                        ? local("Copied", "已复制")
                        : local("Copy link", "复制连接地址")}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Remote Connection Key Section */}
      <div className="rtSection" data-companion-access-key-section="">
        <div className="rtSectionHead">
          <h3>
            <KeyRound size={15} />
            {local("Remote connection key", "远程连接密钥")}
          </h3>
          <span
            className={"rtBadge" + (status?.hasAccessKey ? " ok" : "")}
            data-companion-has-key={String(Boolean(status?.hasAccessKey))}
          >
            {status?.hasAccessKey
              ? local("Configured", "已设置")
              : local("Not set", "未设置")}
          </span>
        </div>
        <p className="rtHint">
          {local(
            "Optional. Set a personal key (at least 8 characters) to connect directly via your domain or remote address even when you are away from your computer.",
            "可选。设置至少 8 位的专属远程连接密钥，不在电脑旁时也能通过域名或远程地址安全验证直连。",
          )}
        </p>
        <div className="rtCompanionPortRow">
          <label className="rtCompanionPortField">
            <span>
              {status?.hasAccessKey
                ? local("Replace connection key", "更新远程连接密钥")
                : local("New connection key", "设置远程连接密钥")}
            </span>
            <input
              className="field"
              type="password"
              autoComplete="new-password"
              placeholder={local("At least 8 characters", "至少 8 位字符")}
              value={accessKeyInput}
              disabled={busy}
              data-companion-access-key-input=""
              onChange={(e) => setAccessKeyInput(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="secondary"
            disabled={busy || accessKeyInput.trim().length < 8}
            data-companion-save-access-key=""
            onClick={() => void handleSaveAccessKey()}
          >
            {local("Save key", "保存密钥")}
          </button>
          {status?.hasAccessKey && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-companion-clear-access-key=""
              onClick={() => void handleClearAccessKey()}
            >
              {local("Clear", "清除")}
            </button>
          )}
        </div>
      </div>

      <div className="rtSection" data-companion-devices-section="">
        <div className="rtSectionHead">
          <h3>
            <Smartphone size={15} />
            {local("Connected devices", "已授权设备")}
          </h3>
          <span
            className={
              "rtBadge" + ((status?.devices.length ?? 0) > 0 ? " ok" : "")
            }
            data-companion-device-count={String(status?.devices.length ?? 0)}
          >
            {local(
              `${status?.devices.length ?? 0} device${(status?.devices.length ?? 0) === 1 ? "" : "s"}`,
              `${status?.devices.length ?? 0} 台设备`,
            )}
          </span>
        </div>

        {status && status.devices.length > 0 ? (
          <div className="rtCompanionDeviceList">
            {status.devices.map((dev) => {
              const methodTag = authMethodLabel(dev.authMethod);
              return (
                <div
                  key={dev.id}
                  className="rtCompanionDeviceRow"
                  data-companion-device={dev.id}
                >
                  <div className="rtCompanionDeviceInfo">
                    <strong>
                      {dev.name}
                      {methodTag ? ` · ${methodTag}` : ""}
                    </strong>
                    <small>
                      {local("Paired ", "配对于 ")}
                      {formatDeviceTime(dev.createdAt)}
                      {" · "}
                      {local("Last active ", "最近活跃 ")}
                      {formatDeviceTime(dev.lastSeenAt)}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="secondary rtCompanionDisconnectBtn"
                    disabled={busy}
                    data-companion-disconnect={dev.id}
                    onClick={() => void handleDisconnectDevice(dev.id, dev.name)}
                  >
                    <Unlink size={13} />
                    <span>{local("Disconnect", "断开")}</span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="rtHint" data-companion-no-devices="">
            {local(
              "No phones connected yet. Turn on mobile connection above and verify your phone to sync.",
              "暂未连接手机设备。开启上方开关后，即可通过扫码、配对码、桌面确认或密钥完成连接。",
            )}
          </p>
        )}
      </div>

      {onOpenConnectGate && (
        <details className="rtDetails" data-companion-connect-other="">
          <summary>
            <span>
              {local("Connect to another desktop…", "连接到其他桌面端…")}
            </span>
          </summary>
          <div className="rtPanel">
            <p className="rtHint">
              {local(
                "Using a tablet or mobile browser? Enter another UnApp desktop link to connect and sync with that computer.",
                "如果你正在使用平板或移动浏览器，可以主动填写另一台 UnApp 电脑的连接链接并验证同步。",
              )}
            </p>
            <div className="rtInline">
              <button
                type="button"
                className="secondary"
                data-companion-open-remote-connect=""
                onClick={() => onOpenConnectGate()}
              >
                <Link2 size={14} />
                <span>
                  {local("Enter desktop link", "填写桌面端连接链接")}
                </span>
              </button>
            </div>
          </div>
        </details>
      )}

      {notice && (
        <p className="rtNotice" role="status" data-companion-notice="">
          {notice}
        </p>
      )}
      {error && (
        <p className="rtError" role="alert" data-companion-error="">
          {error}
        </p>
      )}
    </div>
  );
}
