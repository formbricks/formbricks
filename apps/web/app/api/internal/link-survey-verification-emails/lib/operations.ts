import "server-only";
import { resolveSurveyLanguage } from "@formbricks/i18n-utils/survey-language-match";
import { ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { applyIPRateLimitOrRespond, rateLimitedResponse } from "@/app/api/v3/lib/operation-rate-limit";
import { noContentResponse, problemNotFound, problemUnprocessableContent } from "@/app/api/v3/lib/response";
import { getOrganizationIdFromSurveyId } from "@/lib/utils/helper";
import { getSurveyEmailStyle } from "@/modules/brand-kits/lib/survey-email-style";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { sendLinkSurveyToVerifiedEmail } from "@/modules/email";
import { resolveEmailActorUserId } from "@/modules/email/lib/email-actor";
import { getSurveyOwnerId } from "@/modules/survey/link/lib/data";
import { getDistributionLinkId } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyOpenForResponses } from "@/modules/survey/link/lib/open-for-responses";
import type { TLinkSurveyVerificationEmailBody } from "../schemas";

/** The code the verify-email screen shows when the survey no longer asks for email verification. */
export const EMAIL_VERIFICATION_NOT_ENABLED = "EMAIL_VERIFICATION_NOT_ENABLED";

/**
 * `POST /api/internal/link-survey-verification-emails`: email the respondent the survey's verified link.
 * Charged to the client's IP (10 an hour, fail-closed), then to the survey's organization and owner through
 * the email caps in `sendEmail`. A survey that is not open to this caller answers 404, the same for every
 * reason (see `getLinkSurveyOpenForResponses`), which the page takes as "re-render". 204 once sent.
 */
export async function sendLinkSurveyVerificationEmailOperation({
  body,
  ...context
}: TRequestMeta & { body: TLinkSurveyVerificationEmailBody }): Promise<Response> {
  const { requestId, instance } = context;
  const limited = await applyIPRateLimitOrRespond(rateLimitConfigs.actions.sendLinkSurveyEmail, context);
  if (limited) return limited;

  const link = await getLinkSurveyOpenForResponses({
    surveyId: body.surveyId,
    distributionId: body.distributionId,
    suId: body.suId,
    suToken: body.suToken,
    surface: "link_email_action",
  });
  if (!link) return problemNotFound(requestId, "Survey", body.surveyId, instance);
  // The survey carries the email verification setting of the Link the screen is on.
  const { survey, distribution } = link;

  if (!survey.isVerifyEmailEnabled) {
    return problemUnprocessableContent(requestId, EMAIL_VERIFICATION_NOT_ENABLED, {
      instance,
      details: { reason: EMAIL_VERIFICATION_NOT_ENABLED },
    });
  }

  const [organizationId, surveyOwnerId] = await Promise.all([
    getOrganizationIdFromSurveyId(body.surveyId),
    getSurveyOwnerId(body.surveyId),
  ]);
  // Independent reads on the hot path of an unauthenticated route: run them together. `ownerId` stays out
  // of the survey the page loads, which reaches the browser, so it is read here instead.
  // The verification email is a respondent email: it wears the survey's kit email style (ADR 0099).
  // A survey deleted since the gate is gone the same way, so the page re-renders.
  const [emailStyle, actorUserId] = await Promise.all([
    getSurveyEmailStyle(body.surveyId, organizationId).catch((error: unknown) => {
      if (error instanceof ResourceNotFoundError) return null;
      throw error;
    }),
    resolveEmailActorUserId(surveyOwnerId, organizationId),
  ]);
  if (!emailStyle) return problemNotFound(requestId, "Survey", body.surveyId, instance);

  // The language arrives from the client, and it ends up as `?lang=` in the link we email out — so
  // resolve it against this survey's own enabled languages here rather than trusting the payload.
  // Anything that names no enabled language becomes "default" and is left out of the link entirely.
  const surveyLanguageCode =
    resolveSurveyLanguage({
      languages: survey.languages,
      explicitLanguage: body.surveyLanguageCode,
      unmatchedExplicitLanguage: "fallback",
    }) ?? "default";

  // The name and look come from the stored survey and its kit, never the request: a caller
  // could otherwise put text of their choosing into an email sent from this instance (ENG-4043). The
  // single-use link values ride along only for a survey that uses them, where the gate above checked them.
  const isSingleUse = survey.singleUse?.enabled === true;
  try {
    await sendLinkSurveyToVerifiedEmail(
      {
        surveyId: body.surveyId,
        link: { distributionId: distribution.id, linkId: getDistributionLinkId(distribution) },
        email: body.email,
        locale: body.locale,
        suId: isSingleUse ? body.suId : undefined,
        suToken: isSingleUse ? body.suToken : undefined,
        surveyLanguageCode,
        surveyName: survey.name,
        emailStyle,
      },
      // The visitor is anonymous, so the survey's organization and owner carry the limits: a fresh
      // survey or organization does not reset them.
      { organizationId, actorUserId, externalRecipient: true }
    );
  } catch (error) {
    // A spent email cap is the respondent's answer, with the cap's own message, as the action gave it.
    if (error instanceof TooManyRequestsError) return rateLimitedResponse(error, context);
    throw error;
  }
  return noContentResponse({ requestId });
}
