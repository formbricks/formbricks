"use client";

import { useMemo, useState } from "react";
import {
  ChartFiltersSection,
  ChartTimeSection,
} from "@/modules/ee/analysis/charts/components/chart-narrowing-sections";
import { ResponseTableColumnsPanel } from "@/modules/ee/analysis/charts/components/response-table-columns-panel";
import {
  type ChartBuilderFormProps,
  useChartAutoRun,
} from "@/modules/ee/analysis/charts/hooks/use-chart-auto-run";
import { useDatasetChartFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import {
  type TResponseTableBuilderState,
  buildResponseTableQuery,
  isResponseTableStateComplete,
  parseResponseTableState,
  toResponseTableQueryJson,
} from "@/modules/ee/analysis/charts/lib/response-table-builder";

/** The rail of a Response table: its columns, then the filters and date range every chart has. */
export function ResponseTableBuilder({
  showEmptyResponses,
  ...props
}: Readonly<
  ChartBuilderFormProps & {
    /** Lists the responses that answer none of the table's questions too; set under the preview. */
    showEmptyResponses: boolean;
  }
>) {
  const { workspaceId, feedbackDirectoryId, initialQuery } = props;
  const [state, setState] = useState(() => parseResponseTableState(initialQuery));
  const datasetFields = useDatasetChartFields(workspaceId, feedbackDirectoryId);
  const currentQuery = useMemo(() => buildResponseTableQuery(state), [state]);
  const update = (change: Partial<TResponseTableBuilderState>) =>
    setState((previous) => ({ ...previous, ...change }));

  useChartAutoRun({
    ...props,
    currentQuery,
    config: { showEmptyValues: showEmptyResponses },
    isComplete: isResponseTableStateComplete(state),
    toComparableJson: toResponseTableQueryJson,
    toAdoptedJson: toResponseTableQueryJson,
    onInitialQuery: (query) => setState(parseResponseTableState(query)),
  });

  return (
    <div className="space-y-1">
      <ResponseTableColumnsPanel
        datasetFields={datasetFields}
        columns={state.columns}
        onColumnsChange={(columns) =>
          // The order goes with its column, or a column added later could inherit it with the freed id.
          setState(({ sort, ...previous }) => ({
            ...previous,
            columns,
            ...(sort && columns.some(({ id }) => id === sort.columnId) ? { sort } : {}),
          }))
        }
      />
      <ChartFiltersSection
        workspaceId={workspaceId}
        feedbackDirectoryId={feedbackDirectoryId}
        datasetFields={datasetFields}
        selectedMeasures={[]}
        filters={state.filters}
        filterLogic={state.filterLogic}
        onFiltersChange={(filters) => update({ filters })}
        onFilterLogicChange={(filterLogic) => update({ filterLogic })}
      />
      <ChartTimeSection
        canGroup={false}
        timeDimension={state.timeDimension}
        onTimeDimensionChange={(timeDimension) => update({ timeDimension })}
      />
    </div>
  );
}
