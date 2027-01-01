"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChartFiltersSection,
  ChartTimeSection,
} from "@/modules/ee/analysis/charts/components/chart-narrowing-sections";
import { DatasetFieldsGate } from "@/modules/ee/analysis/charts/components/dataset-fields-gate";
import { DimensionsPanel } from "@/modules/ee/analysis/charts/components/dimensions-panel";
import { MatrixQuestionPicker } from "@/modules/ee/analysis/charts/components/matrix-question-picker";
import { MeasuresPanel } from "@/modules/ee/analysis/charts/components/measures-panel";
import {
  type ChartBuilderFormProps,
  useChartAutoRun,
} from "@/modules/ee/analysis/charts/hooks/use-chart-auto-run";
import { useDatasetChartFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import { prepareQueryForChartType } from "@/modules/ee/analysis/charts/lib/big-number";
import {
  EMPTY_CHART_BUILDER_STATE,
  toAdoptedQueryJson,
  toComparableQueryJson,
} from "@/modules/ee/analysis/charts/lib/builder-query";
import { namesDatasetField } from "@/modules/ee/analysis/charts/lib/catalog-embedded-fields";
import { supportsTimeGrouping } from "@/modules/ee/analysis/charts/lib/chart-display";
import {
  buildMatrixQuestionQuery,
  getMatrixQuestionLabel,
} from "@/modules/ee/analysis/charts/lib/matrix-pivot";
import type { TCompareWith } from "@/modules/ee/analysis/lib/comparison-period";
import {
  type ChartBuilderState,
  type FilterNode,
  type TimeDimensionConfig,
  buildCubeQuery,
  hasIncompleteFilterRow,
  parseQueryToState,
} from "@/modules/ee/analysis/lib/query-builder";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";

interface AdvancedChartBuilderProps extends ChartBuilderFormProps {
  /** The earlier period a Big number is compared with. */
  compareWith?: TCompareWith;
}

const ACTION = {
  SET_MEASURES: "SET_MEASURES",
  SET_DIMENSIONS: "SET_DIMENSIONS",
  SET_FILTERS: "SET_FILTERS",
  SET_FILTER_LOGIC: "SET_FILTER_LOGIC",
  SET_TIME_DIMENSION: "SET_TIME_DIMENSION",
  INIT_FROM_QUERY: "INIT_FROM_QUERY",
} as const;

type Action =
  | { type: typeof ACTION.SET_MEASURES; payload: string[] }
  | { type: typeof ACTION.SET_DIMENSIONS; payload: string[] }
  | { type: typeof ACTION.SET_FILTERS; payload: FilterNode[] }
  | { type: typeof ACTION.SET_FILTER_LOGIC; payload: "and" | "or" }
  | { type: typeof ACTION.SET_TIME_DIMENSION; payload: TimeDimensionConfig | null }
  | { type: typeof ACTION.INIT_FROM_QUERY; payload: Partial<ChartBuilderState> };

const chartBuilderReducer = (state: ChartBuilderState, action: Action): ChartBuilderState => {
  switch (action.type) {
    case ACTION.SET_MEASURES:
      return { ...state, selectedMeasures: action.payload };
    case ACTION.SET_DIMENSIONS:
      return { ...state, selectedDimensions: action.payload };
    case ACTION.SET_FILTERS:
      return { ...state, filters: action.payload };
    case ACTION.SET_FILTER_LOGIC:
      return { ...state, filterLogic: action.payload };
    case ACTION.SET_TIME_DIMENSION:
      return { ...state, timeDimension: action.payload };
    case ACTION.INIT_FROM_QUERY:
      return { ...state, ...action.payload };
    default:
      return state;
  }
};

export function AdvancedChartBuilder({
  workspaceId,
  chartType,
  compareWith,
  initialQuery,
  runInitialQuery = false,
  onChartGenerated,
  onQueryStateChange,
  onDraftChange,
  feedbackDirectoryId,
}: Readonly<AdvancedChartBuilderProps>) {
  const { t } = useTranslation();
  const parsedInitial = initialQuery ? parseQueryToState(initialQuery) : null;

  const [state, dispatch] = useReducer(
    chartBuilderReducer,
    initialQuery ? { ...EMPTY_CHART_BUILDER_STATE, ...parsedInitial } : EMPTY_CHART_BUILDER_STATE
  );

  const datasetFields = useDatasetChartFields(workspaceId, feedbackDirectoryId);

  const [dimensionsOpen, setDimensionsOpen] = useState(
    () => (parsedInitial?.selectedDimensions?.length ?? 0) > 0
  );
  const timeGroupingSupported = supportsTimeGrouping(chartType);

  // Switching to a chart type that doesn't support time grouping (Big Number, Pie) drops the
  // granularity left over from a previous type, matching how sanitizeChartDisplay drops other
  // per-type display settings rather than saving them as dead values. The time dimension itself is
  // kept: with no granularity it is the chart's date-range filter (see TimeDimensionConfig), not a
  // grouping, and stripping it would silently widen the chart to all-time.
  useEffect(() => {
    if (!timeGroupingSupported && state.timeDimension?.granularity) {
      const { granularity: _granularity, ...rest } = state.timeDimension;
      dispatch({ type: ACTION.SET_TIME_DIMENSION, payload: rest });
    }
  }, [timeGroupingSupported, state.timeDimension]);

  // The executed query depends on the chart type as well as the form: a big number has nowhere to
  // put groups, so its query drops them (see prepareQueryForChartType). Switching the chart type
  // therefore changes the query and re-runs it, rather than re-rendering stale grouped rows.
  const currentQuery = useMemo(
    () => prepareQueryForChartType(buildCubeQuery(state), chartType),
    [state, chartType]
  );

  // Incomplete configs (no measure yet, half-filled filter row) are skipped silently instead of
  // surfacing validation toasts on every keystroke; the preview keeps its last valid state.
  const isConfigComplete = useMemo(() => {
    if (state.selectedMeasures.length === 0) return false;
    if (dimensionsOpen && state.selectedDimensions.length === 0) return false;
    // Walks into filter groups too, so a half-filled row nested in a group also holds the run back.
    return !hasIncompleteFilterRow(state.filters);
  }, [state, dimensionsOpen]);

  const { runNow } = useChartAutoRun({
    workspaceId,
    feedbackDirectoryId,
    chartType,
    initialQuery,
    runInitialQuery,
    onChartGenerated,
    onQueryStateChange,
    onDraftChange,
    currentQuery,
    isComplete: isConfigComplete,
    config: compareWith ? { compareWith } : undefined,
    toComparableJson: toComparableQueryJson,
    toAdoptedJson: toAdoptedQueryJson,
    onInitialQuery: (query) => {
      const parsed = parseQueryToState(query);
      dispatch({ type: ACTION.INIT_FROM_QUERY, payload: parsed });
      setDimensionsOpen((parsed.selectedDimensions?.length ?? 0) > 0);
    },
  });

  const isMatrix = chartType === "matrix";
  // Picking a matrix question replaces the form with the matrix recipe — rows, columns, measure and
  // the question filter — and keeps the date range. The auto-run below then draws it.
  const applyMatrixQuestion = (label: string) => {
    const parsed = parseQueryToState(buildMatrixQuestionQuery(label, currentQuery.timeDimensions));
    dispatch({ type: ACTION.INIT_FROM_QUERY, payload: { ...EMPTY_CHART_BUILDER_STATE, ...parsed } });
    setDimensionsOpen(true);
  };

  return (
    <div className="space-y-2">
      {isMatrix && feedbackDirectoryId && (
        <MatrixQuestionPicker
          workspaceId={workspaceId}
          feedbackDirectoryId={feedbackDirectoryId}
          selectedLabel={getMatrixQuestionLabel(currentQuery)}
          onSelect={applyMatrixQuestion}
        />
      )}
      {/* Flat, like every other control in the rail: a filled box here read as a card inside a card. */}
      <MeasuresPanel
        hideTitle
        selectedMeasures={state.selectedMeasures}
        onMeasuresChange={(measures) => dispatch({ type: ACTION.SET_MEASURES, payload: measures })}
      />

      <ChartFiltersSection
        workspaceId={workspaceId}
        feedbackDirectoryId={feedbackDirectoryId}
        datasetFields={datasetFields}
        selectedMeasures={state.selectedMeasures}
        filters={state.filters}
        filterLogic={state.filterLogic}
        onFiltersChange={(filters) => dispatch({ type: ACTION.SET_FILTERS, payload: filters })}
        onFilterLogicChange={(logic) => dispatch({ type: ACTION.SET_FILTER_LOGIC, payload: logic })}
      />

      <AdvancedOptionToggle
        isChecked={dimensionsOpen}
        onToggle={(checked) => {
          setDimensionsOpen(checked);
          if (!checked) dispatch({ type: ACTION.SET_DIMENSIONS, payload: [] });
        }}
        htmlId="chart-dimensions-toggle"
        title={t("workspace.analysis.charts.group_data")}
        description={t("workspace.analysis.charts.dimensions_toggle_description")}
        customContainerClass="mt-2 px-0"
        childrenContainerClass="flex-col gap-3 p-4"
        childBorder>
        <DatasetFieldsGate status={datasetFields} isNeeded={namesDatasetField(state.selectedDimensions)}>
          <DimensionsPanel
            hideTitle
            isMatrix={isMatrix}
            embeddedFields={datasetFields.embeddedFields}
            topicFields={datasetFields.topicFields}
            selectedMeasures={state.selectedMeasures}
            showTopicsEmptyState={feedbackDirectoryId !== null && datasetFields.topicsStatus === "inactive"}
            topicsUnavailable={datasetFields.topicsStatus === "unavailable"}
            workspaceId={workspaceId}
            // The preview's legend and headers name a renamed key only once it runs again.
            onEmbeddedFieldRenamed={runNow}
            selectedDimensions={state.selectedDimensions}
            onDimensionsChange={(dimensions) =>
              dispatch({ type: ACTION.SET_DIMENSIONS, payload: dimensions })
            }
          />
        </DatasetFieldsGate>
      </AdvancedOptionToggle>

      <ChartTimeSection
        canGroup={timeGroupingSupported}
        timeDimension={state.timeDimension}
        onTimeDimensionChange={(config) => dispatch({ type: ACTION.SET_TIME_DIMENSION, payload: config })}
      />
    </div>
  );
}
