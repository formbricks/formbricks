import { describe, expect, test } from "vitest";
import { IMAGE_SIGNATURE_BYTES, isImageOfItsExtension, sniffImageType } from "./image-type";

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => new TextEncoder().encode(text);

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1);
const GIF89A = ascii("GIF89a\u0001\u0000\u0001\u0000\u0080\u0000");
const GIF87A = ascii("GIF87a\u0001\u0000\u0001\u0000\u0080\u0000");
const WEBP = new Uint8Array([...ascii("RIFF"), 0x24, 0, 0, 0, ...ascii("WEBP")]);

describe("sniffImageType", () => {
  test("tells each image type from its first bytes", () => {
    expect(sniffImageType(PNG)).toBe("png");
    expect(sniffImageType(JPEG)).toBe("jpeg");
    expect(sniffImageType(GIF89A)).toBe("gif");
    expect(sniffImageType(GIF87A)).toBe("gif");
    expect(sniffImageType(WEBP)).toBe("webp");
  });

  test("reads no more than its signature length", () => {
    expect(IMAGE_SIGNATURE_BYTES).toBe(WEBP.length);
  });

  test("refuses anything else: markup, a RIFF that isn't WebP, a cut-off header, nothing", () => {
    expect(sniffImageType(ascii('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
    expect(sniffImageType(ascii("<!DOCTYPE html><html>"))).toBeNull();
    expect(sniffImageType(new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")]))).toBeNull();
    expect(sniffImageType(ascii("GIF8"))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe("isImageOfItsExtension", () => {
  test("accepts a GIF named .gif, and each other image under its own extension", () => {
    expect(isImageOfItsExtension(GIF89A, "banner--fid--1.gif")).toBe(true);
    expect(isImageOfItsExtension(PNG, "photo.PNG")).toBe(true);
    expect(isImageOfItsExtension(JPEG, "photo.jpg")).toBe(true);
    expect(isImageOfItsExtension(JPEG, "photo.jpeg")).toBe(true);
    expect(isImageOfItsExtension(WEBP, "photo.webp")).toBe(true);
  });

  test("refuses a .gif whose bytes are not a GIF, and an image under another image's extension", () => {
    expect(isImageOfItsExtension(ascii("<html><script>alert(1)</script>"), "evil.gif")).toBe(false);
    expect(isImageOfItsExtension(PNG, "photo.gif")).toBe(false);
    expect(isImageOfItsExtension(GIF89A, "photo.png")).toBe(false);
  });

  test("refuses a type it doesn't show, whatever the bytes", () => {
    expect(isImageOfItsExtension(GIF89A, "photo.svg")).toBe(false);
    expect(isImageOfItsExtension(PNG, "photo")).toBe(false);
    expect(isImageOfItsExtension(PNG, "photo.__proto__")).toBe(false);
  });
});
