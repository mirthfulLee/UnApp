// UnApp Browser Bridge — Popup Pairing UI Controller (zero external scripts)

const statusBadge = document.getElementById("statusBadge");
const bridgeUrlInput = document.getElementById("bridgeUrl");
const pairingTokenInput = document.getElementById("pairingToken");
const pairForm = document.getElementById("pairForm");
const messageEl = document.getElementById("message");

function setMessage(text, kind = "") {
  messageEl.textContent = text;
  messageEl.className = kind;
}

function setConnected(connected) {
  statusBadge.textContent = connected ? "Connected" : "Disconnected";
  statusBadge.className = connected ? "badge ok" : "badge";
}

chrome.runtime.sendMessage({ type: "unapp_popup_status" }, (res) => {
  if (!res || !res.ok) return;
  if (res.bridgeUrl) bridgeUrlInput.value = res.bridgeUrl;
  setConnected(Boolean(res.connected));
  if (res.lastError && !res.connected) {
    setMessage(res.lastError, "error");
  } else if (res.connected) {
    setMessage("已连接到本机 UnApp Browser Bridge。", "ok");
  }
});

pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  setMessage("Connecting...");
  chrome.runtime.sendMessage(
    {
      type: "unapp_popup_save_config",
      bridgeUrl: bridgeUrlInput.value.trim(),
      pairingToken: pairingTokenInput.value.trim(),
    },
    (res) => {
      if (chrome.runtime.lastError) {
        setConnected(false);
        setMessage(chrome.runtime.lastError.message || "Extension error.", "error");
        return;
      }
      if (res?.ok) {
        setConnected(true);
        setMessage("配对成功！已连接本机 UnApp Bridge。", "ok");
      } else {
        setConnected(false);
        setMessage(res?.error || "连接失败，请检查端口与 Token。", "error");
      }
    },
  );
});
