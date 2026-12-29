import { deflateRawSync, inflateRawSync } from "node:zlib";

// Pure-TypeScript, zero-dependency ZIP archive reader & writer built on node:zlib.
// Used by R81 OOXML ingestion (.docx, .xlsx, .pptx) and portable deliverable generation.

export const DEFAULT_ZIP_LIMITS = {
  maxEntries: 512,
  maxTotalUncompressedBytes: 32 * 1024 * 1024, // 32 MiB
  maxEntryUncompressedBytes: 12 * 1024 * 1024, // 12 MiB
  maxCompressionRatio: 120,
} as const;

export type ZipLimits = {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
  maxEntryUncompressedBytes?: number;
  maxCompressionRatio?: number;
};

export type ZipWriteEntry = {
  name: string;
  data: Buffer | Uint8Array | string;
  compress?: boolean;
};

export type ZipReadEntry = {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  data: Buffer;
};

export class ZipArchiveError extends Error {
  readonly code:
    | "invalid_zip"
    | "too_many_entries"
    | "zip_bomb"
    | "unsafe_entry_name"
    | "unsupported_compression";
  constructor(code: ZipArchiveError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

// Precomputed standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateZipEntryName(name: string): string {
  if (!name || name.length > 512) {
    throw new ZipArchiveError("unsafe_entry_name", "ZIP entry name is empty or too long.");
  }
  if (name.includes("\0") || name.includes("\\")) {
    throw new ZipArchiveError("unsafe_entry_name", `Unsafe ZIP entry name: ${name}`);
  }
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
    throw new ZipArchiveError("unsafe_entry_name", `Absolute ZIP entry path rejected: ${name}`);
  }
  const segs = name.split("/");
  if (segs.some((s) => s === "..")) {
    throw new ZipArchiveError("unsafe_entry_name", `Path traversal ZIP entry rejected: ${name}`);
  }
  return name;
}

/**
 * Safely parses a ZIP buffer (via Central Directory) with strict zip-bomb,
 * entry-count, compression-ratio, and path-traversal guards.
 */
