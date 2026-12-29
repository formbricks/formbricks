"use client";

import { type Column, type Header, type Row, type Table as TTable, flexRender } from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { TableNoMatch } from "./table-no-match";
import { type VirtualRowProps, VirtualTableRows } from "./virtual-table-rows";

const SKELETON_ROWS = 6;
/** Columns that hold a control (checkbox, row menu) rather than text: tight padding, never clipped. */
const CONTROL_COLUMNS = new Set(["select", "actions"]);

/** What a column can ask of the table, as the `meta` of its definition. */
export type TListTableColumnMeta = {
  /** The whole text of a header that is a short form. */
  headerTooltip?: string;
  /** Numbers read down a column from the right. */
  align?: "right";
  /** Its text wraps onto a second line before it is cut off. */
  wraps?: boolean;
  /** Takes the width the other columns leave over, once the table is wider than its columns. */
  isFluid?: boolean;
};
const getMeta = <TData,>(column: Column<TData>): TListTableColumnMeta => column.columnDef.meta ?? {};

/**
 * A column header that shows its whole text in a tooltip while it is cut off (ENG-6953 point 35),
 * e.g. "services · Which streaming s…". Only then: a header that fits opens nothing. A column whose header
 * is a short form gives the whole text as `meta.headerTooltip`, and that opens either way.
 */
const HeaderLabel = ({
  children,
  tooltip,
  disabled,
}: {
  readonly children: ReactNode;
  readonly tooltip?: string;
  readonly disabled: boolean;
}) => {
  if (disabled) return <>{children}</>;
  if (tooltip) {
    return (
      <TooltipRenderer triggerClass="block min-w-0" tooltipContent={tooltip}>
        {children}
      </TooltipRenderer>
    );
  }
  return <TruncationTooltip className="block min-w-0">{children}</TruncationTooltip>;
};

const SORT_ICONS = { asc: ArrowUpIcon, desc: ArrowDownIcon };
const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

/** A table the server sorts says so with `manualSorting`; its columns then sort unless they opt out. */
const isSortable = <TData,>(table: TTable<TData>, column: Column<TData>): boolean =>
  Boolean(table.options.manualSorting) && column.getCanSort();

const getAriaSort = <TData,>(table: TTable<TData>, column: Column<TData>) => {
  if (!isSortable(table, column)) return undefined;
  const direction = column.getIsSorted();
  return direction ? ARIA_SORT[direction] : "none";
};

/** A header that sorts the table by its column (ENG-8317); the arrow says which way, or that it can. */
const SortableHeader = <TData,>({ header }: { readonly header: Header<TData, unknown> }) => {
  // TanStack mutates `header` in place, so a memoized read would keep the first arrow.
  "use no memo";
  const direction = header.column.getIsSorted();
  const Icon = direction ? SORT_ICONS[direction] : ArrowUpDownIcon;
  return (
    <button
      type="button"
      onClick={header.column.getToggleSortingHandler()}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm outline-none hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2">
      <TruncationTooltip className="block min-w-0 truncate">
        {flexRender(header.column.columnDef.header, header.getContext())}
      </TruncationTooltip>
      <Icon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", direction ? "text-slate-700" : "text-slate-400")}
      />
    </button>
  );
};

/**
 * The table body every toolbar table shares: one header row, hairline rows, a skeleton while the first
 * page loads, the no-match state, and Load more. Rows stay plain `<tr>`s so a row action (a menu, a
 * checkbox) is never nested inside a link.
 */
