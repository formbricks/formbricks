import { SETTINGS_ITEM_FEATURES } from "@/app/(app)/workspaces/[workspaceId]/lib/settings-sections";
import { WorkspaceTeams } from "@/modules/ee/teams/workspace-teams/page";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = workspaceFeatureMetadata(SETTINGS_ITEM_FEATURES.teams, "common.team_access");

export default WorkspaceTeams;
