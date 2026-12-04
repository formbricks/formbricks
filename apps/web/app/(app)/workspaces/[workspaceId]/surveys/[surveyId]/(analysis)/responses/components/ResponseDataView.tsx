"use client";

import React from "react";
import { getComputedEmbeddedFields, getIngestedStorageKeys } from "@formbricks/types/embedded-data-resolver";
import { TSurveyQuota } from "@formbricks/types/quota";
import {
  TResponseData,
  TResponseDataValue,
  TResponseTableData,
  TResponseVariables,
  TResponseWithQuotas,
} from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import type { TResponseToolbarState } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/ResponseToolbar";
import { ResponseTable } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseTable";
import { withLinkedResponse } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/linked-response";
import { getReservedColumnValues } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/utils";
import type { TOutcomeActions } from "@/modules/analysis/response-outcome/lib/outcome";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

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

// Helper function to format array values to record with specified keys
const formatArrayToRecord = (responseValue: TResponseDataValue, keys: string[]): Record<string, string> => {
  if (!Array.isArray(responseValue)) return {};
  const result: Record<string, string> = {};
  for (let index = 0; index < responseValue.length; index++) {
    const curr = responseValue[index];
    result[keys[index]] = curr || "";
  }
  return result;
};

const formatAddressData = (responseValue: TResponseDataValue): Record<string, string> => {
  const addressKeys = ["addressLine1", "addressLine2", "city", "state", "zip", "country"];
  return formatArrayToRecord(responseValue, addressKeys);
};

const formatContactInfoData = (responseValue: TResponseDataValue): Record<string, string> => {
  const contactInfoKeys = ["firstName", "lastName", "email", "phone", "company"];
  return formatArrayToRecord(responseValue, contactInfoKeys);
};

const extractResponseData = (response: TResponseWithQuotas, survey: TSurvey): TResponseData => {
  const responseData: TResponseData = {};

  const elements = getElementsFromBlocks(survey.blocks);

  for (const element of elements) {
    const responseValue = response.data[element.id];
    switch (element.type) {
      case "matrix":
        if (typeof responseValue === "object") {
          Object.assign(responseData, responseValue);
        }
        break;
      case "address":
        Object.assign(responseData, formatAddressData(responseValue));
        break;
      case "contactInfo":
        Object.assign(responseData, formatContactInfoData(responseValue));
        break;
      default:
        responseData[element.id] = responseValue;
    }
  }

  for (const fieldId of getIngestedStorageKeys(survey)) {
    responseData[fieldId] = response.data[fieldId];
  }

  return responseData;
};

// Export for testing
const mapResponsesToTableData = (
  responses: TResponseWithQuotas[],
  survey: TSurvey,
  locale: TUserLocale
): TResponseTableData[] => {
  return responses.map((response) => ({
    responseData: extractResponseData(response, survey),
    createdAt: response.createdAt,
    status: response.finished ? "complete" : "notCompleted",
    responseId: response.id,
    singleUseId: response.singleUseId,
    tags: response.tags,
    // The raw slot, uncoerced: a response predating a field has no key and the cell stays empty.
    variables: getComputedEmbeddedFields(survey).reduce((acc, { link }) => {
      return Object.assign(acc, { [link.storageKey]: response.variables[link.storageKey] });
    }, {} as TResponseVariables),
    verifiedEmail: typeof response.data["verifiedEmail"] === "string" ? response.data["verifiedEmail"] : "",
    language: response.language,
    person: response.contact,
    contactAttributes: response.contactAttributes,
    meta: response.meta,
    // Resolved here, where the whole response is in hand, so the cells stay dumb lookups.
    reservedValues: getReservedColumnValues(response, locale),
    quotas: response.quotas?.map((quota) => quota.name),
    outcome: response.outcome ?? null,
  }));
};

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
  const [selectedResponseId, setSelectedResponseId] = React.useState<string | null>(
    linkedResponse?.id ?? null
  );
  const setSelectedResponseIdTransition = React.useCallback(
    (id: string | null) => {
      if (id === null) onLinkedResponseClosed?.();
      React.startTransition(() => setSelectedResponseId(id));
    },
    [onLinkedResponseClosed]
  );
  const data = mapResponsesToTableData(responses, survey, locale);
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
        selectedResponseId={selectedResponseId}
        setSelectedResponseId={setSelectedResponseIdTransition}
        isOpenedByCreatives={isOpenedByCreatives}
        outcomeActions={outcomeActions}
      />
    </div>
  );
};
