import "server-only";
import type { TChartQuery, TCubeFilter } from "@formbricks/types/analysis";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { CubeQueryError, executeTenantScopedQuery } from "@/modules/ee/analysis/api/lib/cube-client";
import type { TCubeQuerySource } from "@/modules/ee/analysis/api/lib/cube-config";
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
  validatePicks,
  withChartQuerySlot,
} from "./query-run";
import type { TV3ChartData, TV3ResponseTable } from "./resources";

/**
 * A Response table's read (ENG-8564, ADR-0119), the counterpart of the one Cube query every other chart runs
 * (`runV3ChartQuery`, which has checked the caller and hands over here). Same order: validate the query, the
 * date range and the picks, apply them, run. All reads of a page hold one in-flight slot
 * together.
 */

/** Which rows of a table a read asks for: another order than the saved one, and the page to start from. */
export type TResponseTablePaging = { sort?: unknown; cursor?: string };

/**
 * A table read in one go, up to `maxResponses`, for a download. It takes far more queries than a page, so
 * each holds a slot of its own, waiting for one through `holdSlot`, which throws
 * `ChartQueryRefusedError` when it gives up.
 */
export type TWholeResponseTable = {
  maxResponses: number;
  holdSlot: <T>(context: TV3ChartOperationContext, query: () => Promise<T>) => Promise<T>;
};

/** A table's data as this read hands it over: a whole table that was cut also says how many responses match. */
type TReadTableData = TV3ChartData & { table?: { totalResponses?: number } };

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
  }: { datasetId: string; dataset: TDatasetChartFields | undefined; offset: number; timeZone: string }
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
    nextCursor: hasMore ? encodeResponseTableCursor(offset + rows.length, query) : null,
    timeZone,
  },
});

const checkPaging = (
  paging: TResponseTablePaging,
  query: TResponseTableQuery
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
    paging.cursor === undefined ? 0 : decodeResponseTableCursor(paging.cursor, { ...query, sort });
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

const PAGING_NOT_VALID = "The sort or the cursor is not valid";

/** A table read no response can match, such as under a filter on a field its dataset lacks: headings, no rows. */
export const answerEmptyResponseTable = async ({
  access,
  datasetId,
  query,
  dateRange,
  paging,
  context,
  timeZone,
  respond,
}: {
  access: V3WorkspaceContext;
  datasetId: string;
  query: TResponseTableQuery;
  /** The requested date range, read: no answer differs by it, but one that is not valid is refused as anywhere. */
  dateRange: ReturnType<typeof parseRequestedDateRange>;
  paging: TResponseTablePaging;
  context: TV3ChartOperationContext;
  timeZone: string;
  respond: (data: TV3ChartData) => object;
}): Promise<Response> => {
  if (!dateRange.ok) return refuseChartQuery(dateRange.issues, context, "The date range is not valid");
  const page = checkPaging(paging, query);
  if (!page.ok) return refuseChartQuery(page.issues, context, PAGING_NOT_VALID);
  const dataset = await loadDatasetChartFields(context.authentication, access, datasetId, query);
  const data = toResponseTableData(
    { ...query, ...(page.sort ? { sort: page.sort } : {}) },
    { rows: [], rowIds: [], hasMore: false },
    { datasetId, dataset, offset: 0, timeZone }
  );
  return successResponse(respond(data), { requestId: context.requestId });
};

export const runV3ResponseTable = async ({
  access,
  datasetId,
  dataset,
  query,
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
  dateFilter: TDashboardDateFilter | null;
  source: TCubeQuerySource;
  context: TV3ChartOperationContext;
  extraFilters: readonly TCubeFilter[];
  paging?: TResponseTablePaging;
  whole?: TWholeResponseTable;
  respond: (data: TReadTableData) => object;
  viewerAccess?: { claim: TCubeViewerAccessClaim; embeddedKeys: readonly string[] };
}): Promise<Response> => {
  const validated = validateResponseTableQuery(query, { legacyDateRanges: true, dataset });
  if (!validated.ok) return refuseChartQuery(validated.issues, context);

  const picks = validatePicks(toFilterOnlyChartQuery(validated.query), extraFilters, dataset);
  if (!picks.ok) return refuseChartQuery(picks.issues, context, "The filter picks are not valid");

  const actor = getV3AuthorizationActor(context.authentication);
  if (!actor) return problemUnauthorized(context.requestId, "Not authenticated", context.instance);

  const { timeDimensions } = applyDashboardDateFilter(toFilterOnlyChartQuery(validated.query), dateFilter);
  const filters = [...(validated.query.filters ?? []), ...picks.filters];
  const narrowed: TResponseTableQuery = {
    columns: validated.query.columns,
    ...(filters.length > 0 ? { filters } : {}),
    ...(timeDimensions && timeDimensions.length > 0 ? { timeDimensions } : {}),
    ...(validated.query.sort ? { sort: validated.query.sort } : {}),
  };
  const page = checkPaging(paging, narrowed);
  if (!page.ok) return refuseChartQuery(page.issues, context, PAGING_NOT_VALID);
  const runnable: TResponseTableQuery = { ...narrowed, ...(page.sort ? { sort: page.sort } : {}) };
  const timeZone = await getOrganizationReportingTimeZone(access.organizationId);

  // Both steps run through this one function, so both carry the viewer's access (ADR-0061).
  const run = async (cubeQuery: TChartQuery): Promise<TChartDataRow[]> =>
    executeTenantScopedQuery({
      query: cubeQuery,
      feedbackDirectoryId: datasetId,
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
      actor,
      source,
      viewerAccess,
    });

  const read = async (): Promise<Response> => {
    try {
      const runOne: typeof run = whole ? (cubeQuery) => whole.holdSlot(context, () => run(cubeQuery)) : run;
      const table = await readResponseTablePage({
        query: runnable,
        offset: page.offset,
        limit: whole?.maxResponses ?? RESPONSE_TABLE_PAGE_SIZE,
        embeddedKeys: embeddedKeysOf(dataset),
        run: runOne,
      });
      const data = toResponseTableData(runnable, table, {
        datasetId,
        dataset,
        offset: page.offset,
        timeZone,
      });
      if (whole && data.table && table.hasMore) {
        const totalResponses = await countResponses(runnable, runOne);
        return successResponse(respond({ ...data, table: { ...data.table, totalResponses } }), {
          requestId: context.requestId,
        });
      }
      return successResponse(respond(data), { requestId: context.requestId });
    } catch (error) {
      if (error instanceof CubeQueryError) return cubeFailure(error, context);
      if (error instanceof ChartQueryRefusedError) return error.response;
      throw error;
    }
  };
  return whole ? read() : withChartQuerySlot(context, read);
};
