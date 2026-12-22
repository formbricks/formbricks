import "server-only";
import { getEmailEmbedHtml } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/emailTemplate";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { problemNotFound, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getUser } from "@/lib/user/service";
import { getEmailEmbedLinkId } from "@/modules/distributions/lib/email-embed-link";
import type { TSurveyEmailEmbedResource } from "../serializers";

/**
 * `GET /api/internal/surveys/{surveyId}/email-embed`: the survey rendered as an email body, in the caller's
 * locale, linking to the named distribution (an Email embed) or, with none, the Survey link. Needs
 * `survey.read`: members who can only view a survey see its Email embeds and copy their code, as they copy
 * its links. A read with no side effects; the HTML is the template's output, unchanged.
 */
export async function getSurveyEmailEmbedOperation({
  authentication,
  surveyId,
  distributionId,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  surveyId: string;
  distributionId?: string;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  const access = await requireSurveyActionAccess({
    authentication,
    surveyId,
    action: "survey.read",
    requestId,
    instance,
  });
  if (access instanceof Response) return access;

  const user = await getUser(access.userId);
  if (!user) return problemUnauthorized(requestId, "Session required", instance);

  const linkId = await getEmailEmbedLinkId(surveyId, distributionId);
  if (!linkId) return problemNotFound(requestId, "Distribution", distributionId ?? null, instance);

  // Throws `ResourceNotFoundError` for a survey deleted since the check: the wrapper's uniform 403.
  const { html, code } = await getEmailEmbedHtml({ surveyId, locale: user.locale, linkId });
  const resource: TSurveyEmailEmbedResource = { surveyId, html, code };
  return successResponse(resource, { requestId });
}
