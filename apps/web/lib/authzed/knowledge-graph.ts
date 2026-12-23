import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { isKnowledgeGraphDefinitionMissingFromSchema } from "@/lib/authorization/schema-drift";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import { getAuthzedClient } from "./client";
import { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES, AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import {
  AUTHZED_MAX_RECONCILIATION_PASSES,
  AuthzedProjectionInvalidSourceError,
  AuthzedProjectionUnstableError,
  runBestEffortProjection,
} from "./projection";
import { deleteRelationshipsInBoundedBatches, packRelationshipUpdateGroups } from "./relationship-batches";
import { readAllRelationships } from "./relationship-reads";

export type TKnowledgeGraphProjectionTargets = Readonly<{
  graphIds?: ReadonlyArray<string>;
  organizationIds?: ReadonlyArray<string>;
}>;

type TKnowledgeGraphProjectionSnapshot = Readonly<{
  graphs: ReadonlyArray<Readonly<{ id: string; organizationId: string; archivedAt: Date | null }>>;
  organizationIds: ReadonlyArray<string>;
}>;

const normalizedIds = (ids: ReadonlyArray<string> = []) =>
  [...new Set(ids)].toSorted((left, right) => {
    if (left < right) return -1;
    return left > right ? 1 : 0;
  });
type TProjectionMode = "event" | "source_repair" | "orphan_repair";

/** Closed organization source for repair/audit, containing no context document or names. */
export const readKnowledgeGraphOrganizationSource = async (organizationId: string) => {
  const [graphs, organization] = await Promise.all([
    prisma.knowledgeGraph.findMany({
      where: { organizationId },
      select: { id: true, organizationId: true, archivedAt: true },
      orderBy: { id: "asc" },
      take: KNOWLEDGE_GRAPH_LIMITS.projectionGraphsPerOrganization + 1,
    }),
    prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } }),
  ]);
  if (graphs.length > KNOWLEDGE_GRAPH_LIMITS.projectionGraphsPerOrganization) {
    throw new AuthzedProjectionInvalidSourceError();
  }
  const organizationIds = organization ? [organization.id] : [];
  return {
    graphIds: graphs.map(({ id }) => id),
    organizationIds,
    expectedRelationships: expectedKnowledgeGraphRelationships({ graphs, organizationIds }),
  };
};

export const readKnowledgeGraphProjectionReferences = async (
  graphIds: ReadonlyArray<string>,
  organizationIds: ReadonlyArray<string>
): Promise<TKnowledgeGraphProjectionSnapshot> => {
  const graphs = graphIds.length
    ? await prisma.knowledgeGraph.findMany({
        where: { id: { in: [...graphIds] } },
        select: { id: true, organizationId: true, archivedAt: true },
        orderBy: { id: "asc" },
        take: AUTHZED_TARGET_CHUNK_SIZE,
      })
    : [];
  const ownedOrganizationIds = normalizedIds([
    ...organizationIds,
    ...graphs.map((graph) => graph.organizationId),
  ]);
  const organizations = ownedOrganizationIds.length
    ? await prisma.organization.findMany({
        where: { id: { in: ownedOrganizationIds } },
        select: { id: true },
        orderBy: { id: "asc" },
        take: AUTHZED_TARGET_CHUNK_SIZE * 2,
      })
    : [];
  return { graphs, organizationIds: organizations.map(({ id }) => id) };
};

const parentRelationship = (
  objectType: "knowledge_graph" | "knowledge_graph_organization",
  objectId: string,
  organizationId: string
): TAuthzedRelationship => ({
  relation: "organization",
  resource: { objectType, objectId },
  subject: { objectType: "organization", objectId: organizationId },
});

/** Shared with the source audit: only active graph identities and their organization parent. */
export const expectedKnowledgeGraphRelationships = (
  snapshot: TKnowledgeGraphProjectionSnapshot
): ReadonlyArray<TAuthzedRelationship> => [
  ...snapshot.graphs
    .filter(({ archivedAt }) => archivedAt === null)
    .map(({ id, organizationId }) => parentRelationship("knowledge_graph", id, organizationId)),
  ...snapshot.organizationIds.map((id) => parentRelationship("knowledge_graph_organization", id, id)),
];

