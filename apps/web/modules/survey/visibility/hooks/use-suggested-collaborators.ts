"use client";

import { useQuery } from "@tanstack/react-query";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import { listSuggestedCollaborators } from "@/modules/survey/visibility/lib/api-client";

/**
 * Who the Collaborate dialog starts with when a draft is activated. Never reused, since teams change, but
 * not read again while the dialog is open: coming back to the tab must not reset what is being picked.
 */
export const useSuggestedCollaborators = ({
  surveyId,
  enabled,
}: Readonly<{ surveyId: string; enabled: boolean }>) =>
  useQuery({
    queryKey: surveyKeys.suggestedCollaborators(surveyId),
    queryFn: ({ signal }) => listSuggestedCollaborators(surveyId, signal),
    enabled,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
