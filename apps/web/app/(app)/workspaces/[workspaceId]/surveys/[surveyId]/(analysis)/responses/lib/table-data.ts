import { getComputedEmbeddedFields, getIngestedStorageKeys } from "@formbricks/types/embedded-data-resolver";
import {
  TResponseData,
  TResponseDataValue,
  TResponseTableData,
  TResponseVariables,
  TResponseWithQuotas,
} from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { listFormFieldAnswers, toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { getReservedColumnValues } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/utils";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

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

/** What every row needs from the survey, derived once per mapping instead of once per response. */
interface TSurveyColumnSources {
  elements: TSurveyElement[];
  ingestedStorageKeys: string[];
  computedStorageKeys: string[];
}

const extractResponseData = (
  response: TResponseWithQuotas,
  { elements, ingestedStorageKeys }: TSurveyColumnSources
): TResponseData => {
  const responseData: TResponseData = {};

  for (const element of elements) {
    const responseValue = response.data[element.id];
    switch (element.type) {
      case TSurveyElementTypeEnum.Matrix:
        if (typeof responseValue === "object") {
          Object.assign(responseData, responseValue);
        }
        break;
      case TSurveyElementTypeEnum.Address:
        Object.assign(responseData, formatAddressData(responseValue));
        break;
      case TSurveyElementTypeEnum.ContactInfo:
        Object.assign(responseData, formatContactInfoData(responseValue));
        break;
      case TSurveyElementTypeEnum.FormFields:
        for (const { field, value } of listFormFieldAnswers(element, responseValue)) {
          if (value !== undefined) responseData[toFormFieldPath(element.id, field.id)] = value;
        }
        break;
      default:
        responseData[element.id] = responseValue;
    }
  }

  for (const fieldId of ingestedStorageKeys) {
    responseData[fieldId] = response.data[fieldId];
  }

  return responseData;
};

export const mapResponsesToTableData = (
  responses: TResponseWithQuotas[],
  survey: TSurvey,
  locale: TUserLocale
): TResponseTableData[] => {
  const sources: TSurveyColumnSources = {
    elements: getElementsFromBlocks(survey.blocks),
    ingestedStorageKeys: getIngestedStorageKeys(survey),
    computedStorageKeys: getComputedEmbeddedFields(survey).map(({ link }) => link.storageKey),
  };

  return responses.map((response) => ({
    responseData: extractResponseData(response, sources),
    createdAt: response.createdAt,
    status: response.finished ? "complete" : "notCompleted",
    responseId: response.id,
    singleUseId: response.singleUseId,
    tags: response.tags,
    // The raw slot, uncoerced: a response predating a field has no key and the cell stays empty.
    variables: sources.computedStorageKeys.reduce((acc, storageKey) => {
      return Object.assign(acc, { [storageKey]: response.variables[storageKey] });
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
