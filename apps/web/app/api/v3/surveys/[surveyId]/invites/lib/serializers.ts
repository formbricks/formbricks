import "server-only";
import type { SurveyInviteZodType } from "@formbricks/api-v3-schemas";
import type { TSurveyInviteRecord } from "@/modules/survey-invites/lib/service";
import { getSurveyInviteStatus } from "@/modules/survey-invites/lib/status";
import { buildSurveyInviteLink } from "@/modules/survey-invites/lib/token";

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

/**
 * An invite as the API returns it (`SurveyInvite`). `link` is built only when the caller can write
 * (ADR 0077); everyone else gets `null` and every other field. The status is read at `now`.
 */
export const toV3SurveyInviteResource = (
  invite: TSurveyInviteRecord,
  { withLink, now }: { withLink: boolean; now: Date }
): SurveyInviteZodType => ({
  id: invite.id,
  surveyId: invite.surveyId,
  status: getSurveyInviteStatus(invite, now),
  link: withLink ? buildSurveyInviteLink(invite.tokenEncrypted) : null,
  externalReference: invite.externalReference,
  embeddedData: invite.embeddedData,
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
