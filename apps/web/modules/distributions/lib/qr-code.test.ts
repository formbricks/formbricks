import { describe, expect, test } from "vitest";
import { getQRCodeFileName, getQRCodeOptions } from "./qr-code";

describe("getQRCodeOptions", () => {
  test("should return correct QR code options for given width and height", () => {
    const width = 300;
    const height = 300;
    const options = getQRCodeOptions(width, height);

    expect(options).toEqual({
      width,
      height,
      type: "svg",
      data: "",
      margin: 0,
      qrOptions: {
        typeNumber: 0,
        mode: "Byte",
        errorCorrectionLevel: "L",
      },
      imageOptions: {
        saveAsBlob: true,
        hideBackgroundDots: false,
        imageSize: 0,
        margin: 0,
      },
      dotsOptions: {
        type: "extra-rounded",
        color: "#000000",
        roundSize: true,
      },
      backgroundOptions: {
        color: "#ffffff",
      },
      cornersSquareOptions: {
        type: "dot",
        color: "#000000",
      },
      cornersDotOptions: {
        type: "dot",
        color: "#000000",
      },
    });
  });

  test("should return correct QR code options for different width and height", () => {
    const width = 150;
    const height = 200;
    const options = getQRCodeOptions(width, height);

    expect(options.width).toBe(width);
    expect(options.height).toBe(height);
    expect(options.type).toBe("svg");
    // Check a few other properties to ensure the structure is consistent
    expect(options.dotsOptions?.type).toBe("extra-rounded");
    expect(options.backgroundOptions?.color).toBe("#ffffff");
  });
});

describe("getQRCodeFileName", () => {
  test("names the file after the distribution, in lower-case words joined by dashes", () => {
    expect(getQRCodeFileName("Congress Munich QR")).toBe("congress-munich-qr");
  });

  test("keeps letters in any script and drops the rest", () => {
    expect(getQRCodeFileName("  Stand #4 / Hall B: Ü-Bahn!  ")).toBe("stand-4-hall-b-ü-bahn");
  });

  test("falls back to qr-code when nothing usable is left", () => {
    expect(getQRCodeFileName("🎉 ???")).toBe("qr-code");
  });
});
