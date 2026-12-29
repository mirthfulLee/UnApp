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

export type ElementSource = "ax" | "ocr";

export type OcrMode = "auto" | "always" | "never";

export type OcrTextBlock = {
  text: string;
  confidence: number;
  bounds: WindowBounds;
};

export type OcrEngineName = "macos_vision" | "windows_winrt" | "mock" | "none";

export type OcrRecognitionResult = {
  engine: OcrEngineName;
  imageWidth: number;
  imageHeight: number;
  durationMs: number;
  blocks: OcrTextBlock[];
};

export type OcrRecognizeOptions = {
  languages?: string[];
  signal?: AbortSignal;
  windowContext?: {
    appName?: string;
    windowTitle?: string;
    bundleIdOrProcess?: string;
  };
};

export interface WindowOcrEngine {
  readonly name: OcrEngineName;
  recognizeFile(
    imagePath: string,
    opts?: OcrRecognizeOptions,
  ): Promise<OcrRecognitionResult>;
  recognizeBuffer(
    buffer: Buffer,
    mimeType: "image/png" | "image/svg+xml" | "image/jpeg" | "image/webp",
    opts?: OcrRecognizeOptions,
  ): Promise<OcrRecognitionResult>;
}

export type OcrFusionMeta = {
  mode: OcrMode;
  triggered: boolean;
  reason: string;
  engine?: OcrEngineName;
  durationMs?: number;
  rawOcrCount: number;
  fusedOcrCount: number;
  dedupedCount: number;
};

export type AppSkillStrategy =
  | "hybrid-ax-ocr"
  | "browser-bridge"
  | "native-api";

export type AppSkillMatchRule = {
  appNames: string[];
  bundleIds: string[];
  processNames: string[];
  domains: string[];
};

export type AppSkill = {
  id: string;
  title: string;
  match: AppSkillMatchRule;
  preferredStrategy: AppSkillStrategy;
  shortcuts: Record<string, string>;
  verificationInvariants: string[];
  confirmRequiredActions: string[];
  blockedActions: string[];
  body: string;
  sourcePath: string;
  origin: "builtin" | "user";
};

export type AppSkillMatchSummary = {
  id: string;
  title: string;
  preferredStrategy: AppSkillStrategy;
  matchedBy: string[];
  score: number;
  shortcuts: Record<string, string>;
  verificationInvariants: string[];
  confirmRequiredActions: string[];
  blockedActions: string[];
  guideSnippet?: string;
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
  source?: ElementSource;
  text?: string;
  confidence?: number;
  relativeBounds?: WindowBounds;
};

export type GateDetection = "captcha" | "password" | null;

export type WindowSelector = {
  app?: string;
  windowId?: string;
  windowIndex?: number;
  maxElements?: number;
  ocrMode?: OcrMode;
};

export type WindowInspection = {
  window: WindowInfo;
  elements: AccessibilityElement[];
  treeText: string;
  gateDetected: GateDetection;
  ocr?: OcrFusionMeta;
  matchedSkill?: AppSkillMatchSummary;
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
