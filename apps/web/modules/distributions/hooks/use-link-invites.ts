"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { distributionKeys } from "../lib/api-client";
import {
  changeInviteExpiry,
  createLinkInvites,
  createSegmentInvites,
  inviteKeys,
  listLinkInvites,
  lookupInviteContacts,
  revokeInvite,
} from "../lib/invites-api-client";

export const useLinkInvites = ({
  surveyId,
  distributionId,
}: {
  surveyId: string;
  distributionId: string;
}) => {
  const query = useInfiniteQuery({
    queryKey: inviteKeys.list(surveyId, distributionId),
    initialPageParam: null as string | null,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) =>
      listLinkInvites({ surveyId, distributionId, cursor: pageParam, signal }),
    getNextPageParam: (lastPage) => lastPage.meta.nextCursor ?? undefined,
  });

  const invites = useMemo(() => query.data?.pages.flatMap((page) => page.data) ?? [], [query.data]);
  return { ...query, invites };
};

/**
 * The Contact column's labels for the invites on screen, keyed by contact id. `isLoading` also while more
 * invites arrive: the labels held then are the earlier rows'.
 */
export const useInviteContactLabels = (surveyId: string, contactIds: readonly string[]) => {
  const ids = useMemo(() => [...new Set(contactIds)], [contactIds]);
  const query = useQuery({
    queryKey: inviteKeys.contacts(surveyId, ids),
    queryFn: ({ signal }) => lookupInviteContacts({ surveyId, contactIds: ids, signal }),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const labels = useMemo(() => new Map((query.data ?? []).map((label) => [label.id, label])), [query.data]);
  return { labels, isLoading: query.isLoading || query.isPlaceholderData };
};

/**
 * The Invites section's writes. Each refreshes the survey's invite lists and its distributions, whose
 * invite counts change, once it settles.
 */
export const useLinkInviteActions = (surveyId: string) => {
  const queryClient = useQueryClient();
  const onSettled = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: inviteKeys.lists(surveyId) }),
      queryClient.invalidateQueries({ queryKey: distributionKeys.lists(surveyId) }),
      queryClient.invalidateQueries({ queryKey: distributionKeys.details(surveyId) }),
    ]);

  return {
    create: useMutation({ mutationFn: createLinkInvites, onSettled }),
    inviteSegment: useMutation({ mutationFn: createSegmentInvites, onSettled }),
    revoke: useMutation({ mutationFn: revokeInvite, onSettled }),
    changeExpiry: useMutation({ mutationFn: changeInviteExpiry, onSettled }),
  };
};
