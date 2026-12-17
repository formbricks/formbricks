import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { jpegEnvelope, tinyPng } from "./__fixtures__/image-envelopes";
import { inspectPhoto } from "./image-header";
import { PHOTO_LIMITS } from "./limits";

const join = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.concat(parts));
const text = (value: string) => new TextEncoder().encode(value);
const chunk = (name: string, data: Uint8Array, little = false) => {
  const result = new Uint8Array(data.length + (little ? 8 + (data.length % 2) : 12));
  const view = new DataView(result.buffer);
  if (little) {
    result.set(text(name));
    view.setUint32(4, data.length, true);
  } else {
    view.setUint32(0, data.length);
    result.set(text(name), 4);
  }
  result.set(data, 8);
  return result;
};
const webp = (...chunks: Uint8Array[]) => {
  const bytes = join(text("RIFF"), new Uint8Array(4), text("WEBP"), ...chunks);
  new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
  return bytes;
};
const frame = (kind: "VP8X" | "VP8 " | "VP8L", width: number, height: number) => {
  const bytes = new Uint8Array(kind === "VP8L" ? 5 : 10);
  const view = new DataView(bytes.buffer);
  if (kind === "VP8X") {
    const w = width - 1,
      h = height - 1;
    bytes.set([w & 255, (w >>> 8) & 255, w >>> 16, h & 255, (h >>> 8) & 255, h >>> 16], 4);
  } else if (kind === "VP8 ") {
    view.setUint16(6, width, true);
    view.setUint16(8, height, true);
  } else {
    bytes[0] = 0x2f;
    view.setUint32(1, (width - 1) | ((height - 1) << 14), true);
  }
  return chunk(kind, bytes, true);
};

