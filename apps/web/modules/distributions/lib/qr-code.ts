import type { Options } from "qr-code-styling";

/** How a QR code is drawn, at a size in pixels: the preview and the downloaded PNG differ only in size. */
export const getQRCodeOptions = (width: number, height: number): Options => ({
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

/** The downloaded file's name (without extension), from the distribution's name. */
export const getQRCodeFileName = (distributionName: string): string =>
  distributionName
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join("-") || "qr-code";
