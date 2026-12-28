import "server-only";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseData } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getSurvey } from "@/lib/survey/service";
import { createContinueSecret, findResponseByContinueKey } from "@/modules/finish-later/lib/continue-key";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import {
  isAppSurveyOpenForResponses,
  isResponseInProgress,
  readFinishLater,
} from "@/modules/finish-later/lib/in-progress";
import type { TSurveyContinuationBody } from "../schemas";

export type TSurveyContinuation = {
  continuedResponse: TSurveyContinuedResponse | null;
  embeddedData: TResponseData;
  /** For the response the survey creates now: only when asked for, and there is nothing to continue. */
  secret?: string;
};

const NOTHING_TO_CONTINUE: TSurveyContinuation = { continuedResponse: null, embeddedData: {} };

/**
 * The earlier answers a website visitor's or app user's key continues (ADR 0124). Every reason not to continue
 * gets the same answer. Null only when the survey itself takes no answers now, whatever the key: the browser keeps its
 * key then, because the survey can open again.
 */
export const getSurveyContinuation = async (
  workspaceId: string,
  { surveyId, key, requestSecret }: TSurveyContinuationBody
): Promise<TSurveyContinuation | null> => {
  const survey = await getSurvey(surveyId);
  if (survey?.workspaceId !== workspaceId || !isAppSurveyOpenForResponses(survey)) return null;

  const continuation = key ? await findContinuation(survey, key) : null;
  if (continuation) return continuation;
  return { ...NOTHING_TO_CONTINUE, ...(requestSecret && { secret: createContinueSecret() }) };
};

const findContinuation = async (survey: TSurvey, key: string): Promise<TSurveyContinuation | null> => {
  const response = await findResponseByContinueKey(key);
  if (!response?.isKeyValid || response.surveyId !== survey.id) return null;
  const finishLater = readFinishLater(survey.finishLater);
  if (!isResponseInProgress({ response, finishLater, isOpen: true, now: new Date() })) return null;

  return getContinuedResponse(response.id, survey);
};
