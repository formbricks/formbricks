import { SURVEY_CLOSED_ERROR_CODE } from "@formbricks/types/errors";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { responses } from "@/app/lib/api/response";
import { verifyResponseRecaptcha } from "@/modules/api/lib/verify-response-recaptcha";
import {
  type TWriteDistribution,
  type TWriteDistributionCheck,
  distributionRefusedResponse,
  getGateLink,
  inviteOnlyRefusedResponse,
  isInviteOnlyWithoutInvite,
  withDistributionGates,
} from "@/modules/distributions/lib/write-distribution";
import { verifyLinkSurveyPinToken } from "@/modules/survey/link/lib/pin-token";
import { resolveSingleUseIdForSurvey } from "@/modules/survey/link/lib/single-use-link";
import { enforceVerifiedEmailGate } from "@/modules/survey/link/lib/verify-email-gate";

export { RECAPTCHA_VERIFICATION_ERROR_CODE } from "@/modules/api/lib/verify-response-recaptcha";

/**
 * A single-use link's response must carry the single use id its URL holds. On success the response
 * input carries the canonical id.
 */
const checkSingleUseLink = (
  survey: TSurvey,
  singleUse: NonNullable<TSurvey["singleUse"]>,
  workspaceId: string,
  responseInput: TResponseInputV2
): Response | null => {
  if (!responseInput.singleUseId) {
    return responses.badRequestResponse("Missing single use id", {
      surveyId: survey.id,
      workspaceId,
    });
  }

  if (!responseInput.meta?.url) {
    return responses.badRequestResponse("Missing or invalid URL in response metadata", {
      surveyId: survey.id,
      workspaceId,
    });
  }

  let url;
  try {
    url = new URL(responseInput.meta.url);
  } catch (error) {
    return responses.badRequestResponse("Invalid URL in response metadata", {
      surveyId: survey.id,
      workspaceId,
      error: error instanceof Error ? error.message : "Unknown error occurred",
    });
  }
  const suId = url.searchParams.get("suId");
  const suToken = url.searchParams.get("suToken");
  if (!suId) {
    return responses.badRequestResponse("Missing single use id", {
      surveyId: survey.id,
      workspaceId,
    });
  }

  const canonicalSingleUseId = resolveSingleUseIdForSurvey({
    surveyId: survey.id,
    isEncrypted: singleUse.isEncrypted,
    suId,
    suToken,
    surface: "client_response_v2",
  });

  if (!canonicalSingleUseId || canonicalSingleUseId !== responseInput.singleUseId) {
    return responses.badRequestResponse("Invalid single use id", {
      surveyId: survey.id,
      workspaceId,
    });
  }

  responseInput.singleUseId = canonicalSingleUseId;
  return null;
};

/**
 * Who may answer, the PIN, the single-use link and email verification: the gates an invite's token stands
 * in for. `survey` carries the gates of the response's distribution, and the PIN and verify-email tokens
 * must name it.
 */
const checkLinkSurveyGates = (
  survey: TSurvey,
  distribution: TWriteDistribution | null,
  workspaceId: string,
  responseInput: TResponseInputV2
): Response | null => {
  if (isInviteOnlyWithoutInvite(distribution)) return inviteOnlyRefusedResponse(survey.id);

  if (
    survey.pin &&
    !verifyLinkSurveyPinToken(responseInput.pinAuthToken, survey.id, getGateLink(distribution))
  ) {
    return responses.forbiddenResponse("Survey is protected by a PIN", true, { surveyId: survey.id });
  }

  // Single-use links made before distributions name the survey, so they belong to its Survey link only.
  if (survey.type === "link" && survey.singleUse?.enabled && (distribution?.isSurveyLink ?? true)) {
    const singleUseError = checkSingleUseLink(survey, survey.singleUse, workspaceId, responseInput);
    if (singleUseError) return singleUseError;
  }

  // Email verification, like the PIN above, must be enforced here and not only in the page renderer:
  // this endpoint is public, so a caller could otherwise submit any `verifiedEmail` they like.
  // Shared with the v1 endpoint so the two versions cannot drift apart.
  return enforceVerifiedEmailGate({
    survey,
    link: getGateLink(distribution),
    responseData: responseInput.data,
    metaUrl: responseInput.meta?.url,
  });
};

/**
 * Whether the survey takes this create. `viaSurveyInvite`: the gate already let the call's invite token
 * through, and with a valid token the PIN, email verification and single-use link don't apply (ADR 0094);
 * the survey's status and spam protection still do. `distributionCheck`: the distribution the create goes
 * through (ADR 0113), refused when it isn't open; its PIN, email verification and reCAPTCHA apply.
 */
export const checkSurveyValidity = async (
  survey: TSurvey,
  workspaceId: string,
  responseInput: TResponseInputV2,
  {
    viaSurveyInvite = false,
    distributionCheck = { refused: false, distribution: null },
  }: { viaSurveyInvite?: boolean; distributionCheck?: TWriteDistributionCheck } = {}
): Promise<Response | null> => {
  if (survey.workspaceId !== workspaceId) {
    return responses.badRequestResponse(
      "Survey is part of another workspace",
      {
        workspaceId,
      },
      true
    );
  }

  if (survey.status !== "inProgress") {
    return responses.forbiddenResponse("Survey is not accepting submissions", true, {
      surveyId: survey.id,
      code: SURVEY_CLOSED_ERROR_CODE,
    });
  }

  if (distributionCheck.refused) return distributionRefusedResponse(survey.id);
  const { distribution } = distributionCheck;
  const gatedSurvey = withDistributionGates(survey, distribution);

  if (!viaSurveyInvite) {
    const linkGateError = checkLinkSurveyGates(gatedSurvey, distribution, workspaceId, responseInput);
    if (linkGateError) return linkGateError;
  }

  // Shared with the v1 endpoint so the two versions cannot drift apart again.
  return await verifyResponseRecaptcha({
    survey: gatedSurvey,
    workspace: workspaceId,
    recaptchaToken: responseInput.recaptchaToken,
  });
};
