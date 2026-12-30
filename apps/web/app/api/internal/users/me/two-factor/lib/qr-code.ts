import qrcode from "qrcode-generator";

/**
 * The QR code of `text` as an SVG data URL, for an `<img>`. SVG scales to any size without blurring, and
 * `qrcode-generator` is already in the app through `qr-code-styling`. Error correction M and a quiet zone
 * of four modules, as the `qrcode` package drew it before.
 */
export const toQrCodeSvgDataUrl = (text: string): string => {
  const code = qrcode(0, "M");
  // Byte mode reads one byte per character (`charCodeAt & 0xff`), so hand it the UTF-8 bytes as a binary
  // string: a non-ASCII character in an issuer or account name stays intact.
  code.addData(Buffer.from(text, "utf8").toString("latin1"), "Byte");
  code.make();
  const svg = code.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
};
