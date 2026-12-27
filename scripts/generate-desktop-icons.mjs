#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const SOURCE_PNG = join(REPO_ROOT, "public", "app-icon-512.png");
const BUILD_DIR = join(REPO_ROOT, "desktop", "build");

const ICO_SIZES = [16, 32, 48, 64, 128, 256];

const ICONSET_ENTRIES = [
  { name: "icon_16x16.png", size: 16 },
  { name: "icon_16x16@2x.png", size: 32 },
  { name: "icon_32x32.png", size: 32 },
  { name: "icon_32x32@2x.png", size: 64 },
  { name: "icon_128x128.png", size: 128 },
  { name: "icon_128x128@2x.png", size: 256 },
  { name: "icon_256x256.png", size: 256 },
  { name: "icon_256x256@2x.png", size: 512 },
  { name: "icon_512x512.png", size: 512 },
  { name: "icon_512x512@2x.png", size: 1024 },
];

// ==================== Pure-Node Multi-Size PNG-in-ICO Encoder ====================

/**
 * Encodes one or more PNG buffers (with their square dimensions) into a valid
 * Windows multi-size `.ico` binary buffer with zero external dependencies.
 */
export function buildIcoBuffer(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("At least one PNG entry is required to build an ICO file.");
  }
  const count = entries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataStart = headerSize + count * dirEntrySize;

  let totalSize = dataStart;
  for (const entry of entries) {
    totalSize += entry.png.length;
  }

  const out = Buffer.alloc(totalSize);
  // ICONDIR header
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // image type: 1 = icon (.ICO)
  out.writeUInt16LE(count, 4);

  let offset = dataStart;
  for (let i = 0; i < count; i++) {
    const { size, png } = entries[i];
    const dirPos = headerSize + i * dirEntrySize;
    const dimByte = size >= 256 ? 0 : size;
    out.writeUInt8(dimByte, dirPos + 0); // width
    out.writeUInt8(dimByte, dirPos + 1); // height
    out.writeUInt8(0, dirPos + 2); // color palette count
    out.writeUInt8(0, dirPos + 3); // reserved
    out.writeUInt16LE(1, dirPos + 4); // color planes
    out.writeUInt16LE(32, dirPos + 6); // bits per pixel
    out.writeUInt32LE(png.length, dirPos + 8); // PNG payload size
    out.writeUInt32LE(offset, dirPos + 12); // PNG payload offset
    png.copy(out, offset);
    offset += png.length;
  }

  return out;
}

// ==================== Pure-Node PNG Encoder for Crisp macOS Tray Template ====================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Renders the UnApp dual-ribbon emblem (from public/app-icon.svg) as a crisp
 * anti-aliased monochrome black+alpha PNG suitable for macOS Menu Bar Template icons.
 */
export function renderTrayTemplatePng(size) {
  // Normalized coordinates (0..512) matching public/app-icon.svg ribbons
  const leftRibbon = [
    [76, 360],
    [232, 92],
    [278, 92],
    [318, 154],
    [176, 392],
    [102, 392],
  ];
  const rightAccent = [
    [244, 392],
    [352, 210],
    [444, 392],
  ];

  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling for razor-sharp anti-aliasing
  const totalSamples = ss * ss;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let coverage = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = ((px + (sx + 0.5) / ss) / size) * 512;
          const ny = ((py + (sy + 0.5) / ss) / size) * 512;
          if (pointInPolygon(nx, ny, leftRibbon)) {
            coverage += 1;
          } else if (pointInPolygon(nx, ny, rightAccent)) {
            coverage += 0.65; // subtle tonal distinction on template icon
          }
        }
      }
      const alpha = Math.min(255, Math.round((coverage / totalSamples) * 255));
      const idx = (py * size + px) * 4;
      rgba[idx + 0] = 0;
      rgba[idx + 1] = 0;
      rgba[idx + 2] = 0;
      rgba[idx + 3] = alpha;
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

// ==================== Main Generator ====================

function resizeWithSips(srcPath, destPath, size) {
  execFileSync("sips", ["-z", String(size), String(size), srcPath, "--out", destPath], {
    stdio: "ignore",
  });
}

function main() {
  if (!existsSync(SOURCE_PNG)) {
    throw new Error(`Missing source icon PNG: ${SOURCE_PNG}`);
  }
  mkdirSync(BUILD_DIR, { recursive: true });

  // 1. Copy master 512x512 PNG
  const masterPngPath = join(BUILD_DIR, "icon.png");
  copyFileSync(SOURCE_PNG, masterPngPath);

  // 2. Always regenerate crisp macOS Menu Bar Template icons (pure Node)
  writeFileSync(join(BUILD_DIR, "trayTemplate.png"), renderTrayTemplatePng(18));
  writeFileSync(join(BUILD_DIR, "trayTemplate@2x.png"), renderTrayTemplatePng(36));

  if (process.platform !== "darwin") {
    console.log(
      "[unapp:desktop-icons] Non-macOS host detected: updated trayTemplate PNGs and kept committed icon.icns / icon.ico.",
    );
    return;
  }

  const workDir = mkdtempSync(join(tmpdir(), "unapp-icons-"));
  try {
    const iconsetDir = join(workDir, "UnApp.iconset");
    mkdirSync(iconsetDir, { recursive: true });

    // Generate macOS .iconset and build icon.icns via iconutil
    const resizedCache = new Map();
    const getResizedPng = (size) => {
      if (resizedCache.has(size)) return resizedCache.get(size);
      const outPath = join(workDir, `icon-${size}.png`);
      if (size === 512) {
        copyFileSync(SOURCE_PNG, outPath);
      } else {
        resizeWithSips(SOURCE_PNG, outPath, size);
      }
      const buf = readFileSync(outPath);
      resizedCache.set(size, buf);
      return buf;
    };

    for (const entry of ICONSET_ENTRIES) {
      const buf = getResizedPng(entry.size);
      writeFileSync(join(iconsetDir, entry.name), buf);
    }

    const icnsPath = join(BUILD_DIR, "icon.icns");
    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath], {
      stdio: "inherit",
    });

    // Build Windows multi-size .ico (16, 32, 48, 64, 128, 256)
    const icoEntries = ICO_SIZES.map((size) => ({
      size,
      png: getResizedPng(size),
    }));
    const icoBuffer = buildIcoBuffer(icoEntries);
    const icoPath = join(BUILD_DIR, "icon.ico");
    writeFileSync(icoPath, icoBuffer);

    // Build color Windows/Linux tray icon (32x32)
    writeFileSync(join(BUILD_DIR, "tray.png"), getResizedPng(32));

    console.log(
      `[unapp:desktop-icons] Generated icon.icns, icon.ico (${ICO_SIZES.join("/")}), icon.png, tray.png, trayTemplate.png`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(
      `[unapp:desktop-icons] failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
