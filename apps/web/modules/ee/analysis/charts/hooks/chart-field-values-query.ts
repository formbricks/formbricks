import { queryOptions } from "@tanstack/react-query";
import { listChartFieldValues } from "@/modules/ee/analysis/lib/api-client";
import { chartKeys } from "@/modules/ee/analysis/lib/query";

/** How long the app reuses a field's value list before reading it again. */
export const CHART_FIELD_VALUES_STALE_MS = 5 * 60 * 1000;

/**
 * The one query for a field's stored values (`GET /api/v3/charts/fields/{field}/values`), optionally
 * narrowed by `search`: the filter value pick-list reads it, and so does the check of a saved topic value.
 */
export const chartFieldValuesQuery = ({
  workspaceId,
  datasetId,
  field,
  search = "",
  enabled = true,
}: {
  workspaceId: string;
  datasetId: string;
  field: string;
  search?: string;
  enabled?: boolean;
}) =>
  queryOptions({
    queryKey: chartKeys.fieldValues(workspaceId, datasetId, field, search),
    queryFn: ({ signal }) =>
      listChartFieldValues({ workspaceId, datasetId, field, search: search || undefined, signal }),
    enabled,
    staleTime: CHART_FIELD_VALUES_STALE_MS,
  });
