/**
 * Pure local, zero-dependency ISO/IEC 18004 QR Code encoder & SVG renderer.
 * Supports Byte mode across QR Versions 1..10 with Error Correction Level M
 * (up to 213 UTF-8 bytes — plenty for LAN/Tailscale companion pairing URLs).
 */

export type QrMatrix = {
  version: number;
  size: number;
  modules: boolean[][];
};

type EcSpec = {
  version: number;
  totalDataBytes: number;
  ecBytesPerBlock: number;
  group1Blocks: number;
  group1DataBytes: number;
  group2Blocks: number;
  group2DataBytes: number;
};

// ISO/IEC 18004 Table 9 — Error Correction Level M (Versions 1..10)
const EC_SPECS_M: readonly EcSpec[] = [
  { version: 1, totalDataBytes: 16, ecBytesPerBlock: 10, group1Blocks: 1, group1DataBytes: 16, group2Blocks: 0, group2DataBytes: 0 },
  { version: 2, totalDataBytes: 28, ecBytesPerBlock: 16, group1Blocks: 1, group1DataBytes: 28, group2Blocks: 0, group2DataBytes: 0 },
  { version: 3, totalDataBytes: 44, ecBytesPerBlock: 26, group1Blocks: 1, group1DataBytes: 44, group2Blocks: 0, group2DataBytes: 0 },
  { version: 4, totalDataBytes: 64, ecBytesPerBlock: 18, group1Blocks: 2, group1DataBytes: 32, group2Blocks: 0, group2DataBytes: 0 },
  { version: 5, totalDataBytes: 86, ecBytesPerBlock: 24, group1Blocks: 2, group1DataBytes: 43, group2Blocks: 0, group2DataBytes: 0 },
  { version: 6, totalDataBytes: 108, ecBytesPerBlock: 16, group1Blocks: 4, group1DataBytes: 27, group2Blocks: 0, group2DataBytes: 0 },
  { version: 7, totalDataBytes: 124, ecBytesPerBlock: 18, group1Blocks: 4, group1DataBytes: 31, group2Blocks: 0, group2DataBytes: 0 },
  { version: 8, totalDataBytes: 154, ecBytesPerBlock: 22, group1Blocks: 2, group1DataBytes: 38, group2Blocks: 2, group2DataBytes: 39 },
  { version: 9, totalDataBytes: 182, ecBytesPerBlock: 22, group1Blocks: 3, group1DataBytes: 36, group2Blocks: 2, group2DataBytes: 37 },
  { version: 10, totalDataBytes: 216, ecBytesPerBlock: 26, group1Blocks: 4, group1DataBytes: 43, group2Blocks: 1, group2DataBytes: 44 },
];

// Alignment pattern center coordinates per version (1..10)
const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [], // unused index 0
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

function selectSpec(byteLen: number): EcSpec {
  for (const spec of EC_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= spec.totalDataBytes * 8) {
      return spec;
    }
  }
  throw new Error("QR payload exceeds supported length (max 213 bytes).");
}

function buildDataCodewords(bytes: Uint8Array, spec: EcSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  const countBits = spec.version <= 9 ? 8 : 16;
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = spec.totalDataBytes * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.totalDataBytes);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    codewords[idx++] = byte;
  }

  let padToggle = 0;
  while (idx < spec.totalDataBytes) {
    codewords[idx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return codewords;
}

function interleaveBlocks(dataCodewords: Uint8Array, spec: EcSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group1DataBytes);
    offset += spec.group1DataBytes;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecBytesPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group2DataBytes);
    offset += spec.group2DataBytes;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecBytesPerBlock));
  }

  const totalBlocks = dataBlocks.length;
  const maxDataLen = Math.max(spec.group1DataBytes, spec.group2DataBytes);
  const out: number[] = [];

  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.ecBytesPerBlock; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      out.push(ecBlocks[b][i]);
    }
  }

  return new Uint8Array(out);
}

