"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { checkResponsesInProgress, finishLaterKeys } from "../lib/api-client";

/**
 * The warning of a delete dialog whose responses may still be in progress, asked from the server each time
 * the dialog opens. Keep its delete button disabled while `isChecking`, or a quick click deletes unwarned. A
 * failed check warns too: better one warning too many than a respondent's progress lost without one.
 */
export const useInProgressWarning = ({
  surveyId,
  responseIds,
  isOpen,
}: {
  surveyId: string;
  responseIds: string[];
  isOpen: boolean;
}): { isChecking: boolean; text: string | undefined } => {
  const { t } = useTranslation();
  const { data, isError, isFetching } = useQuery({
    queryKey: finishLaterKeys.inProgressCheck(surveyId, responseIds),
    queryFn: ({ signal }) => checkResponsesInProgress(surveyId, responseIds, { signal }),
    enabled: isOpen,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Offline, the check fails at once instead of waiting, unwarned, for the network.
    networkMode: "always",
  });

  const count = responseIds.length;
  let text: string | undefined;
  if (isFetching) text = undefined;
  else if (isError)
    text = t("workspace.surveys.responses.delete_response_in_progress_check_failed", { count });
  else if (data) text = t("workspace.surveys.responses.delete_response_in_progress_warning", { count });
  return { isChecking: isFetching, text };
};
