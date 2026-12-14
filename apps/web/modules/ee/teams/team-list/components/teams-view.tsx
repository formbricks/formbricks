import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TOrganizationRole } from "@formbricks/types/memberships";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { getTranslate } from "@/lingodotdev/server";
import { getIsDashboardViewerRoleEnabled } from "@/modules/ee/license-check/lib/utils";
import { TeamsTable } from "@/modules/ee/teams/team-list/components/teams-table";
import { getTeams } from "@/modules/ee/teams/team-list/lib/team";
import { getWorkspacesByOrganizationId } from "@/modules/ee/teams/team-list/lib/workspace";
import { getMembersByOrganizationId } from "@/modules/organization/settings/teams/lib/membership";

interface TeamsViewProps {
  readonly organizationId: string;
  readonly membershipRole?: TOrganizationRole;
  readonly currentUserId: string;
}

export const TeamsView = async ({ organizationId, membershipRole, currentUserId }: TeamsViewProps) => {
  const t = await getTranslate();

  const [teams, orgMembers, orgWorkspaces, isDashboardAccessEnabled] = await Promise.all([
    getTeams(currentUserId, organizationId),
    getMembersByOrganizationId(organizationId),
    getWorkspacesByOrganizationId(organizationId),
    getIsDashboardViewerRoleEnabled(organizationId),
  ]);

  if (!teams) {
    throw new ResourceNotFoundError(t("common.teams"), null);
  }

  return (
    <SettingsCard
      title={t("workspace.settings.teams.teams")}
      description={t("workspace.settings.teams.teams_description")}
      // The table runs edge to edge.
      bodyVariant="flush">
      <TeamsTable
        teams={teams}
        membershipRole={membershipRole}
        organizationId={organizationId}
        orgMembers={orgMembers}
        orgWorkspaces={orgWorkspaces}
        currentUserId={currentUserId}
        isDashboardAccessEnabled={isDashboardAccessEnabled}
      />
    </SettingsCard>
  );
};
