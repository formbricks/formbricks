"use client";

import { useTranslation } from "react-i18next";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import { ResponseTablePages } from "@/modules/ee/analysis/charts/components/response-table-pages";
import type { TResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import { type TDashboardChartRead, useDashboardChartRead } from "../hooks/use-chart-data";
import { DashboardWidgetError, DashboardWidgetUnfilterable } from "./dashboard-widget-notices";
import { DashboardWidgetSkeleton } from "./dashboard-widget-skeleton";

/** A Response table on a dashboard, under the dashboard's date range and filters (ENG-8567). */
export function DashboardResponseTable({
  query,
  filterFieldLabel,
  ...read
}: Readonly<
  TDashboardChartRead & {
    /** The chart's own query: its columns, whichever filters the dashboard adds. */
    query: TResponseTableQuery;
    filterFieldLabel: (field: string) => string;
  }
>) {
  const { t } = useTranslation();
  const { queryKey, readChart } = useDashboardChartRead(read);

  return (
    <ResponseTablePages
      queryKey={queryKey}
      query={query}
      readPage={async (input) => {
        const { table, ...data } = await readChart(input);
        if (!table) throw new Error("The chart is not a Response table.");
        return { ...data, table };
      }}
      loading={<DashboardWidgetSkeleton />}
      renderError={(error) => <DashboardWidgetError error={error} />}
      renderEmpty={({ unfilterableFilters }) =>
        unfilterableFilters.length > 0 ? (
          <DashboardWidgetUnfilterable filters={unfilterableFilters} filterFieldLabel={filterFieldLabel} />
        ) : (
          <ChartEmptyState fitContainer message={t("workspace.analysis.charts.no_data_available")} />
        )
      }
    />
  );
}
