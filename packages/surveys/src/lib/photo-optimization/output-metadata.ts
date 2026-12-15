import { type CaptureTime, encodeCaptureTime } from "./capture-time";
import { readAscii, walkJpeg, walkPng } from "./image-header";
import { PHOTO_LIMITS, PhotoOptimizationError } from "./limits";

const concat = (parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
};

const pngExif = (tiff: Uint8Array): Uint8Array => {
  const chunk = new Uint8Array(tiff.length + 12);
  new DataView(chunk.buffer).setUint32(0, tiff.length);
  chunk.set(new TextEncoder().encode("eXIf"), 4);
  chunk.set(tiff, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, chunk.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  new DataView(chunk.buffer).setUint32(chunk.length - 4, (crc ^ 0xffffffff) >>> 0);
  return chunk;
};

const writePng = (bytes: Uint8Array, tiff?: Uint8Array): Uint8Array<ArrayBuffer> => {
  if (readAscii(bytes, 0, 8) !== "\x89PNG\r\n\x1a\n") throw new PhotoOptimizationError("invalid");
  const parts = [bytes.subarray(0, 8)];
  let inserted = false;
  walkPng(bytes, (chunkType, start, end) => {
    if (chunkType === "IDAT" && !inserted) {
      if (tiff) parts.push(pngExif(tiff));
      inserted = true;
    }
    if (["IHDR", "PLTE", "IDAT", "IEND", "tRNS"].includes(chunkType)) parts.push(bytes.subarray(start, end));
  });
  if (!inserted) throw new PhotoOptimizationError("invalid");
  return concat(parts);
};

const jpegExif = (tiff: Uint8Array): Uint8Array => {
  const app1 = new Uint8Array(tiff.length + 10);
  app1.set([0xff, 0xe1]);
  new DataView(app1.buffer).setUint16(2, tiff.length + 8);
  app1.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
  app1.set(tiff, 10);
  return app1;
};

const writeJpeg = (bytes: Uint8Array, tiff?: Uint8Array): Uint8Array<ArrayBuffer> => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new PhotoOptimizationError("invalid");
  const parts = [bytes.subarray(0, 2)];
  if (tiff) parts.push(jpegExif(tiff));
  const scan = walkJpeg(bytes, (marker, start, end) => {
    // Keep encoder JFIF framing; drop EXIF, XMP, ICC, comments and other source metadata.
    if (!((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe)) parts.push(bytes.subarray(start, end));
  });
  parts.push(bytes.subarray(scan));
  return concat(parts);
};

/** Rebuild the encoder's metadata envelope, retaining only capture time and required pixel framing. */
export const writeOutputMetadata = (
  bytes: Uint8Array,
  type: "image/jpeg" | "image/png",
  time?: CaptureTime
): Uint8Array<ArrayBuffer> => {
  if (bytes.length > PHOTO_LIMITS.outputBytes) throw new PhotoOptimizationError("output_limit");
  const tiff = time ? encodeCaptureTime(time) : undefined;
  return type === "image/png" ? writePng(bytes, tiff) : writeJpeg(bytes, tiff);
};
