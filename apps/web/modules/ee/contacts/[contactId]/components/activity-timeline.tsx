"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowDownUpIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { TDisplay } from "@formbricks/types/displays";
import { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import { IS_PRODUCTION_BUILD } from "@/lib/env-client";
import { type TCreatedAtOrder, compareCreatedAt } from "@/lib/utils/created-at-keyset";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { TContactActivityPage } from "@/modules/ee/contacts/[contactId]/lib/activity-page";
import { listContactActivity } from "@/modules/ee/contacts/lib/api-client";
import { contactQueryKeys } from "@/modules/ee/contacts/lib/query-keys";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { EmptyState } from "@/modules/ui/components/empty-state";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { DisplayCard } from "./display-card";
import { ResponseSurveyCard } from "./response-survey-card";

type TTimelineItem =
  | { type: "display"; data: Pick<TDisplay, "id" | "createdAt" | "surveyId">; survey: TSurvey }
  | { type: "response"; data: TResponseWithQuotas; survey: TSurvey };

interface ActivityTimelineProps {
  /** The newest page of the contact's activity, rendered by the server (ENG-7962). */
  initialPage: TContactActivityPage;
  contactId: string;
  user: TUser;
  workspaceId: string;
  environmentTags: TTag[];
  locale: TUserLocale;
  isReadOnly: boolean;
}

const warnAboutMissingSurvey = (type: TTimelineItem["type"], id: string, surveyId: string) => {
  if (!IS_PRODUCTION_BUILD) {
    console.warn(`Skipping ${type} "${id}" because survey "${surveyId}" was not found.`);
  }
};

export const ActivityTimeline = ({
  initialPage,
  contactId,
  user,
  workspaceId,
  environmentTags,
  locale,
  isReadOnly,
}: Readonly<ActivityTimelineProps>) => {
  const { t } = useTranslation();
  // The sort toggle picks the end the timeline starts from; "Load more" walks on from there.
  const [order, setOrder] = useState<TCreatedAtOrder>("desc");
  // Edits and deletes made on the cards, kept over every loaded page and both orders.
  const [deletedResponseIds, setDeletedResponseIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editedResponses, setEditedResponses] = useState<ReadonlyMap<string, TResponseWithQuotas>>(
    () => new Map()
  );

  const query = useInfiniteQuery({
    queryKey: contactQueryKeys.activity(workspaceId, contactId, order),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      listContactActivity({ contactId, workspaceId, order, cursor: pageParam, signal }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    // Newest first starts from the server's page. Pages are dropped once the page or the order leaves
    // them, so coming back starts from the first page again rather than from a stale walk.
    initialData: order === "desc" ? { pages: [initialPage], pageParams: [null] } : undefined,
    staleTime: Infinity,
    gcTime: 0,
  });

  const updateResponseList = (responseIds: string[]) => {
    setDeletedResponseIds((prev) => new Set([...prev, ...responseIds]));
  };

  const updateResponse = (responseId: string, updatedResponse: TResponseWithQuotas) => {
    setEditedResponses((prev) => new Map(prev).set(responseId, updatedResponse));
  };

  const timelineItems = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const surveyById = new Map(pages.flatMap((page) => page.surveys).map((s) => [s.id, s]));

    const displayItems: TTimelineItem[] = pages
      .flatMap((page) => page.displays)
      .flatMap((d) => {
        const survey = surveyById.get(d.surveyId);
        if (!survey) {
          warnAboutMissingSurvey("display", d.id, d.surveyId);
          return [];
        }

        return [{ type: "display" as const, data: d, survey }];
      });

    const responseItems: TTimelineItem[] = pages
      .flatMap((page) => page.responses)
      .filter((r) => !deletedResponseIds.has(r.id))
      .flatMap((r) => {
        const survey = surveyById.get(r.surveyId);
        if (!survey) {
          warnAboutMissingSurvey("response", r.id, r.surveyId);
          return [];
        }

        return [{ type: "response" as const, data: editedResponses.get(r.id) ?? r, survey }];
      });

    // Each page continues the one before in `order`, so sorting what is loaded keeps the pages in sequence.
    const compare = compareCreatedAt(order);
    return [...displayItems, ...responseItems].sort((a, b) => compare(a.data, b.data));
  }, [query.data, deletedResponseIds, editedResponses, order]);

  const toggleSort = () => {
    setOrder((prev) => (prev === "desc" ? "asc" : "desc"));
  };

  const errorMessage = getV3ApiErrorMessage(query.error, t("common.error_loading_data"));

  const renderTimeline = () => {
    if (query.isPending) return <LoadingSpinner />;

    if (query.isError && !query.data) {
      return (
        <Alert variant="error">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {errorMessage}
            <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
              {t("common.try_again")}
            </Button>
          </AlertDescription>
        </Alert>
      );
    }

    if (timelineItems.length === 0 && !query.hasNextPage) {
      return <EmptyState text={t("workspace.contacts.no_activity_yet")} />;
    }

    return (
      <div className="space-y-4">
        {timelineItems.map((item) =>
          item.type === "display" ? (
            <DisplayCard
              key={`display-${item.data.id}`}
              display={item.data}
              survey={item.survey}
              workspaceId={workspaceId}
              locale={locale}
            />
          ) : (
            <ResponseSurveyCard
              key={`response-${item.data.id}`}
              response={item.data}
              survey={item.survey}
              user={user}
              environmentTags={environmentTags}
              workspaceId={workspaceId}
              updateResponseList={updateResponseList}
              updateResponse={updateResponse}
              locale={locale}
              isReadOnly={isReadOnly}
            />
          )
        )}
        {query.hasNextPage ? (
          <div className="flex flex-col items-center gap-2">
            {/* A failed load keeps the items already loaded; say so, and Load more tries again. */}
            {query.isFetchNextPageError ? <p className="text-sm text-red-600">{errorMessage}</p> : null}
            <Button
              variant="secondary"
              size="sm"
              loading={query.isFetchingNextPage}
              onClick={() => query.fetchNextPage()}>
              {t("common.load_more")}
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="col-span-3">
      <div className="flex items-center justify-between pb-6">
        <h2 className="text-lg font-bold text-slate-700">{t("common.activity")}</h2>
        <div className="text-right">
          <button
            type="button"
            onClick={toggleSort}
            className="flex items-center px-1 text-slate-800 hover:text-brand-dark">
            <ArrowDownUpIcon className="inline size-4" />
          </button>
        </div>
      </div>
      {renderTimeline()}
    </div>
  );
};