test("valid native headers reach their expected decoder, including a non-zero byte offset", () => {
  expect(inspectPhoto(tinyPng())).toBe("png");
  const wrapped = join(new Uint8Array(7), jpegEnvelope());
  expect(inspectPhoto(wrapped.subarray(7))).toBe("jpeg");
});
test.each(["VP8X", "VP8 ", "VP8L"] as const)("%s dimensions are bounded before decoding", (kind) => {
  expect(inspectPhoto(webp(frame(kind, 640, 480)))).toBe("webp");
  expect(() => inspectPhoto(webp(frame(kind, 8192, 8192)))).toThrow("source_limit");
});
test("WebP metadata padding is walked and aggregate metadata is bounded", () => {
  expect(inspectPhoto(webp(chunk("XMP ", text("odd"), true), frame("VP8X", 1, 1)))).toBe("webp");
  const half = new Uint8Array(PHOTO_LIMITS.metadataBytes / 2);
  expect(() =>
    inspectPhoto(
      webp(
        chunk("EXIF", half, true),
        chunk("XMP ", new Uint8Array(half.length + 1), true),
        frame("VP8X", 1, 1)
      )
    )
  ).toThrow("source_limit");
});
test.each(["ANIM", "ANMF", "VP8X"])("WebP %s animation is rejected", (kind) => {
  const data = new Uint8Array(10);
  data[0] = 2;
  expect(() => inspectPhoto(webp(chunk(kind, data, true)))).toThrow("unsupported");
});
test("WebP refuses mismatched RIFF sizes, truncated chunks, missing dimensions and malformed lossless headers", () => {
  const wrongSize = webp(frame("VP8X", 1, 1));
  new DataView(wrongSize.buffer).setUint32(4, 1, true);
  const truncated = webp(frame("VP8X", 1, 1));
  new DataView(truncated.buffer).setUint32(16, 100, true);
  const lossless = new Uint8Array(5);
  for (const bytes of [
    wrongSize,
    truncated,
    webp(),
    webp(chunk("VP8L", lossless, true)),
    webp(chunk("VP8 ", new Uint8Array(9), true)),
  ])
    expect(() => inspectPhoto(bytes)).toThrow("invalid");
});
test("JPEG accepts supported frame headers and repeated marker prefix bytes", () => {
  for (const marker of [0xc0, 0xc1, 0xc2]) {
    const jpeg = jpegEnvelope();
    jpeg[13] = marker;
    expect(inspectPhoto(jpeg)).toBe("jpeg");
  }
  const jpeg = jpegEnvelope();
  expect(inspectPhoto(join(jpeg.subarray(0, 12), new Uint8Array([0xff]), jpeg.subarray(12)))).toBe("jpeg");
});
test("JPEG refuses malformed segment lengths, truncated marker prefixes and absent frame/scan headers", () => {
  const valid = jpegEnvelope();
  const badLength = valid.slice();
  new DataView(badLength.buffer).setUint16(4, 1);
  const overrun = valid.slice();
  new DataView(overrun.buffer).setUint16(4, 65535);
  const badMarker = valid.slice();
  badMarker[2] = 0;
  const shortFrame = join(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 3, 8]), valid.subarray(25));
  const noFrame = join(valid.subarray(0, 12), valid.subarray(25));
  const markerTail = join(valid.subarray(0, 12), new Uint8Array([0xff, 0xff, 0xff, 0xff]));
  for (const bytes of [badLength, overrun, badMarker, shortFrame, noFrame, markerTail, valid.subarray(0, 25)])
    expect(() => inspectPhoto(bytes)).toThrow("invalid");
});
test("JPEG segment count includes its frame and scan at the inclusive limit", () => {
  const marker = new Uint8Array([0xff, 0xe0, 0, 2]);
  const header = jpegEnvelope().subarray(12);
  const bounded = (count: number) =>
    join(new Uint8Array([0xff, 0xd8]), ...Array.from({ length: count }, () => marker), header);
  expect(inspectPhoto(bounded(PHOTO_LIMITS.containerEntries - 2))).toBe("jpeg");
  expect(() => inspectPhoto(bounded(PHOTO_LIMITS.containerEntries - 1))).toThrow("invalid");
});
test("PNG refuses missing or truncated structural chunks and trailing data", () => {
  const png = tinyPng();
  const badHeader = png.slice();
  badHeader.set(text("JUNK"), 12);
  const overrun = png.slice();
  new DataView(overrun.buffer).setUint32(33, 0xffffffff);
  const nonEmptyEnd = join(png, new Uint8Array(1));
  new DataView(nonEmptyEnd.buffer).setUint32(png.length - 12, 1);
  for (const bytes of [
    png.subarray(0, 12),
    badHeader,
    overrun,
    nonEmptyEnd,
    join(png, new Uint8Array(1)),
    png.subarray(0, -12),
  ])
    expect(() => inspectPhoto(bytes)).toThrow("invalid");
});
test("PNG animation and oversized text chunks fail before pixel allocation", () => {
  const png = tinyPng();
  const withChunk = (name: string, bytes: Uint8Array) =>
    join(png.subarray(0, 33), chunk(name, bytes), png.subarray(33));
  expect(() => inspectPhoto(withChunk("acTL", new Uint8Array(8)))).toThrow("unsupported");
  expect(() => inspectPhoto(withChunk("zTXt", new Uint8Array(PHOTO_LIMITS.metadataBytes + 1)))).toThrow(
    "source_limit"
  );
});
test("HEIC validates the brand span and never treats its minor-version bytes as a compatible brand", async () => {
  const original = new Uint8Array(
    await readFile(
      new URL(
        "../../../../../apps/web/app/api/internal/heic-conversions/lib/fixtures/tiny.heic",
        import.meta.url
      )
    )
  );
  expect(inspectPhoto(original)).toBe("heic");
  const unknown = original.slice();
  const end = new DataView(unknown.buffer).getUint32(0);
  for (let at = 8; at < end; at += 4) unknown.set(text(at === 12 ? "heic" : "avif"), at);
  expect(() => inspectPhoto(unknown)).toThrow("unsupported");
  for (const length of [8, original.length + 1]) {
    const bytes = original.slice();
    new DataView(bytes.buffer).setUint32(0, length);
    expect(() => inspectPhoto(bytes)).toThrow("invalid");
  }
});

test("HEIC brand size accepts a complete boundary envelope and refuses a complete oversized one", () => {
  const envelope = (length: number) => {
    const bytes = new Uint8Array(length);
    new DataView(bytes.buffer).setUint32(0, length);
    bytes.set(text("ftypheic"), 4);
    return bytes;
  };
  expect(inspectPhoto(envelope(PHOTO_LIMITS.heicBrandBytes))).toBe("heic");
  expect(() => inspectPhoto(envelope(PHOTO_LIMITS.heicBrandBytes + 4))).toThrow("invalid");
});
