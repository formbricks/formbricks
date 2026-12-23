import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { isKnowledgeGraphDefinitionMissingFromSchema } from "@/lib/authorization/schema-drift";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import { getAuthzedClient } from "./client";
import { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES, AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import {
  AUTHZED_MAX_RECONCILIATION_PASSES,
  AuthzedProjectionFencedError,
  AuthzedProjectionInvalidSourceError,
  AuthzedProjectionUnstableError,
  runBestEffortProjection,
} from "./projection";
import { writeProjectionWithinLock } from "./projection-write-fence";
import { deleteRelationshipsInBoundedBatches } from "./relationship-batches";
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
type TProjectionMode = "create" | "event" | "source_repair" | "orphan_repair";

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

const PROJECTION_TIMEOUT_MS = 30_000;
// Create waits for projection after committing. Leave room in the browser's 15s mutation budget
// for the original write and response. The durable outbox owns any further passes.
const CREATE_PROJECTION_TIMEOUT_MS = 8_000;
const CREATE_MAX_WAIT_MS = 1_000;
const WRITE_MARGIN_MS = 5_000;

const lockProjectionTargets = async (tx: Prisma.TransactionClient, keys: string[]) => {
  if (keys.length === 0) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(key)) FROM unnest(${keys}::text[]) AS key`;
};

const readSnapshot = async (
  db: Prisma.TransactionClient,
  graphIds: ReadonlyArray<string>,
  organizationIds: ReadonlyArray<string>,
  lock = false
): Promise<TKnowledgeGraphProjectionSnapshot> => {
  // Every projector locks sorted graph IDs first, then their sorted organization IDs. The audit
  // and the closing source check only read, so neither needs to acquire more locks.
  if (lock)
    await lockProjectionTargets(
      db,
      graphIds.map((id) => `authzed-knowledge-graph:${id}`)
    );
  const graphs = graphIds.length
    ? await db.knowledgeGraph.findMany({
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
  if (lock)
    await lockProjectionTargets(
      db,
      ownedOrganizationIds.map((id) => `authzed-knowledge-graph-organization:${id}`)
    );
  const organizations = ownedOrganizationIds.length
    ? await db.organization.findMany({
        where: { id: { in: ownedOrganizationIds } },
        select: { id: true },
        orderBy: { id: "asc" },
        // Explicit targets plus up to one new parent per graph on each reconciliation pass.
        take: AUTHZED_TARGET_CHUNK_SIZE * (1 + AUTHZED_MAX_RECONCILIATION_PASSES),
      })
    : [];
  return { graphs, organizationIds: organizations.map(({ id }) => id) };
};

export const readKnowledgeGraphProjectionReferences = (
  graphIds: readonly string[],
  organizationIds: readonly string[]
) => readSnapshot(prisma, graphIds, organizationIds);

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
const writeActiveParents = async (
  client: TAuthzedClient,
  parents: readonly TAuthzedRelationship[],
  deadline: number
) => {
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
  await writeProjectionWithinLock(client, groups.flat(), deadline, WRITE_MARGIN_MS);
};

const writeSnapshot = async (
  snapshot: TKnowledgeGraphProjectionSnapshot,
  graphIds: readonly string[],
  organizationIds: readonly string[],
  mode: TProjectionMode,
  deadline: number
) => {
  const client = getAuthzedClient();
  const activeGraphs = new Set(
    snapshot.graphs.filter(({ archivedAt }) => archivedAt === null).map(({ id }) => id)
  );
  const knownGraphs = new Set(snapshot.graphs.map(({ id }) => id));
  const activeOrganizations = new Set(snapshot.organizationIds);
  await deleteRelationshipsInBoundedBatches(
    client,
    [
      ...graphIds
        .filter((id) => !activeGraphs.has(id) && (mode !== "source_repair" || knownGraphs.has(id)))
        .map((id) => ({
          resourceType: "knowledge_graph",
          resourceId: id,
          ...(mode !== "event" ? { relation: "organization" } : {}),
        })),
      ...organizationIds
        .filter((id) => mode !== "source_repair" && !activeOrganizations.has(id))
        .map((id) => ({
          resourceType: "knowledge_graph_organization",
          resourceId: id,
          ...(mode !== "event" ? { relation: "organization" } : {}),
        })),
    ],
    () => {
      if (Date.now() >= deadline) throw new AuthzedProjectionFencedError();
    }
  );
  await writeActiveParents(client, expectedKnowledgeGraphRelationships(snapshot), deadline);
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
  const observedOrganizations = new Set(organizationIds);
  const timeout = mode === "create" ? CREATE_PROJECTION_TIMEOUT_MS : PROJECTION_TIMEOUT_MS;
  const passes = mode === "create" ? 1 : AUTHZED_MAX_RECONCILIATION_PASSES;
  for (let pass = 1; pass <= passes; pass++) {
    const settled = await prisma.$transaction(
      async (tx) => {
        // A delayed touch must not land after a newer archive projection has removed the parent.
        const deadline = Date.now() + timeout - WRITE_MARGIN_MS;
        if (mode === "create") await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
        const organizationTargets = [...observedOrganizations];
        const snapshot = await readSnapshot(tx, graphIds, organizationTargets, true);
        snapshot.organizationIds.forEach((id) => observedOrganizations.add(id));
        await writeSnapshot(snapshot, graphIds, [...observedOrganizations], mode, deadline);
        return (
          JSON.stringify(snapshot) === JSON.stringify(await readSnapshot(tx, graphIds, organizationTargets))
        );
      },
      mode === "create" ? { timeout, maxWait: CREATE_MAX_WAIT_MS } : { timeout }
    );
    if (settled) return pass;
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

export const projectCreatedKnowledgeGraph = (graphId: string, organizationId: string) =>
  reconcileGraphTargets({ graphIds: [graphId], organizationIds: [organizationId] }, "create");

/** Normal source events retire the whole resource, including its independently owned grant edges. */
export const reconcileKnowledgeGraphRelationships = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "event");

/** Restore existing identities only; disappearing sources await the operator's orphan decision. */
export const repairKnowledgeGraphRelationships = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "source_repair");

/** Approved orphan identities lose their parent only; credential relations have exact prune targets. */
export const pruneKnowledgeGraphIdentities = (targets: TKnowledgeGraphProjectionTargets) =>
  reconcileGraphTargets(targets, "orphan_repair");
