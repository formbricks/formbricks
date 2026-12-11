import "server-only";
import { type TAuthzedSourceRef } from "./backfill-diff";
import {
  type TAuthzedMcpGrantSelectionTarget,
  type TAuthzedOrganizationSource,
  type TAuthzedWorkspaceSource,
} from "./backfill-source";
import type { TAuthzedRelationship } from "./client";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";

const toMcpGrantSelectionRefs = (
  selections: ReadonlyArray<TAuthzedMcpGrantSelectionTarget>
): ReadonlyArray<TAuthzedSourceRef> =>
  selections.map(
    ({ grantId, resourceId, resourceType }): TAuthzedSourceRef => ({
      grantId,
      kind: "mcpGrantSelection",
      resourceId,
      resourceType,
    })
  );

/** A source's dashboards and pages (ADR-0060), in the vocabulary an observation produces. */
const toDashboardSourceRefs = (
  source: Pick<TAuthzedOrganizationSource, "dashboardIds" | "dashboardPageIds">
): ReadonlyArray<TAuthzedSourceRef> => [
  ...source.dashboardIds.map((dashboardId): TAuthzedSourceRef => ({ dashboardId, kind: "dashboard" })),
  ...source.dashboardPageIds.map((pageId): TAuthzedSourceRef => ({ kind: "dashboardPage", pageId })),
];

/**
 * The source records an organization holds, in the same vocabulary an observation produces.
 *
 * Lets the two sides be compared with a set difference, which is what makes a dry run able to report the
 * PostgreSQL-to-SpiceDB direction at all.
 */
const expectedFeedbackDirectoryAssignmentIds = (
  expectedRelationships: ReadonlyArray<TAuthzedRelationship>
): ReadonlySet<string> =>
  new Set(
    expectedRelationships
      .filter(
        ({ relation, resource, subject }) =>
          relation === "assignment" &&
          resource.objectType === "feedback_directory" &&
          subject.objectType === "feedback_directory_assignment"
      )
      .map(({ subject }) => subject.objectId)
  );

export const toSourceRefs = (source: TAuthzedOrganizationSource): ReadonlyArray<TAuthzedSourceRef> => {
  const activeAssignmentIds = expectedFeedbackDirectoryAssignmentIds(source.expectedRelationships);
  const activeGraphIds = new Set(
    source.expectedRelationships
      .filter(
        ({ resource, relation }) => resource.objectType === "knowledge_graph" && relation === "organization"
      )
      .map(({ resource }) => resource.objectId)
  );

  return [
    ...source.knowledgeGraphIds
      .filter((id) => activeGraphIds.has(id))
      .map((graphId): TAuthzedSourceRef => ({ graphId, kind: "knowledgeGraph" })),
    ...source.knowledgeGraphOrganizationIds.map(
      (organizationId): TAuthzedSourceRef => ({ kind: "knowledgeGraphOrganization", organizationId })
    ),
    ...source.memberships.map(
      ({ organizationId, userId }): TAuthzedSourceRef => ({ kind: "membership", organizationId, userId })
    ),
    ...source.teamIds.map((teamId): TAuthzedSourceRef => ({ kind: "team", teamId })),
    ...source.teamMemberships.map(
      ({ teamId, userId }): TAuthzedSourceRef => ({ kind: "teamMembership", teamId, userId })
    ),
    ...source.workspaceIds.map((workspaceId): TAuthzedSourceRef => ({ kind: "workspace", workspaceId })),
    ...source.workspaceTeamGrants.map(
      ({ teamId, workspaceId }): TAuthzedSourceRef => ({ kind: "workspaceTeamGrant", teamId, workspaceId })
    ),
    ...source.apiKeyIds.map((apiKeyId): TAuthzedSourceRef => ({ apiKeyId, kind: "apiKey" })),
    ...source.apiKeyWorkspaceGrants.map(
      ({ apiKeyId, workspaceId }): TAuthzedSourceRef => ({
        apiKeyId,
        kind: "apiKeyWorkspaceGrant",
        workspaceId,
      })
    ),
    ...source.feedbackDirectoryIds.map(
      (feedbackDirectoryId): TAuthzedSourceRef => ({ feedbackDirectoryId, kind: "feedbackDirectory" })
    ),
    ...source.feedbackDirectoryAssignments.flatMap(
      ({ feedbackDirectoryId, workspaceId }): ReadonlyArray<TAuthzedSourceRef> => {
        const assignmentId = getFeedbackDirectoryAssignmentObjectId(feedbackDirectoryId, workspaceId);
        return activeAssignmentIds.has(assignmentId)
          ? [
              {
                assignmentId,
                feedbackDirectoryId,
                kind: "feedbackDirectoryAssignment",
                workspaceId,
              },
            ]
          : [];
      }
    ),
    ...toMcpGrantSelectionRefs(source.mcpGrantSelections),
    ...toDashboardSourceRefs(source),
    ...source.brandKitIds.map((brandKitId): TAuthzedSourceRef => ({ brandKitId, kind: "brandKit" })),
  ];
};

/** The source records a workspace's own relationships should cover, when its row still exists. */
export const toWorkspaceSourceRefs = (
  source: TAuthzedWorkspaceSource,
  workspaceId: string
): ReadonlyArray<TAuthzedSourceRef> => {
  if (!source.workspaceExists) {
    return [];
  }

  const activeAssignmentIds = expectedFeedbackDirectoryAssignmentIds(source.expectedRelationships);
  return [
    ...source.workspaceTeamGrants.map(
      ({ teamId, workspaceId: grantWorkspaceId }): TAuthzedSourceRef => ({
        kind: "workspaceTeamGrant",
        teamId,
        workspaceId: grantWorkspaceId,
      })
    ),
    ...source.apiKeyWorkspaceGrants.map(
      ({ apiKeyId, workspaceId: grantWorkspaceId }): TAuthzedSourceRef => ({
        apiKeyId,
        kind: "apiKeyWorkspaceGrant",
        workspaceId: grantWorkspaceId,
      })
    ),
    ...source.feedbackDirectoryAssignments.flatMap(
      ({ feedbackDirectoryId, workspaceId: assignmentWorkspaceId }): ReadonlyArray<TAuthzedSourceRef> => {
        const assignmentId = getFeedbackDirectoryAssignmentObjectId(
          feedbackDirectoryId,
          assignmentWorkspaceId
        );
        return activeAssignmentIds.has(assignmentId)
          ? [
              {
                assignmentId,
                feedbackDirectoryId,
                kind: "feedbackDirectoryAssignment",
                workspaceId: assignmentWorkspaceId,
              },
            ]
          : [];
      }
    ),
    ...source.surveyIds.map((surveyId): TAuthzedSourceRef => ({ kind: "survey", surveyId })),
    ...toMcpGrantSelectionRefs(source.mcpGrantSelections),
    ...toDashboardSourceRefs(source),
    { kind: "workspace", workspaceId },
  ];
};
