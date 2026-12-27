import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  Globe,
  KeyRound,
  Laptop,
  Link2,
  LoaderCircle,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import { chooseLanguage, lang, local } from "./i18n.ts";
import {
  isExplicitCompanionShellUrl,
  pollCompanionMatch,
  probeDesktopChallenge,
  probeDesktopLinkInput,
  readUrlPairTicket,
  requestCompanionMatch,
  stripUrlPairTicket,
  submitCompanionPairing,
  type CompanionChallengeInfo,
  type CompanionDeviceItem,
} from "./companionClient.ts";
import { computeAccessKeyProof } from "./companionCrypto.ts";
import {
  listSavedDesktopLinks,
  upsertSavedDesktopLink,
  type SavedDesktopAuthMethod,
  type SavedDesktopLink,
} from "./desktopLinkClient.ts";
import "./mobilePairingGate.css";

type VerifyMethod = "pairing_code" | "approval_match" | "access_key";

export type MobilePairingGateProps = {
  initialLink?: string | null;
  allowCancel?: boolean;
  onCancel?: () => void;
  onSelectSavedLink?: (link: SavedDesktopLink) => void;
  onPaired: (result: {
    device: CompanionDeviceItem;
    desktopName: string;
    origin?: string;
  }) => void;
};

function currentOrigin(): string {
  try {
    return typeof location !== "undefined" ? location.origin : "";
  } catch {
    return "";
  }
}