function computeFormatBits(mask: number): number {
  // EC Level M = 0b00
  const data = (0b00 << 3) | (mask & 0x7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function buildBaseMatrix(version: number): {
  size: number;
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const size = 17 + 4 * version;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Finder patterns (7x7) + 1-module white separator
  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const dark = dist !== 2 && dist !== 4;
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  for (const r of centers) {
    for (const c of centers) {
      // Skip areas overlapping the three finder patterns
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(r + dy, c + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info modules
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  // Dark module at (4 * version + 9, 8)
  setFunc(4 * version + 9, 8, true);

  // Version info for version >= 7
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { size, modules, isFunction };
}

function placeDataBits(
  modules: boolean[][],
  isFunction: boolean[][],
  codewords: Uint8Array,
): void {
  const size = modules.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (isFunction[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byteVal = codewords[bitIndex >>> 3];
          dark = ((byteVal >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function writeFormatInfo(modules: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = computeFormatBits(mask);
  const bitAt = (i: number) => ((bits >>> i) & 1) === 1;

  // Top-left copy
  for (let i = 0; i <= 5; i += 1) modules[i][8] = bitAt(i);
  modules[7][8] = bitAt(6);
  modules[8][8] = bitAt(7);
  modules[8][7] = bitAt(8);
  for (let i = 9; i < 15; i += 1) modules[8][14 - i] = bitAt(i);

  // Split bottom-left & top-right copy
  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bitAt(i);
  for (let i = 8; i < 15; i += 1) modules[size - 15 + i][8] = bitAt(i);
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row/col
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const isPatternA = (arr: boolean[], i: number) =>
    arr[i] &&
    !arr[i + 1] &&
    arr[i + 2] &&
    arr[i + 3] &&
    arr[i + 4] &&
    !arr[i + 5] &&
    arr[i + 6] &&
    !arr[i + 7] &&
    !arr[i + 8] &&
    !arr[i + 9] &&
    !arr[i + 10];
  const isPatternB = (arr: boolean[], i: number) =>
    !arr[i] &&
    !arr[i + 1] &&
    !arr[i + 2] &&
    !arr[i + 3] &&
    arr[i + 4] &&
    !arr[i + 5] &&
    arr[i + 6] &&
    arr[i + 7] &&
    arr[i + 8] &&
    !arr[i + 9] &&
    arr[i + 10];

  for (let r = 0; r < size; r += 1) {
    const row = modules[r];
    for (let c = 0; c <= size - 11; c += 1) {
      if (isPatternA(row, c) || isPatternB(row, c)) penalty += 40;
    }
  }
  const col = new Array<boolean>(size);
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) col[r] = modules[r][c];
    for (let r = 0; r <= size - 11; r += 1) {
      if (isPatternA(col, r) || isPatternB(col, r)) penalty += 40;
    }
  }

  // Rule 4: Dark/light balance
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): QrMatrix {
  if (!text) {
    throw new Error("QR payload must not be empty.");
  }
  const utf8 = new TextEncoder().encode(text);
  const spec = selectSpec(utf8.length);
  const dataCodewords = buildDataCodewords(utf8, spec);
  const finalCodewords = interleaveBlocks(dataCodewords, spec);

  const { size, modules: unmasked, isFunction } = buildBaseMatrix(spec.version);
  placeDataBits(unmasked, isFunction, finalCodewords);

  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules: boolean[][] = unmasked;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = unmasked.map((row, r) =>
      row.map((val, c) =>
        isFunction[r][c] ? val : maskCondition(mask, r, c) ? !val : val,
      ),
    );
    writeFormatInfo(candidate, mask);
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    modules: bestModules,
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Renders a crisp, compact, zero-dependency inline SVG QR code with a 4-module quiet zone.
 */
export function renderQrSvg(
  text: string,
  opts: {
    quietZone?: number;
    darkColor?: string;
    lightColor?: string;
    label?: string;
  } = {},
): string {
  const { size, modules } = encodeQrMatrix(text);
  const margin = Math.max(2, Math.min(8, opts.quietZone ?? 4));
  const dark = opts.darkColor ?? "#0f241f";
  const light = opts.lightColor ?? "#ffffff";
  const viewSize = size + margin * 2;
  const label = escapeXmlAttr(opts.label ?? "QR code for mobile pairing");

  const segments: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const row = modules[r];
    let c = 0;
    while (c < size) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && row[c]) c += 1;
      const runLen = c - start;
      segments.push(`M${start + margin},${r + margin}h${runLen}v1h-${runLen}z`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" ` +
    `role="img" aria-label="${label}" shape-rendering="crispEdges">` +
    `<rect width="${viewSize}" height="${viewSize}" fill="${escapeXmlAttr(light)}"/>` +
    `<path d="${segments.join("")}" fill="${escapeXmlAttr(dark)}"/>` +
    `</svg>`
  );
}
