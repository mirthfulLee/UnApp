import { useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { local } from "./i18n.ts";
import { loginWithAccessToken, type AuthStatusInfo } from "./authClient.ts";

export function AuthUnlockModal({
  onUnlocked,
}: {
  onUnlocked: (status: AuthStatusInfo) => void;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await loginWithAccessToken(trimmed);
      if (res.ok) {
        setToken("");
        onUnlocked(res);
      } else if (res.error === "rate_limited") {
        setError(
          local(
            `Too many failed attempts. Please wait ${res.retryAfterSec ?? 60}s and try again.`,
            `尝试次数过多，请等待 ${res.retryAfterSec ?? 60} 秒后重试。`,
          ),
        );
      } else if (res.error === "network") {
        setError(
          local(
            "Unable to reach UnApp server. Check connection and retry.",
            "无法连接 UnApp 服务，请检查网络后重试。",
          ),
        );
      } else {
        setError(
          local(
            "Incorrect access token. Please check UNAPP_ACCESS_TOKEN and try again.",
            "访问口令无效，请核对 UNAPP_ACCESS_TOKEN 后重试。",
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="authBackdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unapp-auth-title"
      data-auth-unlock-modal=""
    >
      <form className="authCard" onSubmit={(e) => void handleSubmit(e)}>
        <div className="authHead">
          <ShieldCheck size={20} />
          <h2 id="unapp-auth-title">
            {local("Unlock Personal Workspace", "解锁个人工作区")}
          </h2>
        </div>
        <p className="authHint">
          {local(
            "Multi-device protection is active. Enter your personal access token to establish an HttpOnly session cookie.",
            "当前已开启多端口令保护。请输入个人访问口令以换取 HttpOnly 会话 Cookie。",
          )}
        </p>
        <label className="authField">
          <span>
            <KeyRound size={13} /> {local("Access token", "访问口令")}
          </span>
          <input
            className="field"
            type="password"
            autoComplete="off"
            autoFocus
            placeholder={local("Enter UNAPP_ACCESS_TOKEN", "输入 UNAPP_ACCESS_TOKEN")}
            value={token}
            disabled={busy}
            data-auth-token-input=""
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {error && (
          <p className="authError" role="alert" data-auth-error="">
            {error}
          </p>
        )}
        <div className="authActions">
          <button
            type="submit"
            className="primary"
            disabled={busy || !token.trim()}
            data-auth-submit=""
          >
            {busy
              ? local("Verifying…", "正在校验…")
              : local("Unlock workspace", "解锁工作区")}
          </button>
        </div>
      </form>
    </div>
  );
}
