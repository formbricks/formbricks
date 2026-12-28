import "server-only";
import type { SurveyInviteZodType } from "@formbricks/api-v3-schemas";
import type { TSurveyInviteRecord } from "@/modules/survey-invites/lib/service";
import { getSurveyInviteStatus } from "@/modules/survey-invites/lib/status";
import { buildSurveyInviteLink } from "@/modules/survey-invites/lib/token";

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

const inviteDistributionId = (invite: TSurveyInviteRecord, surveyLinkId: string | null): string => {
  const distributionId = invite.distributionId ?? surveyLinkId;
  if (!distributionId) throw new Error("A survey invite has no distribution and its survey no Survey link");
  return distributionId;
};

/**
 * An invite as the API returns it (`SurveyInvite`). `link` is built only when the caller can write
 * (ADR 0077); everyone else gets `null` and every other field. The status is read at `now`.
 *
 * An invite the backfill hasn't reached yet has no distribution and belongs to `surveyLinkId`, its
 * survey's Survey link. Every survey that ever took invites has one, so a miss is a broken database.
 */
export const toV3SurveyInviteResource = (
  invite: TSurveyInviteRecord,
  { withLink, now, surveyLinkId }: { withLink: boolean; now: Date; surveyLinkId: string | null }
): SurveyInviteZodType => ({
  id: invite.id,
  surveyId: invite.surveyId,
  distributionId: inviteDistributionId(invite, surveyLinkId),
  status: getSurveyInviteStatus(invite, now),
  link: withLink ? buildSurveyInviteLink(invite.tokenEncrypted) : null,
  externalReference: invite.externalReference,
  embeddedData: invite.embeddedData as SurveyInviteZodType["embeddedData"],
  contactId: invite.contactId,
  expiresAt: iso(invite.expiresAt),
  openedAt: iso(invite.openedAt),
  startedAt: iso(invite.startedAt),
  completedAt: iso(invite.completedAt),
  revokedAt: iso(invite.revokedAt),
  source: invite.source,
  workflowId: invite.workflowId,
  createdAt: invite.createdAt.toISOString(),
  updatedAt: invite.updatedAt.toISOString(),
});
