"use client";

import { useMemo } from "react";
import {
  type TSurveyListUrlContext,
  getSurveyTableUrlOptions,
  toSurveyListQuery,
} from "@/modules/survey/list/lib/table-filters";
import { useTableUrlState } from "@/modules/ui/components/table-toolbar/hooks/use-table-url-state";

/**
 * The Survey list's URL state and the list query it asks for. The query filters come from
 * `toSurveyListQuery`, which the server prefetch uses too, so the hydrated first page and this hook
 * agree on the query key.
 */
export const useSurveyListFilters = ({ properties, channel }: TSurveyListUrlContext) => {
  const tableState = useTableUrlState(getSurveyTableUrlOptions(properties));
  const { filters, search, sortBy } = tableState;
  // Rebuilt each render; keyed on the serialized value so the query key keeps its identity.
  const query = toSurveyListQuery({ filters, search, sortBy }, channel);
  const serializedQuery = JSON.stringify(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the serialized query
  const { listFilters, queryFilters } = useMemo(() => query, [serializedQuery]);

  return { tableState, listFilters, queryFilters };
};
