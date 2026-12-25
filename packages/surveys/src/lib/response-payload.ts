import { mergeResponseChoiceIds } from "@formbricks/types/response-choice-ids";
import type { TResponseUpdate } from "@formbricks/types/responses";
import type { ApiClient } from "./api-client";
import type { SerializedSurveyState } from "./offline-storage";
import type { SurveyState } from "./survey-state";

type ResponseCreatePayload = Omit<
  Parameters<ApiClient["createResponse"]>[0],
  "contactId" | "userId" | "singleUseId" | "surveyId" | "displayId" | "recaptchaToken"
>;

/** Both ordinary creates and an offline accumulated retry apply the same hidden-field precedence. */
export const getResponseCreatePayload = (
  update: TResponseUpdate,
  state: { shouldCreateResponseFromState: boolean; responseAcc: TResponseUpdate }
): ResponseCreatePayload => {
  const response = state.shouldCreateResponseFromState ? state.responseAcc : update;
  const data = { ...response.data, ...update.hiddenFields };
  const ids = response.choiceIds ?? update.choiceIds;
  return {
    finished: response.finished,
    data,
    ttc: response.ttc,
    variables: response.variables,
    language: response.language ?? update.language,
    meta: response.meta ?? update.meta,
    endingId: response.endingId ?? update.endingId,
    markLowQuality: response.markLowQuality ?? update.markLowQuality,
    notShown: response.notShown ?? update.notShown,
    linkAnswers: update.linkAnswers,
    choiceIds:
      ids === undefined ? undefined : mergeResponseChoiceIds(ids, update.hiddenFields ?? {}, undefined, data),
  };
};

export function serializeSurveyState(state: SurveyState): SerializedSurveyState {
  return {
    responseId: state.responseId,
    displayId: state.displayId,
    surveyId: state.surveyId,
    singleUseId: state.singleUseId,
    userId: state.userId,
    contactId: state.contactId,
    responseAcc: { ...state.responseAcc },
    ...(state.responseOwnerUnproven ? { ownerUnproven: true } : {}),
    ownerTracked: true,
  };
}
