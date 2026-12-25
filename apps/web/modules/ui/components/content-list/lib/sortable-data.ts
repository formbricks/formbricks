/** The two kinds of row the list drags. */
export type TRowKind = "section" | "item";

/** What each draggable carries, so collision detection and the drop can tell Sections from items. */
export type TSortableData = { kind: "section" } | { kind: "item"; sectionId: string };

/** Reads a draggable's data (dnd-kit adds its own keys beside ours); null when it is not one of ours. */
export const readSortableData = (ref: { current?: unknown }): TSortableData | null => {
  const data = ref.current;
  if (typeof data !== "object" || data === null || !("kind" in data)) return null;
  if (data.kind === "section") return { kind: "section" };
  if (data.kind === "item" && "sectionId" in data && typeof data.sectionId === "string") {
    return { kind: "item", sectionId: data.sectionId };
  }
  return null;
};
