"use client";

import React from "react";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import type { TResponseToolbarState } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/ResponseToolbar";
import { ResponseTable } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseTable";
import { withLinkedResponse } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/linked-response";
import { mapResponsesToTableData } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/table-data";
import type { TOutcomeActions } from "@/modules/analysis/response-outcome/lib/outcome";

interface ResponseDataViewProps {
  survey: TSurvey;
  responses: TResponseWithQuotas[];
  user?: TUser;
  environmentTags: TTag[];
  isReadOnly: boolean;
  fetchNextPage: () => void;
  hasMore: boolean;
  updateResponseList: (responseIds: string[]) => void;
  updateResponse: (responseId: string, updatedResponse: TResponseWithQuotas) => void;
  isFetchingFirstPage: boolean;
  locale: TUserLocale;
  isQuotasAllowed: boolean;
  quotas: TSurveyQuota[];
  toolbar: TResponseToolbarState;
  /** Creatives open this survey: its table then shows "Opened by creative" by default. */
  isOpenedByCreatives: boolean;
  outcomeActions: TOutcomeActions;
  /**
   * A response a response link opened (ADR 0089): its card is open on load, also when the list doesn't
   * hold it. Closing the card hands it back through `onLinkedResponseClosed`.
   */
  linkedResponse?: TResponseWithQuotas | null;
  onLinkedResponseClosed?: () => void;
}

export const ResponseDataView: React.FC<Readonly<ResponseDataViewProps>> = ({
  survey,
  responses,
  user,
  environmentTags,
  isReadOnly,
  fetchNextPage,
  hasMore,
  updateResponseList,
  updateResponse,
  isFetchingFirstPage,
  locale,
  isQuotasAllowed,
  quotas,
  toolbar,
  isOpenedByCreatives,
  outcomeActions,
  linkedResponse = null,
  onLinkedResponseClosed,
}) => {
  // Rebuilt only when the loaded responses, the survey or the locale change. ResponsePage re-renders
  // this view for unrelated state too (toolbar, filters, counts), and each remap walks every loaded row.
  const data = React.useMemo(
    () => mapResponsesToTableData(responses, survey, locale),
    [responses, survey, locale]
  );
  // The card steps through the list; a linked response the list doesn't hold comes first.
  const cardResponses = React.useMemo(
    () => withLinkedResponse(responses, linkedResponse),
    [responses, linkedResponse]
  );

  return (
    <div className="w-full">
      <ResponseTable
        data={data}
        survey={survey}
        responses={cardResponses}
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
        toolbar={toolbar}
        isOpenedByCreatives={isOpenedByCreatives}
        outcomeActions={outcomeActions}
        initialResponseId={linkedResponse?.id ?? null}
        onResponseClosed={onLinkedResponseClosed}
      />
    </div>
  );
};
