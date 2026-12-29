import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isHardBlacklistedApp } from "./guards.ts";
import type {
  OcrEngineName,
  OcrRecognitionResult,
  OcrRecognizeOptions,
  OcrTextBlock,
  WindowBounds,
  WindowOcrEngine,
} from "./types.ts";

export const DEFAULT_OCR_LANGUAGES: readonly string[] = Object.freeze([
  "zh-Hans",
  "en-US",
]);

const DEFAULT_OCR_TIMEOUT_MS = 10_000;
const DEFAULT_SWIFT_COMPILE_TIMEOUT_MS = 30_000;

/**
 * Pure macOS Vision.framework OCR helper (zero external dependencies).
 * Uses VNRecognizeTextRequest with .accurate recognition level, language correction,
 * and zh-Hans + en-US recognition languages. Converts bottom-left normalized Vision
 * boundingBox rects into top-left origin pixel coordinates matching PNG dimensions.
 */
export const MACOS_VISION_OCR_SWIFT_SOURCE = `
import Foundation
import Vision
import ImageIO
import CoreGraphics

struct OcrInput: Decodable {
    let imagePath: String
    let languages: [String]?
}

struct OcrRect: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct OcrBlock: Encodable {
    let text: String
    let confidence: Double
    let bounds: OcrRect
}

struct OcrOutput: Encodable {
    let ok: Bool
    let imageWidth: Int
    let imageHeight: Int
    let blocks: [OcrBlock]
    let error: String?
}

func emitAndExit(_ output: OcrOutput, code: Int32 = 0) -> Never {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(output),
       let str = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((str + "\\n").utf8))
    }
    exit(code)
}

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
let input: OcrInput
if !stdinData.isEmpty, let decoded = try? JSONDecoder().decode(OcrInput.self, from: stdinData) {
    input = decoded
} else if CommandLine.arguments.count >= 2 {
    input = OcrInput(imagePath: CommandLine.arguments[1], languages: nil)
} else {
    emitAndExit(OcrOutput(ok: false, imageWidth: 0, imageHeight: 0, blocks: [], error: "Missing imagePath input"), code: 1)
}

let fileUrl = URL(fileURLWithPath: input.imagePath)
guard let source = CGImageSourceCreateWithURL(fileUrl as CFURL, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    emitAndExit(OcrOutput(ok: false, imageWidth: 0, imageHeight: 0, blocks: [], error: "Unable to decode image at path"), code: 1)
}

let imgW = cgImage.width
let imgH = cgImage.height

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
let langs = (input.languages?.isEmpty == false) ? input.languages! : ["zh-Hans", "en-US"]
request.recognitionLanguages = langs

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    emitAndExit(OcrOutput(ok: false, imageWidth: imgW, imageHeight: imgH, blocks: [], error: error.localizedDescription), code: 1)
}

let observations = request.results ?? []
var blocks: [OcrBlock] = []
blocks.reserveCapacity(observations.count)

let wD = Double(imgW)
let hD = Double(imgH)

for obs in observations {
    guard let candidate = obs.topCandidates(1).first else { continue }
    let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { continue }
    let box = obs.boundingBox
    let x = max(0.0, min(wD, box.origin.x * wD))
    let y = max(0.0, min(hD, (1.0 - box.origin.y - box.size.height) * hD))
    let width = max(0.0, min(wD - x, box.size.width * wD))
    let height = max(0.0, min(hD - y, box.size.height * hD))
    blocks.append(OcrBlock(
        text: text,
        confidence: Double(candidate.confidence),
        bounds: OcrRect(
            x: (x * 100.0).rounded() / 100.0,
            y: (y * 100.0).rounded() / 100.0,
            width: (width * 100.0).rounded() / 100.0,
            height: (height * 100.0).rounded() / 100.0
        )
    ))
}

emitAndExit(OcrOutput(ok: true, imageWidth: imgW, imageHeight: imgH, blocks: blocks, error: nil), code: 0)
`.trim();

/**
 * Converts a macOS Vision normalized CGRect (origin at bottom-left, range 0..1)
 * into top-left origin pixel coordinates matching window screenshots and ComputerUseViewport.
 */
