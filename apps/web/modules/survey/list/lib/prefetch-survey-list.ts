import "server-only";
import type { QueryClient } from "@tanstack/react-query";
import { logger } from "@formbricks/logger";
import type { Session } from "@formbricks/types/auth";
import { getV3SurveyListPage } from "@/app/api/v3/surveys/lib/operations";
import { parseV3SurveysListQuery } from "@/app/api/v3/surveys/parse-v3-surveys-list-query";
import { serializeV3SurveyListItem } from "@/app/api/v3/surveys/serializers";
import { resolveV3SurveyVisibilityContext } from "@/app/api/v3/surveys/visibility-context";
import { loggableError } from "@/lib/utils/loggable-error";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import {
  type TSurveyListUrlContext,
  getSurveyListQueryFromUrl,
} from "@/modules/survey/list/lib/table-filters";
import {
  type TSurveyListPage,
  buildSurveyListSearchParams,
} from "@/modules/survey/list/lib/v3-surveys-client";
import type { TTableUrlSearchParams } from "@/modules/ui/components/table-toolbar/lib/url-codec";

/**
 * Puts the Survey list's first page into `queryClient`, under the key `useSurveys` reads for the same
 * URL, so the page arrives with its list instead of a skeleton (ENG-1559).
 *
 * The page is read through `getV3SurveyListPage`, the function `GET /api/v3/surveys` answers with, from
 * the request the client would send, so rows, counts and visibility checks match a client fetch. The
 * caller has already checked the session's read access to the workspace (`getWorkspaceAuth`). A prefetch
 * that fails is logged and left out of the cache, and the client fetches the page as before.
 */
export const prefetchSurveyList = async ({
  queryClient,
  workspaceId,
  organizationId,
  limit,
  searchParams,
  urlContext,
  session,
}: {
  queryClient: QueryClient;
  workspaceId: string;
  organizationId: string;
  limit: number;
  searchParams: TTableUrlSearchParams;
  urlContext: TSurveyListUrlContext;
  session: Session;
}): Promise<void> => {
  const { listFilters, queryFilters } = getSurveyListQueryFromUrl(searchParams, urlContext);
  // Filters that exclude every value: the client asks nothing, so there is nothing to prefetch.
  if (listFilters === null) return;

  const query = parseV3SurveysListQuery(
    buildSurveyListSearchParams({ workspaceId, limit, filters: queryFilters })
  );
  const log = logger.withContext({ workspaceId });
  if (!query.ok) {
    log.warn({ invalidParams: query.invalid_params }, "Survey list prefetch built an invalid query");
    return;
  }

  await queryClient.prefetchInfiniteQuery({
    queryKey: surveyKeys.list({ workspaceId, limit, filters: queryFilters }),
    initialPageParam: null as string | null,
    // One attempt: a page render does not wait out retries, the client fetches and retries instead.
    retry: false,
    queryFn: async (): Promise<TSurveyListPage> => {
      try {
        const visibilityContext = await resolveV3SurveyVisibilityContext(session, organizationId);
        const { surveys, meta } = await getV3SurveyListPage({
          workspaceId,
          query,
          authentication: session,
          actorContext: visibilityContext.actorContext,
          log,
        });
        return {
          // The items the route answers with, typed the way `listSurveys` types the route's JSON.
          data: surveys.map((survey) =>
            serializeV3SurveyListItem(survey, visibilityContext)
          ) as TSurveyListPage["data"],
          meta,
        };
      } catch (error) {
        log.warn(
          { err: loggableError(error) },
          "Survey list prefetch failed; the client fetches the page instead"
        );
        throw error;
      }
    },
  });
};
