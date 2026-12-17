"use client";

import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { LockIcon, PlusIcon, RectangleHorizontalIcon, SquareIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ActionMenuButton } from "@/modules/ui/components/action-menu-button";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import {
  addItem,
  canAddSection,
  canDeleteSection,
  canDuplicateItem,
  canMoveItemByStep,
  canMoveSectionByStep,
  deleteItem,
  duplicateItem,
  duplicateSection,
  getPresentOnceTypes,
  isSectionFull,
  moveItemByStep,
  moveSectionByStep,
} from "../lib/moves";
import type {
  TContentListItemOf,
  TContentListItemType,
  TContentListLimits,
  TContentListSection,
} from "../types";
import { ContentListRow, type TContentListMenuEntry } from "./content-list-row";
import { SortableRow } from "./sortable-row";

interface ContentListSectionGroupProps<TSection extends TContentListSection> {
  section: TSection;
  index: number;
  /** The whole list, as drawn (the drag draft while a drag runs). */
  list: readonly TSection[];
  label: string;
  itemTypes: readonly TContentListItemType<TContentListItemOf<TSection>>[];
  openSet: ReadonlySet<string>;
  errorIds?: readonly string[];
  limits?: TContentListLimits;
  createId: () => string;
  commit: (next: readonly TSection[]) => void;
  setRowOpen: (rowId: string, open: boolean) => void;
  focusRowMenu: (rowId: string) => void;
  /** Focuses the first field of an open row's settings. */
  focusRowField: (rowId: string) => void;
  /** Deletes the Section, or asks first; returns the row whose menu takes focus afterwards. */
  onDeleteSection: (sectionId: string) => string | null;
  renderItemSettings: (
    item: TContentListItemOf<TSection>,
    context: { section: TSection; hasError: boolean }
  ) => ReactNode;
  getItemSummary?: (item: TContentListItemOf<TSection>) => ReactNode;
  renderSectionSettings?: (section: TSection, context: { index: number; hasError: boolean }) => ReactNode;
  getSectionSummary?: (section: TSection, index: number) => ReactNode;
}

