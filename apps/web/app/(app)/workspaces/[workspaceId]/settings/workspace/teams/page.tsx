import { WorkspaceTeams } from "@/modules/ee/teams/workspace-teams/page";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = workspaceFeatureMetadata("rbac", "common.team_access");

export default WorkspaceTeams;
