import { describe, expect, test } from "vitest";
import { assertHeicOrientation, encodeCaptureTime, readPhotoMetadata } from "./capture-time";
import { inspectHeicBoxes } from "./heic-header";
import { PHOTO_LIMITS } from "./limits";
import { checkMetadataBounds } from "./metadata-bounds";

describe("metadata before tag decoding", () => {
  test("reads orientation for processing and refuses ambiguous EXIF-only HEIC rotation", async () => {
    const bytes = new Uint8Array(40);
    bytes.set([
      0xff, 0xd8, 0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3,
      0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9,
    ]);
    const metadata = await readPhotoMetadata(bytes.buffer);
    expect(metadata.exifOrientation).toBe(6);
    expect(() => assertHeicOrientation(metadata)).toThrow("unsupported");
    expect(() => assertHeicOrientation({ ...metadata, heifTransforms: true })).not.toThrow();
    expect(() => assertHeicOrientation({ exifOrientation: 1, heifTransforms: false })).not.toThrow();
  });
  test("refuses capture-tag values beyond their independent byte budget", () => {
    const encoded = encodeCaptureTime({ date: "2026:12:15 09:12:34" });
    const bytes = new Uint8Array(encoded.length + 14);
    bytes.set(encoded);
    const blocks = [{ type: "exif" as const, start: 0, end: bytes.length }];
    new DataView(bytes.buffer).setUint32(32, 32, true);
    expect(() => checkMetadataBounds(bytes.buffer, blocks)).not.toThrow();
    new DataView(bytes.buffer).setUint32(32, 33, true);
    expect(() => checkMetadataBounds(bytes.buffer, blocks)).toThrow("invalid");
  });
  test("refuses TIFF pointers escaping their own metadata block", () => {
    const bytes = encodeCaptureTime({ date: "2026:12:15 09:12:34" });
    new DataView(bytes.buffer).setUint32(18, bytes.length + 1, true);
    expect(() =>
      checkMetadataBounds(bytes.buffer as ArrayBuffer, [{ type: "exif", start: 0, end: bytes.length }])
    ).toThrow("invalid");
  });
  test("bounds container count even when each HEIC box is otherwise valid", () => {
    const bytes = new Uint8Array((PHOTO_LIMITS.containerEntries + 1) * 8);
    const view = new DataView(bytes.buffer);
    for (let offset = 0; offset < bytes.length; offset += 8) {
      view.setUint32(offset, 8);
      view.setUint32(offset + 4, 0x66726565);
    }
    expect(() => inspectHeicBoxes(bytes.subarray(0, bytes.length - 8))).not.toThrow();
    expect(() => inspectHeicBoxes(bytes)).toThrow("source_limit");
  });
});
