import "server-only";
import { logger } from "@formbricks/logger";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { TV3ChartOperationContext } from "@/app/api/v3/charts/lib/access";
import {
  DATA_ROUTE_DATE_RANGE_NAMES,
  emptyChartData,
  requestedDateRangeOf,
  runV3ChartQuery,
} from "@/app/api/v3/charts/lib/data-operations";
import {
  applyChartQueryRateLimit,
  getOrganizationReportingTimeZone,
} from "@/app/api/v3/charts/lib/query-run";
import type { TV3ChartData } from "@/app/api/v3/charts/lib/resources";
import {
  answerEmptyResponseTable,
  responseTablePagingOf,
} from "@/app/api/v3/charts/lib/response-table-operations";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  type TDashboardsAccessContext,
  getViewerAccessReader,
  refuseUnlessFeedbackDatasetAccess,
  requireDashboardsAccess,
} from "@/app/api/v3/lib/dashboards-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  problemForbidden,
  problemNotFound,
  problemUnauthorized,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import { resolveChartType } from "@/modules/ee/analysis/charts/lib/chart-utils";
import {
  findPickIssues,
  resolvePicksForDataset,
  withLockedFilters,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import { resolveFilterRules } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getDatasetFieldMatcher } from "@/modules/ee/analysis/dashboards/lib/dataset-fields";
import { chartExcludesTextAnswers } from "@/modules/ee/analysis/dashboards/lib/enrichment-filters";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import { splitTopicFilters } from "@/modules/ee/analysis/lib/key-drivers/topic-picks";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import { getViewerAccessClaimForDataset } from "@/modules/ee/dashboard-access/lib/viewer-data-access";
import { getReadablePageIdsCached, refuseUnlessDashboardOpenable } from "./dashboard-read-access";
import { refuseNonNumericComparisons } from "./numeric-filter-fields";
import { getDashboardReadPrincipal, withCachedDashboardDecision } from "./read-decision-cache";
import type { TV3DashboardChartData } from "./resources";
import type { TV3DashboardChartDataQuery } from "./schemas";
import { getDashboardChartsRow, keepChartsOnPages } from "./service";
import { refuseUnreadableLockedFilters } from "./unreadable-locked-filters";
import { refuseUngroupedFieldsForViewer } from "./viewer-filter-fields";

/**
 * Dashboard-bound reads: a chart's data, and a dashboard filter's value list, read through the dashboard
 * that shows them (ADR-0002). Both authorize the same way, in the two helpers below, so the one place that
 * decides who may read a dashboard and its datasets is here.
 */

/** The dashboard a read goes through, at the version it was read: what its read decisions are kept for. */
type TReadDashboard = { id: string; workspaceId: string; updatedAt: Date };

/**
 * Read access to a dashboard's workspace, with the Dashboards entitlement. A dashboard-bound read, so a
 * Dashboard viewer of the workspace is admitted too (ADR-0025). A dashboard that does not exist answers
 * the same 403 as one the caller may not see. An allowed decision is reused for 30 seconds for the same
 * caller and dashboard version (`withCachedDashboardDecision`): every widget and value list asks it.
 */
export const authorizeDashboardRead = async (
  row: TReadDashboard | null,
  { authentication, requestId, instance, viewAs }: TV3ChartOperationContext
): Promise<Response | TDashboardsAccessContext> => {
  if (!row) return problemForbidden(requestId, undefined, instance);
  return withCachedDashboardDecision(
    {
      dashboard: row,
      principal: getDashboardReadPrincipal({ authentication, viewAs }),
      decision: "dashboard",
    },
    async () => {
      const access = await requireDashboardsAccess(
        authentication,
        row.workspaceId,
        "read",
        requestId,
        instance,
        { allowDashboardViewer: true, viewAs }
      );
      if (access instanceof Response) return access;
      // A Dashboard Viewer must also be able to open this dashboard: a team dashboard limit can leave it out.
      return (
        (await refuseUnlessDashboardOpenable(access, row.id, { authentication, requestId, instance })) ??
        access
      );
    }
  );
};

/**
 * Read access to a Feedback Dataset a dashboard's chart reads, as a dashboard-bound read: `read`, or
 * `feedbackDirectoryAssignment.dashboard_read` for a caller `authorizeDashboardRead` admitted as the
 * workspace's Dashboard viewer; `null` when allowed. Reused like the dashboard's own decision.
 */
