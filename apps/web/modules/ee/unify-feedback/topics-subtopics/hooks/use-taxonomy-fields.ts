"use client";

import { useQuery } from "@tanstack/react-query";
import { getTaxonomyFields } from "../lib/api-client";
import { taxonomyKeys } from "../lib/query";

/**
 * Eligible-original counts determine entry. Stored embedding readiness never starts a poll.
 */
export const useTaxonomyFields = ({
  workspaceId,
  directoryId,
  enabled = true,
}: Readonly<{ workspaceId: string; directoryId: string; enabled?: boolean }>) =>
  useQuery({
    queryKey: taxonomyKeys.fields(workspaceId, directoryId),
    enabled: enabled && directoryId.length > 0,
    queryFn: ({ signal }) => getTaxonomyFields({ workspaceId, directoryId, signal }),
    staleTime: 30_000,
  });