export function convertVisionNormalizedRectToTopLeftPixels(
  visionBox: { x: number; y: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
): WindowBounds {
  const safeW = Math.max(0, imageWidth);
  const safeH = Math.max(0, imageHeight);
  if (safeW === 0 || safeH === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const x = Math.max(0, Math.min(safeW, visionBox.x * safeW));
  const y = Math.max(
    0,
    Math.min(safeH, (1 - visionBox.y - visionBox.height) * safeH),
  );
  const width = Math.max(0, Math.min(safeW - x, visionBox.width * safeW));
  const height = Math.max(0, Math.min(safeH - y, visionBox.height * safeH));
  return {
    x: round2(x),
    y: round2(y),
    width: round2(width),
    height: round2(height),
  };
}

/**
 * Reads exact pixel dimensions from a PNG buffer's IHDR chunk without external deps.
 */
export function readPngDimensions(
  buffer: Buffer,
): { width: number; height: number } | null {
  if (buffer.byteLength < 24) return null;
  // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47 ||
    buffer[4] !== 0x0d ||
    buffer[5] !== 0x0a ||
    buffer[6] !== 0x1a ||
    buffer[7] !== 0x0a
  ) {
    return null;
  }
  // IHDR chunk tag at bytes 12..15
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * Enforces Computer Use immutable credential & security blacklist for OCR.
 * OCR MUST NEVER run on Keychain, 1Password, OS auth prompts, System Settings > Passwords,
 * or sudo password terminals, even when invoked directly.
 */
export function assertOcrWindowAllowed(windowContext?: {
  appName?: string;
  windowTitle?: string;
  bundleIdOrProcess?: string;
}): void {
  if (!windowContext) return;
  if (
    isHardBlacklistedApp(
      windowContext.appName,
      windowContext.windowTitle,
      windowContext.bundleIdOrProcess,
    )
  ) {
    throw new Error(
      `Blocked: OCR is forbidden for "${windowContext.appName || windowContext.windowTitle || "target"}" (immutable credential & security blacklist).`,
    );
  }
}

export function buildOcrStdinPayload(
  imagePath: string,
  languages?: readonly string[],
): string {
  const langs =
    languages && languages.length > 0
      ? [...languages]
      : [...DEFAULT_OCR_LANGUAGES];
  return JSON.stringify({
    imagePath,
    languages: langs,
  });
}

/**
 * Windows native WinRT OCR PowerShell script (`Windows.Media.Ocr.OcrEngine`).
 * Reads UTF-8 JSON `{ imagePath, languages }` strictly from stdin and emits
 * `{ ok, imageWidth, imageHeight, blocks: [{ text, confidence, bounds }] }`.
 */
export function buildWindowsOcrPowerShellScript(): string {
  return `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
[void][Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function Await-WinRt($winRtTask, $resultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($winRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$rawInput = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($rawInput)) {
  (@{ ok = $false; imageWidth = 0; imageHeight = 0; blocks = @(); error = "Missing stdin JSON" } | ConvertTo-Json -Compress)
  exit 1
}
$req = $rawInput | ConvertFrom-Json
$imagePath = [string]$req.imagePath
if (-not (Test-Path -LiteralPath $imagePath)) {
  (@{ ok = $false; imageWidth = 0; imageHeight = 0; blocks = @(); error = "Image path not found" } | ConvertTo-Json -Compress)
  exit 1
}

$storageFile = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
$stream = Await-WinRt ($storageFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$engine = $null
if ($req.languages) {
  foreach ($langTag in $req.languages) {
    try {
      $candidateLang = New-Object Windows.Globalization.Language([string]$langTag)
      $tryEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($candidateLang)
      if ($null -ne $tryEngine) { $engine = $tryEngine; break }
    } catch {}
  }
}
if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if ($null -eq $engine) {
  (@{ ok = $false; imageWidth = [int]$bitmap.PixelWidth; imageHeight = [int]$bitmap.PixelHeight; blocks = @(); error = "No Windows.Media.Ocr language pack available" } | ConvertTo-Json -Compress)
  exit 1
}

$ocrResult = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$blocks = @()
foreach ($line in $ocrResult.Lines) {
  $text = ([string]$line.Text).Trim()
  if ([string]::IsNullOrWhiteSpace($text)) { continue }
  $minX = [double]::PositiveInfinity
  $minY = [double]::PositiveInfinity
  $maxX = 0.0
  $maxY = 0.0
  foreach ($word in $line.Words) {
    $r = $word.BoundingRect
    if ($r.X -lt $minX) { $minX = $r.X }
    if ($r.Y -lt $minY) { $minY = $r.Y }
    if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
    if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
  }
  if ([double]::IsInfinity($minX)) { continue }
  $blocks += [ordered]@{
    text = $text
    confidence = 0.95
    bounds = [ordered]@{
      x = [Math]::Round($minX, 2)
      y = [Math]::Round($minY, 2)
      width = [Math]::Round([Math]::Max(0.0, $maxX - $minX), 2)
      height = [Math]::Round([Math]::Max(0.0, $maxY - $minY), 2)
    }
  }
}

(@{
  ok = $true
  imageWidth = [int]$bitmap.PixelWidth
  imageHeight = [int]$bitmap.PixelHeight
  blocks = $blocks
} | ConvertTo-Json -Depth 6 -Compress)
`.trim();
}

export function buildWindowsOcrSpawnArgs(): {
  command: string;
  args: string[];
} {
  return {
    command: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      buildWindowsOcrPowerShellScript(),
    ],
  };
}

export function parseOcrEngineOutput(
  rawStdout: string,
  engine: OcrEngineName,
  durationMs: number,
): OcrRecognitionResult {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    throw new Error(`OCR engine (${engine}) returned empty stdout.`);
  }
  const parsed = JSON.parse(trimmed) as {
    ok?: boolean;
    error?: string | null;
    imageWidth?: number;
    imageHeight?: number;
    blocks?: Array<{
      text?: unknown;
      confidence?: unknown;
      bounds?: {
        x?: unknown;
        y?: unknown;
        width?: unknown;
        height?: unknown;
      };
    }>;
  };
  if (parsed.ok === false) {
    throw new Error(parsed.error || `OCR engine (${engine}) failed.`);
  }
  const rawBlocks = Array.isArray(parsed.blocks) ? parsed.blocks : [];
  const blocks: OcrTextBlock[] = [];
  for (const item of rawBlocks) {
    const text = typeof item.text === "string" ? item.text.trim() : "";
    if (!text || !item.bounds) continue;
    const x = Number(item.bounds.x);
    const y = Number(item.bounds.y);
    const width = Number(item.bounds.width);
    const height = Number(item.bounds.height);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }
    const rawConf = Number(item.confidence);
    const confidence = Number.isFinite(rawConf)
      ? Math.max(0, Math.min(1, Math.round(rawConf * 1000) / 1000))
      : 0.9;
    blocks.push({
      text,
      confidence,
      bounds: {
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        width: Math.round(width * 100) / 100,
        height: Math.round(height * 100) / 100,
      },
    });
  }
  return {
    engine,
    imageWidth: Math.max(0, Math.round(Number(parsed.imageWidth) || 0)),
    imageHeight: Math.max(0, Math.round(Number(parsed.imageHeight) || 0)),
    durationMs: Math.max(0, Math.round(durationMs)),
    blocks,
  };
}

