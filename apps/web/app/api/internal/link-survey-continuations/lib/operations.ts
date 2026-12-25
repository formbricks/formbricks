import "server-only";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { problemForbidden, problemNotFound, successResponse } from "@/app/api/v3/lib/response";
import { verifyTokenForLinkSurvey } from "@/lib/jwt";
import { findResponseByContinueKey } from "@/modules/finish-later/lib/continue-key";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import { isResponseInProgress, readFinishLater } from "@/modules/finish-later/lib/in-progress";
import {
  clearContinueCookie,
  isNewLinkClick,
  readContinueCookie,
  setContinueCookie,
} from "@/modules/finish-later/lib/link-cookie";
import type { TLinkSurvey } from "@/modules/survey/link/lib/data";
import type { TLinkEntryDistribution } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyOpenForResponses } from "@/modules/survey/link/lib/open-for-responses";
import { verifyLinkSurveyPinToken } from "@/modules/survey/link/lib/pin-token";
import type { TLinkSurveyContinuationBody } from "../schemas";
import { serializeLinkSurveyContinuation } from "../serializers";

/** Whether the visitor passed the Link's PIN and email check, which come before anything about a response. */
const hasPassedGates = (
  survey: TLinkSurvey,
  distribution: TLinkEntryDistribution,
  { pinAuthToken, verifyToken }: TLinkSurveyContinuationBody
): boolean => {
  if (survey.pin && !verifyLinkSurveyPinToken(pinAuthToken, survey.id, distribution)) return false;
  return (
    !survey.isVerifyEmailEnabled ||
    Boolean(verifyToken && verifyTokenForLinkSurvey(verifyToken, survey.id, distribution))
  );
};

/** The response the browser's key continues now, or null: no key, a wrong one, or one with nothing to continue. */
const findResponseToContinue = async (
  key: string | null,
  distribution: TLinkEntryDistribution,
  now: Date
) => {
  const response = key ? await findResponseByContinueKey(key) : null;
  if (!response?.isKeyValid || response.distributionId !== distribution.id) return null;
  // The link entry decision already found the survey and the distribution open.
  const isInProgress = isResponseInProgress({
    response,
    finishLater: readFinishLater(distribution.finishLater),
    isOpen: true,
    now,
  });
  return isInProgress ? response : null;
};

/**
 * `POST /api/internal/link-survey-continuations`: the earlier answers of the response the cookie's key
 * continues (ADR 0119), and the cookie renewed for the time that is left. Every reason not to continue gets
 * one plain answer, which also removes the key. A link that can't be answered right now is a 404, which the
 * page takes as "re-render"; the key stays, because the link can open again.
 */
export async function continueLinkSurveyOperation({
  request,
  body,
  requestId,
  instance,
}: TRequestMeta & { request: Request; body: TLinkSurveyContinuationBody }): Promise<Response> {
  const link = await getLinkSurveyOpenForResponses({
    surveyId: body.surveyId,
    distributionId: body.distributionId,
    surface: "link_continue",
  });
  if (!link) return problemNotFound(requestId, "Survey", body.surveyId, instance);
  const { survey, distribution } = link;
  if (!hasPassedGates(survey, distribution, body)) {
    return problemForbidden(requestId, "Pass the link's PIN or email check first.", instance);
  }

  const now = new Date();
  const cookieHeader = request.headers.get("cookie");
  const key = readContinueCookie(cookieHeader, distribution.id);
  const response = await findResponseToContinue(key, distribution, now);
  const continued = response && (await getContinuedResponse(response.id, survey));

  const isNewClick = isNewLinkClick(cookieHeader, distribution.id, body.linkAnswers);
  const answer = successResponse(serializeLinkSurveyContinuation(continued, isNewClick), { requestId });
  if (key && response && continued) {
    const { lastAnsweredAt } = response;
    setContinueCookie(answer, request, { distribution, key, lastAnsweredAt, now });
  } else {
    clearContinueCookie(answer, request, distribution.id);
  }
  return answer;
}
