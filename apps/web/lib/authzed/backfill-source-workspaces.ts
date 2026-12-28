import "server-only";
import { prisma } from "@formbricks/database";
import {
  partitionByOrganization,
  readMcpGrantWorkspaceSelections,
  toApiKeyWorkspaceTarget,
  toMcpGrantSelectionRelationship,
  toWorkspaceTeamTarget,
} from "./backfill-source-targets";
import { type TAuthzedWorkspaceSource } from "./backfill-source-types";
import type { TAuthzedRelationship } from "./client";
import {
  expectedDashboardPageRelationships,
  expectedDashboardRelationships,
} from "./dashboard-relationships";
import { readDashboardPageProjectionRows, readDashboardProjectionRows } from "./dashboard-source";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import { WORKSPACE_API_KEY_RELATIONS, WORKSPACE_TEAM_RELATIONS } from "./relationship-map";
import { expectedSurveyRelationships, surveyProjectionSelect } from "./survey-relationships";
import { workspaceTeamObjectRelationship } from "./workspace-team-object";

/**
 * Enumerate the authorization-relevant records attached to one workspace.
 *
 * A narrower unit than the organization, for repairing a single workspace's grants without touching the
 * rest of the tenant.
 *
 * Deliberately does **not** require the workspace to exist. A workspace whose row is already gone is
 * the case most worth repairing — its relationships are exactly what should be removed — and an
 * organization ID is not needed to reach them, because the caller supplies the workspace ID directly.
 */
export const readWorkspaceSource = async (workspaceId: string): Promise<TAuthzedWorkspaceSource> => {
  const [
    workspace,
    workspaceTeams,
    apiKeyWorkspaces,
    directoryAssignments,
    surveys,
    mcpGrantSelections,
    dashboards,
    dashboardPages,
  ] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { organizationId: true } }),
    prisma.workspaceTeam.findMany({
      where: { workspaceId },
      // The principal's organization is read so a cross-organization grant can be partitioned out
      // rather than projected, matching what the organization scope already does.
      select: {
        permission: true,
        team: { select: { organizationId: true } },
        teamId: true,
        workspaceId: true,
      },
      orderBy: { teamId: "asc" },
    }),
    prisma.apiKeyWorkspace.findMany({
      where: { workspaceId },
      select: {
        apiKey: { select: { organizationId: true } },
        apiKeyId: true,
        permission: true,
        workspaceId: true,
      },
      orderBy: { apiKeyId: "asc" },
    }),
    prisma.feedbackDirectoryWorkspace.findMany({
      where: { workspaceId },
      select: {
        feedbackDirectory: { select: { isArchived: true, organizationId: true } },
        feedbackDirectoryId: true,
        workspaceId: true,
      },
      orderBy: { feedbackDirectoryId: "asc" },
    }),
    prisma.survey.findMany({
      where: { workspaceId },
      select: surveyProjectionSelect,
      orderBy: { id: "asc" },
    }),
    readMcpGrantWorkspaceSelections({ workspaceId }),
    readDashboardProjectionRows({ workspaceId }),
    readDashboardPageProjectionRows({ dashboard: { workspaceId } }),
  ]);

  const organizationId = workspace?.organizationId ?? null;

  // Only decidable when the workspace still has a row. With no row there is no organization to compare
  // against, and its grants are stale by construction — the prune path is what deals with them.
  const teamGrants = partitionByOrganization(
    workspaceTeams,
    organizationId,
    (grant) => grant.team.organizationId
  );
  const keyGrants = partitionByOrganization(
    apiKeyWorkspaces,
    organizationId,
    (grant) => grant.apiKey.organizationId
  );
  const directoryGrants = partitionByOrganization(
    directoryAssignments,
    organizationId,
    (grant) => grant.feedbackDirectory.organizationId
  );

  const expectedRelationships: TAuthzedRelationship[] = [];
  if (organizationId !== null) {
    expectedRelationships.push({
      relation: "organization",
      resource: { objectId: workspaceId, objectType: "workspace" },
      subject: { objectId: organizationId, objectType: "organization" },
    });
  }
  for (const grant of teamGrants.valid) {
    expectedRelationships.push(
      {
        relation: WORKSPACE_TEAM_RELATIONS[grant.permission],
        resource: { objectId: workspaceId, objectType: "workspace" },
        subject: { objectId: grant.teamId, objectType: "team", relation: "member" },
      },
      workspaceTeamObjectRelationship(grant, grant.permission)
    );
  }
  for (const grant of keyGrants.valid) {
    expectedRelationships.push({
      relation: WORKSPACE_API_KEY_RELATIONS[grant.permission],
      resource: { objectId: workspaceId, objectType: "workspace" },
      subject: { objectId: grant.apiKeyId, objectType: "api_key" },
    });
  }
  const feedbackDirectoryAssignments = directoryGrants.valid.map(({ feedbackDirectoryId }) => ({
    feedbackDirectoryId,
    workspaceId,
  }));
  for (const grant of directoryGrants.valid) {
    if (grant.feedbackDirectory.isArchived) {
      continue;
    }
    const assignment = { feedbackDirectoryId: grant.feedbackDirectoryId, workspaceId };
    const assignmentId = getFeedbackDirectoryAssignmentObjectId(
      assignment.feedbackDirectoryId,
      assignment.workspaceId
    );
    expectedRelationships.push(
      {
        relation: "assignment",
        resource: { objectId: assignment.feedbackDirectoryId, objectType: "feedback_directory" },
        subject: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
      },
      {
        relation: "directory",
        resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
        subject: { objectId: assignment.feedbackDirectoryId, objectType: "feedback_directory" },
      },
      {
        relation: "workspace",
        resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
        subject: { objectId: assignment.workspaceId, objectType: "workspace" },
      }
    );
  }

  if (organizationId !== null) {
    expectedRelationships.push(
      ...surveys.flatMap(expectedSurveyRelationships),
      ...mcpGrantSelections.map(toMcpGrantSelectionRelationship),
      ...dashboards.flatMap(expectedDashboardRelationships),
      ...dashboardPages.flatMap(expectedDashboardPageRelationships)
    );
  }

  return {
    apiKeyWorkspaceGrants: keyGrants.valid.map(toApiKeyWorkspaceTarget),
    dashboardIds: dashboards.map(({ id }) => id),
    dashboardPageIds: dashboardPages.map(({ id }) => id),
    expectedRelationships,
    feedbackDirectoryAssignments,
    invalidApiKeyWorkspaceGrants: keyGrants.invalid.map(toApiKeyWorkspaceTarget),
    invalidFeedbackDirectoryAssignments: directoryGrants.invalid.map(({ feedbackDirectoryId }) => ({
      feedbackDirectoryId,
      workspaceId,
    })),
    invalidWorkspaceTeamGrants: teamGrants.invalid.map(toWorkspaceTeamTarget),
    mcpGrantSelections: organizationId === null ? [] : mcpGrantSelections,
    organizationId,
    surveyIds: surveys.map(({ id }) => id),
    // Truthiness rather than `!== null`, so a row is required to claim existence rather than merely the
    // absence of one particular falsy value.
    workspaceExists: Boolean(workspace),
    workspaceTeamGrants: teamGrants.valid.map(toWorkspaceTeamTarget),
  };
};
