"use client";

import { useQuery } from "@tanstack/react-query";
import { retryUnlessClientError } from "@/modules/api/lib/v3-client";
import {
  type TAppDashboardChartData,
  type TChartDateRangeInput,
  getChartData,
  getDashboardChartData,
} from "@/modules/ee/analysis/lib/api-client";
import type { TResponseTablePageInput } from "@/modules/ee/analysis/lib/chart-resources";
import { chartKeys, dashboardKeys } from "@/modules/ee/analysis/lib/query";
import { takeChartDataTurn } from "../lib/chart-data-queue";
import type { TDashboardFilterState } from "../lib/dashboard-filter-state";
import { useDashboardViewAs } from "./dashboard-view-as";

/** What a widget reads: a chart through its dashboard, as this person has the dashboard set. */
export type TDashboardChartRead = {
  dashboardId: string;
  chartId: string;
  /** The dashboard's date range, in place of the chart's own; `null` keeps the chart's. */
  dateRange: TChartDateRangeInput | null;
  /** The person's filters on the dashboard, each ANDed onto the chart's saved filters. */
  filters: readonly TDashboardFilterState[];
  /**
   * A chart just added in edit mode is not on the saved dashboard yet, so the dashboard read refuses it
   * (404, like a chart that isn't there). Until the save, it is read through the chart itself: the
   * dashboard's date range applies, its filters only once saved. Editors can read the chart anyway.
   */
  isUnsaved?: boolean;
};

/** How a widget's data is read and kept, whether whole or, for a Response table, page by page. */
export const useDashboardChartRead = ({
  dashboardId,
  chartId,
  dateRange,
  filters,
  isUnsaved = false,
}: Readonly<TDashboardChartRead>) => {
  const viewAs = useDashboardViewAs();
  return {
    queryKey: dashboardKeys.forViewer(
      [...chartKeys.dashboardData(dashboardId, chartId, dateRange, filters), isUnsaved ? "unsaved" : "saved"],
      viewAs
    ),
    readChart: async (
      page: TResponseTablePageInput & { signal?: AbortSignal }
    ): Promise<TAppDashboardChartData> => {
      if (isUnsaved) {
        const data = await getChartData({ chartId, dateRange: dateRange ?? undefined, ...page });
        return { ...data, unfilterableFilters: [] };
      }
      return getDashboardChartData({
        dashboardId,
        viewAs,
        chartId,
        dateRange: dateRange ?? undefined,
        filters,
        ...page,
      });
    },
  };
};

/**
 * One widget's data, read through its dashboard. Each widget asks on its own, so a slow or failing chart
 * never holds up the rest of the dashboard; the dashboard's date range replaces the chart's own and the
 * person's filters narrow its saved query (ADR-0026).
 */
export const useChartData = (read: Readonly<TDashboardChartRead>) => {
  const { queryKey, readChart } = useDashboardChartRead(read);
  return useQuery({
    queryKey,
    // In turns, so a large dashboard never asks for more than the server runs at once for one user.
    queryFn: ({ signal }) => takeChartDataTurn(signal, () => readChart({ signal })),
    // A failure here is one widget's; retrying it once is enough before its error shows, and a 4xx
    // (a chart query the validator refuses, a chart the caller may not read) is not retried at all —
    // except a brief 429, which waits for one of the caller's chart query slots to free up (the
    // house query client's `v3RetryDelay` waits out its Retry-After).
    retry: retryUnlessClientError(1),
  });
};