export function parseZipArchive(
  buffer: Buffer,
  limits: ZipLimits = {},
): Map<string, ZipReadEntry> {
  const maxEntries = limits.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries;
  const maxTotalBytes =
    limits.maxTotalUncompressedBytes ?? DEFAULT_ZIP_LIMITS.maxTotalUncompressedBytes;
  const maxEntryBytes =
    limits.maxEntryUncompressedBytes ?? DEFAULT_ZIP_LIMITS.maxEntryUncompressedBytes;
  const maxRatio = limits.maxCompressionRatio ?? DEFAULT_ZIP_LIMITS.maxCompressionRatio;

  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new ZipArchiveError("invalid_zip", "Buffer is too small to be a valid ZIP archive.");
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let pos = buffer.length - 22; pos >= minOffset; pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buffer.length) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new ZipArchiveError("invalid_zip", "Missing ZIP End of Central Directory header.");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxEntries) {
    throw new ZipArchiveError(
      "too_many_entries",
      `ZIP archive contains ${totalEntries} entries (limit: ${maxEntries}).`,
    );
  }
  if (cdOffset + cdSize > eocdOffset || cdOffset > buffer.length) {
    throw new ZipArchiveError("invalid_zip", "ZIP Central Directory bounds are corrupted.");
  }

  const entries = new Map<string, ZipReadEntry>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new ZipArchiveError("invalid_zip", "Truncated ZIP Central Directory entry.");
    }
    const sig = buffer.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      throw new ZipArchiveError("invalid_zip", "Invalid ZIP Central Directory signature.");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new ZipArchiveError("invalid_zip", "Corrupted ZIP entry metadata length.");
    }
    const rawName = buffer.subarray(cursor + 46, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;

    // Skip directory entries
    if (rawName.endsWith("/")) continue;
    const name = validateZipEntryName(rawName);

    if (uncompressedSize > maxEntryBytes) {
      throw new ZipArchiveError(
        "zip_bomb",
        `ZIP entry "${name}" exceeds uncompressed limit (${uncompressedSize} > ${maxEntryBytes}).`,
      );
    }
    if (
      uncompressedSize > 512 * 1024 &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > maxRatio
    ) {
      throw new ZipArchiveError(
        "zip_bomb",
        `ZIP entry "${name}" compression ratio exceeds safety limit.`,
      );
    }

    if (localHeaderOffset + 30 > buffer.length) {
      throw new ZipArchiveError("invalid_zip", "ZIP local file header out of bounds.");
    }
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new ZipArchiveError("invalid_zip", "Invalid ZIP local file header signature.");
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new ZipArchiveError("invalid_zip", `ZIP entry "${name}" data truncated.`);
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      const remainingBudget = Math.max(0, maxTotalBytes - totalUncompressed);
      const cap = Math.min(maxEntryBytes, remainingBudget);
      try {
        data = inflateRawSync(compressedSlice, { maxOutputLength: cap });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength/i.test(String(err))) {
          throw new ZipArchiveError(
            "zip_bomb",
            `ZIP entry "${name}" exceeded safe decompression budget.`,
          );
        }
        throw new ZipArchiveError(
          "invalid_zip",
          `Failed to decompress ZIP entry "${name}".`,
        );
      }
    } else {
      throw new ZipArchiveError(
        "unsupported_compression",
        `Unsupported ZIP compression method ${method} in "${name}".`,
      );
    }

    if (data.length > maxEntryBytes) {
      throw new ZipArchiveError(
        "zip_bomb",
        `ZIP entry "${name}" expanded beyond single-entry limit.`,
      );
    }
    if (
      data.length > 512 * 1024 &&
      compressedSlice.length > 0 &&
      data.length / compressedSlice.length > maxRatio
    ) {
      throw new ZipArchiveError(
        "zip_bomb",
        `ZIP entry "${name}" expanded ratio exceeds safety limit.`,
      );
    }
    totalUncompressed += data.length;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipArchiveError(
        "zip_bomb",
        `ZIP archive uncompressed total exceeds safety limit (${maxTotalBytes} bytes).`,
      );
    }

    entries.set(name, {
      name,
      compressionMethod: method,
      compressedSize,
      uncompressedSize: data.length,
      crc32: expectedCrc,
      data,
    });
  }

  return entries;
}

function dosDateTime(date = new Date()): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

/**
 * Builds a standards-compliant ZIP archive (UTF-8 filenames, DEFLATE method 8,
 * CRC-32 checksums, Central Directory + EOCD) compatible with Office, Apple iWork,
 * LibreOffice, and unzip.
 */
export function buildZipArchive(entries: readonly ZipWriteEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const { time: dosTime, date: dosDate } = dosDateTime();
  let offset = 0;

  for (const entry of entries) {
    const name = validateZipEntryName(entry.name);
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf =
      typeof entry.data === "string"
        ? Buffer.from(entry.data, "utf8")
        : Buffer.isBuffer(entry.data)
          ? entry.data
          : Buffer.from(entry.data);
    const checksum = crc32(rawBuf);
    const shouldCompress = entry.compress !== false && rawBuf.length > 64;
    const deflated = shouldCompress ? deflateRawSync(rawBuf, { level: 6 }) : rawBuf;
    const useDeflate = shouldCompress && deflated.length < rawBuf.length;
    const payload = useDeflate ? deflated : rawBuf;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4); // version made by
    cdHeader.writeUInt16LE(20, 6); // version needed
    cdHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(dosTime, 12);
    cdHeader.writeUInt16LE(dosDate, 14);
    cdHeader.writeUInt32LE(checksum, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30); // extra len
    cdHeader.writeUInt16LE(0, 32); // comment len
    cdHeader.writeUInt16LE(0, 34); // disk start
    cdHeader.writeUInt16LE(0, 36); // internal attrs
    cdHeader.writeUInt32LE(0, 38); // external attrs
    cdHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}
