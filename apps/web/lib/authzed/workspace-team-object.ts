import "server-only";
import type { WorkspaceTeamPermission } from "@formbricks/database/prisma";
import type { TAuthzedRelationship } from "./client";
import { WORKSPACE_TEAM_OBJECT_RELATIONS } from "./relationship-map";

export const WORKSPACE_TEAM_OBJECT_TYPE = "workspace_team";

export type TWorkspaceTeamPair = Readonly<{ teamId: string; workspaceId: string }>;

/**
 * The SpiceDB object of one team's access to one workspace (ADR-0113). Readable both ways, unlike the
 * hashed feedback directory assignment, so the audit can name the grant an observed object stands for.
 */
export const getWorkspaceTeamObjectId = ({ teamId, workspaceId }: TWorkspaceTeamPair): string =>
  `${workspaceId}/${teamId}`;

/** The pair an object ID names, or `null` when it isn't one this app writes. */
export const parseWorkspaceTeamObjectId = (objectId: string): TWorkspaceTeamPair | null => {
  const [workspaceId, teamId, ...rest] = objectId.split("/");
  return workspaceId && teamId && rest.length === 0 ? { teamId, workspaceId } : null;
};

export const workspaceTeamObjectRelationship = (
  pair: TWorkspaceTeamPair,
  permission: WorkspaceTeamPermission
): TAuthzedRelationship => ({
  relation: WORKSPACE_TEAM_OBJECT_RELATIONS[permission],
  resource: { objectId: getWorkspaceTeamObjectId(pair), objectType: WORKSPACE_TEAM_OBJECT_TYPE },
  subject: { objectId: pair.teamId, objectType: "team", relation: "member" },
});
