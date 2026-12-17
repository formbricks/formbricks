import { load } from "exifreader";
import { crc32 } from "node:zlib";
import { describe, expect, test } from "vitest";
import { encodeCaptureTime, readCaptureTime } from "./capture-time";
import { readAscii, walkPng } from "./image-header";
import { writeOutputMetadata } from "./output-metadata";

// A synthetic JPEG envelope: metadata parsing does not decode its scan bytes.
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xfe, 0, 8, 115, 101, 99, 114, 101, 116, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0,
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0, 0xff, 0xd9,
]);
const png = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    "base64"
  )
);
const time = { date: "2026:12:15 09:12:34", offset: "+05:30", subsecond: "123456" };

// Synthetic source EXIF containing a device make and GPS coordinates, independently read below.
const privateSource = (): Uint8Array<ArrayBuffer> => {
  const tiff = new Uint8Array(150);
  const view = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const entry = (position: number, tag: number, type: number, count: number, value: number) => {
    view.setUint16(position, tag, true);
    view.setUint16(position + 2, type, true);
    view.setUint32(position + 4, count, true);
    view.setUint32(position + 8, value, true);
  };
  view.setUint16(8, 3, true);
  entry(10, 0x010f, 2, 7, 50);
  entry(22, 0x8769, 4, 1, 58);
  entry(34, 0x8825, 4, 1, 76);
  tiff.set(new TextEncoder().encode("Camera\0"), 50);
  view.setUint16(58, 1, true);
  entry(60, 0x9003, 2, 20, 106);
  view.setUint16(76, 2, true);
  entry(78, 1, 2, 2, 0x4e);
  entry(90, 2, 5, 3, 126);
  tiff.set(new TextEncoder().encode(`${time.date}\0`), 106);
  for (let index = 0; index < 3; index++) {
    view.setUint32(126 + index * 8, index + 1, true);
    view.setUint32(130 + index * 8, 1, true);
  }
  const app1 = new Uint8Array(tiff.length + 10);
  app1.set([0xff, 0xe1]);
  new DataView(app1.buffer).setUint16(2, tiff.length + 8);
  app1.set([69, 120, 105, 102, 0, 0], 4);
  app1.set(tiff, 10);
  const source = new Uint8Array(jpeg.length + app1.length);
  source.set(jpeg.subarray(0, 2));
  source.set(app1, 2);
  source.set(jpeg.subarray(2), 2 + app1.length);
  return source;
};

describe("capture-time-only output", () => {
  test("removes GPS and device tags present in the source while keeping its raw capture time", async () => {
    const source = privateSource();
    const before = load(source.buffer, { expanded: true });
    expect(before.exif?.Make?.value).toEqual(["Camera"]);
    expect(before.exif?.GPSLatitude?.value).toHaveLength(3);
    const capture = await readCaptureTime(source.buffer);
    expect(capture).toEqual({ date: time.date });
    const output = writeOutputMetadata(source, "image/jpeg", capture);
    const after = load(output.buffer, { expanded: true });
    expect(after.exif?.DateTimeOriginal?.value).toEqual([time.date]);
    expect(after.exif?.Make).toBeUndefined();
    expect(after.exif?.GPSLatitude).toBeUndefined();
    expect(after.gps).toBeUndefined();
  });
  test.each(["image/jpeg", "image/png"] as const)(
    "retains the raw timestamp in %s through an independent reader",
    async (type) => {
      const output = writeOutputMetadata(type === "image/png" ? png : jpeg, type, time);
      const tags = load(output.buffer, { expanded: true });
      expect(tags.exif?.DateTimeOriginal?.value).toEqual([time.date]);
      expect(tags.exif?.OffsetTimeOriginal?.value).toEqual([time.offset]);
      expect(tags.exif?.SubSecTimeOriginal?.value).toEqual([time.subsecond]);
      expect(tags.gps).toBeUndefined();
      expect(tags.exif?.Make).toBeUndefined();
      expect(tags.Thumbnail).toBeUndefined();
      expect(await readCaptureTime(output.buffer)).toEqual(time);
    }
  );

  test("does not invent an offset or capture time", async () => {
    const output = writeOutputMetadata(jpeg, "image/jpeg", { date: time.date });
    expect(await readCaptureTime(output.buffer)).toEqual({ date: time.date });
    expect(await readCaptureTime(writeOutputMetadata(jpeg, "image/jpeg").buffer)).toBeUndefined();
  });

  test("removes old metadata instead of copying the source EXIF and comments", () => {
    const encoded = writeOutputMetadata(jpeg, "image/jpeg", time);
    const rewritten = writeOutputMetadata(encoded, "image/jpeg");
    expect(readAscii(rewritten, 0, rewritten.length)).not.toContain("secret");
    expect(load(rewritten.buffer, { expanded: true }).exif).toBeUndefined();
  });

  test("writes a valid PNG eXIf checksum and preserves pixel chunks", () => {
    const output = writeOutputMetadata(png, "image/png", time);
    const names: string[] = [];
    walkPng(output, (type, start, end) => {
      names.push(type);
      if (type === "eXIf") {
        expect(new DataView(output.buffer).getUint32(end - 4)).toBe(
          crc32(output.subarray(start + 4, end - 4))
        );
      }
    });
    expect(names).toEqual(["IHDR", "eXIf", "IDAT", "IEND"]);
  });

  test("does not include unrelated EXIF tags in the serialized TIFF", () => {
    const bytes = encodeCaptureTime(time);
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(8, true)).toBe(1);
    expect(view.getUint16(26, true)).toBe(3);
    expect([view.getUint16(28, true), view.getUint16(40, true), view.getUint16(52, true)]).toEqual([
      0x9003, 0x9011, 0x9291,
    ]);
  });
});
