"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PatchDistributionRequestZodType } from "@formbricks/api-v3-schemas";
import {
  type TDistribution,
  distributionKeys,
  getDistribution,
  publishDistribution,
  updateDistribution,
} from "../lib/api-client";

/** The distribution the editor shows, starting from the one the page read. Saves write the cache. */
export const useEditedDistribution = (initial: TDistribution) =>
  useQuery({
    queryKey: distributionKeys.detail(initial.surveyId, initial.id),
    queryFn: ({ signal }) =>
      getDistribution({ surveyId: initial.surveyId, distributionId: initial.id, signal }),
    initialData: initial,
    // The editor's own saves keep it current; a refetch would only reset what the author sees.
    staleTime: Infinity,
  }).data;

/** The editor's writes: a settings save and Publish. Each stores the distribution the API answers with. */
export const useLinkEditorWrites = (distribution: TDistribution) => {
  const queryClient = useQueryClient();
  const { surveyId, id: distributionId } = distribution;
  const onSuccess = (saved: TDistribution) => {
    queryClient.setQueryData(distributionKeys.detail(surveyId, distributionId), saved);
    void queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) });
  };

  return {
    save: useMutation({
      mutationFn: (patch: PatchDistributionRequestZodType) =>
        updateDistribution({ surveyId, distributionId, patch }),
      onSuccess,
    }),
    publish: useMutation({
      mutationFn: () => publishDistribution({ surveyId, distributionId }),
      onSuccess,
    }),
  };
};