function runCommandWithStdin(
  cmd: string,
  args: string[],
  opts: {
    stdin?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    windowsHide?: boolean;
  } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      ...(opts.windowsHide ? { windowsHide: true } : {}),
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error, code = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) rejectPromise(err);
      else resolvePromise({ stdout, stderr, code });
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error("OCR command aborted."));
    };
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(new Error(`OCR command "${cmd}" timed out.`));
    }, opts.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS);
    timer.unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.once("error", (err) => finish(err));
    child.once("close", (code) => finish(undefined, code ?? 1));

    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin, "utf8");
    }
    child.stdin.end();
  });
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function getMacosVisionOcrCachePath(
  env: NodeJS.ProcessEnv = process.env,
): { cacheDir: string; binaryPath: string; sourceHash: string } {
  const sourceHash = createHash("sha256")
    .update(MACOS_VISION_OCR_SWIFT_SOURCE)
    .digest("hex")
    .slice(0, 16);
  const cacheDir =
    env.UNAPP_OCR_CACHE_DIR?.trim() || join(tmpdir(), "unapp-vision-ocr-cache");
  const binaryPath = join(cacheDir, `unapp-vision-ocr-${sourceHash}`);
  return { cacheDir, binaryPath, sourceHash };
}

const inFlightCompilations = new Map<string, Promise<string>>();

