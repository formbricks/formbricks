"use client";

import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import { ChartRenderer } from "@/modules/ee/analysis/charts/components/chart-renderer";
import { DataViewer } from "@/modules/ee/analysis/charts/components/data-viewer";
import { DEFAULT_WIDGET_VIEW, type TWidgetView } from "@/modules/ee/analysis/dashboards/lib/widget-view";
import { isResponseTableQuery } from "@/modules/ee/analysis/lib/response-table/query";
import { isSubtopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartType } from "@/modules/ee/analysis/types/analysis";
import { type TDashboardChartRead, useChartData } from "../hooks/use-chart-data";
import { DashboardResponseTable } from "./dashboard-response-table";
import {
  DashboardWidgetError,
  DashboardWidgetIgnoredFilters,
  DashboardWidgetUnfilterable,
} from "./dashboard-widget-notices";
import { DashboardWidgetSkeleton } from "./dashboard-widget-skeleton";

interface DashboardWidgetDataProps extends TDashboardChartRead {
  /** How a filter's field reads, for the message of a chart its dataset cannot be filtered by. */
  filterFieldLabel: (field: string) => string;
  chartType: TChartType;
  /** Saved display settings of the chart behind this widget. */
  config?: TChartConfig;
  /** The chart's saved query. */
  query: TChartQuery;
  view?: TWidgetView;
  /** This person may generate Topics, so an empty Key drivers chart links to where. */
  canGenerateTopics?: boolean;
}

/**
 * One widget's data, fetched by the widget itself through its dashboard: a slow or failing chart shows its
 * own spinner or error and never holds up the others.
 */
export function DashboardWidgetData({ query, ...props }: Readonly<DashboardWidgetDataProps>) {
  if (isResponseTableQuery(query)) {
    const { dashboardId, chartId, dateRange, filters, isUnsaved, filterFieldLabel } = props;
    return (
      <DashboardResponseTable
        {...{ dashboardId, chartId, dateRange, filters, isUnsaved, filterFieldLabel, query }}
      />
    );
  }
  return <DashboardChartData {...props} />;
}

function DashboardChartData({
  filterFieldLabel,
  chartType,
  config,
  view: chosenView = DEFAULT_WIDGET_VIEW,
  canGenerateTopics,
  ...read
}: Readonly<Omit<DashboardWidgetDataProps, "query">>) {
  // A single number has no table worth switching to, whatever was chosen before the switch left its tile.
  const view = chartType === "big_number" ? DEFAULT_WIDGET_VIEW : chosenView;
  const { data: result, isPending, isError, error } = useChartData(read);

  if (isPending) return <DashboardWidgetSkeleton />;

  if (isError) return <DashboardWidgetError error={error} />;

  if (result.unfilterableFilters.length > 0) {
    return (
      <DashboardWidgetUnfilterable filters={result.unfilterableFilters} filterFieldLabel={filterFieldLabel} />
    );
  }

  // The data view reuses the chart builder's table, so the numbers behind a widget read the same
  // way in both places — bare, because the widget's own title bar and body already provide the
  // heading and the scroll container. Both take the query as it ran, not the saved one: the option-label
  // lookup only applies when the x-axis dimension is the effective value_id dimension.
  const content =
    view === "data" ? (
      <DataViewer
        data={result.rows}
        optionLabels={result.optionLabels}
        fieldLabels={result.fieldLabels}
        memberLabels={result.memberLabels}
        query={result.query}
        bare
      />
    ) : (
      <ChartRenderer
        chartType={chartType}
        data={result.rows}
        query={result.query}
        optionLabels={result.optionLabels}
        fieldLabels={result.fieldLabels}
        memberLabels={result.memberLabels}
        config={config}
        comparison={result.comparison}
        keyDrivers={result.keyDrivers}
        canGenerateTopics={canGenerateTopics}
      />
    );

  const { keyDrivers } = result;
  if (!keyDrivers || keyDrivers.ignoredFilters.length === 0) return content;
  return (
    <div className="flex h-full flex-col gap-2">
      <DashboardWidgetIgnoredFilters
        filters={keyDrivers.ignoredFilters}
        filterFieldLabel={filterFieldLabel}
        isSubtopic={(result.query.dimensions ?? []).some(isSubtopicDimensionId)}
        highlightsPick={view === "chart" && keyDrivers.pickedTopics.length > 0}
      />
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  );
}
