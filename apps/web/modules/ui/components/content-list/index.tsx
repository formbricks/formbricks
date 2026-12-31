"use client";

import {
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { createId as createCuid } from "@paralleldrive/cuid2";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, LockIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { restrictToVerticalAxis } from "@/modules/ui/lib/restrict-to-vertical-axis";
import { ContentListDragPreview } from "./components/content-list-drag-preview";
import { MENU_TRIGGER_ATTRIBUTE, ROW_SETTINGS_ATTRIBUTE } from "./components/content-list-row";
import { ContentListSectionGroup } from "./components/content-list-section";
import { contentListCollision } from "./lib/collision";
import {
  addSection,
  canAddSection,
  deleteSection,
  findItemPosition,
  getItemDropTarget,
  hasSameOrder,
  moveItem,
  moveSection,
  replayDrop,
} from "./lib/moves";
import { type TRowKind, readSortableData } from "./lib/sortable-data";
import { useDragAccessibility } from "./lib/use-drag-accessibility";
import type {
  TContentListItemOf,
  TContentListItemType,
  TContentListLimits,
  TContentListSection,
} from "./types";

export { ContentListSetting, type ContentListSettingProps } from "./components/content-list-setting";
export type {
  TContentListItem,
  TContentListItemOf,
  TContentListItemType,
  TContentListLimits,
  TContentListSection,
} from "./types";

export interface ContentListProps<TSection extends TContentListSection> {
  /** The list, top to bottom. Keep at least one Section; ids are unique across Sections and items. */
  sections: readonly TSection[];
  /** Called at once with the whole new list after every add, move, copy or delete. */
  onChange: (sections: TSection[]) => void;
  /** The types Add content offers, in menu order; also how each item row is named and drawn. */
  itemTypes: readonly TContentListItemType<TContentListItemOf<TSection>>[];
  /** A new, empty Section with a fresh id, for Add section. */
  createSection: () => TSection;
  /** An open item's settings, one `ContentListSetting` per line. */
  renderItemSettings: (
    item: TContentListItemOf<TSection>,
    context: { section: TSection; hasError: boolean }
  ) => ReactNode;
  /** One line about an item's content, shown while its row is closed. */
  getItemSummary?: (item: TContentListItemOf<TSection>) => ReactNode;
  /** An open Section's settings. Without it, Section rows do not open. */
  renderSectionSettings?: (section: TSection, context: { index: number; hasError: boolean }) => ReactNode;
  /** One line about a Section, shown while its row is closed. */
  getSectionSummary?: (section: TSection, index: number) => ReactNode;
  /** A Section row's name. Defaults to "Section". */
  getSectionLabel?: (section: TSection, index: number) => string;
  /** Ids of the Sections and items with a missing or wrong value: their rows show a red dot. */
  errorIds?: readonly string[];
  limits?: TContentListLimits;
  /** New ids for copies. Defaults to a cuid. */
  createId?: () => string;
  /** The open rows' ids, when the caller controls them (e.g. to open a row with an error). */
  openIds?: readonly string[];
  onOpenIdsChange?: (openIds: string[]) => void;
  /** The rows open at first, when the list controls them. */
  defaultOpenIds?: readonly string[];
  className?: string;
}

type TActiveDrag = { id: string; kind: TRowKind };

/** A row's first field: a text input, a picked radio, a rich text editor or a picker, in page order. */
const FIRST_FIELD_SELECTOR = [
  'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not(:disabled)',
  'input[type="radio"]:checked:not(:disabled)',
  "textarea:not(:disabled)",
  '[contenteditable="true"]',
  '[role="combobox"]',
].join(", ");

/**
 * A two-level list of content: Section rows and item rows indented under them, in one frame. Rows open in
 * place to show their settings; the row menu and the grip move, copy and delete them, and items move
 * between Sections. Generic: the caller passes the item types and draws the settings; the list knows
 * nothing about what it holds.
 */
export const ContentList = <TSection extends TContentListSection>({
  sections,
  onChange,
  itemTypes,
  createSection,
  renderItemSettings,
  getItemSummary,
  renderSectionSettings,
  getSectionSummary,
  getSectionLabel,
  errorIds,
  limits,
  createId = createCuid,
  openIds,
  onOpenIdsChange,
  defaultOpenIds,
  className,
}: Readonly<ContentListProps<TSection>>) => {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  // dnd-kit numbers its accessibility ids from a module counter unless given one, so a server render and
  // the browser's hydration would disagree on `aria-describedby`.
  const dndId = useId();
  // Set for one frame after an item changes Section, while the Sections' sizes settle, so the item does
  // not bounce back and forth between two Sections.
  const justCrossed = useRef(false);
  const [internalOpenIds, setInternalOpenIds] = useState<readonly string[]>(defaultOpenIds ?? []);
  const [draft, setDraft] = useState<readonly TSection[] | null>(null);
  // The list as the drag found it, to tell on drop whether the drag moved anything.
  const dragStartList = useRef<readonly TSection[]>(sections);
  const [activeDrag, setActiveDrag] = useState<TActiveDrag | null>(null);
  const [sectionToDelete, setSectionToDelete] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // While a drag runs, an item that changes Section is moved in a draft; the caller hears of it on drop.
  const list = draft ?? sections;
  const currentOpenIds = openIds ?? internalOpenIds;
  const openSet = new Set(currentOpenIds);
  const sectionLabel = (section: TSection, index: number) =>
    getSectionLabel?.(section, index) ?? t("common.content_list.section");

  const setOpenIds = (next: string[]) => {
    if (openIds === undefined) setInternalOpenIds(next);
    onOpenIdsChange?.(next);
  };
  const setRowOpen = (rowId: string, open: boolean) =>
    setOpenIds(
      open
        ? [...currentOpenIds.filter((id) => id !== rowId), rowId]
        : currentOpenIds.filter((id) => id !== rowId)
    );

  const commit = (next: readonly TSection[]) => {
    if (next !== sections) onChange([...next]);
  };

  const focusRowMenu = (rowId: string) => {
    requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[${MENU_TRIGGER_ATTRIBUTE}="${window.CSS.escape(rowId)}"]`)
        ?.focus();
    });
  };

  // A new item opens to be filled in: its first field takes focus once its settings are drawn (a rich
  // text editor turns editable a frame or two after it mounts). Bounded, for a row with no field.
  const focusRowField = (rowId: string, framesLeft = 10) => {
    requestAnimationFrame(() => {
      const settings = rootRef.current?.querySelector<HTMLElement>(
        `[${ROW_SETTINGS_ATTRIBUTE}="${window.CSS.escape(rowId)}"]`
      );
      const field = settings?.querySelector<HTMLElement>(FIRST_FIELD_SELECTOR);
      if (field) field.focus();
      else if (framesLeft > 0) focusRowField(rowId, framesLeft - 1);
    });
  };

  // After the delete dialog: wait until it has closed, then focus a Section's menu (the neighbour's after a
  // delete, its own after a cancel). Bounded, in case another dialog stays open.
  const focusRowMenuAfterDialog = (rowId: string, framesLeft = 30) => {
    requestAnimationFrame(() => {
      if (document.querySelector('[role="dialog"]') && framesLeft > 0) {
        focusRowMenuAfterDialog(rowId, framesLeft - 1);
        return;
      }
      focusRowMenu(rowId);
    });
  };

  const allRowIds = list.flatMap((section) => [
    ...(renderSectionSettings ? [section.id] : []),
    ...section.items.map((item) => item.id),
  ]);
  const allOpen = allRowIds.length > 0 && allRowIds.every((id) => openSet.has(id));
  const canAddMoreSections = canAddSection(list, limits);

  const neighbourOf = (index: number) => (list[index - 1] ?? list[index + 1])?.id ?? null;

  const handleDeleteSection = (sectionId: string): string | null => {
    const index = list.findIndex((section) => section.id === sectionId);
    if (index === -1) return null;
    if (list[index].items.length > 0) {
      setSectionToDelete(sectionId);
      return null;
    }
    commit(deleteSection(list, sectionId));
    return neighbourOf(index);
  };

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveDrag({ id: String(active.id), kind: readSortableData(active.data)?.kind ?? "item" });
    dragStartList.current = sections;
    setDraft(sections);
  };

  const endDrag = () => {
    setActiveDrag(null);
    setDraft(null);
  };

  const dropTarget = ({ active, over }: DragOverEvent | DragEndEvent, current: readonly TSection[]) => {
    if (!over) return null;
    const overKind = readSortableData(over.data)?.kind ?? "item";
    const translated = active.rect.current.translated;
    const placeAfter = !!translated && translated.top > over.rect.top + over.rect.height / 2;
    return getItemDropTarget(current, String(active.id), { id: String(over.id), kind: overKind }, placeAfter);
  };

  const handleDragOver = (event: DragOverEvent) => {
    if (activeDrag?.kind !== "item" || !draft) return;
    const target = dropTarget(event, draft);
    const from = findItemPosition(draft, activeDrag.id);
    if (justCrossed.current || !target || !from || draft[from.sectionIndex].id === target.sectionId) return;
    const next = moveItem(draft, activeDrag.id, target.sectionId, target.index, limits);
    if (next === draft) return;
    justCrossed.current = true;
    requestAnimationFrame(() => {
      justCrossed.current = false;
    });
    setDraft(next);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const current = draft ?? sections;
    const { over } = event;
    if (!activeDrag || !over) return endDrag();
    let next = current;
    if (activeDrag.kind === "section") {
      const toIndex = current.findIndex((section) => section.id === String(over.id));
      if (toIndex !== -1) next = moveSection(current, activeDrag.id, toIndex);
    } else {
      const target = dropTarget(event, current);
      if (target) next = moveItem(current, activeDrag.id, target.sectionId, target.index, limits);
    }
    endDrag();
    // The drag ran on a copy of the list taken when it started; replay where the row ended up onto the
    // list as it is now, and say nothing when it ends where it started.
    const replayed = replayDrop(sections, dragStartList.current, next, activeDrag.id, limits);
    if (!hasSameOrder(replayed, sections)) commit(replayed);
  };

  const pendingSection = list.find((section) => section.id === sectionToDelete);
  const dragAccessibility = useDragAccessibility(list, sectionLabel, itemTypes);

  return (
    <div ref={rootRef} className={cn("space-y-3", className)}>
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={contentListCollision}
        // Sections grow and shrink as items move between them; measure them throughout the drag.
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        modifiers={[restrictToVerticalAxis]}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={endDrag}
        accessibility={dragAccessibility}>
        <SortableContext items={list.map((section) => section.id)} strategy={verticalListSortingStrategy}>
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-xs [&>*:first-child]:rounded-t-xl [&>*:first-child>*:first-child]:rounded-t-[11px] [&>*:last-child]:rounded-b-xl">
            {list.map((section, index) => (
              <ContentListSectionGroup
                key={section.id}
                section={section}
                index={index}
                list={list}
                label={sectionLabel(section, index)}
                itemTypes={itemTypes}
                openSet={openSet}
                errorIds={errorIds}
                limits={limits}
                createId={createId}
                commit={commit}
                setRowOpen={setRowOpen}
                focusRowMenu={focusRowMenu}
                focusRowField={focusRowField}
                onDeleteSection={handleDeleteSection}
                renderItemSettings={renderItemSettings}
                getItemSummary={getItemSummary}
                renderSectionSettings={renderSectionSettings}
                getSectionSummary={getSectionSummary}
              />
            ))}
          </div>
        </SortableContext>
        <DragOverlay modifiers={[restrictToVerticalAxis]}>
          {activeDrag ? (
            <ContentListDragPreview
              activeDrag={activeDrag}
              list={list}
              itemTypes={itemTypes}
              sectionLabel={sectionLabel}
              getItemSummary={getItemSummary}
              getSectionSummary={getSectionSummary}
            />
          ) : null}
        </DragOverlay>
      </DndContext>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <TooltipRenderer
          shouldRender={!canAddMoreSections}
          tooltipContent={t("common.content_list.sections_full", { max: limits?.maxSections })}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-disabled={!canAddMoreSections || undefined}
            onClick={() => {
              if (canAddMoreSections) commit(addSection(list, createSection(), limits));
            }}>
            {canAddMoreSections ? <PlusIcon aria-hidden="true" /> : <LockIcon aria-hidden="true" />}
            {t("common.content_list.add_section")}
          </Button>
        </TooltipRenderer>
        {allRowIds.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpenIds(allOpen ? [] : allRowIds)}>
            {allOpen ? <ChevronsDownUpIcon aria-hidden="true" /> : <ChevronsUpDownIcon aria-hidden="true" />}
            {allOpen ? t("common.content_list.close_all") : t("common.content_list.open_all")}
          </Button>
        )}
      </div>

      <ConfirmationModal
        open={pendingSection !== undefined}
        setOpen={(open) => {
          if (open) return;
          // Cancelled: the dialog has no trigger to hand focus back to, so the Section's menu takes it.
          if (sectionToDelete) focusRowMenuAfterDialog(sectionToDelete);
          setSectionToDelete(null);
        }}
        title={t("common.content_list.delete_section_title")}
        body={t("common.content_list.delete_section_body")}
        buttonText={t("common.content_list.delete_section")}
        buttonVariant="destructive"
        onConfirm={() => {
          if (pendingSection) {
            const neighbour = neighbourOf(list.indexOf(pendingSection));
            commit(deleteSection(list, pendingSection.id));
            if (neighbour) focusRowMenuAfterDialog(neighbour);
          }
          setSectionToDelete(null);
        }}
      />
    </div>
  );
};
