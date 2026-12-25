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

/**
 * The Link's PIN and email check, which come before anything about a response: null when the visitor didn't pass
 * them, else the address they verified, if the link asks for one.
 */
const passGates = (
  survey: TLinkSurvey,
  distribution: TLinkEntryDistribution,
  { pinAuthToken, verifyToken }: TLinkSurveyContinuationBody
): { verifiedEmail?: string } | null => {
  if (survey.pin && !verifyLinkSurveyPinToken(pinAuthToken, survey.id, distribution)) return null;
  if (!survey.isVerifyEmailEnabled) return {};
  const verifiedEmail = verifyToken && verifyTokenForLinkSurvey(verifyToken, survey.id, distribution);
  return verifiedEmail ? { verifiedEmail } : null;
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
  const passed = passGates(survey, distribution, body);
  if (!passed) {
    return problemForbidden(requestId, "Pass the link's PIN or email check first.", instance);
  }

  const now = new Date();
  const key = readContinueCookie(request.headers, distribution.id);
  const response = await findResponseToContinue(key, distribution, now);
  const continued = response && (await getContinuedResponse(response.id, survey, passed));

  const isNewClick = isNewLinkClick(request.headers, distribution.id, body.linkAnswers);
  const answer = successResponse(serializeLinkSurveyContinuation(continued, isNewClick), { requestId });
  if (key && response && continued) {
    const { lastAnsweredAt } = response;
    setContinueCookie(answer, request, { distribution, key, lastAnsweredAt, now });
  } else {
    clearContinueCookie(answer, request, distribution.id);
  }
  return answer;
}
