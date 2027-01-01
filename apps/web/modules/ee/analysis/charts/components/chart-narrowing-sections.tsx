"use client";

import { useTranslation } from "react-i18next";
import { DatasetFieldsGate } from "@/modules/ee/analysis/charts/components/dataset-fields-gate";
import { FiltersPanel } from "@/modules/ee/analysis/charts/components/filters-panel";
import { TimeDimensionPanel } from "@/modules/ee/analysis/charts/components/time-dimension-panel";
import type { TDatasetBuilderFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import { namesDatasetField } from "@/modules/ee/analysis/charts/lib/catalog-embedded-fields";
import { createDefaultFilterRow } from "@/modules/ee/analysis/charts/lib/filter-conditions";
import type { FilterNode, TimeDimensionConfig } from "@/modules/ee/analysis/lib/query-builder";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";

/** The two sections every chart's form has: which feedback it reads, and from when. */

interface ChartFiltersSectionProps {
  workspaceId: string;
  feedbackDirectoryId: string | null;
  datasetFields: TDatasetBuilderFields;
  selectedMeasures: string[];
  filters: FilterNode[];
  filterLogic: "and" | "or";
  onFiltersChange: (filters: FilterNode[]) => void;
  onFilterLogicChange: (logic: "and" | "or") => void;
}

export function ChartFiltersSection({
  workspaceId,
  feedbackDirectoryId,
  datasetFields,
  selectedMeasures,
  filters,
  filterLogic,
  onFiltersChange,
  onFilterLogicChange,
}: Readonly<ChartFiltersSectionProps>) {
  const { t } = useTranslation();
  const isOpen = filters.length > 0;

  return (
    <AdvancedOptionToggle
      isChecked={isOpen}
      onToggle={() => onFiltersChange(isOpen ? [] : [createDefaultFilterRow()])}
      htmlId="chart-filters-toggle"
      title={t("workspace.analysis.charts.filter_data")}
      description={t("workspace.analysis.charts.filters_toggle_description")}
      customContainerClass="mt-2 px-0"
      childrenContainerClass="flex-col gap-3 p-4"
      childBorder>
      <DatasetFieldsGate status={datasetFields} isNeeded={namesDatasetField(filters)}>
        <FiltersPanel
          workspaceId={workspaceId}
          feedbackDirectoryId={feedbackDirectoryId}
          datasetFields={datasetFields}
          selectedMeasures={selectedMeasures}
          filters={filters}
          filterLogic={filterLogic}
          onFiltersChange={onFiltersChange}
          onFilterLogicChange={onFilterLogicChange}
        />
      </DatasetFieldsGate>
    </AdvancedOptionToggle>
  );
}

interface ChartTimeSectionProps {
  /** Off for a chart type that has a date range only: nothing in it is grouped by time. */
  canGroup: boolean;
  timeDimension: TimeDimensionConfig | null;
  onTimeDimensionChange: (config: TimeDimensionConfig | null) => void;
}

export function ChartTimeSection({
  canGroup,
  timeDimension,
  onTimeDimensionChange,
}: Readonly<ChartTimeSectionProps>) {
  const { t } = useTranslation();

  return (
    <AdvancedOptionToggle
      isChecked={timeDimension !== null}
      onToggle={() =>
        onTimeDimensionChange(
          timeDimension ? null : { dimension: "FeedbackRecords.collectedAt", dateRange: "last 30 days" }
        )
      }
      htmlId="chart-time-dimension-toggle"
      title={
        canGroup
          ? t("workspace.analysis.charts.time_dimension_title")
          : t("workspace.analysis.charts.time_dimension_title_range_only")
      }
      description={
        canGroup
          ? t("workspace.analysis.charts.time_dimension_toggle_description")
          : t("workspace.analysis.charts.time_dimension_toggle_description_range_only")
      }
      customContainerClass="mt-2 px-0"
      childrenContainerClass="flex-col gap-3 p-4"
      childBorder>
      <TimeDimensionPanel
        hideTitle
        hideGranularity={!canGroup}
        timeDimension={timeDimension}
        onTimeDimensionChange={onTimeDimensionChange}
      />
    </AdvancedOptionToggle>
  );
}
