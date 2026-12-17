"use client";

import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type ReactNode, createContext, useContext } from "react";
import { cn } from "@/lib/cn";

/** What `useSortable` hands the row's grip. */
interface TDragHandle {
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  setActivatorNodeRef: (element: HTMLElement | null) => void;
}

const DragHandleContext = createContext<TDragHandle | null>(null);

/** The grip's drag props, from the closest SortableRow. */
export const useDragHandle = (): TDragHandle => {
  const handle = useContext(DragHandleContext);
  if (!handle) throw new Error("useDragHandle must be used inside a SortableRow");
  return handle;
};

/** What each draggable carries, so collision detection and the drop can tell Sections from items. */
export type TSortableData = { kind: "section" } | { kind: "item"; sectionId: string };

interface SortableRowProps {
  id: string;
  data: TSortableData;
  className?: string;
  children: ReactNode;
}

/**
 * A draggable Section (its header, items and Add content move as one) or item. While it is dragged, a copy
 * follows the pointer (the list's DragOverlay) and this stays in place, faded, as the drop gap.
 */
export const SortableRow = ({ id, data, className, children }: Readonly<SortableRowProps>) => {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, data });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative", isDragging && "opacity-40", className)}>
      <DragHandleContext.Provider value={{ attributes, listeners, setActivatorNodeRef }}>
        {children}
      </DragHandleContext.Provider>
    </div>
  );
};
