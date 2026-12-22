import type { DistributionZodType } from "@formbricks/api-v3-schemas";

export type TDistributionRowAction =
  | "edit"
  | "copyLink"
  | "pause"
  | "resume"
  | "rename"
  | "archive"
  | "unarchive"
  | "delete";

type TRowMenuInput = Pick<DistributionZodType, "status" | "isSurveyLink" | "access"> & {
  stats: Pick<DistributionZodType["stats"], "responses">;
};

/**
 * Which items a distribution's row menu shows, in order. The rules follow the status moves the API allows:
 * only an active one pauses, only a paused one resumes, a draft is deleted rather than archived, an
 * archived one only comes back or goes. The Survey link is never archived or deleted. Delete stays listed
 * once there are responses but is blocked (the API refuses it), so the menu can say why. An invite-only
 * one has no link to copy: opened without an invite, it refuses everyone.
 */
export const getDistributionRowMenu = (
  distribution: TRowMenuInput,
  { canEdit }: { canEdit: boolean }
): { actions: TDistributionRowAction[]; isDeleteBlocked: boolean } => {
  const { status, isSurveyLink, access } = distribution;
  const isDeleteBlocked = distribution.stats.responses > 0;

  if (status === "archived") {
    return { actions: canEdit ? ["unarchive", "delete"] : [], isDeleteBlocked };
  }

  const copyLink: TDistributionRowAction[] = access === "invite_only" ? [] : ["copyLink"];
  if (!canEdit) return { actions: copyLink, isDeleteBlocked };

  const actions: TDistributionRowAction[] = ["edit", ...copyLink];
  if (status === "active") actions.push("pause");
  if (status === "paused") actions.push("resume");
  actions.push("rename");
  if (!isSurveyLink) {
    if (status !== "draft") actions.push("archive");
    actions.push("delete");
  }
  return { actions, isDeleteBlocked };
};
