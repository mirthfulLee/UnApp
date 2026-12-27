import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  Laptop,
  LogOut,
  RefreshCw,
  Smartphone,
  Unlink,
  Wifi,
} from "lucide-react";
import { local } from "./i18n.ts";
import {
  createCompanionPairing,
  disconnectSelfCompanion,
  fetchCompanionInfo,
  fetchCompanionStatus,
  revokeCompanionDevice,
  updateCompanionSettings,
  type CompanionInfoResponse,
  type CompanionStatusResponse,
} from "./companionClient.ts";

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

export type MobileCompanionSettingsProps = {
  isRemoteCompanion?: boolean;
  onDisconnectedSelf?: () => void;
};

export function MobileCompanionSettings({
  isRemoteCompanion,
  onDisconnectedSelf,
}: MobileCompanionSettingsProps) {
  const [info, setInfo] = useState<CompanionInfoResponse | null>(null);
  const [status, setStatus] = useState<CompanionStatusResponse | null>(null);
  const [portInput, setPortInput] = useState("4218");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const portDirtyRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const nextInfo = await fetchCompanionInfo();
      const remote =
        isRemoteCompanion || (nextInfo !== null && !nextInfo.isDesktopHost);
      if (remote) {
        setInfo(nextInfo);
      } else {
        const st = await fetchCompanionStatus();
        setInfo(nextInfo);
        setStatus(st);
        if (!portDirtyRef.current) {
          setPortInput(String(st.port));
        }
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : local(
              "Could not load mobile connection status.",
              "无法读取移动端连接状态。",
            ),
      );
    } finally {
      setLoading(false);
    }
  }, [isRemoteCompanion]);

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
    isRemoteCompanion || (info !== null && !info.isDesktopHost);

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

  // Remote mobile device view: clean connected card + self-disconnect only
  if (remoteView) {
    return (
      <div className="rtPanel" data-companion-settings="remote">
        <div className="rtSection">
          <div className="rtSectionHead">
            <h3>
              <Smartphone size={15} />
              {local("Connected to Desktop UnApp", "已连接至桌面端 UnApp")}
            </h3>
            <span className="rtBadge ok">
              {local("Connected", "已连接")}
            </span>
          </div>
          <p className="rtHint">
            {local(
              "This device is synced in real time with your desktop UnApp. All your assistants and PApps run securely on your computer.",
              "当前手机正与桌面端 UnApp 实时同步，所有个人助手与轻应用均安全运行在你的电脑上。",
            )}
          </p>
          <div className="rtConnectors">
            {info?.desktopName && (
              <div className="rtConnectorRow">
                <span>
                  <Laptop size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                  <strong>{local("Desktop computer", "桌面端电脑")}</strong>
                </span>
                <span>{info.desktopName}</span>
              </div>
            )}
            {info?.device && (
              <div className="rtConnectorRow">
                <span>
                  <Smartphone size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                  <strong>{local("This device", "当前设备")}</strong>
                </span>
                <span>{info.device.name}</span>
              </div>
            )}
          </div>
          <div className="rtInline">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              data-companion-self-disconnect=""
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await disconnectSelfCompanion();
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
      </div>
    );
  }

  const enabled = Boolean(status?.enabled);
  const listening = Boolean(status?.listening);
  const addresses = status?.addresses ?? [];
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
        ...(Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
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
              "Mobile connection is now active. Scan the QR code or enter the code on your phone.",
              "已开启手机连接同步，请使用手机扫码或输入 6 位配对码完成连接。",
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

  const handleDisconnectDevice = async (deviceId: string, deviceName: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const nextDevices = await revokeCompanionDevice(deviceId);
      setStatus((prev) => (prev ? { ...prev, devices: nextDevices } : prev));
      setNotice(
        local(
          `Disconnected ${deviceName}.`,
          `已断开设备「${deviceName}」。`,
        ),
      );
    } catch {
      setError(
        local("Failed to disconnect device.", "断开设备失败。"),
      );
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
      setError(local("Copy failed. Please select and copy manually.", "复制失败，请手动复制链接。"));
    }
  };

  const qrDataUri = activePairing?.qrSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(activePairing.qrSvg)}`
    : null;

  return (
    <div className="rtPanel" data-companion-settings="desktop">
      <div className="rtSection">
        <div className="rtSectionHead">
          <h3>
            <Smartphone size={15} />
            {local("Mobile Connection", "手机连接同步")}
          </h3>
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

        <p className="rtHint">
          {local(
            "Your phone doesn't need to run AI tools locally. Scan the QR code or enter the pairing code to sync all your assistants and PApps with this computer in real time.",
            "手机无需运行 AI 后端，扫码或输入配对码即可与当前电脑实时同步全部个人助手与轻应用。",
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

        {enabled && listening && (
          <div className="rtCompanionPairBox" data-companion-pairing-box="">
            {addresses.length > 0 && (
              <div className="rtCompanionAddrBar" data-companion-addresses="">
                {addresses.map((addr) => {
                  const isSelected = addr.id === selectedAddress?.id;
                  const kindLabel =
                    addr.kind === "tailscale"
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
                      {addr.kind === "tailscale" ? (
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
                    <span>
                      {local("Code expired", "配对码已过期")}
                    </span>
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
                    disabled={busy || (!activePairing?.pairUrl && !selectedAddress?.url)}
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

      <div className="rtSection" data-companion-devices-section="">
        <div className="rtSectionHead">
          <h3>
            <Smartphone size={15} />
            {local("Connected devices", "已授权设备")}
          </h3>
          <span
            className={"rtBadge" + ((status?.devices.length ?? 0) > 0 ? " ok" : "")}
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
            {status.devices.map((dev) => (
              <div
                key={dev.id}
                className="rtCompanionDeviceRow"
                data-companion-device={dev.id}
              >
                <div className="rtCompanionDeviceInfo">
                  <strong>{dev.name}</strong>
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
            ))}
          </div>
        ) : (
          <p className="rtHint" data-companion-no-devices="">
            {local(
              "No phones connected yet. Turn on mobile connection above and scan the QR code to add your phone.",
              "暂未连接手机设备。开启上方开关后，用手机扫码或输入 6 位配对码即可完成连接。",
            )}
          </p>
        )}
      </div>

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