/** One Section: its row, its items indented under it, and its own Add content at the end. */
export const ContentListSectionGroup = <TSection extends TContentListSection>({
  section,
  index,
  list,
  label,
  itemTypes,
  openSet,
  errorIds,
  limits,
  createId,
  commit,
  setRowOpen,
  focusRowMenu,
  focusRowField,
  onDeleteSection,
  renderItemSettings,
  getItemSummary,
  renderSectionSettings,
  getSectionSummary,
}: Readonly<ContentListSectionGroupProps<TSection>>) => {
  const { t } = useTranslation();
  // The item Add content just added, whose first field takes focus once the menu has closed.
  const addedItemId = useRef<string | null>(null);
  const errorSet = new Set(errorIds ?? []);
  const typesByType = new Map(itemTypes.map((itemType) => [itemType.type, itemType]));
  const onceTypes = new Set(itemTypes.filter((itemType) => itemType.once).map((itemType) => itemType.type));
  const presentOnce = getPresentOnceTypes(list, onceTypes);
  const isFull = isSectionFull(section, limits);
  const sectionFullReason = t("common.content_list.section_full", { max: limits?.maxItemsPerSection });

  const sectionMenu: TContentListMenuEntry[] = [
    {
      action: "move_up",
      disabled: !canMoveSectionByStep(list, section.id, "up"),
      onSelect: () => {
        commit(moveSectionByStep(list, section.id, "up"));
        return section.id;
      },
    },
    {
      action: "move_down",
      disabled: !canMoveSectionByStep(list, section.id, "down"),
      onSelect: () => {
        commit(moveSectionByStep(list, section.id, "down"));
        return section.id;
      },
    },
    {
      action: "duplicate",
      disabled: !canAddSection(list, limits),
      reason: t("common.content_list.sections_full", { max: limits?.maxSections }),
      onSelect: () => {
        commit(duplicateSection(list, section.id, createId, onceTypes, limits));
        return section.id;
      },
    },
    {
      action: "delete",
      disabled: !canDeleteSection(list),
      reason: t("common.content_list.last_section"),
      onSelect: () => onDeleteSection(section.id),
    },
  ];

  const itemMenu = (item: TContentListItemOf<TSection>): TContentListMenuEntry[] => [
    {
      action: "move_up",
      disabled: !canMoveItemByStep(list, item.id, "up", limits),
      onSelect: () => {
        commit(moveItemByStep(list, item.id, "up", limits));
        return item.id;
      },
    },
    {
      action: "move_down",
      disabled: !canMoveItemByStep(list, item.id, "down", limits),
      onSelect: () => {
        commit(moveItemByStep(list, item.id, "down", limits));
        return item.id;
      },
    },
    // An item that can exist only once has no Duplicate at all, not a disabled one.
    ...(onceTypes.has(item.type)
      ? []
      : [
          {
            action: "duplicate" as const,
            disabled: !canDuplicateItem(list, item.id, onceTypes, limits),
            reason: sectionFullReason,
            onSelect: () => {
              commit(duplicateItem(list, item.id, createId, onceTypes, limits));
              return item.id;
            },
          },
        ]),
    {
      action: "delete",
      onSelect: () => {
        commit(deleteItem(list, item.id));
        setRowOpen(item.id, false);
        return section.id;
      },
    },
  ];

  const addMenuItems = itemTypes.map((itemType) => {
    const alreadyThere = itemType.once === true && presentOnce.has(itemType.type);
    const reason = itemType.disabledReason ?? (alreadyThere ? t("common.content_list.only_once") : undefined);
    const Icon = itemType.icon;
    return {
      id: itemType.type,
      icon: <Icon className="size-4" aria-hidden="true" />,
      label: itemType.label,
      description: reason ?? itemType.help,
      disabled: reason !== undefined,
      onSelect: () => {
        const item = itemType.create();
        commit(addItem(list, section.id, item, limits));
        // A new item still needs its content, so it opens, and its first field takes focus when the menu
        // has closed (`onCloseAutoFocus`), as a new question's does in the survey editor.
        setRowOpen(item.id, true);
        addedItemId.current = item.id;
      },
    };
  });

  return (
    <SortableRow id={section.id} data={{ kind: "section" }} className="divide-y divide-slate-100">
      <ContentListRow
        rowId={section.id}
        icon={RectangleHorizontalIcon}
        label={label}
        summary={getSectionSummary?.(section, index)}
        hasError={errorSet.has(section.id)}
        open={openSet.has(section.id)}
        onOpenChange={renderSectionSettings ? setRowOpen : undefined}
        menuEntries={sectionMenu}
        focusRowMenu={focusRowMenu}>
        {renderSectionSettings?.(section, { index, hasError: errorSet.has(section.id) })}
      </ContentListRow>

      <SortableContext items={section.items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
        {section.items.map((item) => {
          const itemType = typesByType.get(item.type);
          const hasError = errorSet.has(item.id);
          return (
            <SortableRow key={item.id} id={item.id} data={{ kind: "item", sectionId: section.id }}>
              <ContentListRow
                rowId={item.id}
                className="pl-8"
                icon={itemType?.icon ?? SquareIcon}
                label={itemType?.label ?? item.type}
                summary={getItemSummary?.(item)}
                hasError={hasError}
                open={openSet.has(item.id)}
                onOpenChange={setRowOpen}
                menuEntries={itemMenu(item)}
                focusRowMenu={focusRowMenu}>
                {renderItemSettings(item, { section, hasError })}
              </ContentListRow>
            </SortableRow>
          );
        })}
      </SortableContext>

      {section.items.length === 0 && (
        <p className="py-3 pr-3 pl-11 text-sm text-slate-500">{t("common.content_list.nothing_here_yet")}</p>
      )}

      <div className="py-2 pr-3 pl-11">
        {isFull ? (
          // Locked, not disabled: it keeps its focus, so keyboard users reach the reason in the tooltip.
          <TooltipRenderer triggerClass="inline-flex" tooltipContent={sectionFullReason}>
            <Button type="button" variant="secondary" size="sm" aria-disabled="true">
              <LockIcon aria-hidden="true" />
              {t("common.content_list.add_content")}
            </Button>
          </TooltipRenderer>
        ) : (
          <ActionMenuButton
            label={t("common.content_list.add_content")}
            icon={<PlusIcon aria-hidden="true" />}
            items={addMenuItems}
            variant="secondary"
            size="sm"
            align="start"
            onCloseAutoFocus={(event) => {
              const added = addedItemId.current;
              addedItemId.current = null;
              if (!added) return;
              event.preventDefault();
              focusRowField(added);
            }}
          />
        )}
      </div>
    </SortableRow>
  );
};
