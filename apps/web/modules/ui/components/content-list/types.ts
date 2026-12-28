import type { LucideIcon } from "lucide-react";

/** One row under a Section. `type` picks its entry in the list's item types. */
export interface TContentListItem {
  id: string;
  type: string;
}

/** A group of items. Sections stack and do not nest; a list always has at least one. */
export interface TContentListSection<TItem extends TContentListItem = TContentListItem> {
  id: string;
  items: TItem[];
}

export type TContentListItemOf<TSection extends TContentListSection> = TSection["items"][number];

/** Caps the caller enforces elsewhere too (e.g. the API schema); the list never goes past them. */
export interface TContentListLimits {
  maxSections?: number;
  maxItemsPerSection?: number;
}

/** What the caller offers in Add content, and how rows of that type look. */
export interface TContentListItemType<TItem extends TContentListItem = TContentListItem> {
  type: TItem["type"];
  icon: LucideIcon;
  /** The row's name and the menu entry, e.g. "Image". */
  label: string;
  /** One line under the name in Add content, e.g. "A picture, or the brand kit's logo". */
  help: string;
  /** Set when the type cannot be added right now: the entry is shown disabled with this under its name. */
  disabledReason?: string;
  /**
   * The type may exist only once in the whole list: its rows have no Duplicate, a Section copy leaves it
   * out, and Add content shows it disabled while one is in the list.
   */
  once?: boolean;
  /** A new item of this type with a fresh id, added at the end of the Section. */
  create: () => TItem;
}

export type TContentListDirection = "up" | "down";