async function resolveMacosSwiftToolchain(signal?: AbortSignal): Promise<{
  swiftc: string;
  sdkPath?: string;
}> {
  // Check xcode-select first so invoking xcrun/swiftc never triggers an OS install popup
  const sel = await runCommandWithStdin("/usr/bin/xcode-select", ["-p"], {
    timeoutMs: 2500,
    signal,
  }).catch(() => ({ stdout: "", stderr: "", code: 1 }));
  const devDir = sel.code === 0 ? sel.stdout.trim() : "";
  if (!devDir) {
    throw new Error(
      "Swift compiler not found for macOS Vision OCR (install Xcode Command Line Tools).",
    );
  }

  let swiftc = "";
  let sdkPath: string | undefined;
  if (isExecutableFile("/usr/bin/xcrun")) {
    const [foundSwiftc, foundSdk] = await Promise.all([
      runCommandWithStdin("/usr/bin/xcrun", ["--find", "swiftc"], {
        timeoutMs: 2500,
        signal,
      }).catch(() => ({ stdout: "", stderr: "", code: 1 })),
      runCommandWithStdin("/usr/bin/xcrun", ["--show-sdk-path"], {
        timeoutMs: 2500,
        signal,
      }).catch(() => ({ stdout: "", stderr: "", code: 1 })),
    ]);
    if (foundSwiftc.code === 0 && isExecutableFile(foundSwiftc.stdout.trim())) {
      swiftc = foundSwiftc.stdout.trim();
    }
    if (foundSdk.code === 0 && foundSdk.stdout.trim()) {
      sdkPath = foundSdk.stdout.trim();
    }
  }

  if (!swiftc) {
    const candidates = [
      join(devDir, "Toolchains", "XcodeDefault.xctoolchain", "usr", "bin", "swiftc"),
      join(devDir, "usr", "bin", "swiftc"),
      "/Library/Developer/CommandLineTools/usr/bin/swiftc",
      "/usr/bin/swiftc",
    ];
    for (const candidate of candidates) {
      if (isExecutableFile(candidate)) {
        swiftc = candidate;
        break;
      }
    }
  }

  if (!swiftc) {
    throw new Error(
      "Swift compiler not found for macOS Vision OCR (install Xcode Command Line Tools).",
    );
  }
  return { swiftc, ...(sdkPath ? { sdkPath } : {}) };
}

/**
 * Ensures the lightweight macOS Vision OCR Swift binary is compiled once and cached
 * under the user's temporary/cache directory (never committed into git).
 */
