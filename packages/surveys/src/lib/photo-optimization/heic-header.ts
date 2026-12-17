import { PHOTO_LIMITS, PhotoOptimizationError, checkPhotoDimensions } from "./limits";

type HeicBox = { type: string; content: number; end: number };
const readBox = (view: DataView, offset: number, end: number): HeicBox => {
  if (offset + 8 > end) throw new PhotoOptimizationError("invalid");
  const type = String.fromCodePoint(...new Uint8Array(view.buffer, view.byteOffset + offset + 4, 4));
  let size = view.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > end || view.getUint32(offset + 8) !== 0) throw new PhotoOptimizationError("invalid");
    size = view.getUint32(offset + 12);
    header = 16;
  } else if (size === 0) size = end - offset;
  if (size < header || offset + size > end) throw new PhotoOptimizationError("invalid");
  return { type, content: offset + header, end: offset + size };
};

const childrenStart = (view: DataView, box: HeicBox): number | undefined => {
  if (box.type === "meta") return box.content + 4;
  if (box.type === "iprp" || box.type === "ipco") return box.content;
  if (box.type !== "iinf") return undefined;
  if (box.content + 6 > box.end) throw new PhotoOptimizationError("invalid");
  return box.content + (view.getUint8(box.content) === 0 ? 6 : 8);
};

const checkProperties = (view: DataView, box: HeicBox): void => {
  if (box.type === "meta" && box.end - box.content > PHOTO_LIMITS.metadataBytes)
    throw new PhotoOptimizationError("source_limit");
  if (box.type !== "ispe") return;
  if (box.content + 12 > box.end) throw new PhotoOptimizationError("invalid");
  checkPhotoDimensions(view.getUint32(box.content + 4), view.getUint32(box.content + 8));
};

/** Bound the ISO-BMFF tree before a metadata finder or decoder builds its object graph. */
export const inspectHeicBoxes = (bytes: Uint8Array): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let count = 0;
  const walk = (start: number, end: number, depth: number): void => {
    if (depth > PHOTO_LIMITS.containerDepth) throw new PhotoOptimizationError("source_limit");
    if (start > end) throw new PhotoOptimizationError("invalid");
    let offset = start;
    while (offset < end) {
      if (++count > PHOTO_LIMITS.containerEntries) throw new PhotoOptimizationError("source_limit");
      const box = readBox(view, offset, end);
      checkProperties(view, box);
      const children = childrenStart(view, box);
      if (children !== undefined) walk(children, box.end, depth + 1);
      offset = box.end;
    }
  };
  walk(0, bytes.length, 0);
};
