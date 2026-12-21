"use client";

import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  createDistribution,
  deleteDistribution,
  distributionKeys,
  listDistributions,
  moveDistribution,
  renameDistribution,
} from "../lib/api-client";

export const useDistributionsList = ({
  surveyId,
  showArchived,
}: {
  surveyId: string;
  showArchived: boolean;
}) => {
  const query = useInfiniteQuery({
    queryKey: distributionKeys.list(surveyId, showArchived),
    initialPageParam: null as string | null,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) =>
      listDistributions({ surveyId, showArchived, cursor: pageParam, signal }),
    getNextPageParam: (lastPage) => lastPage.meta.nextCursor ?? undefined,
  });

  const distributions = useMemo(() => query.data?.pages.flatMap((page) => page.data) ?? [], [query.data]);
  return { ...query, distributions };
};

/** The row menu's writes. Each refreshes the survey's lists, with or without archived ones, once it settles. */
export const useDistributionRowActions = (surveyId: string) => {
  const queryClient = useQueryClient();
  const onSettled = () => queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) });

  return {
    move: useMutation({ mutationFn: moveDistribution, onSettled }),
    rename: useMutation({ mutationFn: renameDistribution, onSettled }),
    remove: useMutation({ mutationFn: deleteDistribution, onSettled }),
  };
};

/** Makes a Draft distribution; the menu then opens it in its editor. */
export const useCreateDistribution = (surveyId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createDistribution,
    onSettled: () => queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) }),
  });
};
