import "server-only";
import type { TIngestFlag } from "@formbricks/types/embedded-data-ingest";
import {
  RESPONSE_ALREADY_FINISHED_ERROR_CODE,
  ResponseAlreadyFinishedError,
  SURVEY_CLOSED_ERROR_CODE,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { updateResponseWithQuotaEvaluation } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/response";
import { answerClientResponseUpdate } from "@/app/api/v1/client/[workspaceId]/responses/[responseId]/lib/update-answer";
import { getContact } from "@/app/api/v2/client/[workspaceId]/responses/lib/contact";
import type { TResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { responses } from "@/app/lib/api/response";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  type TSurveyInviteAccess,
  type TSurveyInviteGateSurvey,
  decideSurveyInviteAccess,
} from "@/modules/survey-invites/lib/gate";
import {
  type TSurveyInviteForLink,
  findSurveyInviteByToken,
  repairSurveyInviteCompletedAt,
} from "@/modules/survey-invites/lib/link";
import type { TSurveyInviteLinkSurface } from "@/modules/survey-invites/lib/metrics";
import {
  SurveyInviteWriteRefusedError,
  withoutSurveyInviteFields,
} from "@/modules/survey-invites/lib/response-writes";

/**
 * The public response calls with an `inviteToken` (spec 5.1, "How a response is tied to its invite", ADR
 * 0071): the gate's decision for a create or an update, and what a refusal answers in these routes' format.
 * The response routes never log request bodies, and name the invite by its ID.
 */

/** The survey a client route loaded (`getSurvey`), as the gate reads it. */
type TClientRouteSurvey = Pick<TSurvey, "id" | "workspaceId" | "type" | "status" | "archivedAt">;

export const toSurveyInviteGateSurvey = (survey: TClientRouteSurvey): TSurveyInviteGateSurvey => ({
  id: survey.id,
  workspaceId: survey.workspaceId,
  type: survey.type,
  status: survey.status,
  archivedAt: survey.archivedAt ?? null,
});

/** "Refusals on the response calls", in the client API's answers. */
export const surveyInviteRefusalResponse = (
  access: Exclude<TSurveyInviteAccess, { decision: "allow" }>
): Response => {
  const { decision } = access;
  switch (decision) {
    case "invalid":
      return responses.notFoundResponse("Survey invite", null, true);
    case "bad_request":
      return responses.badRequestResponse(
        access.reason === "identity_with_token"
          ? "An invite token can't be sent with a contact, a userId or a single-use ID"
          : "The invite token belongs to another survey",
        undefined,
        true
      );
    case "forbidden":
      return responses.forbiddenResponse("This response belongs to a survey invite: send its token", true);
    case "response_finished":
      return responses.badRequestResponse(
        "Response is already finished",
        { code: RESPONSE_ALREADY_FINISHED_ERROR_CODE },
        true
      );
    case "survey_unavailable":
    case "survey_closed":
    case "link_inactive":
      return responses.forbiddenResponse("Survey is not accepting submissions", true, {
        code: SURVEY_CLOSED_ERROR_CODE,
      });
    case "invite_closed":
      return responses.forbiddenResponse("This survey invite can't be answered any more", true);
  }
  throw new Error("Unhandled survey invite decision", { cause: decision satisfies never });
};

const decideAndRepair = async (
  invite: TSurveyInviteForLink | null,
  access: TSurveyInviteAccess
): Promise<TSurveyInviteAccess> => {
  if (invite && access.decision === "invite_closed" && access.repairCompletedAt) {
    await repairSurveyInviteCompletedAt(invite.id);
  }
  return access;
};

/**
 * A create with a token: the invite it ties to, the response it continues if any, or the refusal. The upload
 * call asks the same, since an upload is only useful to someone who may go on to save.
 */
export const checkSurveyInviteCreate = async ({
  token,
  survey,
  workspaceId,
  carriesIdentity,
  surface = "client_response",
}: {
  token: string;
  survey: TClientRouteSurvey;
  workspaceId: string;
  carriesIdentity: boolean;
  surface?: TSurveyInviteLinkSurface;
}): Promise<{ response: Response } | { invite: TSurveyInviteForLink; continuesResponseId?: string }> => {
  // A create naming a contact with its token never reaches a read: the invite page never sends both.
  const invite = carriesIdentity ? null : await findSurveyInviteByToken(token, surface);
  const access = await decideAndRepair(
    invite,
    decideSurveyInviteAccess({
      intent: "create",
      invite,
      survey: toSurveyInviteGateSurvey(survey),
      now: new Date(),
      call: { surveyId: survey.id, workspaceId, carriesIdentity },
    })
  );
  if (access.decision !== "allow" || !invite) {
    return {
      response: surveyInviteRefusalResponse(access.decision === "allow" ? { decision: "invalid" } : access),
    };
  }
  return { invite, continuesResponseId: access.continuesResponseId };
};

/** An update with a token: the invite it belongs to, or the refusal. */
export const checkSurveyInviteUpdate = async ({
  token,
  survey,
  responseId,
  workspaceId,
}: {
  token: string;
  survey: TClientRouteSurvey;
  responseId: string;
  workspaceId: string;
}): Promise<{ response: Response } | { invite: TSurveyInviteForLink }> => {
  const invite = await findSurveyInviteByToken(token, "client_response");
  const access = decideSurveyInviteAccess({
    intent: "update",
    invite,
    survey: toSurveyInviteGateSurvey(survey),
    now: new Date(),
    hasToken: true,
    call: {
      workspaceId,
      // Read from the invite's side: its response is this one exactly when this response's invite is it.
      response: {
        surveyId: survey.id,
        inviteId: invite && invite.response?.id === responseId ? invite.id : null,
      },
    },
  });
  if (access.decision !== "allow" || !invite) {
    return {
      response: surveyInviteRefusalResponse(access.decision === "allow" ? { decision: "invalid" } : access),
    };
  }
  return { invite };
};

/**
 * The contact an invite's response gets (ADR 0094): the invite's, unless the organization has no contacts
 * licence right now or the contact has left the workspace's contact directory. Then none: the respondent is
 * never blocked, the response stays tied to the invite, and the invite keeps its contact.
 */
export const getSurveyInviteResponseContactId = async (
  invite: Pick<TSurveyInviteForLink, "contactId">,
  workspaceId: string
): Promise<string | null> => {
  if (!invite.contactId) return null;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  if (!(await getIsContactsEnabled(organizationId))) return null;
  const contact = await getContact(invite.contactId, workspaceId);
  return contact?.id ?? null;
};

/**
 * A create for an invite whose unfinished response exists (another tab, or a create the browser sent again):
 * its answers are merged in as an update would merge them, and the call answers with the same response ID
 * (ADR 0094). For the expiry this counts as an update. The values of the fields the invite holds are left
 * out, as on any update: the response already has the invite's.
 */
export const continueSurveyInviteResponse = async ({
  responseId,
  workspaceId,
  survey,
  invite,
  input,
  ingestFlags,
  heldKeys,
}: {
  responseId: string;
  workspaceId: string;
  /** The full survey the route loaded; also reused by quota evaluation instead of a second read. */
  survey: TSurvey;
  invite: Pick<TSurveyInviteForLink, "id">;
  input: TResponseInputV2;
  ingestFlags: readonly TIngestFlag[];
  heldKeys: ReadonlySet<string>;
}): Promise<Response> => {
  let updated: Awaited<ReturnType<typeof updateResponseWithQuotaEvaluation>>;
  try {
    updated = await updateResponseWithQuotaEvaluation({
      responseId,
      workspaceId,
      surveyId: survey.id,
      responseInput: {
        finished: input.finished,
        endingId: input.endingId,
        data: withoutSurveyInviteFields(input.data, heldKeys),
        ttc: input.ttc,
        variables: input.variables,
        language: input.language,
        markLowQuality: input.markLowQuality,
        notShown: input.notShown,
        calBookings: input.calBookings,
      },
      ingestFlags: ingestFlags.filter((flag) => !heldKeys.has(flag.key)),
      surveyInvite: { inviteId: invite.id, survey: toSurveyInviteGateSurvey(survey) },
      loadedSurvey: survey,
    });
  } catch (error) {
    if (error instanceof SurveyInviteWriteRefusedError) return surveyInviteRefusalResponse(error.access);
    if (error instanceof ResponseAlreadyFinishedError) {
      return surveyInviteRefusalResponse({ decision: "response_finished" });
    }
    throw error;
  }

  return answerClientResponseUpdate({ workspaceId, surveyId: survey.id, updated });
};
