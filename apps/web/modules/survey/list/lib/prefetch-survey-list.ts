import "server-only";
import type { QueryClient } from "@tanstack/react-query";
import type { TWorkspaceConfigChannel } from "@formbricks/types/workspace";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { listV3Surveys } from "@/app/api/v3/surveys/lib/operations";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import { getSurveyListQueryFromUrl } from "@/modules/survey/list/lib/table-filters";
import {
  buildSurveyListSearchParams,
  readSurveyListResponse,
} from "@/modules/survey/list/lib/v3-surveys-client";
import type { TFilterProperty } from "@/modules/ui/components/table-toolbar/lib/types";

/**
 * Puts the Survey list's first page into `queryClient`, under the key `useSurveys` reads for the same
 * URL, so the page arrives with its list instead of a skeleton (ENG-1559).
 *
 * It answers through the `GET /api/v3/surveys` operation itself, with the page's session, so the rows,
 * counts and access checks are the ones the client would have fetched. A prefetch that fails is left
 * out of the cache (`prefetchInfiniteQuery` swallows it), and the client fetches the page as before.
 */
export const prefetchSurveyList = async ({
  queryClient,
  workspaceId,
  limit,
  searchParams,
  properties,
  channel,
  authentication,
}: {
  queryClient: QueryClient;
  workspaceId: string;
  limit: number;
  searchParams: Pick<URLSearchParams, "get" | "getAll" | "keys">;
  properties: readonly TFilterProperty[];
  channel: TWorkspaceConfigChannel;
  authentication: TV3Authentication;
}): Promise<void> => {
  const { listFilters, queryFilters } = getSurveyListQueryFromUrl(searchParams, { properties, channel });
  // Filters that exclude every value: the client asks nothing, so there is nothing to prefetch.
  if (listFilters === null) return;

  await queryClient.prefetchInfiniteQuery({
    queryKey: surveyKeys.list({ workspaceId, limit, filters: queryFilters }),
    initialPageParam: null as string | null,
    queryFn: async () =>
      readSurveyListResponse(
        await listV3Surveys({
          searchParams: buildSurveyListSearchParams({ workspaceId, limit, filters: queryFilters }),
          authentication,
          requestId: crypto.randomUUID(),
          instance: "/api/v3/surveys",
        })
      ),
  });
};
