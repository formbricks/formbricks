"use client";

import { GripVerticalIcon, type LucideIcon, RectangleHorizontalIcon, SquareIcon } from "lucide-react";
import type { ReactNode } from "react";
import { findItemPosition } from "../lib/moves";
import type { TContentListItemOf, TContentListItemType, TContentListSection } from "../types";

interface ContentListDragPreviewProps<TSection extends TContentListSection> {
  activeDrag: { id: string; kind: "section" | "item" };
  list: readonly TSection[];
  itemTypes: readonly TContentListItemType<TContentListItemOf<TSection>>[];
  sectionLabel: (section: TSection, index: number) => string;
  getItemSummary?: (item: TContentListItemOf<TSection>) => ReactNode;
  getSectionSummary?: (section: TSection, index: number) => ReactNode;
}

/** The closed row that follows the pointer while a row is dragged. */
export const ContentListDragPreview = <TSection extends TContentListSection>({
  activeDrag,
  list,
  itemTypes,
  sectionLabel,
  getItemSummary,
  getSectionSummary,
}: Readonly<ContentListDragPreviewProps<TSection>>) => {
  let Icon: LucideIcon;
  let label = "";
  let summary: ReactNode = null;
  if (activeDrag.kind === "section") {
    const index = list.findIndex((section) => section.id === activeDrag.id);
    if (index === -1) return null;
    Icon = RectangleHorizontalIcon;
    label = sectionLabel(list[index], index);
    summary = getSectionSummary?.(list[index], index);
  } else {
    const at = findItemPosition(list, activeDrag.id);
    if (!at) return null;
    const item = list[at.sectionIndex].items[at.itemIndex];
    const itemType = itemTypes.find((candidate) => candidate.type === item.type);
    Icon = itemType?.icon ?? SquareIcon;
    label = itemType?.label ?? item.type;
    summary = getItemSummary?.(item);
  }

  return (
    <div className="flex cursor-grabbing items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-md">
      <GripVerticalIcon className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium text-slate-800">{label}</span>
        {summary && <span className="truncate text-xs text-slate-500">{summary}</span>}
      </span>
    </div>
  );
};
