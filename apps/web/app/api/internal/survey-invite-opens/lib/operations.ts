import "server-only";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { problemNotFound, successResponse } from "@/app/api/v3/lib/response";
import { pickKeys } from "@/lib/utils/object";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import { recordSurveyInviteOpen, resolveSurveyInviteEmbeddedData } from "@/modules/survey-invites/lib/link";
import { getBrowserReadStorageKeys } from "@/modules/survey/lib/field-use";
import { getSurveyInviteLink } from "@/modules/survey/link/lib/invite-link";
import { getLinkSurveyCustomCss, omitCustomCssSource } from "@/modules/survey/link/lib/respondent-custom-css";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import type { TSurveyInviteOpenBody } from "../schemas";
import { serializeSurveyInviteOpen } from "../serializers";

/**
 * `POST /api/internal/survey-invite-opens`: open an invite (ADR 0093). Runs the gate the `/i/` page ran,
 * again, and when the link is live returns the survey with the invite's Embedded Data the browser reads
 * (ADR 0095) and, for an unfinished invite, the earlier answers to continue (ADR 0090), and sets
 * `openedAt` if it is empty. So the values leave the server in the request that locks
 * them, and a fetch of the page alone, by a mail scanner or a link preview, opens nothing.
 *
 * With a valid token the survey's PIN, email verification and single-use link don't apply. Any link that
 * can't be answered right now answers 404, the same for every reason: the page takes it as "re-render",
 * which shows the screen a fresh load would.
 */
export async function openSurveyInviteOperation({
  body,
  requestId,
  instance,
}: TRequestMeta & { body: TSurveyInviteOpenBody }): Promise<Response> {
  const { invite, survey, access } = await getSurveyInviteLink(body.token, "invite_open");
  if (access.decision !== "allow" || !invite || !survey) {
    return problemNotFound(requestId, "Survey invite", null, instance);
  }

  // The Embedded Data as the write that opened the invite left it, not as the gate's read saw it.
  const opened = await recordSurveyInviteOpen(invite.id);
  if (!opened) return problemNotFound(requestId, "Survey invite", null, instance);

  const workspaceContext = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
  const customCss = await getLinkSurveyCustomCss({
    workspaceCustomCss: workspaceContext.customCss,
    allowStyleOverwrite: workspaceContext.workspace.styling?.allowStyleOverwrite,
    survey,
  });
  const { data } = resolveSurveyInviteEmbeddedData(survey, opened.embeddedData);
  // ADR 0090: the link alone continues an unfinished response, in any browser.
  const continued = invite.response ? await getContinuedResponse(invite.response.id, survey) : null;

  return successResponse(
    serializeSurveyInviteOpen({
      survey: { ...omitCustomCssSource(survey), pin: null },
      customCss,
      // Only what the browser reads (ADR 0095): the rest of an invite's values stay on the server.
      embeddedData: pickKeys(data, getBrowserReadStorageKeys(survey)),
      continuedResponse: continued?.continuedResponse ?? null,
      distributionId: invite.distributionId,
    }),
    { requestId }
  );
}
