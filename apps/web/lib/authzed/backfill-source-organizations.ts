import "server-only";
import { prisma } from "@formbricks/database";
import {
  getApiKeyRelationships,
  getFeedbackDirectorySource,
  partitionByOrganization,
  readMcpGrantWorkspaceSelections,
  toApiKeyWorkspaceTarget,
  toMcpGrantSelectionRelationship,
  toWorkspaceTeamTarget,
} from "./backfill-source-targets";
import {
  type TAuthzedMcpGrantSelectionTarget,
  type TAuthzedOrganizationSource,
} from "./backfill-source-types";
import { expectedBrandKitRelationships } from "./brand-kit-relationships";
import { readBrandKitProjectionRows } from "./brand-kit-source";
import type { TAuthzedRelationship } from "./client";
import { AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE, AUTHZED_PROJECTED_USER } from "./constants";
import {
  expectedDashboardPageRelationships,
  expectedDashboardRelationships,
  teamDashboardLimitedRelationship,
} from "./dashboard-relationships";
import {
  readDashboardLimitedTeamIds,
  readDashboardPageProjectionRows,
  readDashboardProjectionRows,
} from "./dashboard-source";
import { readKnowledgeGraphOrganizationSource } from "./knowledge-graph";
import {
  ORGANIZATION_RELATIONS,
  TEAM_RELATIONS,
  WORKSPACE_API_KEY_RELATIONS,
  WORKSPACE_TEAM_RELATIONS,
} from "./relationship-map";
import { workspaceTeamObjectRelationship } from "./workspace-team-object";

/**
 * One keyset page of organization IDs.
 *
 * Keyset rather than offset so the sweep is stable while organizations are created and deleted, and so
 * an interrupted run resumes from the last ID it reported instead of restarting.
 */
export const readOrganizationIdPage = async (
  page: Readonly<{ afterOrganizationId?: string; limit?: number }> = {}
): Promise<ReadonlyArray<string>> => {
  const organizations = await prisma.organization.findMany({
    where: page.afterOrganizationId ? { id: { gt: page.afterOrganizationId } } : undefined,
    select: { id: true },
    orderBy: { id: "asc" },
    take: page.limit ?? AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
  });

  return organizations.map(({ id }) => id);
};

export const organizationExists = async (organizationId: string): Promise<boolean> =>
  (await prisma.organization.count({ where: { id: organizationId } })) > 0;

