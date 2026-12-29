import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AppSkillRegistry,
  assertOcrWindowAllowed,
  buildWindowsOcrPowerShellScript,
  buildWindowsOcrSpawnArgs,
  classifyComputerUseAction,
  ComputerUseController,
  convertVisionNormalizedRectToTopLeftPixels,
  createComputerUseMcpServer,
  DEFAULT_COMPUTER_USE_CONFIG,
  fuseAxAndOcrElements,
  LocalWindowOcrEngine,
  MACOS_VISION_OCR_SWIFT_SOURCE,
  MockComputerUseDriver,
  parseAppSkillMarkdown,
  parseOcrEngineOutput,
  readPngDimensions,
  scaleOcrBoundsToWindow,
  shouldTriggerAutoOcr,
  type CapturedFrameBinary,
  type ComputerUseActionRequest,
  type ComputerUseActionResult,
  type ComputerUseConfig,
  type ComputerUseDriver,
  type ComputerUsePermissions,
  type OcrRecognitionResult,
  type WindowInfo,
  type WindowInspection,
  type WindowOcrEngine,
  type WindowSelector,
} from "../bridge/computerUse/index.ts";
import { computeHighlightOverlayBox } from "../src/liveActivity.ts";
import { TaskRunnerError } from "../bridge/taskRunner.ts";

/**
 * Generates a real PNG image with crisp Chinese & English text at exact top-left pixel coordinates
 * using macOS AppKit via JXA (zero external dependencies).
 */
function generateSyntheticMixedTextPngMacos(
  outPath: string,
  width: number,
  height: number,
  items: Array<{ text: string; x: number; y: number; fontSize?: number }>,
): void {
  const jxa = `
ObjC.import("AppKit");
ObjC.import("Foundation");

const fh = $.NSFileHandle.fileHandleWithStandardInput;
const data = fh.readDataToEndOfFile;
const str = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
const cfg = JSON.parse(str);

const w = cfg.width;
const h = cfg.height;
const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
  null, w, h, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
);
const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
$.NSGraphicsContext.saveGraphicsState;
$.NSGraphicsContext.setCurrentContext(ctx);

$.NSColor.whiteColor.setFill;
$.NSBezierPath.fillRect($.NSMakeRect(0, 0, w, h));

for (const item of cfg.items) {
  const size = item.fontSize || 28;
  const font = $.NSFont.fontWithNameSize("PingFang SC", size) || $.NSFont.systemFontOfSize(size);
  const attrs = $.NSMutableDictionary.dictionary;
  attrs.setObjectForKey(font, $("NSFont"));
  attrs.setObjectForKey($.NSColor.blackColor, $("NSColor"));
  const nsText = $(item.text);
  // AppKit bitmap origin is bottom-left; convert desired top-left (x, y) to bottom-left draw origin
  const drawY = h - item.y - size - 4;
  nsText.drawAtPointWithAttributes($.NSMakePoint(item.x, drawY), attrs);
}

$.NSGraphicsContext.restoreGraphicsState;
const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
pngData.writeToFileAtomically(cfg.outPath, true);
JSON.stringify({ ok: true });
`.trim();

  const res = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
    input: JSON.stringify({ outPath, width, height, items }),
    encoding: "utf8",
    timeout: 15_000,
  });
  if (res.status !== 0) {
    throw new Error(
      `Failed to generate synthetic test PNG via AppKit JXA: ${res.stderr || res.stdout}`,
    );
  }
}

/**
 * Minimal 1x1 valid PNG buffer (for offline unit tests on non-darwin or mocked OCR paths).
 */
function makeMinimalPngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk length (13) + "IHDR"
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

class SparseSelfDrawnDriver implements ComputerUseDriver {
  readonly name = "mock" as const;
  readonly recordedActions: ComputerUseActionRequest[] = [];
  private readonly win: WindowInfo;
  private readonly elements: WindowInspection["elements"];
  private readonly frame: CapturedFrameBinary;

  constructor(opts: {
    window: WindowInfo;
    elements: WindowInspection["elements"];
    frame: CapturedFrameBinary;
  }) {
    this.win = opts.window;
    this.elements = opts.elements;
    this.frame = opts.frame;
  }

