import type { Announcements, ScreenReaderInstructions, UniqueIdentifier } from "@dnd-kit/core";
import { useTranslation } from "react-i18next";
import type { TContentListItemOf, TContentListItemType, TContentListSection } from "../types";
import { findItemPosition } from "./moves";

/**
 * What a screen reader hears during a drag: the rows by name and place ("Image, position 2 in Section 1"),
 * never their ids. The row menu's Move up and Move down remain the plain keyboard way to reorder.
 */
export const useDragAccessibility = <TSection extends TContentListSection>(
  list: readonly TSection[],
  sectionLabel: (section: TSection, index: number) => string,
  itemTypes: readonly TContentListItemType<TContentListItemOf<TSection>>[]
): { announcements: Announcements; screenReaderInstructions: ScreenReaderInstructions } => {
  const { t } = useTranslation();

  const describeSection = (index: number) =>
    t("common.content_list.drag_row_section", {
      name: sectionLabel(list[index], index),
      position: index + 1,
    });

  /** The row's name alone, which stays true while it moves. */
  const nameOf = (id: UniqueIdentifier): string => {
    const rowId = String(id);
    const sectionIndex = list.findIndex((section) => section.id === rowId);
    if (sectionIndex !== -1) return sectionLabel(list[sectionIndex], sectionIndex);
    const at = findItemPosition(list, rowId);
    if (!at) return "";
    const item = list[at.sectionIndex].items[at.itemIndex];
    return itemTypes.find((itemType) => itemType.type === item.type)?.label ?? item.type;
  };

  /** The row's name and where it is now. */
  const describe = (id: UniqueIdentifier): string => {
    const rowId = String(id);
    const sectionIndex = list.findIndex((section) => section.id === rowId);
    if (sectionIndex !== -1) return describeSection(sectionIndex);
    const at = findItemPosition(list, rowId);
    if (!at) return "";
    return t("common.content_list.drag_row_item", {
      name: nameOf(rowId),
      position: at.itemIndex + 1,
      section: describeSection(at.sectionIndex),
    });
  };

  return {
    screenReaderInstructions: { draggable: t("common.content_list.drag_instructions") },
    announcements: {
      onDragStart: ({ active }) => t("common.content_list.drag_start", { name: describe(active.id) }),
      onDragOver: ({ active, over }) => {
        if (!over) return t("common.content_list.drag_over_none", { name: nameOf(active.id) });
        if (over.id === active.id) return undefined;
        return t("common.content_list.drag_over", { name: nameOf(active.id), target: describe(over.id) });
      },
      onDragEnd: ({ active, over }) =>
        over
          ? t("common.content_list.drag_end", { name: nameOf(active.id), target: describe(over.id) })
          : t("common.content_list.drag_cancel", { name: nameOf(active.id) }),
      onDragCancel: ({ active }) => t("common.content_list.drag_cancel", { name: nameOf(active.id) }),
    },
  };
};
