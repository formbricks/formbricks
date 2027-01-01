import "server-only";
import { logger } from "@formbricks/logger";
import type { TChartConfig, TChartQuery, TCubeFilter } from "@formbricks/types/analysis";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { type InvalidParam, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { CubeQueryError } from "@/modules/ee/analysis/api/lib/cube-client";
import type { TCubeQuerySource } from "@/modules/ee/analysis/api/lib/cube-config";
import { computeBigNumberValue, prepareQueryForChartType } from "@/modules/ee/analysis/charts/lib/big-number";
import { supportsComparison } from "@/modules/ee/analysis/charts/lib/chart-display";
import {
  RECORD_COUNT_MEASURE_ID,
  isChartResultEmpty,
} from "@/modules/ee/analysis/charts/lib/chart-emptiness";
import {
  COLLECTED_AT_DIMENSION,
  applyDashboardDateFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-date-filter";
import { narrowWithFilters } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import {
  type TRequestedDateRangeNames,
  checkTimeBucketLimit,
  parseRequestedDateRange,
  validateChartQuery,
} from "@/modules/ee/analysis/lib/chart-query-validator";
import { toEarlierPeriodQuery } from "@/modules/ee/analysis/lib/comparison-period";
import { collectEmbeddedMemberNames } from "@/modules/ee/analysis/lib/embedded-data-fields";
import type { TDatasetChartFields } from "@/modules/ee/analysis/lib/field-catalog";
import { validateKeyDriversQuery } from "@/modules/ee/analysis/lib/key-drivers/validator";
import { runChartQuery } from "@/modules/ee/analysis/lib/run-chart-query";
import { getResponseBaseMeasureId } from "@/modules/ee/analysis/lib/schema-definition";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";
import { type TV3ChartOperationContext, loadAuthorizedChart } from "./access";
import { loadDatasetChartFields } from "./dataset-fields";
import { type TIgnoredTopicFilters, readKeyDrivers } from "./key-drivers-operations";
import { refuseChartQuery, refuseTopicsUnavailable } from "./problems";
import {
  applyChartQueryRateLimit,
  cubeFailure,
  getOrganizationReportingTimeZone,
  validatePicks,
  withChartQuerySlot,
  withExtraFilters,
} from "./query-run";
import type { TV3ChartComparison, TV3ChartData } from "./resources";
import {
  type TResponseTablePaging,
  type TWholeResponseTable,
  responseTablePagingOf,
  runV3ResponseTable,
} from "./response-table-operations";
import type { TV3ChartDataQuery, TV3ChartPreviewBody } from "./schemas";

/** The answer for a chart whose filters let nothing through: no rows, and Cube is never asked. */
export const emptyChartData = (query: TChartQuery): TV3ChartData => ({
  rows: [],
  optionLabels: {},
  fieldLabels: {},
  memberLabels: {},
  query: query,
});

/**
 * The embedded-data members the rows are keyed by, to the workspace's name for each key, else the key's
 * own name (ENG-6893), so a column or legend reads `Plan` rather than `FeedbackRecords.ed_plan_64879f7d`.
 */
export const getMemberLabels = (
  query: unknown,
  dataset: TDatasetChartFields | undefined
): Record<string, string> => {
  const named = new Set(collectEmbeddedMemberNames(query));
  return Object.fromEntries(
    (dataset?.embeddedFields ?? [])
      .filter(({ name }) => named.has(name))
      .map(({ name, key, label }) => [name, label ?? key])
  );
};

/**
 * A Big number's value over the earlier period its config names, or undefined when it names none or the
 * query has no date range to move. Runs under the caller's own access and filters: only the dates differ.
 */
const loadComparison = async (
  run: Parameters<typeof runChartQuery>[0],
  type: TChartType,
  config: TChartConfig | undefined,
  now: Date
): Promise<TV3ChartComparison | undefined> => {
  const [measure] = run.query.measures ?? [];
  if (!supportsComparison(type) || !config?.compareWith || !measure) return undefined;
  const timeZone = await getOrganizationReportingTimeZone(run.organizationId);
  const earlier = toEarlierPeriodQuery(run.query, config.compareWith, { timeZone, now });
  if (!earlier) return undefined;
  // The record count and the measure's response base tell "nobody was a detractor" apart from "nobody was
  // asked yet" (`isChartResultEmpty`).
  const responseBase = getResponseBaseMeasureId([measure]);
  const measures = [...new Set([measure, RECORD_COUNT_MEASURE_ID, ...(responseBase ? [responseBase] : [])])];
  const { rows } = await runChartQuery({
    ...run,
    query: { ...earlier.query, measures },
  });
  return {
    compareWith: config.compareWith,
    earlierValue: isChartResultEmpty(rows, { measures: [measure] })
      ? null
      : computeBigNumberValue(rows, measure),
    earlierPeriod: earlier.earlier,
    currentPeriod: earlier.current,
    timeZone,
  };
};

/** A chart's rows, the label maps to read them with, and what only its type answers with. */
const readChart = async (
  run: Parameters<typeof runChartQuery>[0],
  type: TChartType,
  config: TChartConfig | undefined,
  ignoredTopicFilters: TIgnoredTopicFilters | undefined
): Promise<Omit<TV3ChartData, "memberLabels">> => {
  if (type === "key_drivers") {
    const result = await readKeyDrivers(run, config, ignoredTopicFilters);
    return { ...result, optionLabels: {}, fieldLabels: {}, query: run.query };
  }
  // One clock for both periods, or "last 24 hours" would be compared with hours it has moved past.
  const now = new Date();
  const { rows, optionLabels = {}, fieldLabels = {}, effectiveQuery } = await runChartQuery({ ...run, now });
  // After the chart's own query, not beside it: both run in the one slot this read holds.
  const comparison = await loadComparison(run, type, config, now);
  return {
    rows: rows as TV3ChartData["rows"],
    optionLabels,
    fieldLabels,
    query: effectiveQuery,
    ...(comparison ? { comparison } : {}),
  };
};

const sortOrCursorIssue = (paging: TResponseTablePaging): InvalidParam => ({
  name: paging.sort === undefined ? "cursor" : "sortColumn",
  reason:
    "Only a Response table is read page by page and in another order. Leave out the cursor and the sort.",
});

/** Why a chart other than a Response table refuses this paging, or nothing when there is none. */
export const refuseSortAndCursor = (
  paging: TResponseTablePaging | undefined,
  context: TV3ChartOperationContext
): Response | null => {
  if (!paging || Object.keys(paging).length === 0) return null;
  return refuseChartQuery([sortOrCursorIssue(paging)], context, "This chart has no pages or sort order");
};

/**
 * Validate, apply the requested date range, shape for the chart type, and run — the part preview and
 * data share once the caller is authorized for the dataset. `query` is caller input for a preview and
 * the stored query for a saved chart; both go through the validator, so a stored query that no longer
 * passes it answers 422 rather than reaching Cube. A requested range takes the place of the saved
 * one (ADR-0026). The time-bucket limit is checked once, on the query that will run, and a requested range
 * too wide for the chart's granularity is named as `dateRange`. `extraFilters` (a dashboard's filter picks) are ANDed onto the saved filters the same way,
 * and `respond` shapes the success body.
 */
export async function runV3ChartQuery({
  access,
  datasetId,
  type,
  query,
  dateRange,
  source,
  context,
  dateRangeNames,
  extraFilters = [],
  checkTopics = false,
  config,
  respond = (data) => data,
  viewerAccess,
  paging,
  wholeTable,
  ignoredTopicFilters,
}: {
  access: V3WorkspaceContext;
  datasetId: string;
  type: TChartType;
  query: unknown;
  dateRange: unknown;
  source: TCubeQuerySource;
  context: TV3ChartOperationContext;
  /** What the caller calls the date range: the data routes take query parameters, the preview a body field. */
  dateRangeNames?: TRequestedDateRangeNames;
  extraFilters?: TCubeFilter[];
  /**
   * A preview's query is caller input like a write's: a topic field needs the dataset's active taxonomy,
   * and its filter values must be current labels (ENG-6989). A saved chart is read without the check.
   */
  checkTopics?: boolean;
  /** The chart's display settings, read for those that change the answer: `compareWith`, `minimumAnswers`, and a
   *  Response table's `showEmptyValues`. */
  config?: TChartConfig;
  respond?: (data: TV3ChartData) => object;
  /** Dashboard Viewer access (ADR-0061) the query runs under; only dashboard-bound reads pass it. */
  viewerAccess?: NonNullable<Parameters<typeof runChartQuery>[0]["viewerAccess"]>;
  /** The order and page of a Response table; every other chart has neither. */
  paging?: TResponseTablePaging;
  /** Read a Response table in one go instead of a page of it. */
  wholeTable?: TWholeResponseTable;
  /** The caller's Topic filters a Key drivers chart was read without. */
  ignoredTopicFilters?: TIgnoredTopicFilters;
}): Promise<Response> {
  // Reads take the relative ranges older charts were saved with: a saved chart's, and a preview of one being
  // edited in the builder. Nothing is saved here; a write keeps such a range only if its chart already had it.
  // The picks name fields too: a pick on an embedded key outside the dataset's top keys must be known.
  const dataset = await loadDatasetChartFields(
    context.authentication,
    access,
    datasetId,
    extraFilters.length === 0 ? query : withExtraFilters(query, extraFilters),
    { checkTopics }
  );
  const topicsUnavailable = refuseTopicsUnavailable(dataset, context);
  if (topicsUnavailable) return topicsUnavailable;

  // The data route takes the range as query parameters; the preview takes it as one body field.
  const requested = parseRequestedDateRange(dateRange, dateRangeNames);
  if (type === "response_table") {
    if (!requested.ok) return refuseChartQuery(requested.issues, context, "The date range is not valid");
    return runV3ResponseTable({
      access,
      datasetId,
      dataset,
      query,
      config,
      dateFilter: requested.filter,
      source,
      context,
      extraFilters,
      paging,
      whole: wholeTable,
      respond,
      viewerAccess,
    });
  }
  const pagingRefused = refuseSortAndCursor(paging, context);
  if (pagingRefused) return pagingRefused;

  const validate = type === "key_drivers" ? validateKeyDriversQuery : validateChartQuery;
  const validated = validate(query, { timeBuckets: false, legacyDateRanges: true, dataset });
  const invalidParams: InvalidParam[] = [
    ...(validated.ok ? [] : validated.issues),
    ...(requested.ok ? [] : requested.issues),
  ];
  if (!validated.ok) return refuseChartQuery(invalidParams, context);
  if (!requested.ok) return refuseChartQuery(invalidParams, context, "The date range is not valid");

  // A dashboard's picks are caller input too: they go through the same validator, against the same
  // dataset, so a pick Cube would reject answers 422 here rather than 502 from Cube (C6).
  const picks = validatePicks(validated.query, extraFilters, dataset);
  if (!picks.ok) return refuseChartQuery(picks.issues, context, "The filter picks are not valid");

  const actor = getV3AuthorizationActor(context.authentication);
  if (!actor) return problemUnauthorized(context.requestId, "Not authenticated", context.instance);

  const narrowed = applyDashboardDateFilter(
    narrowWithFilters(validated.query, picks.filters),
    requested.filter
  );
  const runnable = prepareQueryForChartType(narrowed, type);
  const bucketIssue = checkTimeBucketLimit(runnable, (index) =>
    requested.filter && runnable.timeDimensions?.[index]?.dimension === COLLECTED_AT_DIMENSION
      ? "dateRange"
      : `query.timeDimensions[${index}].dateRange`
  );
  if (bucketIssue) return refuseChartQuery([bucketIssue], context);

  return withChartQuerySlot(context, async () => {
    try {
      const chart = await readChart(
        {
          query: runnable,
          datasetId,
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          actor,
          source,
          viewerAccess,
        },
        type,
        config,
        ignoredTopicFilters
      );
      const data: TV3ChartData = { ...chart, memberLabels: getMemberLabels(chart.query, dataset) };
      return successResponse(respond(data), { requestId: context.requestId });
    } catch (error) {
      if (error instanceof CubeQueryError) return cubeFailure(error, context);
      throw error;
    }
  });
}

/**
 * `POST /api/v3/charts/preview` → 200 `{ data: { rows, optionLabels, fieldLabels, memberLabels, query } }`,
 * with `comparison` for a compared Big number, `table` for a Response table, `keyDrivers` for Key drivers.
 *
 * Runs an unsaved chart, so an agent can check it shows what was meant before saving it. Saves nothing.
 */
export async function previewV3Chart({
  body,
  ...context
}: TV3ChartOperationContext & { body: TV3ChartPreviewBody }): Promise<Response> {
  const log = logger.withContext({ requestId: context.requestId, workspaceId: body.workspaceId });

  try {
    const limited = await applyChartQueryRateLimit(context);
    if (limited) return limited;

    const access = await requireDashboardsAccess(
      context.authentication,
      body.workspaceId,
      "read",
      context.requestId,
      context.instance
    );
    if (access instanceof Response) return access;

    const refused = await refuseUnlessFeedbackDatasetAccess(
      context.authentication,
      access,
      body.datasetId,
      "read",
      context.requestId,
      context.instance
    );
    if (refused) return refused;

    return await runV3ChartQuery({
      access,
      datasetId: body.datasetId,
      type: body.type,
      query: body.query,
      dateRange: body.dateRange,
      config: body.config,
      paging: body.cursor === undefined ? undefined : { cursor: body.cursor },
      source: "v3.charts.preview",
      context,
      checkTopics: true,
    });
  } catch (error) {
    return mapV3ThrownError(error, {
      log,
      requestId: context.requestId,
      instance: context.instance,
      operation: "charts.preview",
    });
  }
}

/** The data routes take the range as query parameters, named as the caller sent them. */
export const DATA_ROUTE_DATE_RANGE_NAMES: TRequestedDateRangeNames = {
  dateRange: "dateRange",
  from: "from",
  to: "to",
};

/**
 * The requested date range from the data route's query parameters: `dateRange`, or `from` and `to`
 * together. Mixing the two, or sending one of the pair, is refused like any other invalid range.
 */
export const requestedDateRangeOf = (
  query: Pick<TV3ChartDataQuery, "dateRange" | "from" | "to">
): unknown => {
  const hasPair = query.from !== undefined || query.to !== undefined;
  if (!hasPair) return query.dateRange;
  if (query.dateRange !== undefined) return { dateRange: query.dateRange, from: query.from, to: query.to };
  return { from: query.from, to: query.to };
};

/**
 * `GET /api/v3/charts/{chartId}/data` → 200 `{ data: { rows, optionLabels, fieldLabels, memberLabels, query } }`,
 * with `comparison` for a compared Big number, `table` for a Response table, `keyDrivers` for Key drivers.
 *
 * A requested date range replaces the chart's own on `collectedAt` — the dashboard date filter's rule
 * (ADR-0026) — so the numbers match what a person sees on a dashboard filtered the same way; no range
 * leaves the saved range as it is. Needs read access to the chart's workspace and to its Feedback
 * Dataset: a dashboards grant alone never reaches respondents' answers.
 */
export async function getV3ChartData({
  chartId,
  query,
  ...context
}: TV3ChartOperationContext & { chartId: string; query: TV3ChartDataQuery }): Promise<Response> {
  const log = logger.withContext({ requestId: context.requestId, chartId });

  try {
    const limited = await applyChartQueryRateLimit(context);
    if (limited) return limited;

    const loaded = await loadAuthorizedChart(chartId, "read", context, { datasetPermission: "read" });
    if (loaded instanceof Response) return loaded;

    return await runV3ChartQuery({
      access: loaded.access,
      datasetId: loaded.row.feedbackDirectoryId,
      type: loaded.row.type,
      query: loaded.row.query,
      config: loaded.row.config as TChartConfig,
      dateRange: requestedDateRangeOf(query),
      paging: responseTablePagingOf(query),
      source: "v3.charts.data",
      dateRangeNames: DATA_ROUTE_DATE_RANGE_NAMES,
      context,
    });
  } catch (error) {
    return mapV3ThrownError(error, {
      log,
      requestId: context.requestId,
      instance: context.instance,
      operation: "charts.data",
    });
  }
}
