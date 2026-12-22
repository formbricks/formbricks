"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PatchDistributionRequestZodType } from "@formbricks/api-v3-schemas";
import {
  type TDistribution,
  distributionKeys,
  publishDistribution,
  updateDistribution,
} from "../lib/api-client";
import { useDistribution } from "./use-distributions";

/** The distribution the editor shows, starting from the one the page read. Saves write the cache. */
export const useEditedDistribution = (initial: TDistribution): TDistribution =>
  useDistribution({ surveyId: initial.surveyId, distributionId: initial.id, initialData: initial }).data ??
  initial;

/**
 * The editor's writes: a settings save and Publish. Each stores the distribution the API answers with. A
 * save names the `updatedAt` the editor last read, so one made over someone else's change since is refused
 * with 409 `conflict` instead of overwriting it.
 */
export const useLinkEditorWrites = (distribution: TDistribution) => {
  const queryClient = useQueryClient();
  const { surveyId, id: distributionId } = distribution;
  const onSuccess = (saved: TDistribution) => {
    queryClient.setQueryData(distributionKeys.detail(surveyId, distributionId), saved);
    void queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) });
  };

  return {
    save: useMutation({
      mutationFn: (patch: PatchDistributionRequestZodType) => {
        const current =
          queryClient.getQueryData<TDistribution>(distributionKeys.detail(surveyId, distributionId)) ??
          distribution;
        return updateDistribution({
          surveyId,
          distributionId,
          patch: { ...patch, expectedUpdatedAt: current.updatedAt },
        });
      },
      onSuccess,
    }),
    publish: useMutation({
      mutationFn: () => publishDistribution({ surveyId, distributionId }),
      onSuccess,
    }),
  };
};
