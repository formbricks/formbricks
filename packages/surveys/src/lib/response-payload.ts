import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseUpdate } from "@formbricks/types/responses";
import type { ApiClient } from "./api-client";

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
    choiceIds:
      ids === undefined ? undefined : mergeResponseChoiceIds(ids, update.hiddenFields ?? {}, undefined, data),
  };
};
