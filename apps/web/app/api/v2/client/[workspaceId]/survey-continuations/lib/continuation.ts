import "server-only";
import type { TSurveyContinuedResponse } from "@formbricks/types/formbricks-surveys";
import type { TResponseData } from "@formbricks/types/responses";
import { getSurvey } from "@/lib/survey/service";
import { findResponseByContinueKey } from "@/modules/finish-later/lib/continue-key";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import { isResponseInProgress, readFinishLater } from "@/modules/finish-later/lib/in-progress";
import type { TSurveyContinuationBody } from "../schemas";

export type TSurveyContinuation = {
  continuedResponse: TSurveyContinuedResponse | null;
  embeddedData: TResponseData;
};

const NOTHING_TO_CONTINUE: TSurveyContinuation = { continuedResponse: null, embeddedData: {} };

/**
 * The earlier answers a website visitor's key continues (ADR 0119). Every reason not to continue gets the
 * same answer. Null only when the survey itself takes no answers now, whatever the key: the browser keeps its
 * key then, because the survey can open again.
 */
export const getSurveyContinuation = async (
  workspaceId: string,
  { surveyId, key }: TSurveyContinuationBody
): Promise<TSurveyContinuation | null> => {
  const survey = await getSurvey(surveyId);
  const isOpen =
    survey?.workspaceId === workspaceId &&
    survey.type === "app" &&
    survey.status === "inProgress" &&
    !survey.archivedAt;
  if (!isOpen) return null;

  const response = await findResponseByContinueKey(key);
  if (!response?.isKeyValid || response.surveyId !== survey.id) return NOTHING_TO_CONTINUE;
  const finishLater = readFinishLater(survey.finishLater);
  if (!isResponseInProgress({ response, finishLater, isOpen, now: new Date() })) return NOTHING_TO_CONTINUE;

  return (await getContinuedResponse(response.id, survey)) ?? NOTHING_TO_CONTINUE;
};