  async checkPermissions(): Promise<ComputerUsePermissions> {
    return {
      platform: "darwin",
      supported: true,
      accessibility: "granted",
      screenRecording: "granted",
    };
  }

  async openPermissionSettings(): Promise<{ opened: boolean }> {
    return { opened: true };
  }

  async listWindows(): Promise<WindowInfo[]> {
    return [{ ...this.win, bounds: { ...this.win.bounds } }];
  }

  async inspectWindow(): Promise<WindowInspection> {
    return {
      window: { ...this.win, bounds: { ...this.win.bounds } },
      elements: this.elements.map((e) => ({ ...e, actions: [...e.actions] })),
      treeText: `[Window ${this.win.windowId}] ${this.win.appName}`,
      gateDetected: null,
    };
  }

  async captureWindowBinary(): Promise<CapturedFrameBinary> {
    return this.frame;
  }

  async performAction(
    req: ComputerUseActionRequest,
  ): Promise<ComputerUseActionResult> {
    this.recordedActions.push(req);
    return {
      ok: true,
      action: req.action,
      verification:
        req.action === "click_xy" ? "unverified_synthetic" : "verified",
      detail: `Executed ${req.action}${req.x !== undefined ? ` at (${req.x},${req.y})` : ""}`,
      ...(req.elementLabel ? { targetLabel: req.elementLabel } : {}),
      window: { ...this.win, bounds: { ...this.win.bounds } },
    };
  }
}

test("Cross-platform OCR builders, Vision bottom-left -> top-left coordinate math & PNG IHDR reader", () => {
  // 1. Vision normalized bottom-left rect -> top-left pixel bounds
  const topBlock = convertVisionNormalizedRectToTopLeftPixels(
    { x: 0.1, y: 0.85, width: 0.25, height: 0.05 },
    1000,
    600,
  );
  // y_top = (1 - 0.85 - 0.05) * 600 = 0.10 * 600 = 60
  assert.deepEqual(topBlock, { x: 100, y: 60, width: 250, height: 30 });

  const bottomBlock = convertVisionNormalizedRectToTopLeftPixels(
    { x: 0.05, y: 0.05, width: 0.4, height: 0.1 },
    800,
    500,
  );
  // y_top = (1 - 0.05 - 0.10) * 500 = 0.85 * 500 = 425
  assert.deepEqual(bottomBlock, { x: 40, y: 425, width: 320, height: 50 });

  // 2. macOS Vision Swift source enables .accurate, language correction, zh-Hans & en-US
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes("VNRecognizeTextRequest"));
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes(".accurate"));
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes("usesLanguageCorrection = true"));
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes('"zh-Hans"'));
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes('"en-US"'));
  assert.ok(MACOS_VISION_OCR_SWIFT_SOURCE.includes("1.0 - box.origin.y - box.size.height"));

  // 3. Windows WinRT OCR PowerShell script uses Windows.Media.Ocr + stdin JSON
  const winArgs = buildWindowsOcrSpawnArgs();
  assert.equal(winArgs.command, "powershell.exe");
  assert.ok(winArgs.args.includes("-NoProfile"));
  assert.ok(winArgs.args.includes("-NonInteractive"));
  const winScript = buildWindowsOcrPowerShellScript();
  assert.ok(winScript.includes("Windows.Media.Ocr.OcrEngine"));
  assert.ok(winScript.includes("TryCreateFromLanguage"));
  assert.ok(winScript.includes("TryCreateFromUserProfileLanguages"));
  assert.ok(winScript.includes("BoundingRect"));
  assert.ok(winScript.includes("[Console]::In.ReadToEnd()"));

  // 4. OCR output parser handles valid & error JSON identically across macOS/Windows
  const parsed = parseOcrEngineOutput(
    JSON.stringify({
      ok: true,
      imageWidth: 900,
      imageHeight: 600,
      blocks: [
        {
          text: "文件传输助手",
          confidence: 0.9876,
          bounds: { x: 42.126, y: 218.5, width: 164.4, height: 32.1 },
        },
        {
          text: "   ",
          confidence: 0.9,
          bounds: { x: 10, y: 10, width: 20, height: 20 },
        },
      ],
    }),
    "windows_winrt",
    48.3,
  );
  assert.equal(parsed.engine, "windows_winrt");
  assert.equal(parsed.imageWidth, 900);
  assert.equal(parsed.imageHeight, 600);
  assert.equal(parsed.blocks.length, 1);
  assert.equal(parsed.blocks[0].text, "文件传输助手");
  assert.equal(parsed.blocks[0].confidence, 0.988);
  assert.deepEqual(parsed.blocks[0].bounds, {
    x: 42.13,
    y: 218.5,
    width: 164.4,
    height: 32.1,
  });

  assert.throws(
    () =>
      parseOcrEngineOutput(
        JSON.stringify({ ok: false, error: "Decode failed" }),
        "macos_vision",
        10,
      ),
    /Decode failed/,
  );

  // 5. PNG IHDR dimension reader
  const fakePng = makeMinimalPngBuffer(1760, 1240);
  assert.deepEqual(readPngDimensions(fakePng), { width: 1760, height: 1240 });
  assert.equal(readPngDimensions(Buffer.from("not a png")), null);
});

