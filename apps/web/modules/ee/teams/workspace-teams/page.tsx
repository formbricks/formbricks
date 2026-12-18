import { notFound } from "next/navigation";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getHiddenSettingsItems } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { getTranslate } from "@/lingodotdev/server";
import { AccessView } from "@/modules/ee/teams/workspace-teams/components/access-view";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { getTeamsByWorkspaceId } from "./lib/team";

export const WorkspaceTeams = async (props: { readonly params: Promise<{ workspaceId: string }> }) => {
  const t = await getTranslate();
  const params = await props.params;

  const { workspace } = await getWorkspaceAuth(params.workspaceId);
  const featureAccess = await getFeatureAccessMap(workspace.organizationId);
  if (getHiddenSettingsItems(featureAccess).teams) notFound();

  const teams = await getTeamsByWorkspaceId(workspace.id);

  if (!teams) {
    throw new ResourceNotFoundError(t("common.teams"), null);
  }

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.team_access")} />
      <AccessView teams={teams} />
    </PageContentWrapper>
  );
};
