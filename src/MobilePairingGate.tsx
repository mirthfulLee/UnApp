import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, ShieldCheck, Smartphone } from "lucide-react";
import { chooseLanguage, lang, local } from "./i18n.ts";
import {
  readUrlPairTicket,
  stripUrlPairTicket,
  submitCompanionPairing,
  type CompanionDeviceItem,
} from "./companionClient.ts";
import "./mobilePairingGate.css";

export type MobilePairingGateProps = {
  onPaired: (result: {
    device: CompanionDeviceItem;
    desktopName: string;
  }) => void;
};

export function MobilePairingGate({ onPaired }: MobilePairingGateProps) {
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [autoPairing, setAutoPairing] = useState(false);
  const [error, setError] = useState("");
  const attemptedTicketRef = useRef(false);
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;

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
        onPairedRef.current({
          device: res.device,
          desktopName: res.desktopName,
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
            "This QR link has expired or was already used. Refresh it on your computer or enter the 6-digit code below.",
            "该二维码链接已过期或已使用，请在电脑端刷新或直接输入下方 6 位配对码。",
          ),
        );
      }
    });
  }, []);

  const normalizedDigits = code.replace(/\D/g, "").slice(0, 6);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (normalizedDigits.length !== 6 || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await submitCompanionPairing({
        code: normalizedDigits,
        ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
      });
      if (res.ok) {
        setCode("");
        onPaired({
          device: res.device,
          desktopName: res.desktopName,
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
            "Cannot reach desktop UnApp. Make sure your phone and computer are on the same network.",
            "无法连接到桌面端 UnApp，请确认手机与电脑处于同一网络。",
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
        </div>

        <div className="pairGateHead">
          <h1 id="unapp-pair-title">
            {local("Connect to Desktop UnApp", "连接桌面端 UnApp")}
          </h1>
          <p>
            {local(
              "Enter the 6-digit pairing code shown in Desktop Settings → Mobile to sync all your assistants and PApps.",
              "请输入电脑端「设置 → 移动端连接」中显示的 6 位配对码，即可同步你的全部个人助手与轻应用。",
            )}
          </p>
        </div>

        {autoPairing ? (
          <div className="pairGateAuto" data-pairing-auto-progress="">
            <LoaderCircle size={22} className="pairGateSpin" />
            <span>
              {local("Connecting to your computer…", "正在验证并连接桌面端…")}
            </span>
          </div>
        ) : (
          <form className="pairGateForm" onSubmit={(e) => void handleSubmit(e)}>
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
                autoFocus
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
      </div>
    </div>
  );
}
