import type { SurveyInviteStatusZodType } from "@formbricks/api-v3-schemas";
import type { SurveyInviteStatus } from "@formbricks/database/prisma";

/**
 * A survey invite's status as the Invites API returns it (`SurveyInviteStatus` in the OpenAPI spec): the
 * stored status (ADR 0115), or `expired` once the expiry has passed on an invite that is not completed or
 * revoked. Completed and Revoked are final; Expired is not, because the expiry can still move.
 */
export type TSurveyInviteStatus = SurveyInviteStatusZodType;

/** The statuses the `survey_invite_status` trigger stores, in which the expiry can still pass. */
export const SURVEY_INVITE_LIVE_STATUSES = [
  "created",
  "opened",
  "started",
] as const satisfies readonly SurveyInviteStatus[];

export type TSurveyInviteTimestamps = {
  openedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
};

/** Whether the expiry has passed at `now`. An invite is expired from the instant of its expiry on. */
export const hasSurveyInviteExpired = (expiresAt: Date | null, now: Date): boolean =>
  expiresAt !== null && expiresAt.getTime() <= now.getTime();

export const getSurveyInviteStatus = (
  invite: { status: SurveyInviteStatus; expiresAt: Date | null },
  now: Date
): TSurveyInviteStatus => {
  if (invite.status === "completed" || invite.status === "revoked") return invite.status;
  return hasSurveyInviteExpired(invite.expiresAt, now) ? "expired" : invite.status;
};
