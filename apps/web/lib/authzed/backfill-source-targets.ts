import "server-only";
import { prisma } from "@formbricks/database";
import {
  type TAuthzedApiKeyWorkspaceTarget,
  type TAuthzedFeedbackDirectoryAssignmentTarget,
  type TAuthzedMcpGrantSelectionTarget,
  type TAuthzedWorkspaceTeamTarget,
  type TOrganizationApiKeyWorkspaceGrant,
  type TOrganizationFeedbackDirectory,
  type TOrganizationWorkspaceTeamGrant,
} from "./backfill-source-types";
import type { TAuthzedRelationship } from "./client";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import {
  MCP_GRANT_RELATION,
  MCP_GRANT_SUBJECT_TYPE,
  listOrganizationAccessRelations,
  normalizeOrganizationAccess,
} from "./relationship-map";

export const partitionByOrganization = <TGrant>(
  grants: ReadonlyArray<TGrant>,
  organizationId: string | null,
  getOrganizationId: (grant: TGrant) => string
): Readonly<{ invalid: TGrant[]; valid: TGrant[] }> => {
  if (organizationId === null) {
    return { invalid: [], valid: [...grants] };
  }

  const valid: TGrant[] = [];
  const invalid: TGrant[] = [];
  for (const grant of grants) {
    (getOrganizationId(grant) === organizationId ? valid : invalid).push(grant);
  }

  return { invalid, valid };
};

export const toWorkspaceTeamTarget = ({
  teamId,
  workspaceId,
}: Pick<TOrganizationWorkspaceTeamGrant, "teamId" | "workspaceId">): TAuthzedWorkspaceTeamTarget => ({
  teamId,
  workspaceId,
});

export const toApiKeyWorkspaceTarget = ({
  apiKeyId,
  workspaceId,
}: Pick<TOrganizationApiKeyWorkspaceGrant, "apiKeyId" | "workspaceId">): TAuthzedApiKeyWorkspaceTarget => ({
  apiKeyId,
  workspaceId,
});

export const toMcpGrantSelectionRelationship = ({
  grantId,
  resourceId,
  resourceType,
}: TAuthzedMcpGrantSelectionTarget): TAuthzedRelationship => ({
  relation: MCP_GRANT_RELATION,
  resource: { objectId: resourceId, objectType: resourceType },
  subject: { objectId: grantId, objectType: MCP_GRANT_SUBJECT_TYPE },
});

/** The selection rows that project: only those of a grant whose access selects that kind. */
export const readMcpGrantWorkspaceSelections = async (
  where: Readonly<{ workspaceId: string } | { workspace: Readonly<{ organizationId: string }> }>
): Promise<TAuthzedMcpGrantSelectionTarget[]> =>
  (
    await prisma.mcpGrantWorkspace.findMany({
      where: { ...where, grant: { access: "workspaces" } },
      select: { grantId: true, workspaceId: true },
      orderBy: [{ workspaceId: "asc" }, { grantId: "asc" }],
    })
  ).map(({ grantId, workspaceId }) => ({ grantId, resourceId: workspaceId, resourceType: "workspace" }));

export const getApiKeyRelationships = (
  apiKey: Readonly<{ id: string; organizationAccess: unknown; organizationId: string }>
): ReadonlyArray<TAuthzedRelationship> => {
  const relationships: TAuthzedRelationship[] = [
    {
      relation: "organization",
      resource: { objectId: apiKey.id, objectType: "api_key" },
      subject: { objectId: apiKey.organizationId, objectType: "organization" },
    },
  ];
  for (const { relation, granted } of listOrganizationAccessRelations(
    normalizeOrganizationAccess(apiKey.organizationAccess)
  )) {
    if (granted) {
      relationships.push({
        relation,
        resource: { objectId: apiKey.organizationId, objectType: "organization" },
        subject: { objectId: apiKey.id, objectType: "api_key" },
      });
    }
  }

  return relationships;
};

export const getFeedbackDirectorySource = (
  directories: ReadonlyArray<TOrganizationFeedbackDirectory>,
  organizationId: string
): Readonly<{
  assignments: TAuthzedFeedbackDirectoryAssignmentTarget[];
  invalidAssignments: TAuthzedFeedbackDirectoryAssignmentTarget[];
  relationships: TAuthzedRelationship[];
}> => {
  const assignments: TAuthzedFeedbackDirectoryAssignmentTarget[] = [];
  const invalidAssignments: TAuthzedFeedbackDirectoryAssignmentTarget[] = [];
  const relationships: TAuthzedRelationship[] = [];

  for (const directory of directories) {
    relationships.push({
      relation: "organization",
      resource: { objectId: directory.id, objectType: "feedback_directory" },
      subject: { objectId: directory.organizationId, objectType: "organization" },
    });
    for (const workspace of directory.workspaces) {
      const target = { feedbackDirectoryId: directory.id, workspaceId: workspace.workspaceId };
      if (workspace.workspace.organizationId !== organizationId) {
        invalidAssignments.push(target);
        continue;
      }

      assignments.push(target);
      if (directory.isArchived) {
        continue;
      }

      const assignmentId = getFeedbackDirectoryAssignmentObjectId(directory.id, workspace.workspaceId);
      relationships.push(
        {
          relation: "assignment",
          resource: { objectId: directory.id, objectType: "feedback_directory" },
          subject: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
        },
        {
          relation: "directory",
          resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
          subject: { objectId: directory.id, objectType: "feedback_directory" },
        },
        {
          relation: "workspace",
          resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
          subject: { objectId: workspace.workspaceId, objectType: "workspace" },
        }
      );
    }
  }

  return { assignments, invalidAssignments, relationships };
};

export const surveyProjectionSelect = {
  id: true,
  ownerId: true,
  visibility: true,
  visibilityVersion: true,
  workspaceId: true,
} as const;