export function MobilePairingGate({
  initialLink,
  allowCancel,
  onCancel,
  onSelectSavedLink,
  onPaired,
}: MobilePairingGateProps) {
  const isShellBoot =
    Boolean(initialLink) || Boolean(allowCancel) || isExplicitCompanionShellUrl();

  const [linkInput, setLinkInput] = useState(initialLink ?? "");
  const [linkEditorOpen, setLinkEditorOpen] = useState(isShellBoot);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");
  const [targetOrigin, setTargetOrigin] = useState<string | null>(() =>
    isShellBoot ? null : currentOrigin(),
  );
  const [challenge, setChallenge] = useState<CompanionChallengeInfo | null>(null);
  const [savedLinks, setSavedLinks] = useState<SavedDesktopLink[]>(() =>
    listSavedDesktopLinks(),
  );

  const [method, setMethod] = useState<VerifyMethod>("pairing_code");
  const [code, setCode] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [autoPairing, setAutoPairing] = useState(false);
  const [error, setError] = useState("");

  // Method A: 4-digit bidirectional session match approval state
  const [matchSession, setMatchSession] = useState<{
    requestId: string;
    pollToken: string;
    matchCode: string;
    matchCodeFormatted: string;
    expiresAtMs: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const attemptedTicketRef = useRef(false);
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;

  const finalizePaired = useCallback(
    (res: {
      device: CompanionDeviceItem;
      deviceToken: string;
      desktopName: string;
      hostId?: string;
      hostTag?: string;
      origin: string | null;
      authMethod: SavedDesktopAuthMethod;
    }) => {
      const pageOrigin = currentOrigin();
      const resolvedOrigin = res.origin || pageOrigin;
      const isCrossOrigin = Boolean(
        resolvedOrigin && pageOrigin && resolvedOrigin !== pageOrigin,
      );
      if (isCrossOrigin) {
        upsertSavedDesktopLink({
          origin: resolvedOrigin,
          desktopName: res.desktopName,
          hostId: res.hostId || challenge?.hostId || "",
          hostTag: res.hostTag || challenge?.hostTag || "",
          deviceId: res.device.id,
          deviceToken: res.deviceToken,
          authMethod: res.authMethod,
          activate: true,
        });
        setSavedLinks(listSavedDesktopLinks());
      }
      onPairedRef.current({
        device: res.device,
        desktopName: res.desktopName,
        ...(isCrossOrigin ? { origin: resolvedOrigin } : {}),
      });
    },
    [challenge?.hostId, challenge?.hostTag],
  );

  const probeOriginDirectly = useCallback(async (origin: string) => {
    setProbing(true);
    setProbeError("");
    try {
      const res = await probeDesktopChallenge(origin);
      if (!res.ok) {
        setChallenge(null);
        setProbeError(
          res.error === "not_unapp"
            ? local(
                "This address does not look like a UnApp desktop host.",
                "该地址不是有效的 UnApp 桌面端服务，请检查链接。",
              )
            : local(
                "Could not reach this desktop link. Check the address and make sure Mobile Connection is turned on.",
                "无法连接到该桌面端地址，请检查链接并确认电脑已开启「允许手机连接同步」。",
              ),
        );
        return null;
      }
      setTargetOrigin(origin);
      setChallenge(res.challenge);
      setLinkEditorOpen(false);
      setMatchSession(null);
      setError("");
      return res.challenge;
    } finally {
      setProbing(false);
    }
  }, []);

  // Auto-handle ?pair=<ticket> on same-origin companion port
  useEffect(() => {
    if (attemptedTicketRef.current) return;
    const ticket = readUrlPairTicket();
    if (!ticket) return;
    attemptedTicketRef.current = true;
    stripUrlPairTicket();
    setAutoPairing(true);
    setError("");
    void submitCompanionPairing({ ticket }).then((res) => {
      if (res.ok) {
        finalizePaired({
          device: res.device,
          deviceToken: res.deviceToken,
          desktopName: res.desktopName,
          hostId: res.hostId,
          hostTag: res.hostTag,
          origin: currentOrigin(),
          authMethod: "ticket",
        });
        return;
      }
      setAutoPairing(false);
      if (res.error === "pairing_locked") {
        setError(
          local(
            `Too many attempts. Wait ${res.retryAfterSec ?? 15}s and refresh the pairing code on your computer.`,
            `尝试次数过多，请等待 ${res.retryAfterSec ?? 15} 秒并在电脑端刷新配对码。`,
          ),
        );
      } else {
        setError(
          local(
            "This QR link has expired or was already used. Refresh it on your computer or verify below.",
            "该二维码链接已过期或已使用，请在电脑端刷新或在下方完成验证。",
          ),
        );
      }
    });
  }, [finalizePaired]);

  // Initial probe: if direct companion port -> probe same-origin silently; if initialLink -> probe it
  useEffect(() => {
    if (initialLink && initialLink.trim()) {
      setLinkInput(initialLink.trim());
      void probeDesktopLinkInput(initialLink.trim()).then((res) => {
        if (res.ok) {
          setTargetOrigin(res.origin);
          setChallenge(res.challenge);
          setLinkEditorOpen(false);
        } else {
          setLinkEditorOpen(true);
        }
      });
      return;
    }
    if (!isShellBoot) {
      const origin = currentOrigin();
      if (origin) {
        void probeDesktopChallenge(origin).then((res) => {
          if (res.ok) {
            setTargetOrigin(origin);
            setChallenge(res.challenge);
          }
        });
      }
    }
  }, [initialLink, isShellBoot]);

  // Poll pending 4-digit match approval every 1.5s
  useEffect(() => {
    if (!matchSession) return;
    let cancelled = false;
    const clock = setInterval(() => setNowMs(Date.now()), 1000);
    const poll = async () => {
      if (cancelled) return;
      const res = await pollCompanionMatch(
        {
          requestId: matchSession.requestId,
          pollToken: matchSession.pollToken,
        },
        targetOrigin,
      );
      if (cancelled) return;
      if (res.ok && res.state === "approved") {
        setMatchSession(null);
        finalizePaired({
          device: res.device,
          deviceToken: res.deviceToken,
          desktopName: res.desktopName,
          hostId: res.hostId,
          hostTag: res.hostTag,
          origin: targetOrigin,
          authMethod: "approval_match",
        });
        return;
      }
      if (!res.ok && res.state !== "error") {
        setMatchSession(null);
        setError(
          res.error === "match_denied"
            ? local(
                "The connection request was declined on your computer.",
                "电脑端已拒绝此次连接匹配请求。",
              )
            : local(
                "The match code expired. Request a new code to try again.",
                "此次匹配确认已超时，请重新发起确认请求。",
              ),
        );
      }
    };
    const pollTimer = setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(clock);
      clearInterval(pollTimer);
    };
  }, [matchSession, targetOrigin, finalizePaired]);

  const handleProbeLink = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!linkInput.trim() || probing) return;
    setProbing(true);
    setProbeError("");
    setError("");
    setMatchSession(null);
    try {
      const res = await probeDesktopLinkInput(linkInput.trim());
      if (!res.ok) {
        setChallenge(null);
        setTargetOrigin(null);
        if (res.error === "mixed_content") {
          setProbeError(
            local(
              "This page is open over HTTPS, so your browser blocks plain HTTP links. Please enter an https:// domain or open from an http:// page.",
              "当前页面运行在 HTTPS 安全环境下，浏览器会拦截明文 HTTP 链接。请改用 https:// 域名，或从 http:// 地址打开。",
            ),
          );
        } else if (res.error === "invalid_url" || res.error === "unsupported_scheme") {
          setProbeError(
            local(
              "Please enter a valid desktop link such as unapp.example.com or 192.168.1.20:4218.",
              "请输入有效的桌面端链接，例如域名或 IP:端口。",
            ),
          );
        } else if (res.error === "not_unapp") {
          setProbeError(
            local(
              "Reached the address, but it is not a UnApp desktop host.",
              "已访问到该地址，但它不是 UnApp 桌面端服务。",
            ),
          );
        } else {
          setProbeError(
            local(
              "Could not reach this desktop link. Verify the address and ensure Mobile Connection is enabled on your computer.",
              "无法连接到该桌面端地址，请确认链接无误且电脑已开启「允许手机连接同步」。",
            ),
          );
        }
        return;
      }

      setTargetOrigin(res.origin);
      setChallenge(res.challenge);
      setLinkEditorOpen(false);
      setMethod(
        res.challenge.pairingActive
          ? "pairing_code"
          : res.challenge.hasAccessKey
            ? "access_key"
            : "approval_match",
      );

      // If the user pasted a full pairing URL containing ?pair=<ticket>, pair immediately!
      if (res.extractedTicket) {
        setAutoPairing(true);
        const pairRes = await submitCompanionPairing(
          {
            ticket: res.extractedTicket,
            ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
          },
          res.origin,
        );
        if (pairRes.ok) {
          finalizePaired({
            device: pairRes.device,
            deviceToken: pairRes.deviceToken,
            desktopName: pairRes.desktopName,
            hostId: pairRes.hostId ?? res.challenge.hostId,
            hostTag: pairRes.hostTag ?? res.challenge.hostTag,
            origin: res.origin,
            authMethod: "ticket",
          });
          return;
        }
        setAutoPairing(false);
        setError(
          local(
            "That pairing link has expired. You can still verify using one of the options below.",
            "该配对链接已失效，你可以直接使用下方任一方式完成验证。",
          ),
        );
      }
    } finally {
      setProbing(false);
    }
  };

  const normalizedDigits = code.replace(/\D/g, "").slice(0, 6);

  const handleSubmitPairingCode = async (e: FormEvent) => {
    e.preventDefault();
    if (normalizedDigits.length !== 6 || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await submitCompanionPairing(
        {
          code: normalizedDigits,
          ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
        },
        targetOrigin,
      );
      if (res.ok) {
        setCode("");
        finalizePaired({
          device: res.device,
          deviceToken: res.deviceToken,
          desktopName: res.desktopName,
          hostId: res.hostId ?? challenge?.hostId,
          hostTag: res.hostTag ?? challenge?.hostTag,
          origin: targetOrigin,
          authMethod: "pairing_code",
        });
        return;
      }
      if (res.error === "pairing_locked") {
        setError(
          res.invalidated
            ? local(
                "Pairing code invalidated after 5 wrong tries. Please refresh the code on your computer.",
                "连续输错 5 次，当前配对码已作废，请在电脑端重新刷新配对码。",
              )
            : local(
                `Too many attempts. Please wait ${res.retryAfterSec ?? 15}s and try again.`,
                `尝试次数过多，请等待 ${res.retryAfterSec ?? 15} 秒后重试。`,
              ),
        );
      } else if (res.error === "pairing_expired") {
        setError(
          local(
            "This pairing code has expired. Refresh it on your computer and try again.",
            "配对码已过期，请在电脑端刷新配对码后重试。",
          ),
        );
      } else if (res.error === "network") {
        setError(
          local(
            "Cannot reach desktop UnApp. Check your network connection and link.",
            "无法连接到桌面端 UnApp，请检查网络或桌面链接。",
          ),
        );
      } else {
        const left = res.remainingAttempts;
        setError(
          left !== undefined && left > 0
            ? local(
                `Incorrect pairing code (${left} tries left).`,
                `配对码不正确（还可尝试 ${left} 次）。`,
              )
            : local(
                "Incorrect pairing code. Please check the 6-digit code on your computer.",
                "配对码不正确，请核对电脑端显示的 6 位数字。",
              ),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDesktopApproval = async () => {
    if (busy || !targetOrigin) return;
    setBusy(true);
    setError("");
    try {
      // Always fetch a fresh challenge before requesting desktop approval
      const fresh = await probeDesktopChallenge(targetOrigin);
      if (!fresh.ok) {
        setError(
          local(
            "Could not reach desktop UnApp. Please check the connection link.",
            "无法连接到桌面端 UnApp，请检查连接地址。",
          ),
        );
        return;
      }
      setChallenge(fresh.challenge);
      const reqRes = await requestCompanionMatch(
        {
          challengeId: fresh.challenge.challengeId,
          ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
        },
        targetOrigin,
      );
      if (!reqRes.ok) {
        setError(
          reqRes.error === "pairing_locked"
            ? local(
                `Too many requests. Please wait ${reqRes.retryAfterSec ?? 15}s and try again.`,
                `请求过于频繁，请等待 ${reqRes.retryAfterSec ?? 15} 秒后重试。`,
              )
            : local(
                "Could not start match verification. Please try again.",
                "无法发起匹配确认，请重试。",
              ),
        );
        return;
      }
      setNowMs(Date.now());
      setMatchSession({
        requestId: reqRes.requestId,
        pollToken: reqRes.pollToken,
        matchCode: reqRes.matchCode,
        matchCodeFormatted: reqRes.matchCodeFormatted,
        expiresAtMs: reqRes.expiresAtMs,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAccessKey = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedKey = accessKey.trim();
    if (!trimmedKey || !targetOrigin || busy) return;
    setBusy(true);
    setError("");
    try {
      // Always obtain a fresh one-time challenge so retries never hit replay rejection
      const fresh = await probeDesktopChallenge(targetOrigin);
      if (!fresh.ok) {
        setError(
          local(
            "Cannot reach desktop UnApp. Check your network and try again.",
            "无法连接到桌面端 UnApp，请检查网络后重试。",
          ),
        );
        return;
      }
      setChallenge(fresh.challenge);
      if (!fresh.challenge.hasAccessKey) {
        setError(
          local(
            "This desktop has not set a remote connection key yet.",
            "该电脑尚未设置远程连接密钥。",
          ),
        );
        return;
      }
      const cleanName = deviceName.trim();
      const proof = computeAccessKeyProof({
        hostId: fresh.challenge.hostId,
        accessKey: trimmedKey,
        challengeId: fresh.challenge.challengeId,
        nonce: fresh.challenge.nonce,
        deviceName: cleanName,
      });
      const res = await submitCompanionPairing(
        {
          challengeId: fresh.challenge.challengeId,
          proof,
          ...(cleanName ? { deviceName: cleanName } : {}),
        },
        targetOrigin,
      );
      if (res.ok) {
        setAccessKey("");
        finalizePaired({
          device: res.device,
          deviceToken: res.deviceToken,
          desktopName: res.desktopName,
          hostId: res.hostId ?? fresh.challenge.hostId,
          hostTag: res.hostTag ?? fresh.challenge.hostTag,
          origin: targetOrigin,
          authMethod: "access_key",
        });
        return;
      }
      if (res.error === "pairing_locked") {
        setError(
          local(
            `Too many wrong attempts. Please wait ${res.retryAfterSec ?? 15}s before trying again.`,
            `连续验证失败次数过多，请等待 ${res.retryAfterSec ?? 15} 秒后再试。`,
          ),
        );
      } else if (res.error === "invalid_key") {
        const left = res.remainingAttempts;
        setError(
          left !== undefined && left > 0
            ? local(
                `Incorrect connection key (${left} tries left).`,
                `远程连接密钥不正确（还可尝试 ${left} 次）。`,
              )
            : local(
                "Incorrect connection key. Please check your desktop settings.",
                "远程连接密钥不正确，请核对电脑端设置。",
              ),
        );
      } else {
        setError(
          local(
            "Verification failed. Please try again.",
            "验证失败，请重试。",
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const showVerificationForms = Boolean(
    !autoPairing && (challenge || (!isShellBoot && targetOrigin)),
  );
  const matchRemainingSec = matchSession
    ? Math.max(0, Math.ceil((matchSession.expiresAtMs - nowMs) / 1000))
    : 0;

  return (
    <div
      className="pairGateBackdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unapp-pair-title"
      data-mobile-pairing-gate=""
    >
      <div className="pairGateCard">
        <div className="pairGateTopRow">
          <div className="pairGateBrand">
            <img
              src="/mark.svg"
              alt="UnApp"
              width={32}
              height={32}
              className="pairGateLogo"
            />
            <span>UnApp</span>
          </div>
          <div className="pairGateTopActions">
            <div className="pairGateLang">
              <button
                type="button"
                className={lang === "en" ? "active" : ""}
                onClick={() => chooseLanguage("en")}
              >
                EN
              </button>
              <button
                type="button"
                className={lang === "zh" ? "active" : ""}
                onClick={() => chooseLanguage("zh")}
              >
                中文
              </button>
            </div>
            {allowCancel && onCancel && (
              <button
                type="button"
                className="pairGateCloseBtn"
                aria-label={local("Close", "关闭")}
                data-pairing-cancel=""
                onClick={onCancel}
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>

        <div className="pairGateHead">
          <h1 id="unapp-pair-title">
            {local("Connect to Desktop UnApp", "连接桌面端 UnApp")}
          </h1>
          <p>
            {local(
              "Verify with your computer to sync all your assistants and PApps in real time.",
              "验证并匹配你的电脑，即可实时同步全部个人助手与轻应用。",
            )}
          </p>
        </div>

        {/* Desktop Link Target / Host Identity Card */}
        {challenge && !linkEditorOpen ? (
          <div className="pairGateHostCard" data-pairing-host-card="">
            <div className="pairGateHostMain">
              <div className="pairGateHostTitleRow">
                <Laptop size={15} />
                <strong data-pairing-host-name="">{challenge.desktopName}</strong>
                <span className="pairGateHostTag" data-pairing-host-tag={challenge.hostTag}>
                  {local(`ID ${challenge.hostTag}`, `标识 ${challenge.hostTag}`)}
                </span>
              </div>
              <small className="pairGateHostOrigin" data-pairing-host-origin="">
                {targetOrigin}
              </small>
              <small className="pairGateHostVerifyHint">
                {local(
                  "Check that the 4-character ID matches your computer before verifying.",
                  "验证前请核对 4 位标识码与电脑端一致，避免连错设备。",
                )}
              </small>
            </div>
            <button
              type="button"
              className="secondary pairGateSwitchBtn"
              data-pairing-edit-link=""
              onClick={() => {
                setLinkInput(targetOrigin ?? "");
                setLinkEditorOpen(true);
                setMatchSession(null);
              }}
            >
              <Link2 size={13} />
              <span>{local("Change link", "切换链接")}</span>
            </button>
          </div>
        ) : (
          <form
            className="pairGateLinkBox"
            data-pairing-link-box=""
            onSubmit={(e) => void handleProbeLink(e)}
          >
            <label className="pairGateField">
              <span>
                <Globe size={14} />
                {local("Desktop connection link", "桌面端连接链接")}
              </span>
              <div className="pairGateLinkRow">
                <input
                  className="field"
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={local(
                    "Domain or IP:port (e.g. unapp.example.com)",
                    "域名或 IP:端口（如 unapp.example.com）",
                  )}
                  value={linkInput}
                  disabled={probing || busy}
                  data-pairing-link-input=""
                  onChange={(e) => setLinkInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="secondary pairGateProbeBtn"
                  disabled={probing || busy || !linkInput.trim()}
                  data-pairing-probe-btn=""
                >
                  {probing ? (
                    <LoaderCircle size={15} className="pairGateSpin" />
                  ) : (
                    local("Check", "检测")
                  )}
                </button>
              </div>
            </label>
            {probeError && (
              <p className="pairGateError" role="alert" data-pairing-probe-error="">
                {probeError}
              </p>
            )}
            {savedLinks.length > 0 && (
              <div className="pairGateSavedWrap" data-pairing-saved-links="">
                <span className="pairGateSavedLabel">
                  {local("Saved computers", "已保存的电脑")}
                </span>
                <div className="pairGateSavedList">
                  {savedLinks.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="pairGateSavedPill"
                      data-pairing-saved-link={item.id}
                      onClick={() => {
                        if (item.deviceToken && onSelectSavedLink) {
                          onSelectSavedLink(item);
                        } else {
                          setLinkInput(item.origin);
                          void probeOriginDirectly(item.origin);
                        }
                      }}
                    >
                      <Laptop size={13} />
                      <span>{item.desktopName}</span>
                      {item.hostTag && <small>{item.hostTag}</small>}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>
        )}

        {autoPairing ? (
          <div className="pairGateAuto" data-pairing-auto-progress="">
            <LoaderCircle size={22} className="pairGateSpin" />
            <span>
              {local("Connecting to your computer…", "正在验证并连接桌面端…")}
            </span>
          </div>
        ) : showVerificationForms ? (
          <>
            {challenge && (
              <div
                className="pairGateMethodTabs"
                role="tablist"
                aria-label={local("Verification method", "验证方式")}
                data-pairing-methods=""
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={method === "pairing_code"}
                  className={method === "pairing_code" ? "active" : ""}
                  data-pairing-method="pairing_code"
                  onClick={() => {
                    setMethod("pairing_code");
                    setMatchSession(null);
                    setError("");
                  }}
                >
                  {local("6-digit code", "6 位配对码")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={method === "approval_match"}
                  className={method === "approval_match" ? "active" : ""}
                  data-pairing-method="approval_match"
                  onClick={() => {
                    setMethod("approval_match");
                    setError("");
                  }}
                >
                  {local("Desktop confirm", "桌面点击确认")}
                </button>
                {challenge.hasAccessKey && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={method === "access_key"}
                    className={method === "access_key" ? "active" : ""}
                    data-pairing-method="access_key"
                    onClick={() => {
                      setMethod("access_key");
                      setMatchSession(null);
                      setError("");
                    }}
                  >
                    {local("Connection key", "连接密钥")}
                  </button>
                )}
              </div>
            )}

            {method === "pairing_code" && (
              <form
                className="pairGateForm"
                onSubmit={(e) => void handleSubmitPairingCode(e)}
              >
                <label className="pairGateField">
                  <span>
                    <ShieldCheck size={14} />
                    {local("6-digit pairing code", "6 位配对码")}
                  </span>
                  <input
                    className="field pairGateCodeInput"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus={!linkEditorOpen}
                    maxLength={7}
                    placeholder="123 456"
                    value={code}
                    disabled={busy}
                    data-pairing-code-input=""
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
                      setCode(
                        digits.length > 3
                          ? `${digits.slice(0, 3)} ${digits.slice(3)}`
                          : digits,
                      );
                    }}
                  />
                </label>

                <label className="pairGateField">
                  <span>
                    <Smartphone size={14} />
                    {local("Device name (optional)", "设备名称（可选）")}
                  </span>
                  <input
                    className="field"
                    type="text"
                    maxLength={64}
                    placeholder={local("e.g. My iPhone", "例如：我的手机")}
                    value={deviceName}
                    disabled={busy}
                    data-pairing-device-input=""
                    onChange={(e) => setDeviceName(e.target.value)}
                  />
                </label>

                {error && (
                  <p className="pairGateError" role="alert" data-pairing-error="">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  className="primary pairGateSubmit"
                  disabled={busy || normalizedDigits.length !== 6}
                  data-pairing-submit=""
                >
                  {busy
                    ? local("Verifying…", "正在验证…")
                    : local("Connect & Sync", "验证并连接")}
                </button>
              </form>
            )}

            {method === "approval_match" && (
              <div className="pairGateForm" data-pairing-match-panel="">
                {!matchSession ? (
                  <>
                    <p className="pairGateMethodHint">
                      {local(
                        "No typing required. We will show a 4-digit match code on both devices so you can tap Allow on your computer.",
                        "无需抄写长配对码。发起后手机与电脑将显示同一组 4 位匹配码，核对一致后在电脑上点击允许即可连接。",
                      )}
                    </p>
                    <label className="pairGateField">
                      <span>
                        <Smartphone size={14} />
                        {local("Device name (optional)", "设备名称（可选）")}
                      </span>
                      <input
                        className="field"
                        type="text"
                        maxLength={64}
                        placeholder={local("e.g. My iPhone", "例如：我的手机")}
                        value={deviceName}
                        disabled={busy}
                        data-pairing-device-input=""
                        onChange={(e) => setDeviceName(e.target.value)}
                      />
                    </label>
                    {error && (
                      <p className="pairGateError" role="alert" data-pairing-error="">
                        {error}
                      </p>
                    )}
                    <button
                      type="button"
                      className="primary pairGateSubmit"
                      disabled={busy || !targetOrigin}
                      data-pairing-match-request=""
                      onClick={() => void handleRequestDesktopApproval()}
                    >
                      <CheckCircle2 size={16} />
                      <span>
                        {busy
                          ? local("Requesting…", "正在发起…")
                          : local("Request desktop approval", "请求桌面端确认匹配")}
                      </span>
                    </button>
                  </>
                ) : (
                  <div className="pairGateMatchWait" data-pairing-match-waiting="">
                    <span className="pairGateMatchLabel">
                      {local("Session match code", "本次连接匹配码")}
                    </span>
                    <div
                      className="pairGateMatchCode"
                      data-pairing-match-code={matchSession.matchCode}
                    >
                      {matchSession.matchCodeFormatted}
                    </div>
                    <p className="pairGateMethodHint">
                      {local(
                        "Check that your computer shows this exact code in Settings → Mobile, then click Allow.",
                        "请核对电脑端「设置 → 移动端连接」显示的匹配码完全一致，并在电脑上点击「确认匹配并允许」。",
                      )}
                    </p>
                    <div className="pairGateMatchStatus">
                      <LoaderCircle size={15} className="pairGateSpin" />
                      <span>
                        {local(
                          `Waiting for approval (${matchRemainingSec}s)…`,
                          `等待电脑端确认（剩余 ${matchRemainingSec} 秒）…`,
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setMatchSession(null)}
                    >
                      {local("Cancel request", "取消本次请求")}
                    </button>
                  </div>
                )}
              </div>
            )}

            {method === "access_key" && (
              <form
                className="pairGateForm"
                data-pairing-key-panel=""
                onSubmit={(e) => void handleSubmitAccessKey(e)}
              >
                <p className="pairGateMethodHint">
                  {local(
                    "Enter the personal remote connection key configured on your computer. Your key is verified securely without sending it in plain text.",
                    "请输入你在电脑端设置的远程连接密钥，验证过程安全加密且不会明文传输密钥。",
                  )}
                </p>
                <label className="pairGateField">
                  <span>
                    <KeyRound size={14} />
                    {local("Remote connection key", "远程连接密钥")}
                  </span>
                  <input
                    className="field"
                    type="password"
                    autoComplete="current-password"
                    placeholder={local("Enter connection key", "请输入远程连接密钥")}
                    value={accessKey}
                    disabled={busy}
                    data-pairing-access-key-input=""
                    onChange={(e) => setAccessKey(e.target.value)}
                  />
                </label>
                <label className="pairGateField">
                  <span>
                    <Smartphone size={14} />
                    {local("Device name (optional)", "设备名称（可选）")}
                  </span>
                  <input
                    className="field"
                    type="text"
                    maxLength={64}
                    placeholder={local("e.g. My iPhone", "例如：我的手机")}
                    value={deviceName}
                    disabled={busy}
                    data-pairing-device-input=""
                    onChange={(e) => setDeviceName(e.target.value)}
                  />
                </label>
                {error && (
                  <p className="pairGateError" role="alert" data-pairing-error="">
                    {error}
                  </p>
                )}
                <button
                  type="submit"
                  className="primary pairGateSubmit"
                  disabled={busy || !accessKey.trim()}
                  data-pairing-key-submit=""
                >
                  {busy
                    ? local("Verifying…", "正在验证…")
                    : local("Verify & Connect", "验证密钥并连接")}
                </button>
              </form>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