/** Enumerate every authorization-relevant record owned by one organization. */
export const readOrganizationSource = async (organizationId: string): Promise<TAuthzedOrganizationSource> => {
  const [
    memberships,
    teams,
    workspaces,
    apiKeys,
    teamMemberships,
    workspaceTeams,
    apiKeyWorkspaces,
    feedbackDirectories,
    mcpGrantOrganizationSelections,
    mcpGrantWorkspaceSelections,
    dashboards,
    dashboardPages,
    knowledgeGraphs,
    brandKits,
  ] = await Promise.all([
    prisma.membership.findMany({
      where: { organizationId, user: AUTHZED_PROJECTED_USER },
      select: { role: true, userId: true },
      orderBy: { userId: "asc" },
    }),
    prisma.team.findMany({
      where: { organizationId },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
    }),
    prisma.workspace.findMany({
      where: { organizationId },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
    }),
    prisma.apiKey.findMany({
      where: { organizationId },
      select: { id: true, organizationAccess: true, organizationId: true },
      orderBy: { id: "asc" },
    }),
    prisma.teamUser.findMany({
      where: { team: { organizationId }, user: AUTHZED_PROJECTED_USER },
      select: { role: true, teamId: true, userId: true },
      orderBy: [{ teamId: "asc" }, { userId: "asc" }],
    }),
    prisma.workspaceTeam.findMany({
      where: { workspace: { organizationId } },
      // The team's organization is read so a cross-organization grant can be detected rather than
      // silently projected as if the unit were closed.
      select: {
        permission: true,
        team: { select: { organizationId: true } },
        teamId: true,
        workspaceId: true,
      },
      orderBy: [{ workspaceId: "asc" }, { teamId: "asc" }],
    }),
    prisma.apiKeyWorkspace.findMany({
      where: { apiKey: { organizationId } },
      // Keyed off the *key's* organization, so the workspace's is read to detect a grant that crosses
      // organizations — the same check `workspaceTeam` above performs, and for the same reason.
      select: {
        apiKeyId: true,
        permission: true,
        workspace: { select: { organizationId: true } },
        workspaceId: true,
      },
      orderBy: [{ apiKeyId: "asc" }, { workspaceId: "asc" }],
    }),
    prisma.feedbackDirectory.findMany({
      where: { organizationId },
      select: {
        id: true,
        isArchived: true,
        organizationId: true,
        workspaces: {
          select: { workspace: { select: { organizationId: true } }, workspaceId: true },
          orderBy: { workspaceId: "asc" },
        },
      },
      orderBy: { id: "asc" },
    }),
    prisma.mcpGrantOrganization.findMany({
      where: { organizationId, grant: { access: "organizations" } },
      select: { grantId: true },
      orderBy: { grantId: "asc" },
    }),
    readMcpGrantWorkspaceSelections({ workspace: { organizationId } }),
    readDashboardProjectionRows({ workspace: { organizationId } }),
    readDashboardPageProjectionRows({ dashboard: { workspace: { organizationId } } }),
    readKnowledgeGraphOrganizationSource(organizationId),
    readBrandKitProjectionRows({ organizationId }),
  ]);
  const dashboardLimitedTeamIds = await readDashboardLimitedTeamIds(teams.map(({ id }) => id));

  const mcpGrantSelections: TAuthzedMcpGrantSelectionTarget[] = [
    ...mcpGrantOrganizationSelections.map(({ grantId }) => ({
      grantId,
      resourceId: organizationId,
      resourceType: "organization" as const,
    })),
    ...mcpGrantWorkspaceSelections,
  ];

  const teamGrants = partitionByOrganization(
    workspaceTeams,
    organizationId,
    (grant) => grant.team.organizationId
  );
  // A grant whose workspace belongs to another organization is unreachable from this one: the
  // observation only reads workspaces this organization owns, so an expected relationship naming a
  // foreign workspace could never be seen and the unit would report drift that no run can converge.
  // Excluded from the targets for the same reason as the workspace-team case — never projected, never
  // pruned, only reported.
  const keyGrants = partitionByOrganization(
    apiKeyWorkspaces,
    organizationId,
    (grant) => grant.workspace.organizationId
  );
  const directorySource = getFeedbackDirectorySource(feedbackDirectories, organizationId);

  const expectedRelationships: TAuthzedRelationship[] = [
    ...memberships.map(({ role, userId }) => ({
      relation: ORGANIZATION_RELATIONS[role],
      resource: { objectId: organizationId, objectType: "organization" },
      subject: { objectId: userId, objectType: "user" },
    })),
    ...teams.map(({ id, organizationId: teamOrganizationId }) => ({
      relation: "organization",
      resource: { objectId: id, objectType: "team" },
      subject: { objectId: teamOrganizationId, objectType: "organization" },
    })),
    ...teams
      .filter(({ id }) => dashboardLimitedTeamIds.has(id))
      .map(({ id }) => teamDashboardLimitedRelationship(id)),
    ...teamMemberships.map(({ role, teamId, userId }) => ({
      relation: TEAM_RELATIONS[role],
      resource: { objectId: teamId, objectType: "team" },
      subject: { objectId: userId, objectType: "user" },
    })),
    ...workspaces.map(({ id, organizationId: workspaceOrganizationId }) => ({
      relation: "organization",
      resource: { objectId: id, objectType: "workspace" },
      subject: { objectId: workspaceOrganizationId, objectType: "organization" },
    })),
    ...teamGrants.valid.map(({ permission, teamId, workspaceId }) => ({
      relation: WORKSPACE_TEAM_RELATIONS[permission],
      resource: { objectId: workspaceId, objectType: "workspace" },
      subject: { objectId: teamId, objectType: "team", relation: "member" },
    })),
    ...teamGrants.valid.map((grant) => workspaceTeamObjectRelationship(grant, grant.permission)),
    ...apiKeys.flatMap(getApiKeyRelationships),
    ...keyGrants.valid.map(({ apiKeyId, permission, workspaceId }) => ({
      relation: WORKSPACE_API_KEY_RELATIONS[permission],
      resource: { objectId: workspaceId, objectType: "workspace" },
      subject: { objectId: apiKeyId, objectType: "api_key" },
    })),
    ...directorySource.relationships,
    ...mcpGrantSelections.map(toMcpGrantSelectionRelationship),
    ...dashboards.flatMap(expectedDashboardRelationships),
    ...dashboardPages.flatMap(expectedDashboardPageRelationships),
    ...knowledgeGraphs.expectedRelationships,
    ...brandKits.flatMap(expectedBrandKitRelationships),
  ];

  return {
    knowledgeGraphIds: knowledgeGraphs.graphIds,
    knowledgeGraphOrganizationIds: knowledgeGraphs.organizationIds,
    apiKeyIds: apiKeys.map(({ id }) => id),
    apiKeyWorkspaceGrants: keyGrants.valid.map(toApiKeyWorkspaceTarget),
    brandKitIds: brandKits.map(({ id }) => id),
    dashboardIds: dashboards.map(({ id }) => id),
    dashboardPageIds: dashboardPages.map(({ id }) => id),
    expectedRelationships,
    feedbackDirectoryAssignments: directorySource.assignments,
    feedbackDirectoryIds: feedbackDirectories.map(({ id }) => id),
    invalidApiKeyWorkspaceGrants: keyGrants.invalid.map(toApiKeyWorkspaceTarget),
    invalidFeedbackDirectoryAssignments: directorySource.invalidAssignments,
    invalidWorkspaceTeamGrants: teamGrants.invalid.map(toWorkspaceTeamTarget),
    mcpGrantSelections,
    memberships: memberships.map(({ userId }) => ({ organizationId, userId })),
    teamIds: teams.map(({ id }) => id),
    teamMemberships: teamMemberships.map(({ teamId, userId }) => ({ teamId, userId })),
    workspaceIds: workspaces.map(({ id }) => id),
    workspaceTeamGrants: teamGrants.valid.map(toWorkspaceTeamTarget),
  };
};
