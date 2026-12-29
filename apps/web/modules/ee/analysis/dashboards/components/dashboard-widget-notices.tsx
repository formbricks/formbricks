"use client";

import { InfoIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { ChartEmptyState } from "@/modules/ee/analysis/charts/components/chart-empty-state";
import type { TAppDashboardChartData } from "@/modules/ee/analysis/lib/api-client";
import { formatFilterLabels } from "../lib/dashboard-filter-editing";

/** Why a widget has no data to show: its read failed. */
export const DashboardWidgetError = ({ error }: Readonly<{ error: unknown }>) => {
  const { t } = useTranslation();
  // A refused query says what to change (e.g. a date range too wide for an hourly chart); show it.
  const reason = error instanceof V3ApiError ? error.invalid_params?.[0]?.reason : undefined;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-sm">
      <p className="text-red-500">{t("workspace.analysis.dashboards.failed_to_load_chart_data")}</p>
      {reason && <p className="text-xs text-slate-500">{reason}</p>}
    </div>
  );
};

type TNamedFilters = {
  filters: TAppDashboardChartData["unfilterableFilters"];
  filterFieldLabel: (field: string) => string;
};

const useFilterLabels = ({ filters, filterFieldLabel }: TNamedFilters): string => {
  const { i18n } = useTranslation();
  return formatFilterLabels(
    [...new Set(filters.map((filter) => filterFieldLabel(filter.label)))],
    i18n.resolvedLanguage ?? i18n.language ?? "en-US"
  );
};

/**
 * A filter on a field this chart's Feedback Dataset lacks: it cannot be narrowed to the pick, so it shows
 * nothing, and says why rather than looking like a chart with no data.
 */
export const DashboardWidgetUnfilterable = (props: Readonly<TNamedFilters>) => {
  const { t } = useTranslation();
  const label = useFilterLabels(props);
  return (
    <ChartEmptyState
      fitContainer
      message={t("workspace.analysis.dashboards.chart_cannot_be_filtered_by", { label })}
    />
  );
};

/** The Topic filters a Key drivers chart leaves out (ADR-0026), above the chart that highlights them instead. */
export const DashboardWidgetIgnoredFilters = ({
  highlightsPick,
  isSubtopic,
  ...props
}: Readonly<
  TNamedFilters & {
    /** The pick is among the bars. */
    highlightsPick: boolean;
    /** The chart compares Subtopics rather than Topics. */
    isSubtopic: boolean;
  }
>) => {
  const { t } = useTranslation();
  const label = useFilterLabels(props);
  const highlighted = isSubtopic
    ? t("workspace.analysis.dashboards.key_drivers_filter_highlighted_subtopic", { label })
    : t("workspace.analysis.dashboards.key_drivers_filter_highlighted", { label });
  return (
    <p className="flex shrink-0 items-start gap-1.5 text-xs text-slate-500">
      <InfoIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      {highlightsPick
        ? highlighted
        : t("workspace.analysis.dashboards.key_drivers_filter_not_applied", { label })}
    </p>
  );
};
