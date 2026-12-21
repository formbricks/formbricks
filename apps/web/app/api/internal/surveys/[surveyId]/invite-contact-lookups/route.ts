import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { successResponse } from "@/app/api/v3/lib/response";
import { getSurveyInviteContactLabels } from "@/modules/survey-invites/lib/contacts";
import { SURVEY_INVITES_LIST_MAX_LIMIT } from "@/modules/survey-invites/lib/limits";

const ZParams = z.object({ surveyId: ZId }).strict();

/** The contacts of one page of the Invites list: at most a page's worth. */
const ZBody = z.object({ contactIds: z.array(ZId).min(1).max(SURVEY_INVITES_LIST_MAX_LIMIT) }).strict();

/**
 * `POST /api/internal/surveys/{surveyId}/invite-contact-lookups`: the email and user ID of the contacts a
 * page of a Link's invites names, for its Contact column. A read sent as POST: a page of ids does not fit a
 * URL. Anyone who may read the survey's responses may read it, as they see the same contacts there; only
 * contacts with an invite on the survey are answered.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZParams, body: ZBody },
  handler: async ({ authentication, parsedInput, requestId, instance }) => {
    const { surveyId } = parsedInput.params;
    const access = await requireSurveyActionAccess({
      authentication,
      surveyId,
      action: "survey.response_read",
      requestId,
      instance,
    });
    if (access instanceof Response) return access;

    const labels = await getSurveyInviteContactLabels(surveyId, parsedInput.body.contactIds);
    return successResponse(labels, { requestId });
  },
});
