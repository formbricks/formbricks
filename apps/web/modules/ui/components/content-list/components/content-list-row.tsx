"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  EllipsisIcon,
  GripVerticalIcon,
  type LucideIcon,
  TrashIcon,
} from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { EditorPanelAttentionDot } from "@/modules/ui/components/editor-panel";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { useDragHandle } from "./sortable-row";

export type TContentListMenuAction = "move_up" | "move_down" | "duplicate" | "delete";

export interface TContentListMenuEntry {
  action: TContentListMenuAction;
  disabled?: boolean;
  /** Why the entry is disabled, shown under its name. A disabled menu entry takes no hover or focus. */
  reason?: string;
  /** Runs the action; returns the id of the row whose menu button takes focus afterwards, if any. */
  onSelect: () => string | null;
}

const MENU_ICONS: Record<TContentListMenuAction, LucideIcon> = {
  move_up: ArrowUpIcon,
  move_down: ArrowDownIcon,
  duplicate: CopyIcon,
  delete: TrashIcon,
};

/** The data attribute that marks a row's menu button, so focus can return to it after a move. */
export const MENU_TRIGGER_ATTRIBUTE = "data-content-list-menu";

/** The data attribute that marks an open row's settings, so a new item's first field can take focus. */
export const ROW_SETTINGS_ATTRIBUTE = "data-content-list-settings";

interface ContentListRowMenuProps {
  rowId: string;
  rowLabel: string;
  entries: readonly TContentListMenuEntry[];
  focusRowMenu: (rowId: string) => void;
}

/**
 * Move up, Move down, Duplicate, Delete. A move or a copy re-renders the row, possibly in another
 * Section, so focus goes back to the moved row's menu button rather than to a button that is gone.
 */
const ContentListRowMenu = ({
  rowId,
  rowLabel,
  entries,
  focusRowMenu,
}: Readonly<ContentListRowMenuProps>) => {
  const { t } = useTranslation();
  const focusAfterClose = useRef<string | null>(null);
  const labels: Record<TContentListMenuAction, string> = {
    move_up: t("common.move_up"),
    move_down: t("common.move_down"),
    duplicate: t("common.duplicate"),
    delete: t("common.delete"),
  };

  return (
    <DropdownMenu>
      <TooltipRenderer tooltipContent={t("common.actions")} triggerClass="flex">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 text-slate-600"
            aria-label={t("common.content_list.row_actions", { name: rowLabel })}
            {...{ [MENU_TRIGGER_ATTRIBUTE]: rowId }}>
            <EllipsisIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipRenderer>
      <DropdownMenuContent
        align="end"
        className="min-w-40"
        onCloseAutoFocus={(event) => {
          const target = focusAfterClose.current;
          focusAfterClose.current = null;
          if (!target) return;
          event.preventDefault();
          focusRowMenu(target);
        }}>
        {entries.map((entry) => {
          const Icon = MENU_ICONS[entry.action];
          return (
            <DropdownMenuItem
              key={entry.action}
              disabled={entry.disabled}
              icon={<Icon className="size-4" aria-hidden="true" />}
              onSelect={() => {
                focusAfterClose.current = entry.onSelect();
              }}>
              {entry.disabled && entry.reason ? (
                <span className="flex min-w-0 flex-col">
                  <span>{labels[entry.action]}</span>
                  <span className="max-w-56 text-xs font-normal text-slate-500">{entry.reason}</span>
                </span>
              ) : (
                labels[entry.action]
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface ContentListRowProps {
  rowId: string;
  icon: LucideIcon;
  label: string;
  /** One line about the row's content, shown while it is closed. */
  summary?: ReactNode;
  hasError: boolean;
  open: boolean;
  /** Leave it out for a row with no settings: it never opens. */
  onOpenChange?: (rowId: string, open: boolean) => void;
  menuEntries: readonly TContentListMenuEntry[];
  focusRowMenu: (rowId: string) => void;
  /** The settings, shown under the header while the row is open. */
  children?: ReactNode;
  className?: string;
}

/**
 * A Section or item row: grip, icon tile, name with a one-line summary, error dot, row menu. Open, the
 * header stays and the settings sit below it, one per line. A chevron at the end shows which way it folds.
 */
export const ContentListRow = ({
  rowId,
  icon: Icon,
  label,
  summary,
  hasError,
  open,
  onOpenChange,
  menuEntries,
  focusRowMenu,
  children,
  className,
}: Readonly<ContentListRowProps>) => {
  const { t } = useTranslation();
  const { attributes, listeners, setActivatorNodeRef } = useDragHandle();
  const canOpen = onOpenChange !== undefined;
  const isOpen = canOpen && open;

  const identity = (
    <>
      <span
        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600"
        aria-hidden="true">
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="flex items-center gap-1.5 text-sm font-medium text-slate-800">
          {label}
          {hasError && <EditorPanelAttentionDot kind="error" />}
        </span>
        {!isOpen && summary && <span className="truncate text-xs text-slate-500">{summary}</span>}
      </span>
    </>
  );

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={(next) => onOpenChange?.(rowId, next)}
      className={cn("bg-white", className)}>
      <div className="flex items-center gap-3 px-3 py-3">
        <TooltipRenderer
          tooltipContent={t("common.content_list.reorder", { name: label })}
          triggerClass="flex">
          <Button
            ref={setActivatorNodeRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-mx-1.5 shrink-0 cursor-grab touch-none text-slate-400 active:cursor-grabbing"
            {...attributes}
            {...listeners}
            aria-label={t("common.content_list.reorder", { name: label })}>
            <GripVerticalIcon aria-hidden="true" />
          </Button>
        </TooltipRenderer>
        {canOpen ? (
          <Collapsible.Trigger className="-my-1 flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md py-1 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden">
            {identity}
          </Collapsible.Trigger>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3">{identity}</div>
        )}
        <ContentListRowMenu
          rowId={rowId}
          rowLabel={label}
          entries={menuEntries}
          focusRowMenu={focusRowMenu}
        />
        {canOpen && (
          // A second hit target for the pointer, which also shows a closed row opens; keyboard and screen
          // reader users toggle the row with the name, which is the row's one toggle.
          <Collapsible.Trigger
            tabIndex={-1}
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100">
            {isOpen ? <ChevronUpIcon className="size-4" /> : <ChevronDownIcon className="size-4" />}
          </Collapsible.Trigger>
        )}
      </div>
      {canOpen && (
        <Collapsible.Content
          className="-mt-1 divide-y divide-slate-100 pr-4 pb-1 pl-[76px]"
          {...{ [ROW_SETTINGS_ATTRIBUTE]: rowId }}>
          {children}
        </Collapsible.Content>
      )}
    </Collapsible.Root>
  );
};
