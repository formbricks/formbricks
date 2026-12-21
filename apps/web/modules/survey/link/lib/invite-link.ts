import "server-only";
import { cache as reactCache } from "react";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { type TSurveyInviteAccess, decideSurveyInviteAccess } from "@/modules/survey-invites/lib/gate";
import {
  type TSurveyInviteForLink,
  findSurveyInviteByToken,
  getSurveyInviteLinkStatus,
  repairSurveyInviteCompletedAt,
} from "@/modules/survey-invites/lib/link";
import type { TSurveyInviteLinkSurface } from "@/modules/survey-invites/lib/metrics";
import { type TLinkSurvey, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";

export type TSurveyInviteLink = {
  invite: TSurveyInviteForLink | null;
  survey: TLinkSurvey | null;
  access: TSurveyInviteAccess;
};

/**
 * What an invite link may show right now (spec 5.1, "What a link shows"): the invite its token names, its
 * survey, its Link's status, and the gate's decision for opening it. Shared by the `/i/` page and the call that opens an
 * invite, so the two run the same checks. It never writes `openedAt`; only the open call does. It does
 * write a finished invite's missing `completedAt`, which the gate asks for.
 */
export const getSurveyInviteLink = async (
  token: string,
  surface: TSurveyInviteLinkSurface
): Promise<TSurveyInviteLink> => {
  const invite = await findSurveyInviteByToken(token, surface);
  const [survey, link] = invite
    ? await Promise.all([
        getSurveyWithMetadata(invite.surveyId).catch((error: unknown) => {
          if (error instanceof ResourceNotFoundError) return null;
          throw error;
        }),
        getSurveyInviteLinkStatus(invite),
      ])
    : [null, null];
  const access = decideSurveyInviteAccess({ intent: "open", invite, survey, link, now: new Date() });
  if (invite && access.decision === "invite_closed" && access.repairCompletedAt) {
    await repairSurveyInviteCompletedAt(invite.id);
  }
  return { invite, survey, access };
};

/** The page's one resolution per request: its layout, metadata and body all ask. */
export const getSurveyInvitePageLink = reactCache((token: string) =>
  getSurveyInviteLink(token, "invite_page")
);
