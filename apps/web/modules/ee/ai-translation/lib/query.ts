import { queryOptions } from "@tanstack/react-query";
import { QUERY_RETRY, QUERY_STALE_TIME_MS } from "@/modules/api/lib/query-client";
import { getAITranslationAvailability } from "./api-client";

export const aiTranslationKeys = {
  all: ["ai-translations"] as const,
  availability: (workspaceId: string) => [...aiTranslationKeys.all, "availability", workspaceId] as const,
};

/**
 * Whether the survey and creative editors may offer AI translation. Carries the app's retry rule and freshness itself,
 * because the editors' client retries everything — a 403 included — and refetches on every focus.
 */
export const aiTranslationAvailabilityQueryOptions = (workspaceId: string) =>
  queryOptions({
    queryKey: aiTranslationKeys.availability(workspaceId),
    queryFn: ({ signal }) => getAITranslationAvailability(workspaceId, { signal }),
    staleTime: QUERY_STALE_TIME_MS,
    ...QUERY_RETRY,
  });
