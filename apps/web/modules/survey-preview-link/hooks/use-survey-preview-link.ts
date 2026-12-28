"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { retryUnlessClientError } from "@/modules/api/lib/v3-client";
import type { TSurveyPreviewLink } from "@/modules/survey-preview-link/lib/service";
import { surveyKeys } from "@/modules/survey/list/lib/query";

const previewLinkUrl = (surveyId: string) => `/api/v3/surveys/${surveyId}/preview-link`;

/** A survey's preview link: whether it is on, and its address while it is. */
export const useSurveyPreviewLink = ({ surveyId, enabled }: { surveyId: string; enabled: boolean }) =>
  useQuery({
    queryKey: surveyKeys.previewLink(surveyId),
    queryFn: ({ signal }) => getApiData<TSurveyPreviewLink>(previewLinkUrl(surveyId), { signal }),
    enabled,
    retry: retryUnlessClientError(2),
  });

const usePreviewLinkMutation = <TVariables>(
  surveyId: string,
  mutationFn: (variables: TVariables) => Promise<TSurveyPreviewLink>
) => {
  const queryClient = useQueryClient();
  const queryKey = surveyKeys.previewLink(surveyId);

  return useMutation({
    mutationFn,
    // A read still on its way must not put the state from before the change back, whether it began before the
    // change or while it ran (returning to the tab starts one).
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: async (previewLink) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<TSurveyPreviewLink>(queryKey, previewLink);
    },
    // Someone else may have changed the link, or the change may have landed after all.
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
};

/** Turns the link on or off; on again brings the same address back. */
export const useSetSurveyPreviewLinkEnabled = (surveyId: string) =>
  usePreviewLinkMutation(surveyId, (enabled: boolean) =>
    sendApiRequest<TSurveyPreviewLink>(previewLinkUrl(surveyId), { method: "PATCH", body: { enabled } })
  );

/** Gives the link a new address; the old one stops working. */
export const useResetSurveyPreviewLink = (surveyId: string) =>
  usePreviewLinkMutation(surveyId, (_: void) =>
    sendApiRequest<TSurveyPreviewLink>(`${previewLinkUrl(surveyId)}/reset`, { method: "POST" })
  );
