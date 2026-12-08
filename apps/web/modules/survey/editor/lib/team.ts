import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { TFollowUpEmailToUser } from "@/modules/survey/editor/types/survey-follow-up";
import { shouldShowFollowUpsTab } from "@/modules/survey/follow-ups/lib/deprecation";

/** The members of the given teams, once per email, read in a single query whatever the team count. */
export const getTeamMemberDetails = reactCache(async (teamIds: string[]): Promise<TFollowUpEmailToUser[]> => {
  if (teamIds.length === 0) {
    return [];
  }

  const members = await prisma.user.findMany({
    where: { teamUsers: { some: { teamId: { in: teamIds } } } },
    select: { email: true, name: true },
  });

  const uniqueMembersByEmail = new Map(members.map((member) => [member.email, member]));
  return Array.from(uniqueMembersByEmail.values(), ({ email, name }) => ({ email, name }));
});

/**
 * The follow-up email recipient picker's team members, read only when the survey editor shows the
 * Follow-ups tab. The tab is the picker's only reader, so a hidden tab costs no query.
 */
export const getFollowUpTeamMemberDetails = async ({
  teamIds,
  followUpCount,
  isSurveyFollowUpsAllowed,
  isWorkflowsAllowed,
}: {
  teamIds: string[];
  followUpCount: number;
  isSurveyFollowUpsAllowed: boolean;
  isWorkflowsAllowed: boolean;
}): Promise<TFollowUpEmailToUser[]> => {
  if (!shouldShowFollowUpsTab({ followUpCount, isSurveyFollowUpsAllowed, isWorkflowsAllowed })) {
    return [];
  }

  return getTeamMemberDetails(teamIds);
};
