import type { SurveyInviteStatusZodType } from "@formbricks/api-v3-schemas";

/**
 * A survey invite's status, read from its timestamps (ADR 0069). There is no status column: when several
 * apply, the first of Completed, Revoked, Expired, Started, Opened and Created wins. Completed and Revoked
 * are final; Expired is not, because the expiry can still move. The statuses are the Invites API's
 * (`SurveyInviteStatus` in the OpenAPI spec).
 */
export type TSurveyInviteStatus = SurveyInviteStatusZodType;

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

export const getSurveyInviteStatus = (invite: TSurveyInviteTimestamps, now: Date): TSurveyInviteStatus => {
  if (invite.completedAt) return "completed";
  if (invite.revokedAt) return "revoked";
  if (hasSurveyInviteExpired(invite.expiresAt, now)) return "expired";
  if (invite.startedAt) return "started";
  if (invite.openedAt) return "opened";
  return "created";
};
