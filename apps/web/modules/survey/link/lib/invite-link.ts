import "server-only";
import { cache as reactCache } from "react";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { ZSurveyMetadata, ZSurveyRecaptcha } from "@formbricks/types/surveys/types";
import { type TSurveyInviteAccess, decideSurveyInviteAccess } from "@/modules/survey-invites/lib/gate";
import {
  type TSurveyInviteForLink,
  findSurveyInviteByToken,
  getSurveyInviteLinkDistribution,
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
 * The survey as its invite's Link shows it: the page's reCAPTCHA and its share card are the Link's, as on
 * `/s/` (ADR 0116), so the page asks for the reCAPTCHA token the response create checks.
 */
const withInviteLinkSettings = (
  survey: TLinkSurvey,
  link: { recaptcha: unknown; metadata: unknown } | null
): TLinkSurvey => {
  if (!link) return survey;
  const recaptcha = ZSurveyRecaptcha.safeParse(link.recaptcha);
  const metadata = ZSurveyMetadata.safeParse(link.metadata);
  return {
    ...survey,
    recaptcha: recaptcha.success ? recaptcha.data : null,
    metadata: metadata.success ? metadata.data : {},
  };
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
  const [storedSurvey, link] = invite
    ? await Promise.all([
        getSurveyWithMetadata(invite.surveyId).catch((error: unknown) => {
          if (error instanceof ResourceNotFoundError) return null;
          throw error;
        }),
        getSurveyInviteLinkDistribution(invite),
      ])
    : [null, null];
  const survey = storedSurvey ? withInviteLinkSettings(storedSurvey, link) : null;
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
