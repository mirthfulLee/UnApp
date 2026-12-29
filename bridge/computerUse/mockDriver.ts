import { detectAuthOrCaptchaGate, formatCompactAxTree } from "./guards.ts";
import type {
  AccessibilityElement,
  CapturedFrameBinary,
  ComputerUseActionRequest,
  ComputerUseActionResult,
  ComputerUseDriver,
  ComputerUsePermissions,
  WindowInfo,
  WindowInspection,
  WindowSelector,
} from "./types.ts";

type MockWindowState = {
  window: WindowInfo;
  elements: AccessibilityElement[];
  sentMessages: string[];
  savedDrafts: string[];
  lastHighlight?: string;
};

function escXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildInitialMockWindows(): MockWindowState[] {
  return [
    {
      window: {
        windowId: "win_notes_1",
        appName: "Notes",
        bundleIdOrProcess: "com.apple.Notes",
        title: "Notes — Weekly Sync",
        bounds: { x: 80, y: 70, width: 920, height: 640 },
        isFocused: true,
      },
      elements: [
        {
          index: 0,
          role: "AXTextField",
          label: "Search notes",
          value: "",
          actions: ["AXConfirm"],
          enabled: true,
          focused: false,
          bounds: { x: 100, y: 120, width: 240, height: 32 },
        },
        {
          index: 1,
          role: "AXTextArea",
          label: "Draft Editor",
          value: "Agenda:\n- Review Q2 roadmap",
          actions: ["AXSetValue"],
          enabled: true,
          focused: true,
          bounds: { x: 360, y: 140, width: 580, height: 340 },
        },
        {
          index: 2,
          role: "AXButton",
          label: "Save Draft",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 760, y: 500, width: 120, height: 34 },
        },
        {
          index: 3,
          role: "AXButton",
          label: "Delete Note",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 620, y: 500, width: 120, height: 34 },
        },
      ],
      sentMessages: [],
      savedDrafts: [],
    },
    {
      window: {
        windowId: "win_wechat_1",
        appName: "WeChat",
        bundleIdOrProcess: "com.tencent.xinWeChat",
        title: "WeChat — Alex Chen",
        bounds: { x: 140, y: 90, width: 880, height: 620 },
        isFocused: false,
      },
      elements: [
        {
          index: 0,
          role: "AXTextField",
          label: "Search chats",
          value: "Alex Chen",
          actions: ["AXConfirm"],
          enabled: true,
          focused: false,
          bounds: { x: 160, y: 130, width: 220, height: 32 },
        },
        {
          index: 1,
          role: "AXTextArea",
          label: "Message input",
          value: "",
          actions: ["AXSetValue"],
          enabled: true,
          focused: true,
          bounds: { x: 400, y: 460, width: 540, height: 110 },
        },
        {
          index: 2,
          role: "AXButton",
          label: "Save Draft",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 700, y: 590, width: 110, height: 34 },
        },
        {
          index: 3,
          role: "AXButton",
          label: "Send Message",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 825, y: 590, width: 120, height: 34 },
        },
      ],
      sentMessages: [],
      savedDrafts: [],
    },
    {
      window: {
        windowId: "win_safari_1",
        appName: "Safari",
        bundleIdOrProcess: "com.apple.Safari",
        title: "Safari — Travel Booking",
        bounds: { x: 110, y: 80, width: 1040, height: 700 },
        isFocused: false,
      },
      elements: [
        {
          index: 0,
          role: "AXTextField",
          label: "Address and Search",
          value: "https://example.com/booking",
          actions: ["AXConfirm"],
          enabled: true,
          focused: false,
          bounds: { x: 260, y: 110, width: 540, height: 32 },
        },
        {
          index: 1,
          role: "AXTextField",
          label: "Passenger Note",
          value: "",
          actions: ["AXSetValue"],
          enabled: true,
          focused: false,
          bounds: { x: 220, y: 240, width: 420, height: 36 },
        },
        {
          index: 2,
          role: "AXButton",
          label: "Preview Itinerary",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 220, y: 310, width: 150, height: 34 },
        },
        {
          index: 3,
          role: "AXButton",
          label: "Submit Order",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 390, y: 310, width: 140, height: 34 },
        },
      ],
      sentMessages: [],
      savedDrafts: [],
    },
    {
      window: {
        windowId: "win_safari_captcha",
        appName: "Safari",
        bundleIdOrProcess: "com.apple.Safari",
        title: "Safari — Security Check · Verify You Are Human",
        bounds: { x: 130, y: 95, width: 960, height: 640 },
        isFocused: false,
      },
      elements: [
        {
          index: 0,
          role: "AXStaticText",
          label: "Cloudflare Turnstile — Verify you are human to continue",
          actions: [],
          enabled: true,
          focused: false,
          bounds: { x: 260, y: 220, width: 420, height: 28 },
        },
        {
          index: 1,
          role: "AXCheckBox",
          label: "Verify you are human (CAPTCHA)",
          actions: ["AXPress"],
          enabled: true,
          focused: false,
          bounds: { x: 280, y: 270, width: 220, height: 40 },
        },
      ],
      sentMessages: [],
      savedDrafts: [],
    },
    {
      window: {
        windowId: "win_keychain_1",
        appName: "Keychain Access",
        bundleIdOrProcess: "com.apple.keychainaccess",
        title: "Keychain Access — login",
        bounds: { x: 180, y: 120, width: 780, height: 520 },
        isFocused: false,
      },
      elements: [
        {
          index: 0,
          role: "AXSecureTextField",
          label: "Keychain Password",
          actions: [],
          enabled: true,
          focused: true,
        },
      ],
      sentMessages: [],
      savedDrafts: [],
    },
  ];
}

