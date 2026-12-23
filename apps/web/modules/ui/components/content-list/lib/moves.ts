import type {
  TContentListDirection,
  TContentListItem,
  TContentListItemOf,
  TContentListLimits,
  TContentListSection,
} from "../types";

/*
 * The list's edits as pure functions. Each returns a new array (the input is never changed), or the input
 * itself when the edit is not possible, so a caller can tell "nothing happened" by identity.
 */

export interface TItemPosition {
  sectionIndex: number;
  itemIndex: number;
}

export const findItemPosition = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string
): TItemPosition | null => {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
    const itemIndex = sections[sectionIndex].items.findIndex((item) => item.id === itemId);
    if (itemIndex !== -1) return { sectionIndex, itemIndex };
  }
  return null;
};

/** The Section holds as many items as the limit allows. */
export const isSectionFull = (
  section: TContentListSection,
  limits: TContentListLimits | undefined
): boolean => limits?.maxItemsPerSection !== undefined && section.items.length >= limits.maxItemsPerSection;

const withItems = <TSection extends TContentListSection>(
  section: TSection,
  items: TContentListItemOf<TSection>[]
): TSection => ({ ...section, items });

/**
 * Moves an item to `toIndex` of the Section `toSectionId`, counted in that Section as it is after the
 * item left its old place. The same Section reorders; another Section takes it (also an empty one) unless
 * it is full.
 */
export const moveItem = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  toSectionId: string,
  toIndex: number,
  limits?: TContentListLimits
): readonly TSection[] => {
  const from = findItemPosition(sections, itemId);
  const toSectionIndex = sections.findIndex((section) => section.id === toSectionId);
  if (!from || toSectionIndex === -1) return sections;
  const crossing = from.sectionIndex !== toSectionIndex;
  if (crossing && isSectionFull(sections[toSectionIndex], limits)) return sections;

  const item = sections[from.sectionIndex].items[from.itemIndex];
  const next = sections.map((section) => withItems(section, [...section.items]));
  next[from.sectionIndex].items.splice(from.itemIndex, 1);
  const target = next[toSectionIndex].items;
  const index = Math.max(0, Math.min(toIndex, target.length));
  if (!crossing && index === from.itemIndex) return sections;
  target.splice(index, 0, item);
  return next;
};

/** Where Move up / Move down takes an item, or null when it is already first or last, or the next Section is full. */
const stepTarget = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  direction: TContentListDirection,
  limits?: TContentListLimits
): { sectionId: string; index: number } | null => {
  const from = findItemPosition(sections, itemId);
  if (!from) return null;
  const section = sections[from.sectionIndex];
  if (direction === "up") {
    if (from.itemIndex > 0) return { sectionId: section.id, index: from.itemIndex - 1 };
    // The first item of a Section goes to the end of the Section above.
    const above = sections[from.sectionIndex - 1];
    if (!above || isSectionFull(above, limits)) return null;
    return { sectionId: above.id, index: above.items.length };
  }
  if (from.itemIndex < section.items.length - 1) return { sectionId: section.id, index: from.itemIndex + 1 };
  // The last item of a Section goes to the start of the Section below.
  const below = sections[from.sectionIndex + 1];
  if (!below || isSectionFull(below, limits)) return null;
  return { sectionId: below.id, index: 0 };
};

export const canMoveItemByStep = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  direction: TContentListDirection,
  limits?: TContentListLimits
): boolean => stepTarget(sections, itemId, direction, limits) !== null;

/** The row menu's Move up / Move down for an item, crossing into the next Section at a Section's edge. */
export const moveItemByStep = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  direction: TContentListDirection,
  limits?: TContentListLimits
): readonly TSection[] => {
  const target = stepTarget(sections, itemId, direction, limits);
  if (!target) return sections;
  return moveItem(sections, itemId, target.sectionId, target.index, limits);
};

/** Moves a Section, with its items, to `toIndex`. */
export const moveSection = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string,
  toIndex: number
): readonly TSection[] => {
  const fromIndex = sections.findIndex((section) => section.id === sectionId);
  const index = Math.max(0, Math.min(toIndex, sections.length - 1));
  if (fromIndex === -1 || fromIndex === index) return sections;
  const next = [...sections];
  const [section] = next.splice(fromIndex, 1);
  next.splice(index, 0, section);
  return next;
};

export const canMoveSectionByStep = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string,
  direction: TContentListDirection
): boolean => {
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index === -1) return false;
  return direction === "up" ? index > 0 : index < sections.length - 1;
};

export const moveSectionByStep = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string,
  direction: TContentListDirection
): readonly TSection[] => {
  if (!canMoveSectionByStep(sections, sectionId, direction)) return sections;
  const index = sections.findIndex((section) => section.id === sectionId);
  return moveSection(sections, sectionId, direction === "up" ? index - 1 : index + 1);
};

export const addItem = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string,
  item: TContentListItemOf<TSection>,
  limits?: TContentListLimits
): readonly TSection[] => {
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index === -1 || isSectionFull(sections[index], limits)) return sections;
  return sections.map((section, i) => (i === index ? withItems(section, [...section.items, item]) : section));
};

export const canAddSection = (sections: readonly TContentListSection[], limits?: TContentListLimits) =>
  limits?.maxSections === undefined || sections.length < limits.maxSections;

export const addSection = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  section: TSection,
  limits?: TContentListLimits
): readonly TSection[] => (canAddSection(sections, limits) ? [...sections, section] : sections);

