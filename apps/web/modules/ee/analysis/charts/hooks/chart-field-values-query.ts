import { queryOptions } from "@tanstack/react-query";
import { listChartFieldValues } from "@/modules/ee/analysis/lib/api-client";
import { chartKeys } from "@/modules/ee/analysis/lib/query";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";

/** How long the app reuses a field's value list before reading it again. */
export const CHART_FIELD_VALUES_STALE_MS = 5 * 60 * 1000;

/**
 * The one query for a field's stored values (`GET /api/v3/charts/fields/{field}/values`), optionally
 * narrowed by `search`: the filter value pick-list reads it, and so does the check of a saved topic value.
 *
 * A topic field's labels are read again each time a pick-list needs them: a topic renamed, merged or removed
 * on the Topics page must not linger here for minutes, and the server clears its own copy of the labels on
 * every such change, so the read is cheap.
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
    staleTime: isTopicDimensionId(field) ? 0 : CHART_FIELD_VALUES_STALE_MS,
  });