test(
  "Real macOS Vision OCR live smoke test: mixed Chinese & English synthetic PNG with exact top-left pixel bounds",
  { skip: process.platform !== "darwin" },
  async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "unapp-vision-smoke-"));
    const pngPath = join(tmpDir, "wechat-synthetic.png");
    try {
      const imgW = 900;
      const imgH = 600;
      generateSyntheticMixedTextPngMacos(pngPath, imgW, imgH, [
        { text: "微信搜索", x: 50, y: 50, fontSize: 30 },
        { text: "Search WeChat", x: 480, y: 50, fontSize: 30 },
        { text: "文件传输助手", x: 50, y: 240, fontSize: 30 },
        { text: "晚上七点聚餐 Dinner 7pm", x: 50, y: 440, fontSize: 30 },
      ]);

      const pngBuf = readFileSync(pngPath);
      assert.deepEqual(readPngDimensions(pngBuf), { width: imgW, height: imgH });

      const engine = new LocalWindowOcrEngine();
      // First invocation (compiles once into temp cache dir if needed, then runs)
      const res1 = await engine.recognizeFile(pngPath);
      assert.equal(res1.engine, "macos_vision");
      assert.equal(res1.imageWidth, imgW);
      assert.equal(res1.imageHeight, imgH);
      assert.ok(
        res1.blocks.length >= 4,
        `Expected >= 4 OCR blocks, got ${res1.blocks.length}: ${JSON.stringify(res1.blocks)}`,
      );

      // Warm cached invocation via recognizeBuffer (validates buffer temp-file lifecycle & warm speed)
      const res2 = await engine.recognizeBuffer(pngBuf, "image/png");
      assert.equal(res2.engine, "macos_vision");
      assert.equal(res2.imageWidth, imgW);
      assert.equal(res2.imageHeight, imgH);

      const findBlock = (needle: string) =>
        res2.blocks.find((b) =>
          b.text.replace(/\s+/g, "").toLowerCase().includes(needle.toLowerCase()),
        );

      const searchZh = findBlock("微信搜索");
      const searchEn = findBlock("SearchWeChat");
      const fileHelper = findBlock("文件传输助手");
      const dinner = findBlock("晚上七点聚餐");

      assert.ok(
        searchZh,
        `Missing "微信搜索" in OCR result: ${JSON.stringify(res2.blocks)}`,
      );
      assert.ok(
        searchEn,
        `Missing "Search WeChat" in OCR result: ${JSON.stringify(res2.blocks)}`,
      );
      assert.ok(
        fileHelper,
        `Missing "文件传输助手" in OCR result: ${JSON.stringify(res2.blocks)}`,
      );
      assert.ok(
        dinner,
        `Missing "晚上七点聚餐" in OCR result: ${JSON.stringify(res2.blocks)}`,
      );
      assert.ok(
        dinner.text.toLowerCase().includes("dinner") ||
          res2.blocks.some((b) => b.text.toLowerCase().includes("dinner")),
        `Expected English text "Dinner" to be recognized alongside Chinese`,
      );

      // Validate top-left origin pixel coordinates (proving Vision bottom-left Y-flip is exact!)
      assert.ok(
        searchZh.bounds.x >= 20 && searchZh.bounds.x <= 120,
        `Expected "微信搜索" x near 50, got ${searchZh.bounds.x}`,
      );
      assert.ok(
        searchZh.bounds.y >= 20 && searchZh.bounds.y <= 120,
        `Expected "微信搜索" y near 50 (top-left), got ${searchZh.bounds.y}`,
      );

      assert.ok(
        searchEn.bounds.x >= 440 && searchEn.bounds.x <= 560,
        `Expected "Search WeChat" x near 480, got ${searchEn.bounds.x}`,
      );
      assert.ok(
        searchEn.bounds.y >= 20 && searchEn.bounds.y <= 120,
        `Expected "Search WeChat" y near 50 (top-right), got ${searchEn.bounds.y}`,
      );

      assert.ok(
        fileHelper.bounds.y >= 200 && fileHelper.bounds.y <= 310,
        `Expected "文件传输助手" y near 240, got ${fileHelper.bounds.y}`,
      );

      assert.ok(
        dinner.bounds.y >= 400 && dinner.bounds.y <= 520,
        `Expected "晚上七点聚餐" y near 440, got ${dinner.bounds.y}`,
      );

      // Strict top-to-bottom ordering
      assert.ok(
        searchZh.bounds.y < fileHelper.bounds.y &&
          fileHelper.bounds.y < dinner.bounds.y,
        `Expected vertical order searchZh(${searchZh.bounds.y}) < fileHelper(${fileHelper.bounds.y}) < dinner(${dinner.bounds.y})`,
      );

      // Confidence sanity check
      assert.ok(fileHelper.confidence >= 0.5);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

test("OCR security redlines: immutable credential/keychain blacklist & password gate skip", async () => {
  const blacklisted = [
    { appName: "Keychain Access", bundleIdOrProcess: "com.apple.keychainaccess" },
    { appName: "钥匙串访问" },
    { appName: "1Password", bundleIdOrProcess: "com.1password.1password" },
    { appName: "Bitwarden" },
    { appName: "System Settings", windowTitle: "System Settings > Passwords" },
    { appName: "Terminal", windowTitle: "zsh — [sudo] password for user" },
  ];

  const engine = new LocalWindowOcrEngine();
  for (const ctx of blacklisted) {
    assert.throws(
      () => assertOcrWindowAllowed(ctx),
      /Blocked: OCR is forbidden/,
      `${ctx.appName} must be rejected by OCR guard`,
    );
    await assert.rejects(
      () =>
        engine.recognizeBuffer(makeMinimalPngBuffer(100, 100), "image/png", {
          windowContext: ctx,
        }),
      /Blocked: OCR is forbidden/,
    );
  }

  // Controller blocks inspectWindow(ocrMode: "always") on blacklisted apps even in all_standard mode
  let ocrCalls = 0;
  const spyOcr: WindowOcrEngine = {
    name: "mock",
    async recognizeFile() {
      ocrCalls += 1;
      return { engine: "mock", imageWidth: 100, imageHeight: 100, durationMs: 1, blocks: [] };
    },
    async recognizeBuffer() {
      ocrCalls += 1;
      return { engine: "mock", imageWidth: 100, imageHeight: 100, durationMs: 1, blocks: [] };
    },
  };
  const cfg: ComputerUseConfig = {
    enabled: true,
    scopeMode: "all_standard",
    allowedApps: [],
    approvalMode: "terminal_only",
  };
  const controller = new ComputerUseController({
    driver: new MockComputerUseDriver(),
    ocrEngine: spyOcr,
    getConfig: () => cfg,
  });

  try {
    await assert.rejects(
      () =>
        controller.inspectWindow({
          app: "Keychain Access",
          ocrMode: "always",
        }),
      (err: unknown) => err instanceof TaskRunnerError && err.status === 403,
    );
    assert.equal(ocrCalls, 0, "OCR must never run on blacklisted windows");

    // Password gate in AX tree skips OCR even when ocrMode === "always"
    const pwdDecision = shouldTriggerAutoOcr(
      [],
      {
        windowId: "w1",
        appName: "Safari",
        bundleIdOrProcess: "com.apple.Safari",
        title: "Sign in",
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        isFocused: true,
      },
      { ocrMode: "always", gateDetected: "password" },
    );
    assert.equal(pwdDecision.trigger, false);
    assert.equal(pwdDecision.reason, "skipped_password_gate");
  } finally {
    controller.dispose();
  }
});

test("Hybrid AX + OCR Snapshot Fusion: auto-trigger, dedup, Retina 2x scaling, semantic OCR click & ComputerUseViewport highlight", async () => {
  const wechatWin: WindowInfo = {
    windowId: "48210",
    appName: "WeChat",
    bundleIdOrProcess: "com.tencent.xinWeChat",
    title: "WeChat",
    bounds: { x: 140, y: 90, width: 880, height: 620 },
    isFocused: true,
  };

  // Simulate WeChat 4.x Mac: only window chrome + 1 generic container + 1 real AX button
  const sparseAxElements = [
    {
      index: 0,
      role: "AXCloseButton",
      label: "Close",
      actions: ["AXPress"],
      enabled: true,
      focused: false,
      bounds: { x: 152, y: 102, width: 14, height: 14 },
    },
    {
      index: 1,
      role: "AXGroup",
      label: "AXGroup",
      actions: [],
      enabled: true,
      focused: false,
      bounds: { x: 140, y: 90, width: 880, height: 620 },
    },
    {
      index: 2,
      role: "AXButton",
      label: "发送",
      actions: ["AXPress"],
      enabled: true,
      focused: false,
      bounds: { x: 910, y: 650, width: 80, height: 32 },
    },
  ];

  // Auto-trigger detects sparse content AX tree (only 1 meaningful content node < 4)
  const autoDecision = shouldTriggerAutoOcr(sparseAxElements, wechatWin, {
    ocrMode: "auto",
  });
  assert.equal(autoDecision.trigger, true);
  assert.equal(autoDecision.meaningfulAxCount, 1);

  const neverDecision = shouldTriggerAutoOcr(sparseAxElements, wechatWin, {
    ocrMode: "never",
  });
  assert.equal(neverDecision.trigger, false);

  // Retina 2x screenshot (1760x1240 PNG for 880x620 logical window)
  const retinaOcrBlocks = [
    // Overlaps existing AXButton "发送" (window-relative 770,560 80x32 -> Retina 1540,1120 160x64) -> MUST dedupe!
    {
      text: "发送",
      confidence: 0.99,
      bounds: { x: 1544, y: 1124, width: 152, height: 56 },
    },
    // New OCR nodes inside the large AXGroup container -> MUST NOT be swallowed!
    {
      text: "搜索",
      confidence: 0.97,
      bounds: { x: 120, y: 40, width: 160, height: 40 },
    },
    {
      text: "文件传输助手",
      confidence: 0.99,
      bounds: { x: 120, y: 200, width: 220, height: 44 },
    },
    {
      text: "晚上七点聚餐",
      confidence: 0.96,
      bounds: { x: 760, y: 460, width: 280, height: 48 },
    },
    // Low-confidence noise -> filtered out
    {
      text: "noise",
      confidence: 0.12,
      bounds: { x: 10, y: 10, width: 20, height: 20 },
    },
  ];

  // Verify Retina 2x coordinate scaling math directly
  const scaledFileHelper = scaleOcrBoundsToWindow(
    { x: 120, y: 200, width: 220, height: 44 },
    1760,
    1240,
    wechatWin.bounds,
  );
  assert.deepEqual(scaledFileHelper.relativeBounds, {
    x: 60,
    y: 100,
    width: 110,
    height: 22,
  });
  assert.deepEqual(scaledFileHelper.screenBounds, {
    x: 200,
    y: 190,
    width: 110,
    height: 22,
  });

  // Verify fusion dedup & ordering
  const fused = fuseAxAndOcrElements({
    window: wechatWin,
    axElements: sparseAxElements,
    ocrBlocks: retinaOcrBlocks,
    imageWidth: 1760,
    imageHeight: 1240,
  });
  assert.equal(fused.rawOcrCount, 5);
  assert.equal(fused.dedupedCount, 1, "Overlapping AXButton '发送' should be deduped");
  assert.equal(fused.fusedOcrCount, 3, "3 surviving OCR blocks fused");
  assert.equal(fused.elements.length, 6);

  const ocrEls = fused.elements.filter((e) => e.source === "ocr");
  assert.deepEqual(
    ocrEls.map((e) => e.text),
    ["搜索", "文件传输助手", "晚上七点聚餐"],
  );
  assert.equal(ocrEls[1].role, "ocr_text");
  assert.deepEqual(ocrEls[1].bounds, { x: 200, y: 190, width: 110, height: 22 });
  assert.deepEqual(ocrEls[1].relativeBounds, { x: 60, y: 100, width: 110, height: 22 });
  assert.ok(fused.treeText.includes('ocr_text "文件传输助手" [ocr conf=0.99'));

  // Verify ComputerUseViewport highlight overlay box maps OCR screen bounds cleanly to %
  const overlay = computeHighlightOverlayBox({
    targetBounds: ocrEls[1].bounds,
    windowBounds: wechatWin.bounds,
    frameWidth: 1760,
    frameHeight: 1240,
  });
  assert.ok(overlay);
  assert.ok(Math.abs(overlay.leftPct - (60 / 880) * 100) < 0.1);
  assert.ok(Math.abs(overlay.topPct - (100 / 620) * 100) < 0.1);

  // Full ComputerUseController integration: inspect -> fuse OCR + attach wechat-desktop skill -> click OCR element
  const sparseDriver = new SparseSelfDrawnDriver({
    window: wechatWin,
    elements: sparseAxElements,
    frame: {
      buffer: makeMinimalPngBuffer(1760, 1240),
      mimeType: "image/png",
      width: 880,
      height: 620,
    },
  });
  const mockOcrEngine: WindowOcrEngine = {
    name: "mock",
    async recognizeFile() {
      return {
        engine: "mock",
        imageWidth: 1760,
        imageHeight: 1240,
        durationMs: 28,
        blocks: retinaOcrBlocks,
      };
    },
    async recognizeBuffer(): Promise<OcrRecognitionResult> {
      return {
        engine: "mock",
        imageWidth: 1760,
        imageHeight: 1240,
        durationMs: 28,
        blocks: retinaOcrBlocks,
      };
    },
  };

  const controller = new ComputerUseController({
    driver: sparseDriver,
    ocrEngine: mockOcrEngine,
    getConfig: () => ({
      enabled: true,
      scopeMode: "allowlist",
      allowedApps: ["WeChat"],
      approvalMode: "terminal_only",
    }),
  });

  try {
    const inspected = await controller.inspectWindow({
      app: "WeChat",
      ocrMode: "auto",
      sessionId: "cu_sess_wechat_ocr",
    });
    assert.equal(inspected.inspection.ocr?.triggered, true);
    assert.equal(inspected.inspection.ocr?.fusedOcrCount, 3);
    assert.equal(inspected.inspection.matchedSkill?.id, "wechat-desktop");
    assert.equal(
      inspected.inspection.matchedSkill?.preferredStrategy,
      "hybrid-ax-ocr",
    );

    const fileHelperEl = inspected.inspection.elements.find(
      (e) => e.source === "ocr" && e.text === "文件传输助手",
    );
    assert.ok(fileHelperEl);

    // Clicking virtual OCR element dispatches click_xy at bounding box center & highlights OCR bounds in viewport!
    const clickRes = await controller.performAction({
      action: "click_element",
      app: "WeChat",
      elementIndex: fileHelperEl.index,
      elementLabel: "文件传输助手",
      sessionId: "cu_sess_wechat_ocr",
    });
    assert.equal(clickRes.ok, true);
    assert.equal(sparseDriver.recordedActions.length, 1);
    assert.equal(sparseDriver.recordedActions[0].action, "click_xy");
    assert.equal(sparseDriver.recordedActions[0].x, 200 + 55);
    assert.equal(sparseDriver.recordedActions[0].y, 190 + 11);
    assert.equal(clickRes.session.targetElement?.role, "ocr_text");
    assert.equal(clickRes.session.targetElement?.label, "文件传输助手");
    assert.deepEqual(clickRes.session.targetElement?.bounds, fileHelperEl.bounds);
  } finally {
    controller.dispose();
  }

  // OCR detecting a CAPTCHA inside a self-drawn window automatically triggers human takeover!
  const captchaDriver = new SparseSelfDrawnDriver({
    window: {
      ...wechatWin,
      windowId: "48211",
      title: "WeChat Login",
    },
    elements: [],
    frame: {
      buffer: makeMinimalPngBuffer(880, 620),
      mimeType: "image/png",
      width: 880,
      height: 620,
    },
  });
  const captchaOcr: WindowOcrEngine = {
    name: "mock",
    async recognizeFile() {
      return { engine: "mock", imageWidth: 880, imageHeight: 620, durationMs: 12, blocks: [] };
    },
    async recognizeBuffer() {
      return {
        engine: "mock",
        imageWidth: 880,
        imageHeight: 620,
        durationMs: 12,
        blocks: [
          {
            text: "请完成滑动验证以继续",
            confidence: 0.98,
            bounds: { x: 260, y: 240, width: 320, height: 36 },
          },
        ],
      };
    },
  };
  const captchaCtrl = new ComputerUseController({
    driver: captchaDriver,
    ocrEngine: captchaOcr,
    getConfig: () => ({
      enabled: true,
      scopeMode: "allowlist",
      allowedApps: ["WeChat"],
      approvalMode: "terminal_only",
    }),
  });
  try {
    const res = await captchaCtrl.inspectWindow({ app: "WeChat", ocrMode: "auto" });
    assert.equal(res.inspection.gateDetected, "captcha");
    assert.equal(res.session.status, "takeover");
  } finally {
    captchaCtrl.dispose();
  }
});

test("Declarative App Skills engine: built-in skills, frontmatter parsing, custom user extensions & MCP tool", async () => {
  // 1. Built-in skills load cleanly with zero parse errors
  const registry = new AppSkillRegistry({
    env: { ...process.env, UNAPP_DISABLE_HOME_SKILLS: "1" },
  });
  assert.deepEqual(registry.getLoadErrors(), []);
  const ids = registry.list().map((s) => s.id);
  assert.ok(ids.includes("wechat-desktop"));
  assert.ok(ids.includes("xiaohongshu-creator"));
  assert.ok(ids.includes("shopping-checkout-guard"));

  // 2. Match built-in WeChat skill by bundleId, Chinese appName, and Windows processName
  const wcByBundle = registry.match({ bundleId: "com.tencent.xinWeChat" });
  assert.equal(wcByBundle?.skill.id, "wechat-desktop");
  assert.equal(wcByBundle?.skill.preferredStrategy, "hybrid-ax-ocr");
  assert.ok(wcByBundle?.skill.shortcuts.focusSearch?.includes("Cmd+F"));
  assert.ok(
    wcByBundle?.skill.verificationInvariants.some((v) =>
      v.toLowerCase().includes("header") && v.toLowerCase().includes("ocr"),
    ),
  );
  assert.ok(wcByBundle?.skill.confirmRequiredActions.length! >= 3);
  assert.ok(wcByBundle?.skill.blockedActions.includes("enter_payment_password"));

  assert.equal(registry.match({ appName: "微信" })?.skill.id, "wechat-desktop");
  assert.equal(
    registry.match({ processName: "WeChat.exe" })?.skill.id,
    "wechat-desktop",
  );

  // 3. Match Xiaohongshu creator skill by URL, domain & Chinese name
  const xhsByUrl = registry.match({
    url: "https://creator.xiaohongshu.com/publish/publish",
  });
  assert.equal(xhsByUrl?.skill.id, "xiaohongshu-creator");
  assert.equal(xhsByUrl?.skill.preferredStrategy, "browser-bridge");
  assert.equal(registry.match({ appName: "小红书" })?.skill.id, "xiaohongshu-creator");

  // 4. Match Shopping checkout guard skill across multiple retail domains
  const jdMatch = registry.match({
    url: "https://item.jd.com/100012345.html",
  });
  assert.equal(jdMatch?.skill.id, "shopping-checkout-guard");
  assert.equal(jdMatch?.skill.preferredStrategy, "browser-bridge");
  assert.ok(jdMatch?.skill.blockedActions.includes("submit_order"));
  assert.ok(jdMatch?.skill.blockedActions.includes("enter_payment_password"));
  assert.equal(
    registry.match({ domain: "detail.tmall.com" })?.skill.id,
    "shopping-checkout-guard",
  );

  // 5. User custom skill directory dynamically adds new skills & overrides built-ins with zero engine changes!
  const customRoot = mkdtempSync(join(tmpdir(), "unapp-custom-skills-"));
  try {
    mkdirSync(join(customRoot, "acme-erp"), { recursive: true });
    writeFileSync(
      join(customRoot, "acme-erp", "SKILL.md"),
      `---
id: acme-erp
title: Acme Internal ERP
match:
  appNames: ["AcmeERP"]
  bundleIds: ["com.acme.erp"]
  processNames: ["AcmeERP.exe"]
  domains: ["erp.acme.internal"]
preferredStrategy: native-api
shortcuts:
  quickSearch: Cmd+K
verificationInvariants:
  - Verify invoice ID before approval
confirmRequiredActions:
  - approve_invoice
blockedActions:
  - wire_bank_transfer
---
# Acme ERP Guide
Always use read-only lookup before editing invoices.
`,
      "utf8",
    );

    // Invalid SKILL.md should be isolated in loadErrors without breaking other skills
    mkdirSync(join(customRoot, "broken-skill"), { recursive: true });
    writeFileSync(
      join(customRoot, "broken-skill", "SKILL.md"),
      "No frontmatter here",
      "utf8",
    );

    const extRegistry = new AppSkillRegistry({
      userDirs: [customRoot],
      env: { ...process.env, UNAPP_DISABLE_HOME_SKILLS: "1" },
    });
    assert.equal(extRegistry.getLoadErrors().length, 1);
    const customMatch = extRegistry.match({ domain: "erp.acme.internal" });
    assert.equal(customMatch?.skill.id, "acme-erp");
    assert.equal(customMatch?.skill.origin, "user");
    assert.equal(customMatch?.skill.preferredStrategy, "native-api");
    assert.equal(customMatch?.skill.shortcuts.quickSearch, "Cmd+K");
  } finally {
    rmSync(customRoot, { recursive: true, force: true });
  }

  // 6. Malformed frontmatter parser check
  assert.throws(
    () =>
      parseAppSkillMarkdown("---\nid: bad\npreferredStrategy: unknown\n---\nbody", {
        sourcePath: "bad/SKILL.md",
        origin: "user",
      }),
    /Invalid "preferredStrategy"/,
  );

  // 7. MCP tool `computer_use_match_skill` & `computer_inspect_window` expose matchedSkill
  const { server, controller } = createComputerUseMcpServer({
    driver: new MockComputerUseDriver(),
    skillRegistry: registry,
    getConfig: () => ({
      ...DEFAULT_COMPUTER_USE_CONFIG,
      enabled: true,
      allowedApps: ["WeChat", "Notes"],
    }),
  });
  try {
    const tools = (
      server as unknown as {
        _registeredTools?: Record<string, { handler: Function }>;
      }
    )._registeredTools;
    assert.ok(tools?.computer_use_match_skill, "Missing computer_use_match_skill MCP tool");

    const skillRes = await tools.computer_use_match_skill.handler(
      { appName: "WeChat" },
      { signal: new AbortController().signal },
    );
    assert.equal(skillRes.isError, undefined);
    assert.equal(skillRes.structuredContent.matched, true);
    assert.equal(skillRes.structuredContent.skill.id, "wechat-desktop");
    assert.ok(
      typeof skillRes.structuredContent.skill.body === "string" &&
        skillRes.structuredContent.skill.body.includes("ActionConfirmCard"),
    );

    const inspRes = await tools.computer_inspect_window.handler(
      { app: "WeChat", ocrMode: "never" },
      { signal: new AbortController().signal },
    );
    assert.equal(inspRes.isError, undefined);
    assert.equal(inspRes.structuredContent.matchedSkill.id, "wechat-desktop");
    assert.equal(inspRes.structuredContent.ocr.mode, "never");
    assert.equal(inspRes.structuredContent.ocr.triggered, false);

    // Tier 0 classification for computer_use.match_skill
    const verdict = classifyComputerUseAction(
      { toolName: "computer_use.match_skill", args: { appName: "WeChat" } },
      {
        enabled: true,
        scopeMode: "allowlist",
        allowedApps: ["WeChat"],
        approvalMode: "terminal_only",
      },
    );
    assert.equal(verdict?.tier, 0);
  } finally {
    controller.dispose();
  }
});
