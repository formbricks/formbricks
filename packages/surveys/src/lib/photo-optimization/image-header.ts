import { inspectHeicBoxes } from "./heic-header";
import { PHOTO_LIMITS, PhotoOptimizationError, checkPhotoDimensions } from "./limits";

export type PhotoFormat = "jpeg" | "png" | "webp" | "heic";
export const readAscii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCodePoint(...bytes.subarray(start, start + length));

const invalid = (): never => {
  throw new PhotoOptimizationError("invalid");
};

const inspectPng = (bytes: Uint8Array): void => {
  if (bytes.length < 33 || readAscii(bytes, 12, 4) !== "IHDR") invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  checkPhotoDimensions(view.getUint32(16), view.getUint32(20));
  walkPng(bytes, (type) => {
    if (type === "acTL") throw new PhotoOptimizationError("unsupported");
  });
};

/** Visits bounded JPEG header segments and returns the start of its encoded pixel scan. */
export const walkJpeg = (
  bytes: Uint8Array,
  visit: (marker: number, start: number, end: number) => void
): number => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let start = 2;
  for (let count = 0; count < PHOTO_LIMITS.containerEntries && start + 4 <= bytes.length; count++) {
    if (bytes[start] !== 0xff) invalid();
    let offset = start + 1;
    while (bytes[offset] === 0xff) offset++;
    if (offset + 3 > bytes.length) invalid();
    const marker = bytes[offset++];
    const length = view.getUint16(offset);
    const end = offset + length;
    if (length < 2 || end > bytes.length) invalid();
    if (marker === 0xda) return start;
    visit(marker, start, end);
    start = end;
  }
  return invalid();
};

const inspectJpeg = (bytes: Uint8Array): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let metadataBytes = 0;
  let foundDimensions = false;
  walkJpeg(bytes, (marker, start, end) => {
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) metadataBytes += end - start;
    if (metadataBytes > PHOTO_LIMITS.metadataBytes) throw new PhotoOptimizationError("source_limit");
    if (![0xc0, 0xc1, 0xc2].includes(marker)) return;
    // A SOF segment has precision followed by big-endian height and width.
    let payload = start + 1;
    while (bytes[payload] === 0xff) payload++;
    payload += 3;
    if (payload + 5 > end) invalid();
    checkPhotoDimensions(view.getUint16(payload + 3), view.getUint16(payload + 1));
    foundDimensions = true;
  });
  if (!foundDimensions) invalid();
};

const webpDimensions = (
  bytes: Uint8Array,
  type: string,
  start: number,
  size: number
): { width: number; height: number } | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === "VP8X" && size >= 10) {
    const uint24 = (position: number) =>
      bytes[position] + bytes[position + 1] * 256 + bytes[position + 2] * 65536;
    return { width: uint24(start + 4) + 1, height: uint24(start + 7) + 1 };
  }
  if (type === "VP8 " && size >= 10) {
    return {
      width: view.getUint16(start + 6, true) & 0x3fff,
      height: view.getUint16(start + 8, true) & 0x3fff,
    };
  }
  if (type === "VP8L" && size >= 5 && bytes[start] === 0x2f) {
    const bits = view.getUint32(start + 1, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return undefined;
};

const inspectWebp = (bytes: Uint8Array): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) + 8 !== bytes.length) invalid();
  let dimensions: { width: number; height: number } | undefined;
  let metadataBytes = 0;
  let offset = 12;
  for (let count = 0; offset + 8 <= bytes.length && count < PHOTO_LIMITS.containerEntries; count++) {
    const type = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > bytes.length) invalid();
    if (["ANIM", "ANMF"].includes(type) || (type === "VP8X" && (bytes[start] & 2) !== 0)) {
      throw new PhotoOptimizationError("unsupported");
    }
    if (["EXIF", "XMP ", "ICCP"].includes(type)) metadataBytes += size;
    if (metadataBytes > PHOTO_LIMITS.metadataBytes) throw new PhotoOptimizationError("source_limit");
    const found = webpDimensions(bytes, type, start, size);
    if (found) checkPhotoDimensions(found.width, found.height);
    dimensions ??= found;
    offset = start + size + (size % 2);
  }
  if (!dimensions || offset !== bytes.length) throw new PhotoOptimizationError("invalid");
  checkPhotoDimensions(dimensions.width, dimensions.height);
};

const inspectHeic = (bytes: Uint8Array): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = view.getUint32(0);
  if (end < 16 || end > Math.min(bytes.length, PHOTO_LIMITS.heicBrandBytes)) invalid();
  let heic = false;
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (offset === 12) continue; // ftyp minor version, not a compatible brand.
    const brand = readAscii(bytes, offset, 4);
    if (["msf1", "hevc", "hevx"].includes(brand)) throw new PhotoOptimizationError("unsupported");
    if (["heic", "heix", "mif1"].includes(brand)) heic = true;
  }
  if (!heic) throw new PhotoOptimizationError("unsupported");
  inspectHeicBoxes(bytes);
};

/** Inspect metadata and pixel bounds before the browser or HEIC decoder allocates pixels. */
export const inspectPhoto = (bytes: Uint8Array): PhotoFormat => {
  if (bytes.length < 12) invalid();
  if (bytes.length > PHOTO_LIMITS.sourceBytes) throw new PhotoOptimizationError("source_limit");
  if (readAscii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") {
    inspectPng(bytes);
    return "png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    inspectJpeg(bytes);
    return "jpeg";
  }
  if (readAscii(bytes, 0, 4) === "RIFF" && readAscii(bytes, 8, 4) === "WEBP") {
    inspectWebp(bytes);
    return "webp";
  }
  if (readAscii(bytes, 4, 4) === "ftyp") {
    inspectHeic(bytes);
    return "heic";
  }
  throw new PhotoOptimizationError("unsupported");
};

export const walkPng = (
  bytes: Uint8Array,
  visit: (type: string, start: number, end: number) => void
): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let metadataBytes = 0;
  for (
    let offset = 8, count = 0;
    offset + 12 <= bytes.length && count < PHOTO_LIMITS.containerEntries;
    count++
  ) {
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) invalid();
    const type = readAscii(bytes, offset + 4, 4);
    if (["eXIf", "iTXt", "tEXt", "zTXt", "iCCP"].includes(type)) metadataBytes += length;
    if (metadataBytes > PHOTO_LIMITS.metadataBytes) throw new PhotoOptimizationError("source_limit");
    visit(type, offset, end);
    if (type === "IEND") {
      if (length !== 0 || end !== bytes.length) invalid();
      return;
    }
    offset = end;
  }
  invalid();
};
