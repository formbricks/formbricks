import "server-only";
import type { TRequestMeta } from "@/app/api/internal/lib/types";
import { problemNotFound, successResponse } from "@/app/api/v3/lib/response";
import { getContinuedResponse } from "@/modules/finish-later/lib/continued-response";
import { emptySurveyInviteResponse } from "@/modules/survey-invites/lib/restart";
import { getSurveyInviteLink } from "@/modules/survey/link/lib/invite-link";
import type { TSurveyInviteRestartBody } from "../schemas";
import type { TSurveyInviteRestartResource } from "../serializers";

/**
 * `POST /api/internal/survey-invite-restarts`: deletes the answers of the invite's response (ADR 0122) and
 * returns that response, empty. It asks the gate for opening, not the one for saving: an invite that can't be
 * opened again, such as an expired one, must not lose the answers it still has. Every refusal is the same 404.
 */
export async function restartSurveyInviteOperation({
  body,
  requestId,
  instance,
}: TRequestMeta & { body: TSurveyInviteRestartBody }): Promise<Response> {
  const { invite, survey, access } = await getSurveyInviteLink(body.token, "invite_restart");
  if (access.decision !== "allow" || !invite || !survey) {
    return problemNotFound(requestId, "Survey invite", null, instance);
  }
  if (!invite.response) {
    return successResponse({ continuedResponse: null } satisfies TSurveyInviteRestartResource, { requestId });
  }

  const isEmptied = await emptySurveyInviteResponse({
    inviteId: invite.id,
    responseId: invite.response.id,
    survey,
  });
  if (!isEmptied) return problemNotFound(requestId, "Survey invite", null, instance);
  const continued = await getContinuedResponse(invite.response.id, survey);
  return successResponse(
    { continuedResponse: continued?.continuedResponse ?? null } satisfies TSurveyInviteRestartResource,
    { requestId }
  );
}
