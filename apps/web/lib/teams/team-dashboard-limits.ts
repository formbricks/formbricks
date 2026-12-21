import type { Prisma } from "@formbricks/database/prisma";

/**
 * Removes a team's dashboard limits in workspaces it loses its grant on, in the transaction that
 * removes the grant: a limit naming a dashboard the team no longer reaches would otherwise come back
 * if the grant is given again.
 *
 * Lives in OSS `lib/teams` because both the workspace-teams API (`modules/api`) and the EE team
 * settings save call it; the limit rows they touch are core team data, not a licensed feature.
 */
export const deleteTeamDashboardLimitsInWorkspaces = async (
  tx: Prisma.TransactionClient,
  teamId: string,
  workspaceIds: readonly string[]
): Promise<void> => {
  if (workspaceIds.length === 0) return;
  await tx.teamDashboard.deleteMany({
    where: { teamId, dashboard: { workspaceId: { in: [...workspaceIds] } } },
  });
};
