import jsQR from "jsqr";
import sharp from "sharp";

/** Rasterises a QR code data URL (PNG or SVG) and decodes it: its bytes, read as UTF-8. */
export const decodeQrDataUrl = async (dataUrl: string): Promise<string | undefined> => {
  const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const { data, info } = await sharp(image)
    .resize({ width: 400, kernel: "nearest" })
    .flatten({ background: "#ffffff" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  return decoded ? Buffer.from(decoded.binaryData).toString("utf8") : undefined;
};
