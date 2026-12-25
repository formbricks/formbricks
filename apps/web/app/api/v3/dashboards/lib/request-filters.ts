import "server-only";
import type { TV3ChartOperationContext } from "@/app/api/v3/charts/lib/access";
import type { TDashboardsAccessContext } from "@/app/api/v3/lib/dashboards-access";
import { problemUnprocessableContent } from "@/app/api/v3/lib/response";
import { findPickIssues } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-picks";
import { resolveFilterRules } from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import type { TDashboardFilter } from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import { getReadablePageIdsCached, keepChartsOfReadableDatasets } from "./dashboard-read-access";
import { refuseNonNumericComparisons } from "./numeric-filter-fields";
import type { TV3DashboardChartDataQuery } from "./schemas";
import { getDashboardChartsRow, keepChartsOnPages } from "./service";
import { refuseUngroupedFieldsForViewer } from "./viewer-filter-fields";

/**
 * A viewer's own filters may name only the embedded data the dashboard's charts group by — the charts on
 * the pages they open, of the datasets they read — or an Open filter pins. A chart-data read carries one chart, so the dashboard's others are read for it,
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
  const shown = visible && (await keepChartsOfReadableDatasets(visible, access, context));
  return refuseUngroupedFieldsForViewer(
    access,
    requestFilters,
    { widgets: shown?.widgets ?? [], openFilters: shown?.openFilters },
    context
  );
};

/**
 * The filters a request names (`filter[<id>]`, with values in `picks[<id>]`), checked against the dashboard
 * and the caller before any query runs, or the 422 or 403 saying what is wrong with them. A chart's data and
 * a dashboard's download both go through it, so they refuse the same filters.
 */
export const checkRequestFilters = async (
  { rules, picks = {} }: Pick<TV3DashboardChartDataQuery, "rules" | "picks">,
  {
    access,
    dashboardId,
    context,
  }: { access: TDashboardsAccessContext; dashboardId: string; context: TV3ChartOperationContext }
): Promise<Response | { filters: TDashboardFilter[] }> => {
  const { requestId, instance } = context;
  const { filters, issues } = resolveFilterRules(rules);
  if (issues.length > 0) {
    return problemUnprocessableContent(requestId, "The filters are not valid", {
      instance,
      invalid_params: issues,
    });
  }
  const ungrouped = await refuseUngroupedViewerFilters(access, dashboardId, filters, context);
  if (ungrouped) return ungrouped;
  // A number comparison on an embedded-data key holds only where the key is a number on this dashboard.
  const nonNumeric = await refuseNonNumericComparisons(filters, {
    workspaceId: access.workspaceId,
    datasetIds: async () =>
      ((await getDashboardChartsRow(dashboardId))?.widgets ?? []).map(
        ({ chart }) => chart.feedbackDirectoryId
      ),
    requestId,
    instance,
  });
  if (nonNumeric) return nonNumeric;
  // Picks are checked before any query: a value its field cannot hold, or more than the total budget,
  // is the caller's to fix (422), not a Cube failure (C6, C9).
  const pickIssues = findPickIssues(filters, picks);
  return pickIssues.length > 0
    ? problemUnprocessableContent(requestId, "The filter picks are not valid", {
        instance,
        invalid_params: pickIssues,
      })
    : { filters };
};
