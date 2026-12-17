import {
  type CollisionDetection,
  type DroppableContainer,
  closestCenter,
  pointerWithin,
  rectIntersection,
} from "@dnd-kit/core";

type TWithData = { data: { current?: unknown } };

const kindOf = (node: TWithData): string | undefined =>
  (node.data.current as { kind?: string } | undefined)?.kind;

const sectionOf = (container: DroppableContainer): string | undefined =>
  (container.data.current as { sectionId?: string } | undefined)?.sectionId;

/**
 * A Section is dragged among Sections only. An item first finds the Section under the pointer (or, with
 * the keyboard, the one it overlaps), then the closest item in it; an empty Section is itself the target.
 */
export const contentListCollision: CollisionDetection = (args) => {
  const sections = args.droppableContainers.filter((container) => kindOf(container) === "section");
  if (kindOf(args.active) === "section") {
    return closestCenter({ ...args, droppableContainers: sections });
  }

  const withinSections = pointerWithin({ ...args, droppableContainers: sections });
  const sectionHits =
    withinSections.length > 0 ? withinSections : rectIntersection({ ...args, droppableContainers: sections });
  const items = args.droppableContainers.filter((container) => kindOf(container) === "item");
  if (sectionHits.length === 0) return closestCenter({ ...args, droppableContainers: items });

  const sectionId = String(sectionHits[0].id);
  const itemsInSection = items.filter((container) => sectionOf(container) === sectionId);
  if (itemsInSection.length === 0) return [sectionHits[0]];
  return closestCenter({ ...args, droppableContainers: itemsInSection });
};