// The outbox replays the same parents that create just wrote. Clearing a live parent first
// would briefly hide the graph or deny the whole list. A touch alone would keep stale parents.
const writeActiveParents = async (client: TAuthzedClient, parents: readonly TAuthzedRelationship[]) => {
  const groups = await mapWithConcurrency(
    parents,
    AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES,
    async (parent) => {
      const { relationships } = await readAllRelationships(client, {
        resourceType: parent.resource.objectType,
        resourceId: parent.resource.objectId,
        relation: parent.relation,
      });
      const stale = relationships.filter(({ subject }) => subject.objectId !== parent.subject.objectId);
      return [
        ...stale.map((relationship) => [{ operation: "delete", relationship } as const]),
        [{ operation: "touch", relationship: parent } as const],
      ];
    }
  );
  for (const batch of packRelationshipUpdateGroups(groups.flat())) await client.writeRelationships(batch);
};

const projectKnowledgeGraphTargets = async (
  targets: TKnowledgeGraphProjectionTargets,
  mode: TProjectionMode
): Promise<number> => {
  const graphIds = normalizedIds(targets.graphIds);
  const organizationIds = normalizedIds(targets.organizationIds);
  if (graphIds.length + organizationIds.length === 0) return 0;
  if (graphIds.length > AUTHZED_TARGET_CHUNK_SIZE || organizationIds.length > AUTHZED_TARGET_CHUNK_SIZE) {
    throw new AuthzedProjectionInvalidSourceError();
  }
  const client = getAuthzedClient();
  const observedOrganizations = new Set(organizationIds);
  for (let pass = 1; pass <= AUTHZED_MAX_RECONCILIATION_PASSES; pass++) {
    const snapshot = await readKnowledgeGraphProjectionReferences(graphIds, organizationIds);
    snapshot.organizationIds.forEach((id) => observedOrganizations.add(id));
    const activeGraphs = new Set(
      snapshot.graphs.filter(({ archivedAt }) => archivedAt === null).map(({ id }) => id)
    );
    const knownGraphs = new Set(snapshot.graphs.map(({ id }) => id));
    const activeOrganizations = new Set(snapshot.organizationIds);
    await deleteRelationshipsInBoundedBatches(client, [
      ...graphIds
        .filter((id) => !activeGraphs.has(id) && (mode !== "source_repair" || knownGraphs.has(id)))
        .map((id) => ({
          resourceType: "knowledge_graph",
          resourceId: id,
          ...(mode !== "event" ? { relation: "organization" } : {}),
        })),
      ...[...observedOrganizations]
        .filter((id) => mode !== "source_repair" && !activeOrganizations.has(id))
        .map((id) => ({
          resourceType: "knowledge_graph_organization",
          resourceId: id,
          ...(mode !== "event" ? { relation: "organization" } : {}),
        })),
    ]);
    await writeActiveParents(client, expectedKnowledgeGraphRelationships(snapshot));
    if (
      JSON.stringify(snapshot) ===
      JSON.stringify(await readKnowledgeGraphProjectionReferences(graphIds, organizationIds))
    )
      return pass;
  }
  throw new AuthzedProjectionUnstableError();
};

const reconcileGraphTargets = async (targets: TKnowledgeGraphProjectionTargets, mode: TProjectionMode) =>
  runBestEffortProjection("reconcile_knowledge_graph_relationships", "knowledge_graph", async () => {
    try {
      return await projectKnowledgeGraphTargets(targets, mode);
    } catch (error) {
      if (
        !isKnowledgeGraphDefinitionMissingFromSchema(error, "knowledge_graph") &&
        !isKnowledgeGraphDefinitionMissingFromSchema(error, "knowledge_graph_organization")
      )
        throw error;
      // These new objects grant nothing on the old schema. The upgrade's applying source audit
      // reconstructs them after schema application, without needing another graph content edit.
      logger.warn(
        { component: "authzed", projection: "knowledge_graph" },
        "AuthZed lacks the Knowledge Graph definitions; apply the release schema and source backfill"
      );
      return 0;
    }
  });

/** Normal source events retire the whole resource, including its independently owned grant edges. */
export const reconcileKnowledgeGraphRelationships = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "event");

/** Restore existing identities only; disappearing sources await the operator's orphan decision. */
export const repairKnowledgeGraphRelationships = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "source_repair");

/** Approved orphan identities lose their parent only; credential relations have exact prune targets. */
export const pruneKnowledgeGraphIdentities = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "orphan_repair");
