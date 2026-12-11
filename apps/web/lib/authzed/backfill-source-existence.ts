import "server-only";
import { prisma } from "@formbricks/database";
import type { TAuthzedSourceRef } from "./backfill-diff";
import { inChunks } from "./backfill-source-batches";
import { AUTHZED_PROJECTED_USER, AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";
import { readKnowledgeGraphProjectionReferences } from "./knowledge-graph";
import { findMissingKnowledgeGraphCredentialRefs } from "./knowledge-graph-api-key-source";
import { findMissingKnowledgeGraphMcpRefs } from "./knowledge-graph-mcp-source";

const byKind = <TKind extends TAuthzedSourceRef["kind"]>(
  refs: ReadonlyArray<TAuthzedSourceRef>,
  kind: TKind
): ReadonlyArray<Extract<TAuthzedSourceRef, { kind: TKind }>> =>
  refs.filter((ref): ref is Extract<TAuthzedSourceRef, { kind: TKind }> => ref.kind === kind);

const pairKey = (first: string, second: string): string => `${first.length}:${first}${second}`;

/** Of the kits the refs name, those PostgreSQL holds (ADR-0068). */
const readExistingBrandKitIds = async (
  refs: ReadonlyArray<Extract<TAuthzedSourceRef, { kind: "brandKit" }>>
): Promise<ReadonlySet<string>> => {
  if (refs.length === 0) return new Set();
  const kits = await prisma.brandKit.findMany({
    where: { id: { in: refs.map(({ brandKitId }) => brandKitId) } },
    select: { id: true },
  });
  return new Set(kits.map(({ id }) => id));
};

/**
 * Of the supplied source records, report those PostgreSQL does not hold.
 *
 * One batched query per record kind, so the cost is bounded by the number of kinds rather than by the
 * number of records. A query failure propagates untouched — see the note on this module: treating a
 * failure as absence is the one mistake that turns this tooling destructive.
 */
export const findMissingSourceRefs = async (
  refs: ReadonlyArray<TAuthzedSourceRef>
): Promise<ReadonlyArray<TAuthzedSourceRef>> => {
  // Chunked for the same reason reconciler targets are: the composite-key kinds contribute two bind
  // parameters per record, so an unchunked list would approach PostgreSQL's parameter ceiling and give
  // the planner an `OR` list it cannot use an index for. One query per kind *per chunk* still keeps the
  // cost proportional to the number of kinds rather than the number of records.
  if (refs.length > AUTHZED_TARGET_CHUNK_SIZE) {
    return inChunks(refs, findMissingSourceRefs);
  }

  const missingCredentialRefs = new Set([
    ...(await findMissingKnowledgeGraphCredentialRefs([
      ...byKind(refs, "knowledgeGraphApiKeyGrant"),
      ...byKind(refs, "knowledgeGraphApiKeyOrganization"),
    ])),
    ...(await findMissingKnowledgeGraphMcpRefs([
      ...byKind(refs, "knowledgeGraphMcpGrant"),
      ...byKind(refs, "knowledgeGraphMcpOrganization"),
    ])),
  ]);
  const graphRefs = byKind(refs, "knowledgeGraph");
  const graphOrganizationRefs = byKind(refs, "knowledgeGraphOrganization");
  const apiKeyRefs = byKind(refs, "apiKey");
  const membershipRefs = byKind(refs, "membership");
  const teamRefs = byKind(refs, "team");
  const teamMembershipRefs = byKind(refs, "teamMembership");
  const workspaceRefs = byKind(refs, "workspace");
  const workspaceTeamGrantRefs = byKind(refs, "workspaceTeamGrant");
  const apiKeyWorkspaceGrantRefs = byKind(refs, "apiKeyWorkspaceGrant");
  const feedbackDirectoryRefs = byKind(refs, "feedbackDirectory");
  const feedbackDirectoryAssignmentRefs = byKind(refs, "feedbackDirectoryAssignment");
  const surveyRefs = byKind(refs, "survey");
  const dashboardRefs = byKind(refs, "dashboard");
  const dashboardPageRefs = byKind(refs, "dashboardPage");
  const brandKitRefs = byKind(refs, "brandKit");
  const mcpGrantSelectionRefs = byKind(refs, "mcpGrantSelection");
  const mcpGrantOrganizationRefs = mcpGrantSelectionRefs.filter(
    ({ resourceType }) => resourceType === "organization"
  );
  const mcpGrantWorkspaceRefs = mcpGrantSelectionRefs.filter(
    ({ resourceType }) => resourceType === "workspace"
  );

  const [
    apiKeys,
    memberships,
    teams,
    teamMemberships,
    workspaces,
    workspaceTeams,
    apiKeyWorkspaces,
    feedbackDirectories,
    feedbackDirectoryAssignments,
    surveys,
    mcpGrantOrganizations,
    mcpGrantWorkspaces,
    dashboards,
    dashboardPages,
    graphReferences,
    brandKits,
  ] = await Promise.all([
    apiKeyRefs.length === 0
      ? []
      : prisma.apiKey.findMany({
          where: { id: { in: apiKeyRefs.map(({ apiKeyId }) => apiKeyId) } },
          select: { id: true },
        }),
    membershipRefs.length === 0
      ? []
      : prisma.membership.findMany({
          where: {
            OR: membershipRefs.map(({ organizationId, userId }) => ({ organizationId, userId })),
            // A deactivated user's relationship has no source, so a pruning run removes it.
            user: AUTHZED_PROJECTED_USER,
          },
          select: { organizationId: true, userId: true },
        }),
    teamRefs.length === 0
      ? []
      : prisma.team.findMany({
          where: { id: { in: teamRefs.map(({ teamId }) => teamId) } },
          select: { id: true },
        }),
    teamMembershipRefs.length === 0
      ? []
      : prisma.teamUser.findMany({
          where: {
            OR: teamMembershipRefs.map(({ teamId, userId }) => ({ teamId, userId })),
            user: AUTHZED_PROJECTED_USER,
          },
          select: { teamId: true, userId: true },
        }),
    workspaceRefs.length === 0
      ? []
      : prisma.workspace.findMany({
          where: { id: { in: workspaceRefs.map(({ workspaceId }) => workspaceId) } },
          select: { id: true },
        }),
    workspaceTeamGrantRefs.length === 0
      ? []
      : prisma.workspaceTeam.findMany({
          where: {
            OR: workspaceTeamGrantRefs.map(({ teamId, workspaceId }) => ({ teamId, workspaceId })),
          },
          select: { teamId: true, workspaceId: true },
        }),
    apiKeyWorkspaceGrantRefs.length === 0
      ? []
      : prisma.apiKeyWorkspace.findMany({
          where: {
            OR: apiKeyWorkspaceGrantRefs.map(({ apiKeyId, workspaceId }) => ({ apiKeyId, workspaceId })),
          },
          select: { apiKeyId: true, workspaceId: true },
        }),
    feedbackDirectoryRefs.length === 0
      ? []
      : prisma.feedbackDirectory.findMany({
          where: { id: { in: feedbackDirectoryRefs.map(({ feedbackDirectoryId }) => feedbackDirectoryId) } },
          select: { id: true },
        }),
    feedbackDirectoryAssignmentRefs.length === 0
      ? []
      : prisma.feedbackDirectoryWorkspace.findMany({
          where: {
            feedbackDirectory: { isArchived: false },
            OR: feedbackDirectoryAssignmentRefs.flatMap(({ feedbackDirectoryId, workspaceId }) => [
              ...(feedbackDirectoryId === undefined ? [] : [{ feedbackDirectoryId }]),
              ...(workspaceId === undefined ? [] : [{ workspaceId }]),
            ]),
          },
          select: { feedbackDirectoryId: true, workspaceId: true },
        }),
    surveyRefs.length === 0
      ? []
      : prisma.survey.findMany({
          where: { id: { in: surveyRefs.map(({ surveyId }) => surveyId) } },
          select: { id: true },
        }),
    // A selection row only sources its relationship while its grant's access selects that kind.
    mcpGrantOrganizationRefs.length === 0
      ? []
      : prisma.mcpGrantOrganization.findMany({
          where: {
            grant: { access: "organizations" },
            OR: mcpGrantOrganizationRefs.map(({ grantId, resourceId }) => ({
              grantId,
              organizationId: resourceId,
            })),
          },
          select: { grantId: true, organizationId: true },
        }),
    mcpGrantWorkspaceRefs.length === 0
      ? []
      : prisma.mcpGrantWorkspace.findMany({
          where: {
            grant: { access: "workspaces" },
            OR: mcpGrantWorkspaceRefs.map(({ grantId, resourceId }) => ({
              grantId,
              workspaceId: resourceId,
            })),
          },
          select: { grantId: true, workspaceId: true },
        }),
    dashboardRefs.length === 0
      ? []
      : prisma.dashboard.findMany({
          where: { id: { in: dashboardRefs.map(({ dashboardId }) => dashboardId) } },
          select: { id: true },
        }),
    dashboardPageRefs.length === 0
      ? []
      : prisma.dashboardPage.findMany({
          where: { id: { in: dashboardPageRefs.map(({ pageId }) => pageId) } },
          select: { id: true },
        }),
    readKnowledgeGraphProjectionReferences(
      graphRefs.map(({ graphId }) => graphId),
      graphOrganizationRefs.map(({ organizationId }) => organizationId)
    ),
    readExistingBrandKitIds(brandKitRefs),
  ]);

  const existingGraphIds = new Set(graphReferences.graphs.map(({ id }) => id));
  const existingGraphOrganizationIds = new Set(graphReferences.organizationIds);
  const existingApiKeyIds = new Set(apiKeys.map(({ id }) => id));
  const existingTeamIds = new Set(teams.map(({ id }) => id));
  const existingWorkspaceIds = new Set(workspaces.map(({ id }) => id));
  const existingMemberships = new Set(
    memberships.map(({ organizationId, userId }) => pairKey(organizationId, userId))
  );
  const existingTeamMemberships = new Set(
    teamMemberships.map(({ teamId, userId }) => pairKey(teamId, userId))
  );
  const existingWorkspaceTeams = new Set(
    workspaceTeams.map(({ teamId, workspaceId }) => pairKey(workspaceId, teamId))
  );
  const existingApiKeyWorkspaces = new Set(
    apiKeyWorkspaces.map(({ apiKeyId, workspaceId }) => pairKey(apiKeyId, workspaceId))
  );
  const existingFeedbackDirectoryIds = new Set(feedbackDirectories.map(({ id }) => id));
  const existingSurveyIds = new Set(surveys.map(({ id }) => id));
  const existingDashboardIds = new Set(dashboards.map(({ id }) => id));
  const existingDashboardPageIds = new Set(dashboardPages.map(({ id }) => id));
  const existingBrandKitIds = brandKits;
  const existingMcpGrantSelections = new Set([
    ...mcpGrantOrganizations.map(({ grantId, organizationId }) =>
      pairKey(grantId, `organization:${organizationId}`)
    ),
    ...mcpGrantWorkspaces.map(({ grantId, workspaceId }) => pairKey(grantId, `workspace:${workspaceId}`)),
  ]);
  const existingFeedbackDirectoryAssignments = new Set(
    feedbackDirectoryAssignments.map(({ feedbackDirectoryId, workspaceId }) =>
      getFeedbackDirectoryAssignmentObjectId(feedbackDirectoryId, workspaceId)
    )
  );

  const isPresent = (ref: TAuthzedSourceRef): boolean => {
    switch (ref.kind) {
      case "knowledgeGraphApiKeyGrant":
      case "knowledgeGraphApiKeyOrganization":
      case "knowledgeGraphMcpGrant":
      case "knowledgeGraphMcpOrganization":
        return !missingCredentialRefs.has(ref);
      case "knowledgeGraph":
        return existingGraphIds.has(ref.graphId);
      case "knowledgeGraphOrganization":
        return existingGraphOrganizationIds.has(ref.organizationId);
      case "apiKey":
        return existingApiKeyIds.has(ref.apiKeyId);
      case "apiKeyWorkspaceGrant":
        return existingApiKeyWorkspaces.has(pairKey(ref.apiKeyId, ref.workspaceId));
      case "brandKit":
        return existingBrandKitIds.has(ref.brandKitId);
      case "dashboard":
        return existingDashboardIds.has(ref.dashboardId);
      case "dashboardPage":
        return existingDashboardPageIds.has(ref.pageId);
      case "feedbackDirectory":
        return existingFeedbackDirectoryIds.has(ref.feedbackDirectoryId);
      case "feedbackDirectoryAssignment":
        return existingFeedbackDirectoryAssignments.has(ref.assignmentId);
      case "mcpGrantSelection":
        return existingMcpGrantSelections.has(pairKey(ref.grantId, `${ref.resourceType}:${ref.resourceId}`));
      case "membership":
        return existingMemberships.has(pairKey(ref.organizationId, ref.userId));
      case "survey":
        return existingSurveyIds.has(ref.surveyId);
      case "team":
        return existingTeamIds.has(ref.teamId);
      case "teamMembership":
        return existingTeamMemberships.has(pairKey(ref.teamId, ref.userId));
      case "workspace":
        return existingWorkspaceIds.has(ref.workspaceId);
      case "workspaceTeamGrant":
        return existingWorkspaceTeams.has(pairKey(ref.workspaceId, ref.teamId));
    }
  };

  return refs.filter((ref) => !isPresent(ref));
};
