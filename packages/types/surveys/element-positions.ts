/**
 * Where each element of a survey sits, for the checks that a question names an earlier question
 * (copied options, ENG-6938; piped Other text, ENG-7427). Pure and Zod-free: it reads blocks as the
 * validator sees them, before the schema has parsed them.
 */

type TRecord = Record<string, unknown>;

/** An element with its block, its index in the block, and its index in survey order. */
export type TPositionedElement = {
  blockIndex: number;
  elementIndex: number;
  flatIndex: number;
  element: TRecord;
};

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every element of `blocks`, in survey order. Anything that isn't an object is left out. */
export const collectElementPositions = (blocks: readonly unknown[]): TPositionedElement[] => {
  const elements: TPositionedElement[] = [];
  blocks.forEach((block, blockIndex) => {
    if (!isRecord(block) || !Array.isArray(block.elements)) return;
    block.elements.forEach((element: unknown, elementIndex: number) => {
      if (isRecord(element)) elements.push({ blockIndex, elementIndex, flatIndex: elements.length, element });
    });
  });
  return elements;
};

/** The positions by element id; the first element wins when ids repeat. */
export const indexPositionsById = (
  elements: readonly TPositionedElement[]
): Map<string, TPositionedElement> => {
  const byId = new Map<string, TPositionedElement>();
  for (const entry of elements) {
    const id = entry.element.id;
    if (typeof id === "string" && !byId.has(id)) byId.set(id, entry);
  }
  return byId;
};

/**
 * The key of an element's position in the document, as the server fills cache per-element work: one
 * rule for both fills, so a plan and the build that applies it cannot disagree about an element.
 */
export const positionedElementKey = (blockIndex: number, elementIndex: number): string =>
  `${String(blockIndex)}.${String(elementIndex)}`;
