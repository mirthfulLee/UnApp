export type ComputerUsePlatform = "darwin" | "win32" | "linux";

export type PermissionState = "granted" | "denied" | "not_applicable";

export type ComputerUsePermissions = {
  platform: ComputerUsePlatform;
  supported: boolean;
  accessibility: PermissionState;
  screenRecording: PermissionState;
  notes?: string;
};

export type WindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type WindowInfo = {
  windowId: string;
  appName: string;
  bundleIdOrProcess: string;
  title: string;
  bounds: WindowBounds;
  isFocused: boolean;
};

export type AccessibilityElement = {
  index: number;
  role: string;
  label: string;
  value?: string;
  actions: string[];
  enabled: boolean;
  focused: boolean;
  bounds?: WindowBounds;
};

export type GateDetection = "captcha" | "password" | null;

export type WindowSelector = {
  app?: string;
  windowId?: string;
  windowIndex?: number;
  maxElements?: number;
};

export type WindowInspection = {
  window: WindowInfo;
  elements: AccessibilityElement[];
  treeText: string;
  gateDetected: GateDetection;
};

export type CapturedFrameBinary = {
  buffer: Buffer;
  mimeType: "image/png" | "image/svg+xml";
  width: number;
  height: number;
};

export type WindowCapture = {
  frameId: string;
  url: string;
  width: number;
  height: number;
  capturedAt: string;
  mimeType: "image/png" | "image/svg+xml";
};

export type ComputerUseActionType =
  | "click_element"
  | "set_value"
  | "scroll"
  | "press_key"
  | "hotkey"
  | "type_text"
  | "click_xy"
  | "activate_window";

export type ActionVerification =
  | "verified"
  | "unverified_noop"
  | "unverified_mismatch"
  | "unverified_synthetic";

export type ComputerUseActionRequest = {
  action: ComputerUseActionType;
  app?: string;
  windowId?: string;
  windowIndex?: number;
  elementIndex?: number;
  elementLabel?: string;
  elementRole?: string;
  value?: string;
  text?: string;
  key?: string;
  keys?: string[];
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  x?: number;
  y?: number;
  signal?: AbortSignal;
};

export type ComputerUseActionResult = {
  ok: boolean;
  action: ComputerUseActionType;
  verification: ActionVerification;
  detail: string;
  targetLabel?: string;
  targetElement?: {
    index?: number;
    role?: string;
    label: string;
    actionLabel?: string;
    bounds?: WindowBounds;
  };
  readBackValue?: string;
  gateDetected?: GateDetection;
  window?: WindowInfo;
  inspection?: WindowInspection;
  frame?: WindowCapture;
};

export type ComputerUseScopeMode = "allowlist" | "all_standard";
export type ComputerUseApprovalMode = "terminal_only" | "every_action";

export type ComputerUseConfig = {
  enabled: boolean;
  scopeMode: ComputerUseScopeMode;
  allowedApps: string[];
  approvalMode: ComputerUseApprovalMode;
};

export type ComputerUseSessionStatus =
  | "active"
  | "paused"
  | "takeover"
  | "waiting_approval"
  | "completed"
  | "stopped";

export type ComputerUseSessionControlAction =
  | "pause"
  | "takeover"
  | "resume"
  | "emergency_stop";

export type ComputerUseSessionSnapshot = {
  sessionId: string;
  runId?: string;
  taskId: string;
  appName: string;
  windowId?: string;
  windowTitle?: string;
  windowBounds?: WindowBounds;
  status: ComputerUseSessionStatus;
  lastAction?: string;
  verification?: ActionVerification;
  frameId?: string;
  frameUrl?: string;
  frameWidth?: number;
  frameHeight?: number;
  targetElement?: {
    index?: number;
    role?: string;
    label: string;
    actionLabel?: string;
    bounds?: WindowBounds;
  };
  recentActions?: Array<{
    id: string;
    label: string;
    detail?: string;
    verification?: string;
    status: "running" | "done" | "waiting_approval" | "error";
    at: number;
  }>;
  pendingProposalId?: string;
  gateDetected?: GateDetection;
  note?: string;
  updatedAt: string;
  createdAt: string;
  elementCount?: number;
};

export interface ComputerUseDriver {
  readonly name: "macos" | "windows" | "mock";
  checkPermissions(): Promise<ComputerUsePermissions>;
  openPermissionSettings(
    target: "accessibility" | "screenRecording",
  ): Promise<{ opened: boolean; note?: string }>;
  listWindows(opts?: {
    app?: string;
    signal?: AbortSignal;
  }): Promise<WindowInfo[]>;
  inspectWindow(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<WindowInspection>;
  captureWindowBinary(
    selector: WindowSelector & { signal?: AbortSignal },
  ): Promise<CapturedFrameBinary>;
  performAction(
    req: ComputerUseActionRequest,
  ): Promise<ComputerUseActionResult>;
}
