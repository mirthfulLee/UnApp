// UnApp Browser Bridge — Manifest V3 Background Service Worker
// Zero third-party dependencies. Communicates strictly with 127.0.0.1 using a random pairing Bearer token.

const STORAGE_KEYS = {
  BRIDGE_URL: "unappBridgeUrl",
  PAIRING_TOKEN: "unappPairingToken",
  SESSION_ID: "unappSessionId",
  CONNECTED: "unappBridgeConnected",
  LAST_ERROR: "unappBridgeLastError",
};

const HARD_PAYMENT_TEXT_RE =
  /立即支付|确认支付|提交付款|立即付款|确认付款|去付款|免密支付|小额免密|指纹支付|刷脸支付|输入支付密码|支付密码|付款密码|交易密码|pay\s*now|confirm\s+payment|submit\s+payment|passwordless\s+pay|enter\s+payment\s+password/i;

const HARD_PAYMENT_URL_RE =
  /^https?:\/\/(?:cashier[\w.-]*\.alipay\.com|excashier\.alipay\.com|mclient\.alipay\.com|pay\.weixin\.qq\.com|cashier\.jd\.com|pcashier\.jd\.com|pay\.jd\.com)/i;

let pollingActive = false;
let pollAbortController = null;

function isSafeLoopbackBridgeUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      parsed.port !== ""
    );
  } catch {
    return false;
  }
}

function isCommandPaymentBlocked(command) {
  if (!command || typeof command !== "object") return false;
  const serialized = JSON.stringify({
    type: command.type,
    url: command.url,
    payload: command.payload,
  });
  if (HARD_PAYMENT_TEXT_RE.test(serialized)) return true;
  if (typeof command.url === "string" && HARD_PAYMENT_URL_RE.test(command.url)) {
    return true;
  }
  return false;
}

async function getPairingConfig() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.BRIDGE_URL,
    STORAGE_KEYS.PAIRING_TOKEN,
    STORAGE_KEYS.SESSION_ID,
  ]);
  let sessionId = stored[STORAGE_KEYS.SESSION_ID];
  if (!sessionId) {
    sessionId = `ext-${crypto.randomUUID()}`;
    await chrome.storage.local.set({ [STORAGE_KEYS.SESSION_ID]: sessionId });
  }
  return {
    bridgeUrl: (stored[STORAGE_KEYS.BRIDGE_URL] || "").trim().replace(/\/+$/, ""),
    pairingToken: (stored[STORAGE_KEYS.PAIRING_TOKEN] || "").trim(),
    sessionId,
  };
}

async function bridgeFetch(config, path, options = {}) {
  if (!isSafeLoopbackBridgeUrl(config.bridgeUrl)) {
    throw new Error("Bridge URL must be a valid http://127.0.0.1:<port> endpoint.");
  }
  if (!config.pairingToken) {
    throw new Error("Missing pairing Bearer token.");
  }
  const headers = {
    Authorization: `Bearer ${config.pairingToken}`,
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${config.bridgeUrl}${path}`, {
    ...options,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Bridge HTTP ${res.status}`);
  }
  return data;
}

async function listSummarizedTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.slice(0, 40).map((tab) => ({
    id: tab.id,
    url: tab.url,
    title: tab.title,
  }));
}

