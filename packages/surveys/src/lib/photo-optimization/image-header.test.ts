import { describe, expect, test } from "vitest";
import { inspectPhoto } from "./image-header";
import { PHOTO_LIMITS, checkPhotoDimensions, getPhotoOutputSize } from "./limits";

describe("photo resource boundary", () => {
  test("accepts the pixel boundary and refuses it before decoding when exceeded", () => {
    expect(() => checkPhotoDimensions(8000, 8000)).not.toThrow();
    expect(() => checkPhotoDimensions(8001, 8000)).toThrow("source_limit");
  });
  test.each([
    [0, 100],
    [100, -1],
    [Infinity, 100],
    [1.5, 100],
  ])("refuses invalid dimensions %s × %s", (width, height) => {
    expect(() => checkPhotoDimensions(width, height)).toThrow("invalid");
  });
  test("resizes proportionally and never upscales a small image", () => {
    expect(getPhotoOutputSize(4000, 3000)).toEqual({
      width: PHOTO_LIMITS.longEdge,
      height: PHOTO_LIMITS.longEdge * 0.75,
    });
    expect(getPhotoOutputSize(100, 200)).toEqual({ width: 100, height: 200 });
  });
  test("refuses unsupported bytes regardless of the filename supplied later", () => {
    expect(() => inspectPhoto(new TextEncoder().encode("not a photo, even when named image.jpg"))).toThrow(
      "unsupported"
    );
  });
  test("refuses a PNG pixel bomb using its header before allocating its bitmap", () => {
    const bytes = new Uint8Array(33);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 65535);
    view.setUint32(20, 65535);
    expect(() => inspectPhoto(bytes)).toThrow("source_limit");
  });
  test("counts JPEG comments toward the metadata budget before decoding", () => {
    const bytes = new Uint8Array(2 + 17 * 65537 + 27);
    bytes.set([0xff, 0xd8]);
    for (let index = 0; index < 17; index++) bytes.set([0xff, 0xfe, 0xff, 0xff], 2 + index * 65537);
    bytes.set(
      [0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0, 0xff, 0xd9],
      2 + 17 * 65537
    );
    expect(() => inspectPhoto(bytes)).toThrow("source_limit");
  });
  test("refuses HEIC sequences rather than silently retaining just one frame", () => {
    const bytes = new Uint8Array(20);
    new DataView(bytes.buffer).setUint32(0, 20);
    bytes.set(new TextEncoder().encode("ftypmsf1"), 4);
    expect(() => inspectPhoto(bytes)).toThrow("unsupported");
  });
});