const copyItem = <TItem extends TContentListItem>(item: TItem, createId: () => string): TItem => ({
  ...structuredClone(item),
  id: createId(),
});

export const canDuplicateItem = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  onceTypes: ReadonlySet<string>,
  limits?: TContentListLimits
): boolean => {
  const at = findItemPosition(sections, itemId);
  if (!at) return false;
  const section = sections[at.sectionIndex];
  return !onceTypes.has(section.items[at.itemIndex].type) && !isSectionFull(section, limits);
};

/** Puts a copy with a new id right after the item. A type that exists only once is never copied. */
export const duplicateItem = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string,
  createId: () => string,
  onceTypes: ReadonlySet<string>,
  limits?: TContentListLimits
): readonly TSection[] => {
  if (!canDuplicateItem(sections, itemId, onceTypes, limits)) return sections;
  const at = findItemPosition(sections, itemId);
  if (!at) return sections;
  return sections.map((section, i) => {
    if (i !== at.sectionIndex) return section;
    const items = [...section.items];
    items.splice(at.itemIndex + 1, 0, copyItem(items[at.itemIndex], createId));
    return withItems(section, items);
  });
};

/**
 * Puts a copy of the Section right after it, with new ids for the Section and its items. Items of a type
 * that exists only once stay in the original.
 */
export const duplicateSection = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string,
  createId: () => string,
  onceTypes: ReadonlySet<string>,
  limits?: TContentListLimits
): readonly TSection[] => {
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index === -1 || !canAddSection(sections, limits)) return sections;
  const original = sections[index];
  const copy: TSection = {
    ...structuredClone(original),
    id: createId(),
    items: original.items.filter((item) => !onceTypes.has(item.type)).map((item) => copyItem(item, createId)),
  };
  const next = [...sections];
  next.splice(index + 1, 0, copy);
  return next;
};

export const deleteItem = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  itemId: string
): readonly TSection[] => {
  const at = findItemPosition(sections, itemId);
  if (!at) return sections;
  return sections.map((section, i) =>
    i === at.sectionIndex
      ? withItems(
          section,
          section.items.filter((item) => item.id !== itemId)
        )
      : section
  );
};

/** Every list keeps at least one Section. */
export const canDeleteSection = (sections: readonly TContentListSection[]) => sections.length > 1;

/** Deletes a Section and its items. The last Section stays. */
export const deleteSection = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  sectionId: string
): readonly TSection[] => {
  if (!canDeleteSection(sections) || !sections.some((section) => section.id === sectionId)) return sections;
  return sections.filter((section) => section.id !== sectionId);
};

/** Types marked `once` that are already somewhere in the list. */
export const getPresentOnceTypes = (
  sections: readonly TContentListSection[],
  onceTypes: ReadonlySet<string>
): Set<string> => {
  const present = new Set<string>();
  for (const section of sections) {
    for (const item of section.items) if (onceTypes.has(item.type)) present.add(item.type);
  }
  return present;
};

/**
 * Where a dragged item lands when it is over `over`: the end of a Section it is dragged onto (an empty one
 * too), or the place of the item it is over. In its own Section it takes the other item's place, as a
 * sortable list does; in another Section it goes before that item, or after it when `placeAfter` (the
 * pointer is past the item's middle). Null when the item is not in the list.
 */
export const getItemDropTarget = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  activeItemId: string,
  over: { id: string; kind: "item" | "section" },
  placeAfter: boolean
): { sectionId: string; index: number } | null => {
  const from = findItemPosition(sections, activeItemId);
  if (!from) return null;
  if (over.kind === "section") {
    const section = sections.find((s) => s.id === over.id);
    if (!section) return null;
    if (section.id === sections[from.sectionIndex].id)
      return { sectionId: section.id, index: from.itemIndex };
    return { sectionId: section.id, index: section.items.length };
  }
  const at = findItemPosition(sections, over.id);
  if (!at) return null;
  const sectionId = sections[at.sectionIndex].id;
  if (at.sectionIndex === from.sectionIndex) return { sectionId, index: at.itemIndex };
  return { sectionId, index: at.itemIndex + (placeAfter ? 1 : 0) };
};

/** Both lists hold the same Sections in the same order, each with the same items in the same order. */
export const hasSameOrder = (a: readonly TContentListSection[], b: readonly TContentListSection[]): boolean =>
  a.length === b.length &&
  a.every(
    (section, i) =>
      section.id === b[i].id &&
      section.items.length === b[i].items.length &&
      section.items.every((item, j) => item.id === b[i].items[j].id)
  );

/**
 * Replays where a drag left a row onto `sections`, the list as it is now: the drag ran on `started`, a
 * copy taken when it began, and the caller may have changed the list since. Returns `sections` itself
 * when the drag moved nothing (a move from the row menu meanwhile stays), when the row ends where it
 * already is, or when its place no longer exists.
 */
export const replayDrop = <TSection extends TContentListSection>(
  sections: readonly TSection[],
  started: readonly TSection[],
  dropped: readonly TSection[],
  rowId: string,
  limits?: TContentListLimits
): readonly TSection[] => {
  if (hasSameOrder(dropped, started)) return sections;
  const sectionIndex = dropped.findIndex((section) => section.id === rowId);
  if (sectionIndex !== -1) return moveSection(sections, rowId, sectionIndex);
  const at = findItemPosition(dropped, rowId);
  if (!at) return sections;
  return moveItem(sections, rowId, dropped[at.sectionIndex].id, at.itemIndex, limits);
};
