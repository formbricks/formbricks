"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type TDistribution,
  createDistribution,
  deleteDistribution,
  distributionKeys,
  getDistribution,
  listDistributions,
  moveDistribution,
  publishDistribution,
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

export const useDistribution = ({
  surveyId,
  distributionId,
  initialData,
}: {
  surveyId: string;
  distributionId: string;
  /** The distribution the server page already read, so the first render has it. */
  initialData?: TDistribution;
}) =>
  useQuery({
    queryKey: distributionKeys.detail(surveyId, distributionId),
    queryFn: ({ signal }) => getDistribution({ surveyId, distributionId, signal }),
    initialData,
  });

/**
 * The row menu's writes. Each refreshes the survey's lists, with or without archived ones, and its
 * distribution pages once it settles.
 */
export const useDistributionRowActions = (surveyId: string) => {
  const queryClient = useQueryClient();
  const onSettled = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) }),
      queryClient.invalidateQueries({ queryKey: distributionKeys.details(surveyId) }),
    ]);

  return {
    move: useMutation({ mutationFn: moveDistribution, onSettled }),
    rename: useMutation({ mutationFn: renameDistribution, onSettled }),
    remove: useMutation({ mutationFn: deleteDistribution, onSettled }),
  };
};

/** Takes a draft live from its page. */
export const usePublishDistribution = (surveyId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: publishDistribution,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) }),
        queryClient.invalidateQueries({ queryKey: distributionKeys.details(surveyId) }),
      ]),
  });
};

/**
 * Whether the survey's Survey link is paused, for the header's Copy link and Preview. It is the first
 * distribution every link survey gets, so the first of the list, and it can't be archived. Kept with the
 * lists, so a pause or resume in the row menu refreshes it.
 */
export const useIsSurveyLinkPaused = (surveyId: string, { enabled }: { enabled: boolean }): boolean => {
  const query = useQuery({
    queryKey: distributionKeys.surveyLink(surveyId),
    queryFn: async ({ signal }) => {
      const page = await listDistributions({ surveyId, showArchived: true, limit: 1, signal });
      return page.data.find((distribution) => distribution.isSurveyLink)?.status ?? null;
    },
    enabled,
  });
  return query.data === "paused";
};

/** Makes a Draft distribution; the menu then opens it in its editor. */
export const useCreateDistribution = (surveyId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createDistribution,
    onSettled: () => queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) }),
  });
};
