"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import { useResponseFilter } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import { useResponseTableFilters } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/hooks/use-response-table-filters";
import { ResponseDataView } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseDataView";
import {
  countSurveyResponses,
  querySurveyResponses,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/api-client";
import type { TLinkedResponse } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/linked-response";
import { getFormattedFilters } from "@/app/lib/surveys/surveys";
import { OutcomeQueryClientProvider } from "@/modules/analysis/response-outcome/components/outcome-query-client-provider";
import {
  type TOutcomeActions,
  type TOutcomeChanges,
  dropRowsOutsideStatuses,
  patchOutcomes,
} from "@/modules/analysis/response-outcome/lib/outcome";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";

interface ResponsePageProps {
  survey: TSurvey;
  surveyId: string;
  user?: TUser;
  environmentTags: TTag[];
  responsesPerPage: number;
  locale: TUserLocale;
  isReadOnly: boolean;
  isQuotasAllowed: boolean;
  quotas: TSurveyQuota[];
  initialResponses?: TResponseWithQuotas[];
  /** Creatives open this survey: its table then shows "Opened by creative" by default. */
  isOpenedByCreatives: boolean;
  /** The response a response link (`?responseId=`) names, whose card opens on load (ADR 0089). */
  linkedResponse?: TLinkedResponse;
}

export const ResponsePage = ({
  survey,
  surveyId,
  user,
  environmentTags,
  responsesPerPage,
  locale,
  isReadOnly,
  isQuotasAllowed,
  quotas,
  initialResponses = [],
  isOpenedByCreatives,
  linkedResponse: initialLinkedResponse = { kind: "none" },
}: Readonly<ResponsePageProps>) => {
  const [responses, setResponses] = useState<TResponseWithQuotas[]>(initialResponses);
  // Held apart from the list, which may not hold it; dropped once its card is closed or it is deleted.
  const [linkedResponse, setLinkedResponse] = useState<TResponseWithQuotas | null>(
    initialLinkedResponse.kind === "found" ? initialLinkedResponse.response : null
  );
  const [page, setPage] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(initialResponses.length >= responsesPerPage);
  const [isFetchingFirstPage, setIsFetchingFirstPage] = useState<boolean>(false);
  const { registerAnalysisRefreshHandler } = useResponseFilter();
  const filterState = useResponseTableFilters(survey);
  const { selectedFilter, dateRange } = filterState;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const router = useRouter();
  const computedFilters = useMemo(
    () => getFormattedFilters(survey, selectedFilter, dateRange),

    [survey, selectedFilter, dateRange]
  );

  // `survey` is an RSC prop, so every `router.refresh()` (survey status dropdown, share modal, reset
  // survey) hands down a freshly deserialized object and `computedFilters` takes a new identity for
  // unchanged content. Memoized so the serialization happens when the filters actually recompute
  // rather than on every render of this page — each scroll fetch, each row or tag edit.
  const filtersKey = useMemo(() => JSON.stringify(computedFilters), [computedFilters]);

  // The identity everything downstream keys on, held steady while the filter *value* is unchanged.
  // Without it a refresh re-creates `fetchNextPage` and `refetchResponses`, which re-registers the
  // analysis refresh handler and would collapse the infinite-scroll list back to page 1.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the filter value, not its identity
  const filters = useMemo(() => computedFilters, [filtersKey]);
  const { isReady, resolveFreshCriteria } = filterState;

  // The criteria the loaded list was fetched with. A refresh resolves relative dates afresh, so the
  // pages after it and the count must ask about the same window as its first page.
  const listCriteriaRef = useRef(filters);
  // Bumped by every first-page fetch; an answer that arrives after a newer one started is dropped, so
  // fast ticking cannot land an older filter's rows under newer chips.
  const firstPageRequestRef = useRef(0);

  // Rows matching the filters, for the toolbar. Refetched with the list, so a delete or a refresh
  // keeps it honest.
  const matchCountKey = useMemo(
    () => ["surveys", surveyId, "response-count", filtersKey],
    [surveyId, filtersKey]
  );
  const matchCountQuery = useQuery({
    queryKey: matchCountKey,
    queryFn: ({ signal }) => countSurveyResponses({ surveyId, filterCriteria: filters, signal }),
    enabled: isReady,
  });
  const { refetch: refetchMatchCount } = matchCountQuery;

  const fetchNextPage = useCallback(async () => {
    if (page === null || !isReady) return;
    const newPage = page + 1;

    // A page that fails to load ends the list, as it did when the server action answered an error.
    const newResponses = await querySurveyResponses({
      surveyId,
      limit: responsesPerPage,
      // The rows still listed, not `page * size`: a deleted or restored row has left the server's list too.
      offset: responses.length,
      filterCriteria: listCriteriaRef.current,
    }).catch((): TResponseWithQuotas[] => []);

    if (newResponses.length === 0 || newResponses.length < responsesPerPage) {
      setHasMore(false);
    }
    setResponses([...responses, ...newResponses]);
    setPage(newPage);
  }, [isReady, page, responses, responsesPerPage, surveyId]);

  // Takes rows off the page's own list, after a delete.
  const removeResponses = useCallback((responseIds: string[]) => {
    setResponses((prev) => prev.filter((r) => !responseIds.includes(r.id)));
    setLinkedResponse((prev) => (prev && responseIds.includes(prev.id) ? null : prev));
  }, []);

  const updateResponseList = (responseIds: string[]) => {
    removeResponses(responseIds);
    void refetchMatchCount();
    // The survey's total (`responseCount`, which gates example responses and the edit warning) is a
    // server-rendered prop: refresh it, as the delete action's revalidation used to.
    router.refresh();
  };

  const updateResponse = (responseId: string, updatedResponse: TResponseWithQuotas) => {
    setResponses((prev) => prev.map((r) => (r.id === responseId ? updatedResponse : r)));
    setLinkedResponse((prev) => (prev?.id === responseId ? updatedResponse : prev));
  };

  // Patches the page's own list. Stable, so the table and the card do not re-render for it.
  const applyOutcomes = useCallback((changes: TOutcomeChanges) => {
    setResponses((prev) => patchOutcomes(prev, changes));
  }, []);

  const responseStatuses = selectedFilter.responseStatuses;
  const outcomeActions: TOutcomeActions = useMemo(
    () => ({
      applyOutcomes,
      // A response whose new outcome takes it out of the ticked statuses (a restored one, for Low quality) leaves
      // the list, and the count follows. Like a refresh, it asks about the window the list was fetched with.
      onSaved: (ids, outcome) => {
        setResponses((prev) => dropRowsOutsideStatuses(prev, ids, outcome, responseStatuses));
        void countSurveyResponses({ surveyId, filterCriteria: listCriteriaRef.current })
          .catch(() => null)
          .then((count) => queryClient.setQueryData(matchCountKey, count));
      },
    }),
    [applyOutcomes, responseStatuses, surveyId, queryClient, matchCountKey]
  );

  const refetchResponses = useCallback(async () => {
    if (!isReady) return;
    setIsFetchingFirstPage(true);
    const requestId = ++firstPageRequestRef.current;

    try {
      // A refresh asks about now: a relative date window may have moved on since the filter was set.
      const criteria = resolveFreshCriteria();
      let freshResponses: TResponseWithQuotas[] = [];
      let loadError: unknown = null;
      try {
        freshResponses = await querySurveyResponses({
          surveyId,
          limit: responsesPerPage,
          offset: 0,
          filterCriteria: criteria,
        });
      } catch (error) {
        loadError = error;
      }
      if (requestId !== firstPageRequestRef.current) return;
      listCriteriaRef.current = criteria;
      // The count answers for the same window as the refreshed page.
      void countSurveyResponses({ surveyId, filterCriteria: criteria })
        .catch(() => null)
        .then((count) => queryClient.setQueryData(matchCountKey, count));

      if (loadError) {
        toast.error(getV3ApiErrorMessage(loadError, t("common.something_went_wrong")));
      }

      setResponses(freshResponses);
      setPage(1);
      setHasMore(freshResponses.length >= responsesPerPage);
    } finally {
      setIsFetchingFirstPage(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `matchCountKey` is rebuilt from `filtersKey`
  }, [resolveFreshCriteria, filtersKey, isReady, queryClient, responsesPerPage, surveyId, t]);

  useEffect(() => {
    return registerAnalysisRefreshHandler(refetchResponses);
  }, [refetchResponses, registerAnalysisRefreshHandler]);

  // Only fetch if filters are applied (not on initial mount with no filters)
  const hasFilters =
    selectedFilter.responseStatuses.length > 0 ||
    (selectedFilter?.filter && selectedFilter.filter.length > 0) ||
    (dateRange.from && dateRange.to);

  useEffect(() => {
    const fetchFilteredResponses = async () => {
      // The server rendered the unfiltered list; it stays behind the loading state until the rules in
      // the URL can be resolved. Checked first: an unresolved rule is not in `hasFilters` yet.
      if (!isReady) {
        firstPageRequestRef.current += 1;
        setIsFetchingFirstPage(true);
        return;
      }
      // skip call for initial mount
      if (page === null && !hasFilters) {
        setPage(1);
        setIsFetchingFirstPage(false);
        return;
      }
      setPage(1);
      setIsFetchingFirstPage(true);
      const requestId = ++firstPageRequestRef.current;

      try {
        // A first page that fails to load shows an empty list, as it did when the server action answered
        // an error.
        const firstPageResponses = await querySurveyResponses({
          surveyId,
          limit: responsesPerPage,
          offset: 0,
          filterCriteria: filters,
        }).catch((): TResponseWithQuotas[] => []);
        if (requestId !== firstPageRequestRef.current) return;
        listCriteriaRef.current = filters;

        setHasMore(firstPageResponses.length >= responsesPerPage);
        setResponses(firstPageResponses);
      } finally {
        if (requestId === firstPageRequestRef.current) setIsFetchingFirstPage(false);
      }
    };
    void fetchFilteredResponses();
    // page is intentionally omitted to avoid refetching after the initial page setup.
    // hasFilters is derived from selectedFilter/dateRange which are already deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effect must run only when the filter value changes, not on page updates it sets internally
  }, [filtersKey, isReady, responsesPerPage, selectedFilter, dateRange, surveyId]);

  return (
    <OutcomeQueryClientProvider>
      {filterState.isFilterDataError && (
        // The rules in the URL could not be resolved, so the list stays hidden rather than unfiltered.
        <div
          role="alert"
          className="mb-3 flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <span>{t("common.something_went_wrong_please_try_again")}</span>
          <Button size="sm" variant="secondary" onClick={() => void filterState.retryFilterData()}>
            {t("common.try_again")}
          </Button>
        </div>
      )}
      {initialLinkedResponse.kind === "missing" && (
        <Alert variant="warning" alertRole="status" className="mb-3">
          <AlertDescription>{t("workspace.surveys.responses.linked_response_not_found")}</AlertDescription>
        </Alert>
      )}
      <ResponseDataView
        survey={survey}
        responses={responses}
        linkedResponse={linkedResponse}
        onLinkedResponseClosed={() => setLinkedResponse(null)}
        user={user}
        environmentTags={environmentTags}
        isReadOnly={isReadOnly}
        fetchNextPage={fetchNextPage}
        hasMore={hasMore}
        updateResponseList={updateResponseList}
        updateResponse={updateResponse}
        isFetchingFirstPage={isFetchingFirstPage}
        locale={locale}
        isQuotasAllowed={isQuotasAllowed}
        quotas={quotas}
        isOpenedByCreatives={isOpenedByCreatives}
        toolbar={{ filterState, matchCount: matchCountQuery.data ?? null }}
        outcomeActions={outcomeActions}
      />
    </OutcomeQueryClientProvider>
  );
};