async function findOrOpenTab(targetUrl, active = false) {
  if (targetUrl) {
    const existing = await chrome.tabs.query({});
    const targetHost = new URL(targetUrl).hostname;
    const exact = existing.find((t) => t.url === targetUrl);
    if (exact && exact.id != null) return exact;
    const sameHost = existing.find((t) => {
      try {
        return t.url && new URL(t.url).hostname === targetHost;
      } catch {
        return false;
      }
    });
    if (sameHost && sameHost.id != null && sameHost.url === targetUrl) {
      return sameHost;
    }
    const created = await chrome.tabs.create({ url: targetUrl, active });
    await waitForTabComplete(created.id, 15000);
    return created;
  }
  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (!activeTab || activeTab.id == null) {
    throw new Error("No active browser tab available.");
  }
  return activeTab;
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id, changeInfo) => {
      if (id === tabId && changeInfo.status === "complete") {
        done();
      }
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function executeBrowserCommand(command) {
  if (isCommandPaymentBlocked(command)) {
    return {
      id: command.id,
      ok: false,
      error:
        "Hard Payment Blocker (Extension): automated payment execution is permanently forbidden. Only the human user may complete payment.",
    };
  }

  if (command.type === "ping") {
    return {
      id: command.id,
      ok: true,
      data: { pong: true, version: chrome.runtime.getManifest().version },
    };
  }

  if (command.type === "list_tabs") {
    const tabs = await listSummarizedTabs();
    return { id: command.id, ok: true, data: { tabs } };
  }

  if (command.type === "open_tab") {
    const url = command.url;
    if (!url || !/^https?:\/\//i.test(url)) {
      return { id: command.id, ok: false, error: "Invalid URL for open_tab." };
    }
    const tab = await chrome.tabs.create({
      url,
      active: Boolean(command.payload?.active ?? true),
    });
    return {
      id: command.id,
      ok: true,
      data: { tabId: tab.id, url },
    };
  }

  // Require explicit confirmedByUser flag for Xiaohongshu publish inside extension too
  if (
    command.type === "xhs_click_publish" &&
    command.payload?.confirmedByUser !== true
  ) {
    return {
      id: command.id,
      ok: false,
      error:
        "Extension guard: xhs_click_publish refused because confirmedByUser is not true.",
    };
  }

  const tab = await findOrOpenTab(command.url, false);
  const response = await chrome.tabs.sendMessage(tab.id, {
    source: "unapp-bridge-bg",
    command,
  });

  return {
    id: command.id,
    ok: Boolean(response?.ok),
    ...(response?.data ? { data: response.data } : {}),
    ...(response?.pageSnapshot ? { pageSnapshot: response.pageSnapshot } : {}),
    ...(response?.handoff ? { handoff: response.handoff } : {}),
    ...(response?.error ? { error: response.error } : {}),
  };
}

async function pollLoop() {
  if (pollingActive) return;
  pollingActive = true;
  let backoffMs = 1500;

  while (pollingActive) {
    const config = await getPairingConfig();
    if (!isSafeLoopbackBridgeUrl(config.bridgeUrl) || !config.pairingToken) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.CONNECTED]: false,
        [STORAGE_KEYS.LAST_ERROR]: "Not paired yet.",
      });
      pollingActive = false;
      return;
    }

    try {
      const tabs = await listSummarizedTabs();
      await bridgeFetch(config, "/extension/register", {
        method: "POST",
        body: JSON.stringify({
          sessionId: config.sessionId,
          browserName: navigator.userAgent.includes("Edg/") ? "Microsoft Edge" : "Google Chrome",
          extensionVersion: chrome.runtime.getManifest().version,
          activeTabs: tabs,
        }),
      });

      await chrome.storage.local.set({
        [STORAGE_KEYS.CONNECTED]: true,
        [STORAGE_KEYS.LAST_ERROR]: "",
      });
      backoffMs = 1500;

      while (pollingActive) {
        pollAbortController = new AbortController();
        const pollRes = await bridgeFetch(
          config,
          `/extension/poll?sessionId=${encodeURIComponent(config.sessionId)}&timeoutMs=15000`,
          { method: "GET", signal: pollAbortController.signal },
        );
        if (pollRes.command) {
          let result;
          try {
            result = await executeBrowserCommand(pollRes.command);
          } catch (err) {
            result = {
              id: pollRes.command.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
          await bridgeFetch(config, "/extension/result", {
            method: "POST",
            body: JSON.stringify(result),
          });
        }
      }
    } catch (err) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.CONNECTED]: false,
        [STORAGE_KEYS.LAST_ERROR]:
          err instanceof Error ? err.message : "Bridge connection failed.",
      });
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs = Math.min(15_000, Math.floor(backoffMs * 1.6));
    }
  }
}

function restartPolling() {
  if (pollAbortController) {
    try {
      pollAbortController.abort();
    } catch {
      /* ignore */
    }
  }
  pollingActive = false;
  void pollLoop();
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("unapp-bridge-keepalive", { periodInMinutes: 1 });
  void pollLoop();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("unapp-bridge-keepalive", { periodInMinutes: 1 });
  void pollLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "unapp-bridge-keepalive") {
    void pollLoop();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "unapp_popup_save_config") {
    (async () => {
      const bridgeUrl = String(msg.bridgeUrl || "").trim().replace(/\/+$/, "");
      const pairingToken = String(msg.pairingToken || "").trim();
      if (!isSafeLoopbackBridgeUrl(bridgeUrl)) {
        sendResponse({
          ok: false,
          error: "Bridge URL must be http://127.0.0.1:<port>.",
        });
        return;
      }
      if (!pairingToken) {
        sendResponse({ ok: false, error: "Pairing Bearer token is required." });
        return;
      }
      await chrome.storage.local.set({
        [STORAGE_KEYS.BRIDGE_URL]: bridgeUrl,
        [STORAGE_KEYS.PAIRING_TOKEN]: pairingToken,
      });
      try {
        const cfg = await getPairingConfig();
        const health = await bridgeFetch(cfg, "/health", { method: "GET" });
        restartPolling();
        sendResponse({ ok: true, health });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Health check failed.",
        });
      }
    })();
    return true;
  }

  if (msg?.type === "unapp_popup_status") {
    (async () => {
      const stored = await chrome.storage.local.get([
        STORAGE_KEYS.BRIDGE_URL,
        STORAGE_KEYS.PAIRING_TOKEN,
        STORAGE_KEYS.CONNECTED,
        STORAGE_KEYS.LAST_ERROR,
      ]);
      sendResponse({
        ok: true,
        bridgeUrl: stored[STORAGE_KEYS.BRIDGE_URL] || "",
        hasToken: Boolean(stored[STORAGE_KEYS.PAIRING_TOKEN]),
        connected: Boolean(stored[STORAGE_KEYS.CONNECTED]),
        lastError: stored[STORAGE_KEYS.LAST_ERROR] || "",
      });
    })();
    return true;
  }

  return false;
});
