import type { SurveyInviteZodType } from "@formbricks/api-v3-schemas";

export type TInviteRowAction = "copyLink" | "changeExpiry" | "revoke";

/**
 * Which items an invite's row menu shows, in order (ADR 0092). Only a caller who can edit the survey gets
 * the invite's link (ADR 0077), so Copy link follows the link. The expiry can move and the invite can be
 * revoked until it is completed or revoked; an expired invite can still get a later expiry.
 */
export const getInviteRowMenu = (
  invite: Pick<SurveyInviteZodType, "status" | "link">,
  { canEdit }: { canEdit: boolean }
): TInviteRowAction[] => {
  const actions: TInviteRowAction[] = [];
  if (invite.link) actions.push("copyLink");
  if (canEdit && invite.status !== "completed" && invite.status !== "revoked") {
    actions.push("changeExpiry", "revoke");
  }
  return actions;
};
