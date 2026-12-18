import { createReader } from "exifreader/core";
import { heic, jpeg, png, webp } from "exifreader/formats";
import { DateTimeOriginal, OffsetTimeOriginal, Orientation, SubSecTimeOriginal } from "exifreader/tags/exif";
import { PHOTO_LIMITS, PhotoOptimizationError } from "./limits";
import { checkMetadataBounds } from "./metadata-bounds";
import { createMetadataDecompressor } from "./metadata-decompression";

export type CaptureTime = { date: string; offset?: string; subsecond?: string };
const formats = [jpeg, png, webp, heic];

const tagText = (tag: { value: unknown } | undefined): string | undefined => {
  if (!tag) return undefined;
  const value = Array.isArray(tag.value) ? tag.value[0] : tag.value;
  if (typeof value !== "string" || value.length > PHOTO_LIMITS.captureTagBytes)
    throw new PhotoOptimizationError("invalid");
  return value.replace(/\0$/, "");
};

type CaptureTags = {
  DateTimeOriginal?: { value: unknown };
  OffsetTimeOriginal?: { value: unknown };
  SubSecTimeOriginal?: { value: unknown };
};
const captureTimeFromTags = (tags: CaptureTags | undefined): CaptureTime | undefined => {
  const date = tagText(tags?.DateTimeOriginal);
  if (!date) return undefined;
  if (!/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(date)) throw new PhotoOptimizationError("invalid");
  const offset = tagText(tags?.OffsetTimeOriginal);
  const subsecond = tagText(tags?.SubSecTimeOriginal);
  if (offset && !/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/.test(offset)) throw new PhotoOptimizationError("invalid");
  if (subsecond && !/^\d{1,9}$/.test(subsecond)) throw new PhotoOptimizationError("invalid");
  return { date, ...(offset && { offset }), ...(subsecond && { subsecond }) };
};

export type PhotoMetadata = { time?: CaptureTime; exifOrientation?: number; heifTransforms: boolean };

/** Inspect bounds before reading values; never turn raw camera time into a host-timezone Date. */
export const readPhotoMetadata = async (buffer: ArrayBuffer): Promise<PhotoMetadata> => {
  const budget = createMetadataDecompressor();
  const headerReader = createReader({ formats, decompress: budget.options });
  const header = await headerReader.load(buffer, { expanded: true, includeOffsets: true, computed: false });
  budget.assertWithinBudget();
  checkMetadataBounds(buffer, header.metadataRange?.blocks ?? []);
  const reader = createReader({
    formats,
    decompress: budget.options,
    tags: [DateTimeOriginal, OffsetTimeOriginal, Orientation, SubSecTimeOriginal],
  });
  const result = await reader.load(buffer, { expanded: true, computed: false });
  budget.assertWithinBudget();
  return {
    time: captureTimeFromTags(result.exif),
    exifOrientation: result.exif?.Orientation?.value,
    heifTransforms: header.file?.Rotation !== undefined || header.file?.Mirror !== undefined,
  };
};

export const readCaptureTime = async (buffer: ArrayBuffer): Promise<CaptureTime | undefined> =>
  (await readPhotoMetadata(buffer)).time;

/** HEIF container transforms are authoritative; refuse ambiguous EXIF-only rotated captures. */
export const assertHeicOrientation = (metadata: PhotoMetadata): void => {
  if (metadata.exifOrientation && metadata.exifOrientation !== 1 && !metadata.heifTransforms)
    throw new PhotoOptimizationError("unsupported");
};

/** A new TIFF with one Exif IFD and at most three ASCII tags. No source blocks or thumbnails survive. */
export const encodeCaptureTime = (time: CaptureTime): Uint8Array => {
  const tags: [number, string][] = [[0x9003, time.date]];
  if (time.offset) tags.push([0x9011, time.offset]);
  if (time.subsecond) tags.push([0x9291, time.subsecond]);
  const dataStart = 26 + 2 + tags.length * 12 + 4;
  const bytes = new Uint8Array(dataStart + tags.reduce((sum, [, value]) => sum + value.length + 1, 0));
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x8769, true);
  view.setUint16(12, 4, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, 26, true);
  view.setUint16(26, tags.length, true);
  let nextData = dataStart;
  tags.forEach(([tag, value], index) => {
    const entry = 28 + index * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, 2, true);
    view.setUint32(entry + 4, value.length + 1, true);
    const position = value.length + 1 <= 4 ? entry + 8 : nextData;
    if (position === nextData) view.setUint32(entry + 8, nextData, true);
    bytes.set(new TextEncoder().encode(value), position);
    if (position === nextData) nextData += value.length + 1;
  });
  return bytes;
};