export const ListTable = <TData,>({
  table,
  isLoading,
  hasFilters,
  onClearFilters,
  onRowClick,
  isRowClickable,
  renderRowAddon,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  isExpanded,
  shouldVirtualizeRows = false,
  emptyContent,
  testId,
  minWidth,
  pinnedColumnIds = [],
  hasStickyHeader = false,
  footer,
  variant = "default",
}: Readonly<{
  table: TTable<TData>;
  isLoading: boolean;
  hasFilters: boolean;
  onClearFilters: () => void;
  onRowClick?: (row: Row<TData>) => void;
  isRowClickable?: (row: Row<TData>) => boolean;
  /** Content under a row, spanning every column (e.g. a notice with its own action). */
  renderRowAddon?: (row: Row<TData>) => ReactNode;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
  isExpanded?: boolean;
  /** Window single-row records inside the surrounding page's vertical scroller. */
  shouldVirtualizeRows?: boolean;
  /** Shown instead of the no-match state when nothing is filtered and the table is empty. */
  emptyContent?: ReactNode;
  testId?: string;
  /** For wide tables: below this width the card scrolls sideways instead of squeezing every column. */
  minWidth?: number;
  /**
   * Leading columns that stay put while a wide table scrolls sideways (Responses keeps its checkbox and
   * date). Pinning switches the table to pixel widths, so each pinned column's offset is exact.
   */
  pinnedColumnIds?: readonly string[];
  /**
   * The header stays in sight while the rows scroll. The table then scrolls in the box the caller puts it in,
   * both ways, instead of in one of its own.
   */
  hasStickyHeader?: boolean;
  /** A caption under the rows, beside Load more. */
  footer?: ReactNode;
  /**
   * `embedded` is for a table that sits inside a card (a settings card): the card is the frame, so the
   * table drops its own border and radius and shades its header row instead, rather than drawing a card
   * inside the card.
   */
  variant?: "default" | "embedded";
}>) => {
  // The React Compiler must not cache what this reads from `table`: TanStack Table mutates one object
  // that keeps its identity, so a cached read keeps the first render's column sizes.
  "use no memo";
  const containerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const isEmbedded = variant === "embedded";
  const { t } = useTranslation();
  const visibleColumns = table.getVisibleLeafColumns();
  const columnCount = visibleColumns.length;
  const rows = table.getRowModel().rows;
  // Column sizes are proportions, not pixels: the table always fills its card and never scrolls
  // sideways because the visible columns happen to add up to more than the screen is wide.
  const totalSize = visibleColumns.reduce((sum, column) => sum + column.getSize(), 0) || 1;
  const isPinned = pinnedColumnIds.length > 0;
  // A table wider than its card (pinned columns, or a minimum width) can scroll sideways.
  const canScrollSideways = isPinned || Boolean(minWidth);
  const canResize = Boolean(table.options.enableColumnResizing);
  // Once a column has been dragged to a width, every width is that many pixels: proportions would
  // hand the change to every other column instead. The table may then scroll sideways.
  const isResized = Object.keys(table.getState().columnSizing ?? {}).length > 0;
  const usesPixels = isPinned || isResized;
  const widthOf = (size: number) => (usesPixels ? `${size}px` : `${((size / totalSize) * 100).toFixed(3)}%`);

  // Each pinned column sticks at the summed width of the pinned columns before it.
  const pinOffsets = new Map<string, number>();
  let pinnedWidth = 0;
  for (const column of visibleColumns) {
    if (!pinnedColumnIds.includes(column.id)) continue;
    pinOffsets.set(column.id, pinnedWidth);
    pinnedWidth += column.getSize();
  }
  const lastPinnedId = [...pinOffsets.keys()].at(-1);
  const pinStyle = (column: Column<TData>): CSSProperties => {
    const offset = pinOffsets.get(column.id);
    // In a fixed table the columns without a width share what is left, never less than the table leaves them.
    const width = usesPixels && getMeta(column).isFluid ? undefined : widthOf(column.getSize());
    return offset === undefined ? { width } : { width, left: offset, position: "sticky", zIndex: 1 };
  };
  const pinClass = (columnId: string, isHeader = false) =>
    pinOffsets.has(columnId) &&
    cn(
      isHeader && isEmbedded ? "bg-slate-50" : "bg-white",
      !isHeader && "group-hover:bg-slate-50 group-data-[state=selected]:bg-slate-50",
      columnId === lastPinnedId && "border-r border-slate-200"
    );
  const tableStyle = (): CSSProperties | undefined => {
    if (usesPixels) return { width: totalSize, minWidth: "100%" };
    return minWidth ? { minWidth } : undefined;
  };
  const canLoadMore = Boolean(hasNextPage && onLoadMore) && !isLoading;
  const emptyState = () => {
    if (!hasFilters && emptyContent) return emptyContent;
    return (
      <div className="flex h-32 flex-col items-center justify-center gap-2">
        <p className="text-sm text-slate-500">
          {hasFilters ? t("common.table_toolbar.no_rows_match") : t("common.no_results")}
        </p>
        {hasFilters && (
          <Button size="sm" variant="secondary" onClick={onClearFilters}>
            {t("common.clear_filters")}
          </Button>
        )}
      </div>
    );
  };

  const renderBody = () => {
    if (isLoading) {
      return Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <TableRow key={`skeleton-${index}`} className="hover:bg-white">
          {table.getVisibleLeafColumns().map((column) => (
            <TableCell key={column.id} className="px-4 py-3">
              <Skeleton className="h-4 w-full max-w-32 rounded" />
            </TableCell>
          ))}
        </TableRow>
      ));
    }
    if (rows.length === 0) {
      // A wide, scrolling table shows its empty state under the table, where it is in view: in a cell
      // spanning every column it would center across the whole table, off the edge of a narrow card.
      if (canScrollSideways) return null;
      if (!hasFilters && emptyContent) {
        return (
          <tr>
            <td colSpan={columnCount}>{emptyContent}</td>
          </tr>
        );
      }
      return <TableNoMatch colSpan={columnCount} hasFilters={hasFilters} onClearFilters={onClearFilters} />;
    }
    const renderRow = (row: Row<TData>, virtualProps?: VirtualRowProps) => {
      const clickable = Boolean(onRowClick) && (isRowClickable?.(row) ?? true);
      const addon = renderRowAddon?.(row);
      const isFromControl = (target: HTMLElement, rowElement: HTMLElement) =>
        // A dialog or menu opened from the row renders in a portal: its events still bubble here
        // through React, but they are not the row's.
        !rowElement.contains(target) ||
        // An event on a control inside the row (menu, checkbox, link) is that control's.
        Boolean(target.closest("button, a, input, [role='menuitem'], [role='checkbox']"));
      return (
        <Fragment key={row.id}>
          <TableRow
            {...virtualProps}
            data-state={row.getIsSelected() ? "selected" : undefined}
            className={cn(
              "group",
              clickable &&
                "cursor-pointer outline-none hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-inset"
            )}
            // Reachable and openable from the keyboard, like the link a row stands in for.
            tabIndex={clickable ? 0 : undefined}
            onKeyDown={(event) => {
              if (!clickable || (event.key !== "Enter" && event.key !== " ")) return;
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              onRowClick?.(row);
            }}
            onClick={(event) => {
              if (!clickable || isFromControl(event.target as HTMLElement, event.currentTarget)) return;
              onRowClick?.(row);
            }}>
            {row.getVisibleCells().map((cell) => (
              <TableCell
                key={cell.id}
                style={pinStyle(cell.column)}
                className={cn(
                  "text-sm text-slate-700",
                  pinClass(cell.column.id),
                  CONTROL_COLUMNS.has(cell.column.id) ? "px-2" : "px-4",
                  isExpanded ? "py-4" : "py-2.5"
                )}>
                <div
                  className={cn(
                    "flex min-w-0 items-center",
                    getMeta(cell.column).align === "right" && "justify-end",
                    // Ellipsis has to sit on the text itself: a flex wrapper clips its child without one.
                    !isExpanded &&
                      !CONTROL_COLUMNS.has(cell.column.id) &&
                      (getMeta(cell.column).wraps
                        ? "*:line-clamp-2 *:min-w-0 *:break-words"
                        : "*:min-w-0 *:truncate")
                  )}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </div>
              </TableCell>
            ))}
          </TableRow>
          {addon && (
            <tr>
              <td colSpan={columnCount} className="p-0">
                {addon}
              </td>
            </tr>
          )}
        </Fragment>
      );
    };

    if (!shouldVirtualizeRows) return rows.map((row) => renderRow(row));
    return (
      <VirtualTableRows
        key={isExpanded ? "expanded" : "collapsed"}
        rows={rows}
        renderRow={(index, props) => renderRow(rows[index], props)}
        containerRef={containerRef}
        bodyRef={bodyRef}
        estimatedHeight={isExpanded ? 80 : 49}
      />
    );
  };

  const renderHeader = (header: Header<TData, unknown>) => {
    if (header.isPlaceholder) return null;
    if (isSortable(table, header.column)) return <SortableHeader header={header} />;
    return (
      // A control header (the select-all checkbox) holds no text to cut off.
      <HeaderLabel
        disabled={CONTROL_COLUMNS.has(header.column.id)}
        tooltip={getMeta(header.column).headerTooltip}>
        {flexRender(header.column.columnDef.header, header.getContext())}
      </HeaderLabel>
    );
  };

  return (
    <div ref={containerRef} className="space-y-4" data-testid={testId}>
      <div
        className={cn(
          "w-full bg-white",
          !hasStickyHeader && "overflow-x-auto",
          isEmbedded ? "border-t border-slate-200" : "rounded-xl border border-slate-200"
        )}>
        <Table
          // Focus can return to the table when deleting the last response leaves no row.
          tabIndex={shouldVirtualizeRows ? -1 : undefined}
          aria-rowcount={shouldVirtualizeRows && !isLoading ? rows.length + 1 : undefined}
          className="w-full table-fixed"
          containerClassName={hasStickyHeader ? "overflow-visible" : undefined}
          style={tableStyle()}>
          <TableHeader
            // Above the pinned cells. The row's own border would scroll away from under it, so it draws a line.
            className={cn(
              hasStickyHeader &&
                "sticky top-0 z-2 shadow-[inset_0_-1px_0_var(--color-slate-200)] [&_tr]:border-0"
            )}>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow
                key={headerGroup.id}
                // TableRow paints bg-white, which would hide the shaded header until hovered.
                className={isEmbedded ? "bg-slate-50 hover:bg-slate-50" : "hover:bg-white"}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    aria-sort={getAriaSort(table, header.column)}
                    style={pinStyle(header.column)}
                    className={cn(
                      "group/head relative h-10 text-xs font-medium whitespace-nowrap text-slate-600",
                      pinClass(header.column.id, true),
                      getMeta(header.column).align === "right" && "text-right",
                      CONTROL_COLUMNS.has(header.column.id) ? "px-2" : "px-4"
                    )}>
                    {renderHeader(header)}
                    {canResize && header.column.getCanResize() && !CONTROL_COLUMNS.has(header.column.id) && (
                      // Drag to resize; double-click puts the column back to its default width. A pointer
                      // affordance only, kept out of the header's accessible name.
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        data-testid="column-resize-handle"
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onDoubleClick={() => header.column.resetSize()}
                        className={cn(
                          "absolute top-0 right-0 h-full w-1.5 cursor-col-resize touch-none select-none",
                          "after:absolute after:inset-y-2 after:right-0 after:w-px after:bg-slate-200 after:opacity-0 group-hover/head:after:opacity-100",
                          header.column.getIsResizing() && "after:bg-slate-500 after:opacity-100"
                        )}
                      />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody ref={bodyRef} className="[&_tr:last-child]:border-0">
            {renderBody()}
          </TableBody>
        </Table>
        {canScrollSideways && !isLoading && rows.length === 0 && (
          <div className="sticky left-0 border-t border-slate-200">{emptyState()}</div>
        )}
      </div>
      {(Boolean(footer) || canLoadMore) && (
        // In sight however far a wide table is scrolled sideways.
        <div className={cn("flex items-center justify-center gap-3", hasStickyHeader && "sticky left-0")}>
          {canLoadMore && (
            <Button variant="secondary" size="sm" onClick={onLoadMore} loading={isFetchingNextPage}>
              {t("common.load_more")}
            </Button>
          )}
          {footer}
        </div>
      )}
    </div>
  );
};
