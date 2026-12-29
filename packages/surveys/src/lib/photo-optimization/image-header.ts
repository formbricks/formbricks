export interface TImageSize {
  width: number;
  height: number;
}

/**
 * The size a photo shows at, read from the first bytes of its file without decoding any pixels:
 * JPEG frame headers (turned by the Exif orientation), HEIC/HEIF `ispe` boxes (turned by `irot`)
 * and WebP VP8/VP8L/VP8X headers. Returns null when the bytes are no image we know or the header
 * is cut off or broken; the optimizer treats that like a photo over the pixel limit.
 */
export const readImageSize = (bytes: Uint8Array): TImageSize | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const size = readJpegSize(view) ?? readHeifSize(view) ?? readWebpSize(view);
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch (error) {
    // A DataView read past the end throws a RangeError: the header is cut off.
    if (error instanceof RangeError) return null;
    throw error;
  }
};

const isAscii = (view: DataView, offset: number, text: string): boolean =>
  offset + text.length <= view.byteLength &&
  Array.from(text).every((char, index) => view.getUint8(offset + index) === char.codePointAt(0));

const turned = (size: TImageSize, quarterTurn: boolean): TImageSize =>
  quarterTurn ? { width: size.height, height: size.width } : size;

// Start-of-frame markers carry the size; C4 (DHT), C8 (JPG) and CC (DAC) share the range but don't.
const isStartOfFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
const START_OF_SCAN = 0xda;
const EXIF_ORIENTATION_TAG = 0x0112;

/**
 * The JPEG segments before the image data, each with its marker and offset. Stops at the scan (the
 * pixels), at bytes that aren't a marker, or at a segment that runs past the end of the bytes.
 */
function* jpegSegments(view: DataView): Generator<{ marker: number; offset: number }> {
  let offset = 2;
  while (offset + 4 <= view.byteLength && view.getUint8(offset) === 0xff) {
    const marker = view.getUint8(offset + 1);
    // Fill bytes and markers without a length (TEM, RSTn) carry nothing.
    if (marker === 0xff) {
      offset += 1;
    } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
    } else {
      const end = offset + 2 + view.getUint16(offset + 2);
      if (marker === START_OF_SCAN || end > view.byteLength) return;
      yield { marker, offset };
      offset = end;
    }
  }
}

const readJpegSize = (view: DataView): TImageSize | null => {
  if (view.getUint16(0) !== 0xffd8) return null;
  let quarterTurn = false;
  for (const { marker, offset } of jpegSegments(view)) {
    if (isStartOfFrame(marker)) {
      const size = { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      return turned(size, quarterTurn);
    }
    if (marker === 0xe1 && isAscii(view, offset + 4, "Exif\0\0")) {
      quarterTurn = readExifOrientation(view, offset + 10) >= 5;
    }
  }
  return null;
};

const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "mif1", "msf1"]);

/**
 * Calls `visit` with each box's type and payload range between `start` and `end`. With `truncated`,
 * the bytes are only the start of the file, so a top-level box running past them ends the walk
 * instead of failing it: a photo's `mdat` is megabytes long and follows the `meta` this reads.
 */
const forEachBox = (
  view: DataView,
  start: number,
  end: number,
  visit: (type: string, payload: number, boxEnd: number) => void,
  truncated = false
): void => {
  let offset = start;
  while (offset + 8 <= end) {
    const size = view.getUint32(offset);
    const type = String.fromCodePoint(...new Uint8Array(view.buffer, view.byteOffset + offset + 4, 4));
    // Size 0 runs to the end of the file; size 1 (a 64-bit size) is only used for media data.
    const boxEnd = size === 0 ? end : offset + size;
    if (truncated && (size === 1 || boxEnd > end)) return;
    if (size === 1 || boxEnd < offset + 8 || boxEnd > end) throw new RangeError("box out of range");
    visit(type, offset + 8, boxEnd);
    offset = boxEnd;
  }
};

/**
 * HEIC photos are a grid of tiles plus a thumbnail, each with its own `ispe` size. The largest one is
 * the whole image, which is what the pixel limit is about, so this skips the item graph.
 */
const readHeifSize = (view: DataView): TImageSize | null => {
  if (!isAscii(view, 4, "ftyp")) return null;
  const brand = String.fromCodePoint(...new Uint8Array(view.buffer, view.byteOffset + 8, 4));
  if (!HEIF_BRANDS.has(brand)) return null;
  // An object, not two lets: TypeScript doesn't see assignments made inside the callbacks below.
  const found: { largest: TImageSize | null; quarterTurn: boolean } = { largest: null, quarterTurn: false };
  const inProperties = (type: string, payload: number): void => {
    if (type === "ispe") {
      const size = { width: view.getUint32(payload + 4), height: view.getUint32(payload + 8) };
      const { largest } = found;
      if (!largest || size.width * size.height > largest.width * largest.height) found.largest = size;
    } else if (type === "irot") {
      found.quarterTurn = (view.getUint8(payload) & 1) === 1;
    }
  };
  forEachBox(
    view,
    0,
    view.byteLength,
    (type, payload, end) => {
      if (type !== "meta") return;
      // `meta` is a full box: 4 bytes of version and flags before its children.
      forEachBox(view, payload + 4, end, (child, childPayload, childEnd) => {
        if (child !== "iprp") return;
        forEachBox(view, childPayload, childEnd, (grandchild, ipco, ipcoEnd) => {
          if (grandchild === "ipco") forEachBox(view, ipco, ipcoEnd, inProperties);
        });
      });
    },
    true
  );
  return found.largest ? turned(found.largest, found.quarterTurn) : null;
};

const readUint24le = (view: DataView, offset: number): number =>
  view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);

/** The first chunk after the RIFF header says which of the three WebP formats this is. */
const readWebpSize = (view: DataView): TImageSize | null => {
  if (!isAscii(view, 0, "RIFF") || !isAscii(view, 8, "WEBP")) return null;
  if (isAscii(view, 12, "VP8 ")) {
    if (view.getUint8(23) !== 0x9d || view.getUint8(24) !== 0x01 || view.getUint8(25) !== 0x2a) return null;
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (isAscii(view, 12, "VP8L")) {
    if (view.getUint8(20) !== 0x2f) return null;
    const packed = view.getUint32(21, true);
    return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
  }
  if (isAscii(view, 12, "VP8X")) {
    return { width: readUint24le(view, 24) + 1, height: readUint24le(view, 27) + 1 };
  }
  return null;
};

/** The Exif orientation (1–8) from a TIFF header at `tiff`, or 1 when it has none. */
const readExifOrientation = (view: DataView, tiff: number): number => {
  const little = isAscii(view, tiff, "II");
  const ifd = tiff + view.getUint32(tiff + 4, little);
  const count = view.getUint16(ifd, little);
  for (let index = 0; index < count; index++) {
    const entry = ifd + 2 + index * 12;
    if (view.getUint16(entry, little) === EXIF_ORIENTATION_TAG) return view.getUint16(entry + 8, little);
  }
  return 1;
};
