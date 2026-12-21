import { describe, expect, test } from "vitest";
import { readImageSize } from "./image-header";

const u16be = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff];
const u32be = (value: number): number[] => [...u16be((value >>> 16) & 0xffff), ...u16be(value & 0xffff)];
const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));
const bytes = (...parts: number[][]): Uint8Array => new Uint8Array(parts.flat());

/** A JPEG segment: marker, then a big-endian length that counts itself, then the payload. */
const segment = (marker: number, payload: number[]): number[] => [
  0xff,
  marker,
  ...u16be(payload.length + 2),
  ...payload,
];
const sof = (marker: number, width: number, height: number): number[] =>
  segment(marker, [8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
/** An APP1 Exif segment holding only the orientation tag, in big-endian TIFF. */
const exifOrientation = (orientation: number): number[] =>
  segment(0xe1, [
    ...ascii("Exif"),
    0,
    0,
    ...ascii("MM"),
    ...u16be(42),
    ...u32be(8),
    ...u16be(1),
    ...u16be(0x0112),
    ...u16be(3),
    ...u32be(1),
    ...u16be(orientation),
    0,
    0,
    ...u32be(0),
  ]);
const SOI = [0xff, 0xd8];
const SOS = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);

describe("readImageSize: JPEG", () => {
  test("reads width and height from a baseline SOF0 frame after other segments", () => {
    const jpeg = bytes(SOI, segment(0xe0, ascii("JFIF\0")), sof(0xc0, 3000, 2000), SOS);
    expect(readImageSize(jpeg)).toEqual({ width: 3000, height: 2000 });
  });

  test("reads a progressive SOF2 frame", () => {
    expect(readImageSize(bytes(SOI, sof(0xc2, 640, 480), SOS))).toEqual({ width: 640, height: 480 });
  });

  test("swaps width and height when Exif says the photo is turned a quarter", () => {
    const jpeg = bytes(SOI, exifOrientation(6), sof(0xc0, 4032, 3024), SOS);
    expect(readImageSize(jpeg)).toEqual({ width: 3024, height: 4032 });
  });

  test("keeps width and height for an upside-down photo", () => {
    const jpeg = bytes(SOI, exifOrientation(3), sof(0xc0, 4032, 3024), SOS);
    expect(readImageSize(jpeg)).toEqual({ width: 4032, height: 3024 });
  });

  test("is unreadable when the scan starts before any frame header", () => {
    expect(readImageSize(bytes(SOI, SOS, sof(0xc0, 10, 10)))).toBeNull();
  });

  test("is unreadable when the bytes end inside a segment", () => {
    expect(readImageSize(bytes(SOI, segment(0xe0, ascii("JFIF\0")).slice(0, 5)))).toBeNull();
  });

  test("is unreadable when the frame says zero lines", () => {
    expect(readImageSize(bytes(SOI, sof(0xc0, 3000, 0), SOS))).toBeNull();
  });
});

/** An ISOBMFF box: big-endian size that counts its own 8-byte header, then the four-letter type. */
const box = (type: string, ...payload: number[][]): number[] => {
  const body = payload.flat();
  return [...u32be(body.length + 8), ...ascii(type), ...body];
};
const FULL_BOX_HEADER = [0, 0, 0, 0];
const ispe = (width: number, height: number): number[] =>
  box("ispe", FULL_BOX_HEADER, u32be(width), u32be(height));
const heic = (brand: string, ...properties: number[][]): Uint8Array =>
  bytes(
    box("ftyp", ascii(brand), u32be(0), ascii("mif1")),
    box(
      "meta",
      FULL_BOX_HEADER,
      box("hdlr", FULL_BOX_HEADER, u32be(0), ascii("pict")),
      box("iprp", box("ipco", ...properties))
    )
  );

describe("readImageSize: HEIC and HEIF", () => {
  test("reads the largest ispe box, the full image rather than a tile or thumbnail", () => {
    const file = heic("heic", ispe(512, 512), ispe(4032, 3024), ispe(320, 240));
    expect(readImageSize(file)).toEqual({ width: 4032, height: 3024 });
  });

  test("swaps width and height when irot turns the image a quarter", () => {
    const file = heic("heic", ispe(4032, 3024), box("irot", [1]));
    expect(readImageSize(file)).toEqual({ width: 3024, height: 4032 });
  });

  test("reads a plain HEIF brand", () => {
    expect(readImageSize(heic("mif1", ispe(800, 600)))).toEqual({ width: 800, height: 600 });
  });

  test("is unreadable for an ISOBMFF file of another kind, like an MP4", () => {
    expect(readImageSize(heic("isom", ispe(800, 600)))).toBeNull();
  });

  test("reads the size when the media data after the metadata runs past the bytes read", () => {
    // A real photo's `mdat` is megabytes long, so it always runs past the header prefix.
    const mdatHeader = [...u32be(3 * 1024 * 1024), ...ascii("mdat")];
    const file = new Uint8Array([...heic("heic", ispe(4032, 3024)), ...mdatHeader]);
    expect(readImageSize(file)).toEqual({ width: 4032, height: 3024 });
  });

  test("is unreadable without an ispe box or when a box runs past the end", () => {
    expect(readImageSize(heic("heic"))).toBeNull();
    const file = heic("heic", ispe(800, 600));
    expect(readImageSize(file.slice(0, file.length - 6))).toBeNull();
  });
});

const u16le = (value: number): number[] => [value & 0xff, (value >> 8) & 0xff];
const u24le = (value: number): number[] => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];
const u32le = (value: number): number[] => [...u16le(value & 0xffff), ...u16le((value >>> 16) & 0xffff)];
const webp = (chunk: string, payload: number[]): Uint8Array =>
  bytes(
    ascii("RIFF"),
    u32le(payload.length + 12),
    ascii("WEBP"),
    ascii(chunk),
    u32le(payload.length),
    payload
  );

describe("readImageSize: WebP", () => {
  test("reads a lossy VP8 frame", () => {
    const frame = [0x9d, 0x01, 0x2a];
    const file = webp("VP8 ", [0, 0, 0, ...frame, ...u16le(1920), ...u16le(1080), 0, 0]);
    expect(readImageSize(file)).toEqual({ width: 1920, height: 1080 });
  });

  test("reads a lossless VP8L frame", () => {
    // 14 bits of width - 1, then 14 bits of height - 1, little-endian after the 0x2f signature.
    const packed = (1000 - 1) | ((750 - 1) << 14);
    expect(readImageSize(webp("VP8L", [0x2f, ...u32le(packed), 0]))).toEqual({ width: 1000, height: 750 });
  });

  test("reads the canvas of an extended VP8X file", () => {
    const file = webp("VP8X", [0, 0, 0, 0, ...u24le(9000 - 1), ...u24le(8000 - 1)]);
    expect(readImageSize(file)).toEqual({ width: 9000, height: 8000 });
  });

  test("is unreadable when the VP8 start code is missing", () => {
    expect(readImageSize(webp("VP8 ", [0, 0, 0, 1, 2, 3, ...u16le(10), ...u16le(10)]))).toBeNull();
  });
});

describe("readImageSize: other files", () => {
  test("is unreadable for bytes that are no known image", () => {
    expect(readImageSize(bytes(ascii("%PDF-1.7 hello")))).toBeNull();
    expect(readImageSize(new Uint8Array())).toBeNull();
  });
});