export const refuseUnlessDashboardDatasetReadable = async (
  access: TDashboardsAccessContext,
  datasetId: string,
  dashboard: TReadDashboard,
  { authentication, requestId, instance, viewAs }: TV3ChartOperationContext
): Promise<Response | null> => {
  const decided = await withCachedDashboardDecision(
    {
      dashboard,
      principal: getDashboardReadPrincipal({ authentication, viewAs }),
      decision: `dataset:${datasetId}:${access.asDashboardViewer ? "viewer" : "member"}`,
    },
    async () =>
      (await refuseUnlessFeedbackDatasetAccess(
        authentication,
        access,
        datasetId,
        "read",
        requestId,
        instance,
        { allowDashboardViewer: true }
      )) ?? { allowed: true as const }
  );
  return decided instanceof Response ? decided : null;
};

/** A chart that is not a widget on the dashboard: the same 404 whether it exists elsewhere or not at all. */
const chartNotOnDashboard = (chartId: string, { requestId, instance }: TV3ChartOperationContext): Response =>
  problemNotFound(requestId, "Chart", chartId, instance);

/**
 * A viewer's own filters may name only the embedded data the dashboard's charts group by — the charts on
 * the pages they open — or an Open filter pins. A chart-data read carries one chart, so the dashboard's others are read for it,
 * and only when an embedded key is named.
 */
const refuseUngroupedViewerFilters = async (
  access: TDashboardsAccessContext,
  dashboardId: string,
  requestFilters: readonly Pick<TDashboardFilter, "field" | "operator">[],
  context: TV3ChartOperationContext
): Promise<Response | null> => {
  if (!access.asDashboardViewer || !requestFilters.some(({ field }) => isEmbeddedMemberName(field))) {
    return null;
  }
  const all = await getDashboardChartsRow(dashboardId);
  const visible = all
    ? keepChartsOnPages(
        all,
        await getReadablePageIdsCached(
          access,
          all,
          all.widgets.flatMap(({ pageIds }) => pageIds),
          context
        )
      )
    : null;
  return refuseUngroupedFieldsForViewer(
    access,
    requestFilters,
    { widgets: visible?.widgets ?? [], openFilters: visible?.openFilters },
    context
  );
};

/**
 * `GET /api/v3/dashboards/{dashboardId}/charts/{chartId}/data` → 200 `{ data: { rows, optionLabels,
 * fieldLabels, memberLabels, query, unfilterableFilters } }`.
 *
 * A widget's data, read through the dashboard it sits on: what every dashboard widget and the MCP chart
 * data tool load. The dashboard date range replaces the chart's saved range, and each of the person's
 * filters (`filter[<id>]`, with its values in `picks[<id>]`) is ANDed onto the chart's saved filters
 * (ADR-0026) — a saved rule on the same field is kept — and so is every filter an editor locked on the
 * dashboard, whoever reads it. A filter on a field the chart's Feedback Dataset
 * lacks leaves the chart empty, naming the filter; so does a filter on Sentiment, Sentiment Score, Emotions,
 * Topic or Subtopic that needs a value, on a chart whose saved query reads no text answer
 * (`chartExcludesTextAnswers`), and a Response topic or Response subtopic filter whose topics clash with the
 * chart's own (`ruleAddsResponseTopicClash`).
 *
 * Needs read access to the dashboard and to the chart's Feedback Dataset; spends from the chart-query budget.
 */
