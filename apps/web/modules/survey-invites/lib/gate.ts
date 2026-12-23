import type { DistributionStatus } from "@formbricks/database/prisma";
import { type TLinkPauseReason, getDistributionPauseReason } from "@/modules/survey/lib/survey-link";
import { type TLinkSurveyAccessFields, isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";
import { type TSurveyInviteTimestamps, hasSurveyInviteExpired } from "./status";

/**
 * The invite gate (spec 5.1, "One function decides", ADR 0093, 0094): what an invite link may do right
 * now. The `/i/` page, the call that opens an invite and both public response calls ask it, so they can't
 * disagree; each maps the decision to its own screen or HTTP answer. The API and MCP operations that
 * create a response can't name an invite at all, so they never get here.
 *
 * Plain: the caller loads the invite and its survey (a malformed token is `null` without a read) and
 * passes the time. The first match decides, in the order of "What a link shows".
 */

export type TSurveyInviteGateInvite = TSurveyInviteTimestamps & {
  id: string;
  surveyId: string;
  workspaceId: string;
  /** The invite's response, if one was created through its link. */
  response: { id: string; finished: boolean } | null;
};

export type TSurveyInviteGateSurvey = TLinkSurveyAccessFields & { id: string; workspaceId: string };

/** The three invite states that end its link, in the order the status reads them (ADR 0092). */
export type TClosedSurveyInviteStatus = "completed" | "revoked" | "expired";

type TGateBase = {
  /** The invite the token names, or null when the token is malformed or matches none. */
  invite: TSurveyInviteGateInvite | null;
  /** The invite's survey, or the survey the call writes to. */
  survey: TSurveyInviteGateSurvey | null;
  now: Date;
};

export type TSurveyInviteGateInput =
  | (TGateBase & {
      intent: "open";
      /**
       * The Link the invite belongs to (ADR 0112), or null when it has none. Only opening asks: the response writes refuse a Link that isn't active on their own
       * (`modules/distributions/lib/write-distribution.ts`).
       */
      link: { status: DistributionStatus } | null;
    })
  | (TGateBase & {
      intent: "create";
      call: {
        surveyId: string;
        workspaceId: string;
        /** The create also names a contact, a userId or a single-use ID, which the invite page never sends. */
        carriesIdentity: boolean;
      };
    })
  | (TGateBase & {
      intent: "update";
      /** Whether the call carried a token at all; `invite` is null for a missing one too. */
      hasToken: boolean;
      call: { workspaceId: string; response: { surveyId: string; inviteId: string | null } };
    });

export type TSurveyInviteAccess =
  /** Go on. A create for an invite whose unfinished response exists continues that response. */
  | { decision: "allow"; continuesResponseId?: string }
  /** Row 1: the token is malformed or matches no invite. */
  | { decision: "invalid" }
  /** Row 2: the survey is a draft, archived or not a link survey. */
  | { decision: "survey_unavailable" }
  /**
   * Row 3: the invite is completed, revoked or expired. `repairCompletedAt`: its response is finished but
   * `completedAt` is empty (a save that landed on a server of the previous release), so the caller writes it.
   */
  | { decision: "invite_closed"; status: TClosedSurveyInviteStatus; repairCompletedAt?: true }
  /** Row 4: the survey is paused, scheduled or closed. */
  | { decision: "survey_closed" }
  /** Row 5: the invite's Link is a draft, paused or archived: the closed screen, as on `/s/`. */
  | { decision: "link_inactive"; pauseReason: TLinkPauseReason }
  /** A write the invite page never sends, or one for another survey or workspace than the call names. */
  | { decision: "bad_request"; reason: "identity_with_token" | "other_survey" }
  /** An update of an invite's response without its token, or with another invite's token. */
  | { decision: "forbidden"; reason: "token_required" }
  /** An update of a completed invite's response: refused like any write to a finished response. */
  | { decision: "response_finished" };

/** Completed, revoked or expired, or null while the link is live. A finished response reads as completed. */
const closedStatus = (
  invite: TSurveyInviteGateInvite,
  now: Date
): { status: TClosedSurveyInviteStatus; repairCompletedAt?: true } | null => {
  if (invite.completedAt) return { status: "completed" };
  if (invite.response?.finished) return { status: "completed", repairCompletedAt: true };
  if (invite.revokedAt) return { status: "revoked" };
  if (hasSurveyInviteExpired(invite.expiresAt, now)) return { status: "expired" };
  return null;
};

/** Whether the invite belongs to the survey and workspace the call names. */
const belongsTo = (invite: TSurveyInviteGateInvite, surveyId: string, workspaceId: string): boolean =>
  invite.surveyId === surveyId && invite.workspaceId === workspaceId;

/** The checks a create makes before the link's own, or null to go on. */
const createCallRefusal = (
  input: Extract<TSurveyInviteGateInput, { intent: "create" }>
): TSurveyInviteAccess | null => {
  if (input.call.carriesIdentity) return { decision: "bad_request", reason: "identity_with_token" };
  if (!input.invite) return { decision: "invalid" };
  if (!belongsTo(input.invite, input.call.surveyId, input.call.workspaceId)) {
    return { decision: "bad_request", reason: "other_survey" };
  }
  return null;
};

/** The checks an update makes before the link's own, or null to go on. */
const updateCallRefusal = (
  input: Extract<TSurveyInviteGateInput, { intent: "update" }>
): TSurveyInviteAccess | null => {
  const { response, workspaceId } = input.call;
  if (!input.hasToken) return { decision: "forbidden", reason: "token_required" };
  if (!input.invite) return { decision: "invalid" };
  if (!belongsTo(input.invite, response.surveyId, workspaceId)) {
    return { decision: "bad_request", reason: "other_survey" };
  }
  if (input.invite.id !== response.inviteId) return { decision: "forbidden", reason: "token_required" };
  return null;
};

/**
 * What a completed, revoked or expired invite allows, or null to go on. Only a revoke stops an update: an
 * expiry stops opening and starting, not finishing. A create that continues an unfinished response counts
 * as an update for the expiry (ADR 0094).
 */
const closedInviteDecision = (
  intent: TSurveyInviteGateInput["intent"],
  invite: TSurveyInviteGateInvite,
  closed: NonNullable<ReturnType<typeof closedStatus>>
): TSurveyInviteAccess | null => {
  const continuesUnfinished = invite.response !== null && !invite.response.finished;
  if (intent === "update") {
    if (closed.status === "completed") return { decision: "response_finished" };
    return closed.status === "revoked" ? { decision: "invite_closed", status: "revoked" } : null;
  }
  if (intent === "create" && closed.status === "expired" && continuesUnfinished) return null;
  return { decision: "invite_closed", ...closed };
};

export const decideSurveyInviteAccess = (input: TSurveyInviteGateInput): TSurveyInviteAccess => {
  let refusal: TSurveyInviteAccess | null = null;
  if (input.intent === "create") refusal = createCallRefusal(input);
  else if (input.intent === "update") refusal = updateCallRefusal(input);
  if (refusal) return refusal;

  const { invite, survey, now } = input;
  if (!invite) return { decision: "invalid" };
  if (!survey || !isLinkSurveyServable(survey)) return { decision: "survey_unavailable" };

  const closed = closedStatus(invite, now);
  const closedDecision = closed && closedInviteDecision(input.intent, invite, closed);
  if (closedDecision) return closedDecision;

  if (survey.status !== "inProgress") return { decision: "survey_closed" };
  const pauseReason =
    input.intent === "open" && input.link ? getDistributionPauseReason(input.link.status) : null;
  if (pauseReason) return { decision: "link_inactive", pauseReason };

  if (input.intent === "create" && invite.response) {
    return { decision: "allow", continuesResponseId: invite.response.id };
  }
  return { decision: "allow" };
};
