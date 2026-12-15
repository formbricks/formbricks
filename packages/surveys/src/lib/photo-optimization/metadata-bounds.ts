import type { MetadataBlock } from "exifreader";
import { PHOTO_LIMITS, PhotoOptimizationError } from "./limits";

const checkCaptureTag = (
  view: DataView,
  entry: number,
  little: boolean,
  origin: number,
  end: number
): void => {
  const length = view.getUint32(entry + 4, little);
  if (length < 1 || length > PHOTO_LIMITS.captureTagBytes || view.getUint16(entry + 2, little) !== 2)
    throw new PhotoOptimizationError("invalid");
  const position = length <= 4 ? entry + 8 : origin + view.getUint32(entry + 8, little);
  if (position < origin + 8 || position + length > end) throw new PhotoOptimizationError("invalid");
};

const checkOrientationTag = (view: DataView, entry: number, little: boolean): void => {
  const orientation = view.getUint16(entry + 8, little);
  if (
    view.getUint16(entry + 2, little) !== 3 ||
    view.getUint32(entry + 4, little) !== 1 ||
    orientation < 1 ||
    orientation > 8
  )
    throw new PhotoOptimizationError("invalid");
};

/** Refuse capture tags with unbounded counts or pointers escaping their own EXIF block. */
const checkTiff = (bytes: Uint8Array, start: number, end: number): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let origin = start;
  const scanEnd = Math.min(end, start + PHOTO_LIMITS.tiffHeaderScanBytes);
  for (; origin + 8 <= scanEnd; origin++) {
    if (view.getUint32(origin) === 0x49492a00 || view.getUint32(origin) === 0x4d4d002a) break;
  }
  if (origin + 8 > scanEnd) throw new PhotoOptimizationError("invalid");
  const little = bytes[origin] === 0x49;
  const seen = new Set<number>();
  let entries = 0;
  const readIfd = (relative: number): void => {
    const offset = origin + relative;
    if (relative < 8 || offset + 2 > end || seen.has(relative)) throw new PhotoOptimizationError("invalid");
    seen.add(relative);
    const count = view.getUint16(offset, little);
    entries += count;
    if (entries > PHOTO_LIMITS.containerEntries || seen.size > PHOTO_LIMITS.captureIfds)
      throw new PhotoOptimizationError("source_limit");
    if (offset + 2 + count * 12 + 4 > end) throw new PhotoOptimizationError("invalid");
    for (let index = 0; index < count; index++) {
      const entry = offset + 2 + index * 12;
      const tag = view.getUint16(entry, little);
      if (tag === 0x0112) {
        checkOrientationTag(view, entry, little);
      } else if (tag === 0x8769) {
        if (view.getUint16(entry + 2, little) !== 4 || view.getUint32(entry + 4, little) !== 1)
          throw new PhotoOptimizationError("invalid");
        readIfd(view.getUint32(entry + 8, little));
      } else if (tag === 0x9003 || tag === 0x9011 || tag === 0x9291) {
        checkCaptureTag(view, entry, little, origin, end);
      }
    }
  };
  readIfd(view.getUint32(origin + 4, little));
};

export const checkMetadataBounds = (buffer: ArrayBuffer, blocks: MetadataBlock[]): void => {
  if (
    blocks.length > PHOTO_LIMITS.metadataBlocks ||
    blocks.reduce((sum, block) => sum + block.end - block.start, 0) > PHOTO_LIMITS.metadataBytes
  )
    throw new PhotoOptimizationError("source_limit");
  const bytes = new Uint8Array(buffer);
  for (const block of blocks) {
    if (block.start < 0 || block.end > bytes.length || block.start >= block.end)
      throw new PhotoOptimizationError("invalid");
    if (block.type === "exif") checkTiff(bytes, block.start, block.end);
  }
};