function renderMockWindowSvg(state: MockWindowState): Buffer {
  const { window: win, elements, sentMessages, savedDrafts, lastHighlight } =
    state;
  const rows = elements
    .slice(0, 6)
    .map((el, idx) => {
      const y = 104 + idx * 44;
      const isHighlighted = lastHighlight && el.label === lastHighlight;
      const fill = isHighlighted ? "#eef2ff" : "#f8fafc";
      const stroke = isHighlighted ? "#4f46e5" : "#e2e8f0";
      const valSnippet = el.value
        ? ` — ${el.value.replace(/\s+/g, " ").slice(0, 44)}`
        : "";
      return `
        <rect x="28" y="${y}" width="584" height="34" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.2" />
        <text x="42" y="${y + 21}" font-family="system-ui,-apple-system,sans-serif" font-size="12" fill="#0f172a">
          [${el.index}] ${escXml(el.role.replace(/^AX/, ""))}: ${escXml(el.label)}${escXml(valSnippet)}
        </text>
      `;
    })
    .join("");

  const footerNote =
    sentMessages.length > 0
      ? `Sent (${sentMessages.length}): ${sentMessages[sentMessages.length - 1].slice(0, 48)}`
      : savedDrafts.length > 0
        ? `Saved draft: ${savedDrafts[savedDrafts.length - 1].slice(0, 48)}`
        : `Accessibility-first window preview · ${elements.length} interactive elements`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="390" viewBox="0 0 640 390">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff" />
      <stop offset="100%" stop-color="#f1f5f9" />
    </linearGradient>
  </defs>
  <rect width="640" height="390" rx="14" fill="url(#bg)" stroke="#cbd5e1" stroke-width="1.5" />
  <rect x="0" y="0" width="640" height="44" rx="14" fill="#0f172a" />
  <rect x="0" y="24" width="640" height="20" fill="#0f172a" />
  <circle cx="24" cy="22" r="5.5" fill="#fb7185" />
  <circle cx="42" cy="22" r="5.5" fill="#fbbf24" />
  <circle cx="60" cy="22" r="5.5" fill="#34d399" />
  <text x="84" y="26" font-family="system-ui,-apple-system,sans-serif" font-size="13" font-weight="600" fill="#f8fafc">${escXml(win.title)}</text>
  <text x="28" y="76" font-family="system-ui,-apple-system,sans-serif" font-size="12" font-weight="600" fill="#475569">${escXml(win.appName)} · ${escXml(win.windowId)}</text>
  ${rows}
  <text x="28" y="370" font-family="system-ui,-apple-system,sans-serif" font-size="11" fill="#475569">${escXml(footerNote)}</text>
</svg>`;
  return Buffer.from(svg, "utf8");
}

/**
 * Deterministic cross-platform Mock Driver (`UNAPP_COMPUTER_USE_MOCK=1`).
 * Never triggers macOS/Windows OS permission popups or moves the physical cursor.
 */
export class MockComputerUseDriver implements ComputerUseDriver {
  readonly name = "mock" as const;
  private windows: MockWindowState[] = buildInitialMockWindows();

  reset(): void {
    this.windows = buildInitialMockWindows();
  }

  getMockWindowState(windowId: string): MockWindowState | undefined {
    return this.windows.find((w) => w.window.windowId === windowId);
  }

  private resolveWindow(selector: WindowSelector): MockWindowState {
    if (selector.windowId) {
      const exact = this.windows.find(
        (w) => w.window.windowId === selector.windowId,
      );
      if (exact) return exact;
    }
    const appLower = (selector.app ?? "").trim().toLowerCase();
    const filtered = appLower
      ? this.windows.filter(
          (w) =>
            w.window.appName.toLowerCase() === appLower ||
            w.window.appName.toLowerCase().includes(appLower) ||
            w.window.title.toLowerCase().includes(appLower),
        )
      : this.windows;
    if (filtered.length === 0) {
      throw new Error(
        `Mock window not found for "${selector.app || selector.windowId || "default"}".`,
      );
    }
    const idx = Math.max(
      0,
      Math.min(filtered.length - 1, selector.windowIndex ?? 0),
    );
    return filtered[idx];
  }

  async checkPermissions(): Promise<ComputerUsePermissions> {
    const plat =
      process.platform === "win32"
        ? "win32"
        : process.platform === "darwin"
          ? "darwin"
          : "linux";
    return {
      platform: plat,
      supported: true,
      accessibility: "granted",
      screenRecording: "granted",
      notes: "Mock Computer Use driver active (deterministic offline mode).",
    };
  }

  async openPermissionSettings(
    target: "accessibility" | "screenRecording",
  ): Promise<{ opened: boolean; note?: string }> {
    return {
      opened: true,
      note: `Mock mode: simulated opening ${target} settings.`,
    };
  }

  async listWindows(opts?: {
    app?: string;
    signal?: AbortSignal;
  }): Promise<WindowInfo[]> {
    const filter = (opts?.app ?? "").trim().toLowerCase();
    return this.windows
      .map((w) => ({ ...w.window, bounds: { ...w.window.bounds } }))
      .filter((w) =>
        filter
          ? w.appName.toLowerCase().includes(filter) ||
            w.title.toLowerCase().includes(filter)
          : true,
      );
  }

  async inspectWindow(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<WindowInspection> {
    const state = this.resolveWindow(selector);
    const maxEl = Math.max(1, Math.min(80, selector.maxElements ?? 80));
    const elements = state.elements
      .slice(0, maxEl)
      .map((el) => ({ ...el, actions: [...el.actions] }));
    const treeText = formatCompactAxTree(state.window, elements);
    const gateDetected = detectAuthOrCaptchaGate(
      state.window.title,
      elements,
      treeText,
    );
    return {
      window: { ...state.window, bounds: { ...state.window.bounds } },
      elements,
      treeText,
      gateDetected,
    };
  }

  async captureWindowBinary(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<CapturedFrameBinary> {
    const state = this.resolveWindow(selector);
    return {
      buffer: renderMockWindowSvg(state),
      mimeType: "image/svg+xml",
      width: 640,
      height: 390,
    };
  }

  async performAction(
    req: ComputerUseActionRequest,
  ): Promise<ComputerUseActionResult> {
    const state = this.resolveWindow({
      app: req.app,
      windowId: req.windowId,
      windowIndex: req.windowIndex,
    });

    if (req.action === "activate_window") {
      for (const w of this.windows) w.window.isFocused = false;
      state.window.isFocused = true;
      return {
        ok: true,
        action: "activate_window",
        verification: "verified",
        detail: `Brought ${state.window.appName} window forward for human takeover.`,
        window: { ...state.window },
      };
    }

    if (req.action === "set_value") {
      const el =
        (req.elementIndex !== undefined
          ? state.elements[req.elementIndex]
          : undefined) ??
        (req.elementLabel
          ? state.elements.find((e) =>
              e.label.toLowerCase().includes(req.elementLabel!.toLowerCase()),
            )
          : undefined) ??
        state.elements.find(
          (e) => e.role === "AXTextArea" || e.role === "AXTextField",
        );
      if (!el) {
        return {
          ok: false,
          action: "set_value",
          verification: "unverified_noop",
          detail: "No editable Accessibility element matched.",
        };
      }
      const nextVal = String(req.value ?? req.text ?? "");
      el.value = nextVal;
      el.focused = true;
      state.lastHighlight = el.label;
      return {
        ok: true,
        action: "set_value",
        verification: "verified",
        detail: `Updated "${el.label}" via Accessibility value write and verified read-back.`,
        targetLabel: el.label,
        targetElement: {
          index: el.index,
          role: el.role,
          label: el.label,
          actionLabel: "Type",
          ...(el.bounds ? { bounds: { ...el.bounds } } : {}),
        },
        readBackValue: el.value,
        window: { ...state.window, bounds: { ...state.window.bounds } },
      };
    }

    if (req.action === "click_element") {
      const el =
        (req.elementIndex !== undefined
          ? state.elements[req.elementIndex]
          : undefined) ??
        (req.elementLabel
          ? state.elements.find((e) =>
              e.label.toLowerCase().includes(req.elementLabel!.toLowerCase()),
            )
          : undefined);
      if (!el) {
        return {
          ok: false,
          action: "click_element",
          verification: "unverified_noop",
          detail: "No clickable Accessibility element matched.",
        };
      }
      state.lastHighlight = el.label;
      if (/send|发送/i.test(el.label)) {
        const inputEl =
          state.elements.find((e) => e.role === "AXTextArea") ??
          state.elements.find((e) => e.role === "AXTextField");
        const msg = inputEl?.value?.trim() || "(empty message)";
        state.sentMessages.push(msg);
        if (inputEl) inputEl.value = "";
      } else if (/save\s*draft/i.test(el.label)) {
        const inputEl =
          state.elements.find((e) => e.role === "AXTextArea") ??
          state.elements.find((e) => e.role === "AXTextField");
        state.savedDrafts.push(inputEl?.value ?? "");
      }
      return {
        ok: true,
        action: "click_element",
        verification: "verified",
        detail: `Clicked "${el.label}" via background Accessibility action.`,
        targetLabel: el.label,
        targetElement: {
          index: el.index,
          role: el.role,
          label: el.label,
          actionLabel: "Click",
          ...(el.bounds ? { bounds: { ...el.bounds } } : {}),
        },
        window: { ...state.window, bounds: { ...state.window.bounds } },
      };
    }

    if (req.action === "scroll") {
      return {
        ok: true,
        action: "scroll",
        verification: "verified",
        detail: `Scrolled ${req.direction ?? "down"} (${req.amount ?? 3}) inside ${state.window.appName}.`,
        window: { ...state.window },
      };
    }

    if (
      req.action === "press_key" ||
      req.action === "hotkey" ||
      req.action === "type_text" ||
      req.action === "click_xy"
    ) {
      return {
        ok: true,
        action: req.action,
        verification: "unverified_synthetic",
        detail: `Executed synthetic fallback "${req.action}" on ${state.window.appName}.`,
        window: { ...state.window },
      };
    }

    return {
      ok: false,
      action: req.action,
      verification: "unverified_noop",
      detail: `Unsupported mock action "${req.action}".`,
    };
  }
}