export async function ensureMacosVisionOcrBinary(opts?: {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error("macOS Vision OCR binary is only supported on darwin.");
  }
  const { cacheDir, binaryPath } = getMacosVisionOcrCachePath(opts?.env);
  if (isExecutableFile(binaryPath)) {
    return binaryPath;
  }

  const existing = inFlightCompilations.get(binaryPath);
  if (existing) {
    return await existing;
  }

  const compileTask = (async () => {
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    if (isExecutableFile(binaryPath)) return binaryPath;

    const { swiftc, sdkPath } = await resolveMacosSwiftToolchain(opts?.signal);
    const nonce = `${process.pid}-${randomBytes(4).toString("hex")}`;
    const srcPath = join(cacheDir, `vision-ocr-${nonce}.swift`);
    const tmpBinPath = join(cacheDir, `vision-ocr-${nonce}.bin`);
    try {
      writeFileSync(srcPath, MACOS_VISION_OCR_SWIFT_SOURCE + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      const compileArgs = [
        "-O",
        "-suppress-warnings",
        ...(sdkPath ? ["-sdk", sdkPath] : []),
        srcPath,
        "-o",
        tmpBinPath,
      ];
      const res = await runCommandWithStdin(swiftc, compileArgs, {
        timeoutMs: DEFAULT_SWIFT_COMPILE_TIMEOUT_MS,
        signal: opts?.signal,
      });
      if (res.code !== 0) {
        throw new Error(
          res.stderr.trim() || "Failed to compile macOS Vision OCR helper.",
        );
      }
      chmodSync(tmpBinPath, 0o755);
      renameSync(tmpBinPath, binaryPath);
      return binaryPath;
    } finally {
      rmSync(srcPath, { force: true });
      rmSync(tmpBinPath, { force: true });
    }
  })();

  inFlightCompilations.set(binaryPath, compileTask);
  try {
    return await compileTask;
  } finally {
    inFlightCompilations.delete(binaryPath);
  }
}

export class LocalWindowOcrEngine implements WindowOcrEngine {
  readonly name: OcrEngineName;
  private readonly env: NodeJS.ProcessEnv;

  constructor(opts?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }) {
    this.env = opts?.env ?? process.env;
    const plat = opts?.platform ?? process.platform;
    this.name =
      plat === "darwin"
        ? "macos_vision"
        : plat === "win32"
          ? "windows_winrt"
          : "none";
  }

  async recognizeFile(
    imagePath: string,
    opts?: OcrRecognizeOptions,
  ): Promise<OcrRecognitionResult> {
    assertOcrWindowAllowed(opts?.windowContext);
    const stdinPayload = buildOcrStdinPayload(imagePath, opts?.languages);

    if (this.name === "macos_vision") {
      const binPath = await ensureMacosVisionOcrBinary({
        env: this.env,
        signal: opts?.signal,
      });
      const startedAt = performance.now();
      const res = await runCommandWithStdin(binPath, [], {
        stdin: stdinPayload,
        timeoutMs: DEFAULT_OCR_TIMEOUT_MS,
        signal: opts?.signal,
      });
      const durationMs = performance.now() - startedAt;
      if (res.code !== 0 && !res.stdout.trim()) {
        throw new Error(res.stderr.trim() || "macOS Vision OCR execution failed.");
      }
      return parseOcrEngineOutput(res.stdout, "macos_vision", durationMs);
    }

    if (this.name === "windows_winrt") {
      const spec = buildWindowsOcrSpawnArgs();
      const startedAt = performance.now();
      const res = await runCommandWithStdin(spec.command, spec.args, {
        stdin: stdinPayload,
        timeoutMs: DEFAULT_OCR_TIMEOUT_MS,
        signal: opts?.signal,
        windowsHide: true,
      });
      const durationMs = performance.now() - startedAt;
      if (res.code !== 0 && !res.stdout.trim()) {
        throw new Error(
          res.stderr.trim() || "Windows.Media.Ocr execution failed.",
        );
      }
      return parseOcrEngineOutput(res.stdout, "windows_winrt", durationMs);
    }

    return {
      engine: "none",
      imageWidth: 0,
      imageHeight: 0,
      durationMs: 0,
      blocks: [],
    };
  }

  async recognizeBuffer(
    buffer: Buffer,
    mimeType: "image/png" | "image/svg+xml" | "image/jpeg" | "image/webp",
    opts?: OcrRecognizeOptions,
  ): Promise<OcrRecognitionResult> {
    assertOcrWindowAllowed(opts?.windowContext);
    if (this.name === "none" || mimeType === "image/svg+xml") {
      return {
        engine: this.name,
        imageWidth: 0,
        imageHeight: 0,
        durationMs: 0,
        blocks: [],
      };
    }
    const ext =
      mimeType === "image/jpeg"
        ? "jpg"
        : mimeType === "image/webp"
          ? "webp"
          : "png";
    const tmpDir = mkdtempSync(join(tmpdir(), "unapp-cu-ocr-"));
    const imgPath = join(tmpDir, `frame.${ext}`);
    try {
      writeFileSync(imgPath, buffer, { mode: 0o600 });
      return await this.recognizeFile(imgPath, opts);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
