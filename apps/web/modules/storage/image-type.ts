/**
 * An image's type told from its first bytes (its magic number), never from its name or the uploader's
 * `Content-Type`, which are only hints (`CODING_STANDARDS.md`, "File Uploads and Downloads"). Covers the
 * image types the app shows from uploads: PNG, JPEG, WebP and GIF.
 */

export type TSniffedImageType = "png" | "jpeg" | "webp" | "gif";

/** How many leading bytes `sniffImageType` reads: the longest signature, WebP's `RIFF....WEBP`. */
export const IMAGE_SIGNATURE_BYTES = 12;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const GIF87A = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61];
const GIF89A = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

const hasBytesAt = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length &&
  signature.every((byte, index) => bytes[offset + index] === byte);

/** The image type the bytes start with, or `null` when they are none of the four. */
export const sniffImageType = (bytes: Uint8Array): TSniffedImageType | null => {
  if (hasBytesAt(bytes, PNG)) return "png";
  if (hasBytesAt(bytes, JPEG)) return "jpeg";
  if (hasBytesAt(bytes, GIF87A) || hasBytesAt(bytes, GIF89A)) return "gif";
  if (hasBytesAt(bytes, RIFF) && hasBytesAt(bytes, WEBP, 8)) return "webp";
  return null;
};

const EXTENSION_TYPES: Readonly<Record<string, TSniffedImageType>> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
  gif: "gif",
};

/**
 * Whether the bytes are a PNG, JPEG, WebP or GIF image of the type the file's extension names. The file
 * is served with the type its extension names, so a `.gif` holding anything but a GIF is refused.
 */
export const isImageOfItsExtension = (bytes: Uint8Array, fileName: string): boolean => {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  const expected = Object.hasOwn(EXTENSION_TYPES, extension) ? EXTENSION_TYPES[extension] : null;
  return expected !== null && sniffImageType(bytes) === expected;
};
