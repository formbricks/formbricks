import { describe, expect, test } from "vitest";
import { decodeQrDataUrl } from "./__fixtures__/decode-qr";
import { toQrCodeSvgDataUrl } from "./qr-code";

describe("toQrCodeSvgDataUrl", () => {
  test("draws an SVG that decodes back to the same otpauth:// URI", async () => {
    const uri = "otpauth://totp/Formbricks:ana%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Formbricks";
    const dataUrl = toQrCodeSvgDataUrl(uri);
    expect(dataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await decodeQrDataUrl(dataUrl)).toBe(uri);
  });

  test("keeps characters outside ASCII", async () => {
    const uri = "otpauth://totp/Straße Köln:ana?secret=JBSWY3DPEHPK3PXP&issuer=Straße Köln 😀";
    expect(await decodeQrDataUrl(toQrCodeSvgDataUrl(uri))).toBe(uri);
  });
});