export async function getV3DashboardChartData({
  dashboardId,
  chartId,
  query,
  ...context
}: TV3ChartOperationContext & {
  dashboardId: string;
  chartId: string;
  query: TV3DashboardChartDataQuery;
}): Promise<Response> {
  const log = logger.withContext({ requestId: context.requestId, dashboardId, chartId });

  try {
    const limited = await applyChartQueryRateLimit(context);
    if (limited) return limited;

    const row = await getDashboardChartsRow(dashboardId, { chartId });
    const access = await authorizeDashboardRead(row, context);
    if (access instanceof Response) return access;

    const widget = row?.widgets[0];
    const chart = widget?.chart;
    if (!row || !widget || !chart) return chartNotOnDashboard(chartId, context);
    // A Dashboard Viewer reads a chart only through a page of this dashboard they can open (ENG-7472).
    if ((await getReadablePageIdsCached(access, row, widget.pageIds, context)).size === 0) {
      return chartNotOnDashboard(chartId, context);
    }

    const refused = await refuseUnlessDashboardDatasetReadable(
      access,
      chart.feedbackDirectoryId,
      row,
      context
    );
    if (refused) return refused;

    const actor = getV3AuthorizationActor(context.authentication);
    if (!actor) return problemUnauthorized(context.requestId, "Not authenticated", context.instance);

    // The caller's own filters, named by the request. The dashboard's locked ones are added after these
    // are checked: they were checked when an editor saved them.
    const { filters: requestFilters, issues: filterIssues } = resolveFilterRules(query.rules);
    if (filterIssues.length > 0) {
      return problemUnprocessableContent(context.requestId, "The filters are not valid", {
        instance: context.instance,
        invalid_params: filterIssues,
      });
    }
    // A viewer's own filters may name only the embedded data the dashboard's charts group by. This read
    // carries one chart, so the dashboard's others are read for it, and only when an embedded key is named.
    const ungrouped = await refuseUngroupedViewerFilters(access, dashboardId, requestFilters, context);
    if (ungrouped) return ungrouped;
    // A number comparison on an embedded-data key holds only where the key is a number on this dashboard.
    const nonNumeric = await refuseNonNumericComparisons(requestFilters, {
      workspaceId: access.workspaceId,
      datasetIds: async () =>
        ((await getDashboardChartsRow(dashboardId))?.widgets ?? []).map(
          ({ chart: widgetChart }) => widgetChart.feedbackDirectoryId
        ),
      requestId: context.requestId,
      instance: context.instance,
    });
    if (nonNumeric) return nonNumeric;
    // Picks are checked before any query: a value its field cannot hold, or more than the total budget,
    // is the caller's to fix (422), not a Cube failure (C6, C9).
    const pickIssues = findPickIssues(requestFilters, query.picks ?? {});
    if (pickIssues.length > 0) {
      return problemUnprocessableContent(context.requestId, "The filter picks are not valid", {
        instance: context.instance,
        invalid_params: pickIssues,
      });
    }
    // Key drivers compares every Topic, so the caller's own Topic filters are left out of it (ADR-0026).
    const type = resolveChartType(chart.type);
    const topicFilters =
      type === "key_drivers"
        ? splitTopicFilters(requestFilters, query.picks ?? {})
        : { applied: requestFilters, ignored: [] };
    const { filters: dashboardFilters, picks } = withLockedFilters(
      row.filters,
      topicFilters.applied,
      query.picks ?? {}
    );
    const timeZone = await getOrganizationReportingTimeZone(access.organizationId);
    const { rules, unfilterable } = resolvePicksForDataset(
      dashboardFilters,
      picks,
      await getDatasetFieldMatcher(
        {
          datasetId: chart.feedbackDirectoryId,
          workspaceId: access.workspaceId,
          organizationId: access.organizationId,
          actor,
        },
        dashboardFilters.map(({ field }) => field)
      ),
      {
        // A picked day is a whole day where the organization reports, as its charts' date ranges are.
        timeZone,
        // A chart that reads no text answer cannot be narrowed by Sentiment or Emotions: it says so.
        excludesTextAnswers: chartExcludesTextAnswers(chart.query),
        // Nor by a response topic that clashes with the one it is saved for: it says so too.
        savedFilters: (chart.query as { filters?: unknown } | null)?.filters,
      }
    );
    const unfilterableFilters = unfilterable.map(({ id, label }) => ({ id, label }));
    const respond = (data: TV3ChartData): TV3DashboardChartData => ({ ...data, unfilterableFilters });

    if (unfilterable.length > 0) {
      if (isResponseTableQuery(chart.query)) {
        return await answerEmptyResponseTable({
          access,
          datasetId: chart.feedbackDirectoryId,
          query: chart.query,
          paging: responseTablePagingOf(query),
          context,
          timeZone,
          respond,
        });
      }
      return successResponse(respond(emptyChartData(chart.query as TChartQuery)), {
        requestId: context.requestId,
      });
    }

    return await runV3ChartQuery({
      access,
      datasetId: chart.feedbackDirectoryId,
      type,
      query: chart.query,
      config: chart.config as TChartConfig,
      dateRange: requestedDateRangeOf(query),
      source: "v3.dashboards.chartData",
      dateRangeNames: DATA_ROUTE_DATE_RANGE_NAMES,
      extraFilters: rules,
      respond,
      context,
      paging: responseTablePagingOf(query),
      ignoredTopicFilters: { filters: topicFilters.ignored, picks },
      viewerAccess:
        (await getViewerAccessClaimForDataset(getViewerAccessReader(access), chart.feedbackDirectoryId)) ??
        undefined,
    });
  } catch (error) {
    const { requestId, instance } = context;
    return (
      refuseUnreadableLockedFilters(error, { dashboardId, log, requestId, instance }) ??
      mapV3ThrownError(error, { log, requestId, instance, operation: "dashboards.chartData" })
    );
  }
}
