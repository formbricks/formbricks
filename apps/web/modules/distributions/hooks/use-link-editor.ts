"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { PatchDistributionRequestZodType } from "@formbricks/api-v3-schemas";
import {
  type TDistribution,
  distributionKeys,
  publishDistribution,
  updateDistribution,
} from "../lib/api-client";
import { baselineAfterPublish } from "../lib/link-editor-form";

/**
 * The distribution the editor's edits are measured against, and its two writes: a settings save and Publish.
 *
 * The baseline is what the page read, and moves only with this editor's own writes. It is kept apart from
 * the query cache on purpose: a refetch there (the window regaining focus) can bring someone else's change,
 * and the form, which doesn't have it, would then save its old values over it. A save names the baseline's
 * `updatedAt`, so one made over such a change is refused with 409 `conflict` instead.
 */
export const useLinkEditorWrites = (initial: TDistribution) => {
  const queryClient = useQueryClient();
  const { surveyId, id: distributionId } = initial;
  const [distribution, setDistribution] = useState(initial);
  // The same value for a save that starts before the next render.
  const baseline = useRef(initial);
  const settle = (next: TDistribution, stored: TDistribution) => {
    baseline.current = next;
    setDistribution(next);
    queryClient.setQueryData(distributionKeys.detail(surveyId, distributionId), stored);
    void queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) });
  };

  return {
    distribution,
    save: useMutation({
      mutationFn: (patch: PatchDistributionRequestZodType) =>
        updateDistribution({
          surveyId,
          distributionId,
          patch: { ...patch, expectedUpdatedAt: baseline.current.updatedAt },
        }),
      onSuccess: (saved) => settle(saved, saved),
    }),
    publish: useMutation({
      mutationFn: () => publishDistribution({ surveyId, distributionId }),
      onSuccess: (published) => settle(baselineAfterPublish(baseline.current, published), published),
    }),
  };
};
