import "server-only";
import { prisma } from "@formbricks/database";
import type { TAuthzedParentEdge } from "./backfill-diff";
import { inChunks } from "./backfill-source-batches";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";

/**
 * Of the observed parent edges, report those PostgreSQL contradicts.
 *
 * An edge is only correct when the resource exists *and* belongs to the organization the edge names. An
 * existence check alone cannot tell the difference, which is why this is separate — and it is the check
 * that catches a cross-tenant parent edge, where a resource is additionally attached to an organization
 * that does not own it and every owner and manager of that organization silently gains access.
 *
 * Errors propagate, for the same reason as everywhere else in this module: a failed lookup must never be
 * read as "PostgreSQL disagrees".
 */
export const findMismatchedParentEdges = async (
  edges: ReadonlyArray<TAuthzedParentEdge>
): Promise<ReadonlyArray<TAuthzedParentEdge>> => {
  if (edges.length > AUTHZED_TARGET_CHUNK_SIZE) {
    return inChunks(edges, findMismatchedParentEdges);
  }

  const idsFor = (childType: TAuthzedParentEdge["childType"]): ReadonlyArray<string> => [
    ...new Set(edges.filter((edge) => edge.childType === childType).map((edge) => edge.childId)),
  ];
  const graphIds = idsFor("knowledge_graph");
  const graphOrganizationIds = idsFor("knowledge_graph_organization");
  const teamIds = idsFor("team");
  const workspaceIds = idsFor("workspace");
  const apiKeyIds = idsFor("api_key");
  const feedbackDirectoryIds = idsFor("feedback_directory");
  const surveyIds = idsFor("survey");
  const dashboardIds = idsFor("dashboard");
  const dashboardPageIds = idsFor("dashboard_page");
  const brandKitIds = idsFor("brand_kit");

  const [
    teams,
    workspaces,
    apiKeys,
    feedbackDirectories,
    surveys,
    dashboards,
    dashboardPages,
    graphs,
    graphOrganizations,
    brandKits,
  ] = await Promise.all([
    teamIds.length === 0
      ? []
      : prisma.team.findMany({
          where: { id: { in: [...teamIds] } },
          select: { id: true, organizationId: true },
        }),
    workspaceIds.length === 0
      ? []
      : prisma.workspace.findMany({
          where: { id: { in: [...workspaceIds] } },
          select: { id: true, organizationId: true },
        }),
    apiKeyIds.length === 0
      ? []
      : prisma.apiKey.findMany({
          where: { id: { in: [...apiKeyIds] } },
          select: { id: true, organizationId: true },
        }),
    feedbackDirectoryIds.length === 0
      ? []
      : prisma.feedbackDirectory.findMany({
          where: { id: { in: [...feedbackDirectoryIds] } },
          select: { id: true, organizationId: true },
        }),
    surveyIds.length === 0
      ? []
      : prisma.survey.findMany({
          where: { id: { in: [...surveyIds] } },
          select: { id: true, workspaceId: true },
        }),
    dashboardIds.length === 0
      ? []
      : prisma.dashboard.findMany({
          where: { id: { in: [...dashboardIds] } },
          select: { id: true, workspaceId: true },
        }),
    dashboardPageIds.length === 0
      ? []
      : prisma.dashboardPage.findMany({
          where: { id: { in: [...dashboardPageIds] } },
          select: { dashboardId: true, id: true },
        }),
    graphIds.length === 0
      ? []
      : prisma.knowledgeGraph.findMany({
          where: { id: { in: [...graphIds] } },
          select: { id: true, organizationId: true },
          take: AUTHZED_TARGET_CHUNK_SIZE,
        }),
    graphOrganizationIds.length === 0
      ? []
      : prisma.organization.findMany({
          where: { id: { in: [...graphOrganizationIds] } },
          select: { id: true },
          take: AUTHZED_TARGET_CHUNK_SIZE,
        }),
    brandKitIds.length === 0
      ? []
      : prisma.brandKit.findMany({
          where: { id: { in: [...brandKitIds] } },
          select: { id: true, organizationId: true },
        }),
  ]);

  const trueParents = new Map<string, string>([
    ...graphs.map(({ id, organizationId }): [string, string] => [`knowledge_graph:${id}`, organizationId]),
    ...graphOrganizations.map(({ id }): [string, string] => [`knowledge_graph_organization:${id}`, id]),
    ...teams.map(({ id, organizationId }): [string, string] => [`team:${id}`, organizationId]),
    ...workspaces.map(({ id, organizationId }): [string, string] => [`workspace:${id}`, organizationId]),
    ...apiKeys.map(({ id, organizationId }): [string, string] => [`api_key:${id}`, organizationId]),
    ...feedbackDirectories.map(({ id, organizationId }): [string, string] => [
      `feedback_directory:${id}`,
      organizationId,
    ]),
    ...surveys.map(({ id, workspaceId }): [string, string] => [`survey:${id}`, workspaceId]),
    ...dashboards.map(({ id, workspaceId }): [string, string] => [`dashboard:${id}`, workspaceId]),
    ...dashboardPages.map(({ dashboardId, id }): [string, string] => [`dashboard_page:${id}`, dashboardId]),
    ...brandKits.map(({ id, organizationId }): [string, string] => [`brand_kit:${id}`, organizationId]),
  ]);

  // A resource with no row at all is not reported here — that is an orphan, handled by the existence
  // check, and it has a working repair path. This is only about a resource that exists under a different
  // organization (or, for a survey or dashboard, workspace, and for a page, dashboard) than the edge claims.
  return edges.filter((edge) => {
    const trueParent = trueParents.get(`${edge.childType}:${edge.childId}`);
    return trueParent !== undefined && trueParent !== claimedParentOf(edge);
  });
};

const claimedParentOf = (edge: TAuthzedParentEdge): string => {
  switch (edge.childType) {
    case "dashboard":
    case "survey":
      return edge.workspaceId;
    case "dashboard_page":
      return edge.dashboardId;
    default:
      return edge.organizationId;
  }
};
