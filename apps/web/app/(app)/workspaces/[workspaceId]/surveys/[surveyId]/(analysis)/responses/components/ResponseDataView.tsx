"use client";

import React from "react";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import type { TResponseToolbarState } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/ResponseToolbar";
import { ResponseTable } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseTable";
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
}) => {
  const [selectedResponseId, setSelectedResponseId] = React.useState<string | null>(null);
  const setSelectedResponseIdTransition = React.useCallback((id: string | null) => {
    React.startTransition(() => setSelectedResponseId(id));
  }, []);
  const data = mapResponsesToTableData(responses, survey, locale);

  return (
    <div className="w-full">
      <ResponseTable
        data={data}
        survey={survey}
        responses={responses}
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
        selectedResponseId={selectedResponseId}
        setSelectedResponseId={setSelectedResponseIdTransition}
        isOpenedByCreatives={isOpenedByCreatives}
        outcomeActions={outcomeActions}
      />
    </div>
  );
};
