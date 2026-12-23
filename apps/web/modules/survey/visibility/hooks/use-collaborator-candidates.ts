"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import { listCollaboratorCandidates } from "@/modules/survey/visibility/lib/api-client";

const SEARCH_DEBOUNCE_MS = 300;

/** The teams and people the survey can be shared with, searched on the server. */
export const useCollaboratorCandidates = ({
  surveyId,
  search,
}: Readonly<{ surveyId: string; search: string }>) => {
  const settledSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  return useQuery({
    queryKey: surveyKeys.collaboratorCandidates(surveyId, settledSearch),
    queryFn: ({ signal }) => listCollaboratorCandidates(surveyId, settledSearch, signal),
    placeholderData: keepPreviousData,
  });
};
