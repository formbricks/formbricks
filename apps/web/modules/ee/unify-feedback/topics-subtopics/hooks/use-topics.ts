"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { isAuthFailure } from "@/modules/api/lib/v3-client";
import { taxonomyKeys } from "../lib/query";
import {
  type TTopicScope,
  readTopicDraft,
  readTopicJob,
  readTopicTree,
  readWeeklyTopics,
} from "../lib/topics-api-client";

export const topicKeys = {
  tree: (scope: TTopicScope) => [...taxonomyKeys.all, "curated-tree", scope] as const,
  job: (scope: TTopicScope, id: string | null) => [...taxonomyKeys.all, "processing", scope, id] as const,
  draft: (scope: TTopicScope) => [...taxonomyKeys.all, "private-draft", scope] as const,
  weekly: (scope: TTopicScope) => [...taxonomyKeys.all, "weekly-additions", scope] as const,
  automation: (scope: TTopicScope) => [...taxonomyKeys.all, "automation", scope] as const,
  assignments: (scope: TTopicScope, recordId: string) =>
    [...taxonomyKeys.all, "assignments", scope, recordId] as const,
};
export const useTopics = (scope: TTopicScope) =>
  useQuery({
    queryKey: topicKeys.tree(scope),
    enabled: Boolean(scope.datasetId),
    queryFn: ({ signal }) => readTopicTree(scope, signal),
    staleTime: 5000,
    refetchInterval: (query) => (isAuthFailure(query.state.error) ? false : 15_000),
  });
export const useTopicJob = (scope: TTopicScope, id: string | null) => {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: topicKeys.job(scope, id),
    enabled: Boolean(scope.datasetId && id),
    queryFn: ({ signal }) => readTopicJob(scope, id ?? "", signal),
    refetchInterval: (current) => {
      if (isAuthFailure(current.state.error)) return false;
      const state = current.state.data?.state;
      return !state || state === "queued" || state === "running" ? 3000 : false;
    },
  });
  const state = query.data?.state;
  useEffect(() => {
    if (state && state !== "queued" && state !== "running")
      void client.invalidateQueries({ queryKey: taxonomyKeys.all });
  }, [client, state]);
  return query;
};
export const useTopicDraft = (scope: TTopicScope, enabled: boolean) =>
  useQuery({
    queryKey: topicKeys.draft(scope),
    enabled: enabled && Boolean(scope.datasetId),
    queryFn: ({ signal }) => readTopicDraft(scope, signal),
    refetchInterval: (query) => (isAuthFailure(query.state.error) ? false : 5000),
  });
export const useWeeklyTopics = (scope: TTopicScope, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: topicKeys.weekly(scope),
    enabled,
    initialPageParam: undefined as { jobId: string; after: string } | undefined,
    queryFn: ({ pageParam, signal }) => readWeeklyTopics(scope, pageParam, signal),
    getNextPageParam: (page) =>
      page.job_id && page.next_after ? { jobId: page.job_id, after: page.next_after } : undefined,
  });
