"use client";

import { useQuery } from "@tanstack/react-query";
import { aiTranslationAvailabilityQueryOptions } from "../lib/query";

/**
 * Whether AI translation is available in a workspace, and if not, why. A failed check reads as unavailable
 * with no reason, so the editor never offers a button the server would refuse.
 */
export const useAITranslationAvailability = (workspaceId: string) => {
  const { data } = useQuery(aiTranslationAvailabilityQueryOptions(workspaceId));
  return {
    isAIAvailable: data?.available ?? false,
    aiUnavailableReason: data && !data.available ? data.reason : undefined,
  };
};
