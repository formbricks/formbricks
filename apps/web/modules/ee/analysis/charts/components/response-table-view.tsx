"use client";

import { type ColumnDef, type SortingState, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { NO_DATA_PLACEHOLDER } from "@/modules/ee/analysis/charts/lib/matrix-pivot";
import {
  type TCellTextContext,
  getResponseTableCellText,
  readResponseTableColumn,
  splitSentiments,
} from "@/modules/ee/analysis/lib/response-table/cell-text";
import {
  type TResponseTablePage,
  type TResponseTableRow,
  joinResponseTablePages,
} from "@/modules/ee/analysis/lib/response-table/pages";
import {
  RESPONSE_COLLECTED_AT_FIELD,
  type TResponseTableColumn,
  type TResponseTableSort,
} from "@/modules/ee/analysis/lib/response-table/query";
import { SENTIMENT_DIMENSION_ID } from "@/modules/ee/analysis/lib/schema-definition";
import { Badge } from "@/modules/ui/components/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { ListTable, type TListTableColumnMeta } from "@/modules/ui/components/table-toolbar";

/** Column widths in pixels; the table scales them up to its tile and scrolls sideways below their sum. */
const COMMENT_WIDTH = 190;
const NUMBER_WIDTH = 90;
const COLUMN_WIDTH = 150;
const TIME_WIDTH = 200;
/** Beside a comment, whose rows are two lines high, a date and its time may be too. */
const NARROW_TIME_WIDTH = 130;

type TTableColumn = TResponseTablePage["table"]["columns"][number];

const isCommentColumn = (column: TResponseTableColumn | undefined): boolean =>
  column?.type === "answer" && column.answerType === "text";

const getColumnWidth = (type: TTableColumn["type"], isComment: boolean, hasComments: boolean): number => {
  if (isComment) return COMMENT_WIDTH;
  const time = hasComments ? NARROW_TIME_WIDTH : TIME_WIDTH;
  return { number: NUMBER_WIDTH, time, date: COLUMN_WIDTH, text: COLUMN_WIDTH }[type];
};

const SENTIMENT_BADGES: Record<string, "success" | "error" | "gray"> = {
  very_positive: "success",
  positive: "success",
  negative: "error",
  very_negative: "error",
};

const SentimentBadges = ({ value, context }: Readonly<{ value: string; context: TCellTextContext }>) => (
  // Several wrap onto more lines: cut off, the second one would be missed.
  <span className="flex flex-wrap gap-1">
    {splitSentiments(value).map((sentiment) => (
      <Badge
        key={sentiment}
        size="tiny"
        type={SENTIMENT_BADGES[sentiment] ?? "gray"}
        text={getResponseTableCellText({ type: "text", field: SENTIMENT_DIMENSION_ID }, sentiment, context)}
      />
    ))}
  </span>
);

/** Shorter text always fits its column, so it needs no way to be read in full. */
const FITTING_LENGTH = 14;

/** Text cut to its cell, all of it on click, so a long comment or a list of topics reads on a phone too. */
const LongText = ({ text }: Readonly<{ text: string }>) => (
  <Popover>
    <PopoverTrigger
      title={text}
      className="cursor-pointer rounded-sm text-left outline-none hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-inset">
      {text}
    </PopoverTrigger>
    <PopoverContent
      align="start"
      className="max-h-64 w-96 max-w-[calc(100vw-2rem)] overflow-y-auto text-sm break-words whitespace-pre-wrap text-slate-700">
      {text}
    </PopoverContent>
  </Popover>
);

/** One table column, from what the server says of it and what the editor chose for it. */
const toColumnDef = (
  { id, label, type, sortable }: TTableColumn,
  columns: readonly TResponseTableColumn[],
  context: TCellTextContext
): ColumnDef<TResponseTableRow> => {
  const { t } = context;
  const column = columns.find((candidate) => candidate.id === id);
  const { header, field } = readResponseTableColumn({ id, label }, columns, t);
  const isComment = isCommentColumn(column);
  const hasComments = columns.some(isCommentColumn);
  const meta: TListTableColumnMeta = {
    isFluid: isComment,
    wraps: isComment || (type === "time" && hasComments),
    ...(type === "number" ? { align: "right" as const } : {}),
  };
  return {
    id,
    header,
    accessorFn: (row) => row.cells[id],
    size: getColumnWidth(type, isComment, hasComments),
    meta,
    enableSorting: sortable,
    cell: ({ row }) => {
      const value = row.original.cells[id];
      if (field === SENTIMENT_DIMENSION_ID && typeof value === "string") {
        return <SentimentBadges value={value} context={context} />;
      }
      const text = getResponseTableCellText({ type, field }, value, context);
      if (text === "") return <span className="text-slate-400">{NO_DATA_PLACEHOLDER}</span>;
      if (type === "text" && text.length > FITTING_LENGTH) return <LongText text={text} />;
      return <span className={cn(type !== "text" && "tabular-nums")}>{text}</span>;
    },
  };
};

interface ResponseTableViewProps {
  /** The columns as saved, which say what each one shows. */
  columns: readonly TResponseTableColumn[];
  pages: readonly TResponseTablePage[];
  onSortChange: (sort: TResponseTableSort) => void;
  sort: TResponseTableSort | null;
  /** Rows of another order are on their way. */
  isReordering: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
}

/** One row per response (ENG-8567), as the dashboard and the builder's preview both show it. */
export function ResponseTableView({
  columns,
  pages,
  sort,
  onSortChange,
  isReordering,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
}: Readonly<ResponseTableViewProps>) {
  // TanStack Table mutates one object that keeps its identity, so what is read from it must not be cached.
  "use no memo";
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const { table: resource } = pages[0];
  const { timeZone } = resource;

  const rows = useMemo(() => joinResponseTablePages(pages), [pages]);
  const columnDefs = useMemo(() => {
    const context: TCellTextContext = { t, locale, timeZone };
    return resource.columns.map((column) => toColumnDef(column, columns, context));
  }, [resource.columns, columns, t, locale, timeZone]);

  // Without a choice the table is in its saved order, or newest first, which the date column says.
  const newestFirstId = columns.find(
    (column) => column.type === "field" && column.field === RESPONSE_COLLECTED_AT_FIELD
  )?.id;
  const shownSort =
    sort ?? resource.sort ?? (newestFirstId ? { columnId: newestFirstId, direction: "desc" } : null);
  const sorting: SortingState = shownSort
    ? [{ id: shownSort.columnId, desc: shownSort.direction === "desc" }]
    : [];

  const table = useReactTable({
    data: rows,
    columns: columnDefs,
    state: { sorting },
    onSortingChange: (update) => {
      const [next] = typeof update === "function" ? update(sorting) : update;
      onSortChange({ columnId: next.id, direction: next.desc ? "desc" : "asc" });
    },
    manualSorting: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
    sortDescFirst: true,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });

  // Unknown when the count failed: then there is only the end of the list to tell it by.
  const total = resource.totalResponses ?? (hasNextPage ? undefined : rows.length);

  return (
    // Out to the edges of the tile or preview, whose body pads what it holds, and scrolling in it.
    <div
      className={cn(
        "-m-4 h-[calc(100%+2rem)] overflow-auto pb-4 transition-opacity",
        isReordering && "opacity-60"
      )}
      aria-busy={isReordering}>
      <ListTable
        table={table}
        variant="embedded"
        isLoading={false}
        hasFilters={false}
        onClearFilters={() => {}}
        hasNextPage={hasNextPage && !isReordering}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={onLoadMore}
        minWidth={table.getTotalSize()}
        pinnedColumnIds={resource.columns.slice(0, 1).map(({ id }) => id)}
        hasStickyHeader
        footer={
          total !== undefined && (
            <p className="text-[11px] leading-4 text-slate-400 tabular-nums">
              {rows.length < total
                ? t("workspace.analysis.charts.response_table_shown", { shown: rows.length, count: total })
                : t("workspace.analysis.charts.response_table_all_shown", { count: rows.length })}
            </p>
          )
        }
      />
    </div>
  );
}
