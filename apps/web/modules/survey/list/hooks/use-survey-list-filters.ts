"use client";

import { useMemo } from "react";
import type { TWorkspaceConfigChannel } from "@formbricks/types/workspace";
import { getSurveyTableUrlOptions, toSurveyListQuery } from "@/modules/survey/list/lib/table-filters";
import { useTableUrlState } from "@/modules/ui/components/table-toolbar/hooks/use-table-url-state";
import type { TFilterProperty } from "@/modules/ui/components/table-toolbar/lib/types";

/**
 * The Survey list's URL state and the list query it asks for. The query filters come from
 * `toSurveyListQuery`, which the server prefetch uses too, so the hydrated first page and this hook
 * agree on the query key.
 */
export const useSurveyListFilters = ({
  properties,
  channel,
}: {
  properties: readonly TFilterProperty[];
  channel: TWorkspaceConfigChannel;
}) => {
  const tableState = useTableUrlState(getSurveyTableUrlOptions(properties));
  const { filters, search, sortBy } = tableState;
  const { listFilters, queryFilters } = toSurveyListQuery({ filters, search, sortBy }, channel);
  // Rebuilt each render; keyed on the serialized value so the query key keeps its identity.
  const listFiltersKey = JSON.stringify(listFilters);
  const queryFiltersKey = JSON.stringify(queryFilters);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the serialized filters
  const stableListFilters = useMemo(() => listFilters, [listFiltersKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the serialized filters
  const stableQueryFilters = useMemo(() => queryFilters, [queryFiltersKey]);

  return { tableState, listFilters: stableListFilters, queryFilters: stableQueryFilters };
};
