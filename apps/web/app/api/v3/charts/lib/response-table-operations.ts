import "server-only";
import type { TChartConfig, TChartQuery, TCubeFilter } from "@formbricks/types/analysis";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { CubeQueryError, executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import type { TCubeQuerySource } from "@/modules/ee/analysis/api/lib/cube-config";
import { resolveChartDisplay } from "@/modules/ee/analysis/charts/lib/chart-display";
import {
  type TDashboardDateFilter,
  applyDashboardDateFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import type {
  TChartQueryIssue,
  parseRequestedDateRange,
} from "@/modules/ee/analysis/lib/chart-query-validator";
import { type TDatasetChartFields, createChartFieldLookup } from "@/modules/ee/analysis/lib/field-catalog";
import {
  RESPONSE_TABLE_PAGE_SIZE,
  type TResponseTableColumn,
  type TResponseTableQuery,
  type TResponseTableSort,
  getColumnCellType,
  isSortableColumn,
} from "@/modules/ee/analysis/lib/response-table/query";
import {
  type TResponseTablePage,
  countResponses,
  decodeResponseTableCursor,
  encodeResponseTableCursor,
  readResponseTablePage,
} from "@/modules/ee/analysis/lib/response-table/read";
import { toRowId } from "@/modules/ee/analysis/lib/response-table/row-id";
import {
  checkResponseTableSort,
  toFilterOnlyChartQuery,
  validateResponseTableQuery,
} from "@/modules/ee/analysis/lib/response-table/validator";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import type { TCubeViewerAccessClaim } from "@/modules/ee/dashboard-access/lib/viewer-access-claim";
import type { TV3ChartOperationContext } from "./access";
import { loadDatasetChartFields } from "./dataset-fields";
import { refuseChartQuery } from "./problems";
import {
  ChartQueryRefusedError,
  cubeFailure,
  getOrganizationReportingTimeZone,
  holdChartQuerySlot,
  validatePicks,
} from "./query-run";
import type { TV3ChartData, TV3ResponseTable } from "./resources";

/**
 * A Response table's read (ENG-8564, ADR-0121), the counterpart of the one Cube query every other chart runs
 * (`runV3ChartQuery`, which has checked the caller and hands over here). Same order: validate the query, the
 * date range and the picks, apply them, run. Each query holds an in-flight slot of its own.
 */

/** Which rows of a table a read asks for: another order than the saved one, and the page to start from. */
export type TResponseTablePaging = { sort?: unknown; cursor?: string };

/**
 * A table read in one go, up to `maxResponses`, for a download. It takes far more queries than a page, so
 * each waits for its slot through `holdSlot`, which throws `ChartQueryRefusedError` when it gives up.
 */
export type TWholeResponseTable = {
  maxResponses: number;
  holdSlot: <T>(context: TV3ChartOperationContext, query: () => Promise<T>) => Promise<T>;
};

/** A slot for one query of a page, which is refused at once when every slot is taken. */
const holdPageSlot: TWholeResponseTable["holdSlot"] = async (context, query) => {
  const held = await holdChartQuerySlot(context, query);
  if ("refused" in held) throw new ChartQueryRefusedError(held.refused);
  return held.value;
};

/** The paging a data route's query asks for; the operation checks it (422). */
export const responseTablePagingOf = (query: {
  sortColumn?: string;
  sortDirection?: string;
  cursor?: string;
}): TResponseTablePaging => ({
  ...(query.sortColumn === undefined && query.sortDirection === undefined
    ? {}
    : { sort: { columnId: query.sortColumn, direction: query.sortDirection } }),
  ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
});

const PARAM_OF_SORT_PATH: Readonly<Record<string, string>> = {
  "sort.columnId": "sortColumn",
  "sort.direction": "sortDirection",
};

/** The dataset's embedded-data members to the key each reads. */
const embeddedKeysOf = (dataset: TDatasetChartFields | undefined): ReadonlyMap<string, string> =>
  new Map((dataset?.embeddedFields ?? []).map(({ name, key }) => [name, key]));

const describeColumns = (
  columns: readonly TResponseTableColumn[],
  dataset: TDatasetChartFields | undefined
): TV3ResponseTable["columns"] => {
  const lookup = createChartFieldLookup(dataset);
  return columns.map((column) => ({
    id: column.id,
    label:
      column.label ?? (column.type === "field" ? (lookup(column.field)?.label ?? column.field) : column.id),
    type: getColumnCellType(column),
    sortable: isSortableColumn(column),
  }));
};

/** The success body of a table read, or of one no response can match (`page` with no rows). */
const toResponseTableData = (
  query: TResponseTableQuery,
  { rows, rowIds, hasMore }: TResponseTablePage,
  {
    datasetId,
    dataset,
    offset,
    timeZone,
    showEmptyResponses,
    totalResponses,
  }: {
    datasetId: string;
    dataset: TDatasetChartFields | undefined;
    offset: number;
    timeZone: string;
    showEmptyResponses: boolean;
    totalResponses?: number;
  }
): TV3ChartData => ({
  rows,
  optionLabels: {},
  fieldLabels: {},
  memberLabels: {},
  query,
  table: {
    columns: describeColumns(query.columns, dataset),
    sort: query.sort ?? null,
    rowIds: rowIds.map((id) => toRowId(datasetId, id)),
    nextCursor: hasMore
      ? encodeResponseTableCursor(offset + rows.length, { ...query, showEmptyResponses })
      : null,
    ...(totalResponses === undefined ? {} : { totalResponses }),
    timeZone,
  },
});

const checkPaging = (
  paging: TResponseTablePaging,
  query: TResponseTableQuery,
  showEmptyResponses: boolean
):
  | { ok: true; sort: TResponseTableSort | undefined; offset: number }
  | { ok: false; issues: TChartQueryIssue[] } => {
  const requested =
    paging.sort === undefined ? undefined : checkResponseTableSort(paging.sort, query.columns, "sort");
  if (requested && !requested.ok) {
    return {
      ok: false,
      issues: requested.issues.map((issue) => ({
        ...issue,
        name: PARAM_OF_SORT_PATH[issue.name] ?? issue.name,
      })),
    };
  }
  const sort = requested?.sort ?? query.sort;
  const offset =
    paging.cursor === undefined
      ? 0
      : decodeResponseTableCursor(paging.cursor, { ...query, sort, showEmptyResponses });
  if (offset === null) {
    return {
      ok: false,
      issues: [
        {
          name: "cursor",
          reason:
            "Not a cursor of this table with these filters, dates and order. Start from the first page.",
        },
      ],
    };
  }
  return { ok: true, sort, offset };
};

/** The option every grouped chart has for its records without a value, here for responses without an answer. */
const showsEmptyResponses = (config: TChartConfig | undefined): boolean =>
  resolveChartDisplay(config).showEmptyValues;

const PAGING_NOT_VALID = "The sort or the cursor is not valid";

/** A table read no response can match, such as under a filter on a field its dataset lacks: headings, no rows. */
export const answerEmptyResponseTable = async ({
  access,
  datasetId,
  query,
  config,
  dateRange,
  paging,
  context,
  timeZone,
  respond,
}: {
  access: V3WorkspaceContext;
  datasetId: string;
  query: TResponseTableQuery;
  config: TChartConfig;
  /** The requested date range, read: no answer differs by it, but one that is not valid is refused as anywhere. */
  dateRange: ReturnType<typeof parseRequestedDateRange>;
  paging: TResponseTablePaging;
  context: TV3ChartOperationContext;
  timeZone: string;
  respond: (data: TV3ChartData) => object;
}): Promise<Response> => {
  if (!dateRange.ok) return refuseChartQuery(dateRange.issues, context, "The date range is not valid");
  const showEmptyResponses = showsEmptyResponses(config);
  const page = checkPaging(paging, query, showEmptyResponses);
  if (!page.ok) return refuseChartQuery(page.issues, context, PAGING_NOT_VALID);
  const dataset = await loadDatasetChartFields(context.authentication, access, datasetId, query);
  const data = toResponseTableData(
    { ...query, ...(page.sort ? { sort: page.sort } : {}) },
    { rows: [], rowIds: [], hasMore: false },
    { datasetId, dataset, offset: 0, timeZone, showEmptyResponses, totalResponses: 0 }
  );
  return successResponse(respond(data), { requestId: context.requestId });
};

/** The count, or undefined when it could not be read: the rows are worth showing without it. */
const countOrNothing = async (count: () => Promise<number>): Promise<number | undefined> => {
  try {
    return await count();
  } catch (error) {
    if (error instanceof CubeQueryError || error instanceof ChartQueryRefusedError) return undefined;
    throw error;
  }
};

/** The saved table under the dashboard's picks and date range. */
const narrowTable = (
  query: TResponseTableQuery,
  picks: readonly TCubeFilter[],
  dateFilter: TDashboardDateFilter | null
): TResponseTableQuery => {
  const { timeDimensions } = applyDashboardDateFilter(toFilterOnlyChartQuery(query), dateFilter);
  const filters = [...(query.filters ?? []), ...picks];
  return {
    columns: query.columns,
    ...(filters.length > 0 ? { filters } : {}),
    ...(timeDimensions && timeDimensions.length > 0 ? { timeDimensions } : {}),
    ...(query.sort ? { sort: query.sort } : {}),
  };
};

export const runV3ResponseTable = async ({
  access,
  datasetId,
  dataset,
  query,
  config,
  dateFilter,
  source,
  context,
  extraFilters,
  paging = {},
  whole,
  respond,
  viewerAccess,
}: {
  access: V3WorkspaceContext;
  datasetId: string;
  dataset: TDatasetChartFields | undefined;
  query: unknown;
  /** The chart's display settings: `showEmptyValues` lists the responses without an answer too. */
  config: TChartConfig | undefined;
  dateFilter: TDashboardDateFilter | null;
  source: TCubeQuerySource;
  context: TV3ChartOperationContext;
  extraFilters: readonly TCubeFilter[];
  paging?: TResponseTablePaging;
  whole?: TWholeResponseTable;
  respond: (data: TV3ChartData) => object;
  viewerAccess?: { claim: TCubeViewerAccessClaim; embeddedKeys: readonly string[] };
}): Promise<Response> => {
  const validated = validateResponseTableQuery(query, { legacyDateRanges: true, dataset });
  if (!validated.ok) return refuseChartQuery(validated.issues, context);

  const picks = validatePicks(toFilterOnlyChartQuery(validated.query), extraFilters, dataset);
  if (!picks.ok) return refuseChartQuery(picks.issues, context, "The filter picks are not valid");

  const actor = getV3AuthorizationActor(context.authentication);
  if (!actor) return problemUnauthorized(context.requestId, "Not authenticated", context.instance);

  const narrowed = narrowTable(validated.query, picks.filters, dateFilter);
  const showEmptyResponses = showsEmptyResponses(config);
  const page = checkPaging(paging, narrowed, showEmptyResponses);
  if (!page.ok) return refuseChartQuery(page.issues, context, PAGING_NOT_VALID);
  const runnable: TResponseTableQuery = { ...narrowed, ...(page.sort ? { sort: page.sort } : {}) };
  const timeZone = await getOrganizationReportingTimeZone(access.organizationId);

  // Both steps run through this one function, so both carry the viewer's access (ADR-0061).
  const run = async (cubeQuery: TChartQuery, readIn?: "UTC"): Promise<TChartDataRow[]> =>
    executeTenantScopedQuery({
      query: cubeQuery,
      feedbackDirectoryId: datasetId,
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      actor,
      source,
      viewerAccess,
      ...(readIn ? { timeZone: readIn } : {}),
    });

  const holdSlot = whole?.holdSlot ?? holdPageSlot;
  const runOne: typeof run = (cubeQuery, readIn) => holdSlot(context, () => run(cubeQuery, readIn));

  try {
    const table = await readResponseTablePage({
      query: runnable,
      offset: page.offset,
      limit: whole?.maxResponses ?? RESPONSE_TABLE_PAGE_SIZE,
      embeddedKeys: embeddedKeysOf(dataset),
      showEmptyResponses,
      run: runOne,
    });
    const data = toResponseTableData(runnable, table, {
      datasetId,
      dataset,
      offset: page.offset,
      timeZone,
      showEmptyResponses,
      // Counted once, and left out when the count fails: a page read on from a cursor belongs to a table whose first page said it.
      ...(page.offset === 0
        ? {
            totalResponses: table.hasMore
              ? await countOrNothing(() => countResponses(runnable, showEmptyResponses, runOne))
              : table.rows.length,
          }
        : {}),
    });
    return successResponse(respond(data), { requestId: context.requestId });
  } catch (error) {
    if (error instanceof CubeQueryError) return cubeFailure(error, context);
    if (error instanceof ChartQueryRefusedError) return error.response;
    throw error;
  }
};
