import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { reconcileKnowledgeGraphRelationships } from "@/lib/authzed/knowledge-graph";
import { runPostCommitProjection } from "@/lib/authzed/projection-boundary";
import { validateInputs } from "@/lib/utils/validate";
import { KNOWLEDGE_GRAPH_LIMITS, ZStoredKnowledgeGraphDocument } from "./document";
import {
  KnowledgeGraphConflictError,
  KnowledgeGraphLimitError,
  ZCreateKnowledgeGraphInput,
  ZUpdateKnowledgeGraphInput,
  knowledgeGraphInputError,
} from "./schemas";
import { nextKnowledgeGraphUpdatedAt } from "./update-token";

const graphSelect = {
  id: true,
  name: true,
  revision: true,
  updatedAt: true,
  isDefault: true,
  document: true,
} as const;

type GraphRow = Prisma.KnowledgeGraphGetPayload<{ select: typeof graphSelect }>;
const graphResult = (graph: GraphRow) => ({
  id: graph.id,
  name: graph.name,
  revision: graph.revision,
  updatedAt: graph.updatedAt,
  isDefault: graph.isDefault,
  document: ZStoredKnowledgeGraphDocument.parse(graph.document),
});

/** Org locking serializes limits, graph lifecycle and connected workspace/dataset reassignments. */
export const lockKnowledgeGraphOrganization = async (
  tx: Prisma.TransactionClient,
  organizationId: string
) => {
  const organizations = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE
  `;
  if (organizations.length === 0) throw new ResourceNotFoundError("organization", organizationId);
};

/** The API layer authorizes the organization; every storage query independently keeps its scope. */
export const getKnowledgeGraphs = async (organizationId: string) => {
  validateInputs([organizationId, ZId]);
  const graphs = await prisma.knowledgeGraph.findMany({
    where: { organizationId, archivedAt: null },
    select: graphSelect,
    orderBy: { id: "asc" },
    take: KNOWLEDGE_GRAPH_LIMITS.graphsPerOrganization,
  });
  return graphs.map(graphResult);
};

/** Bounded metadata inventory; list reads never buffer every graph's context document. */
export const getKnowledgeGraphSummaries = async (organizationId: string) => {
  validateInputs([organizationId, ZId]);
  return prisma.knowledgeGraph.findMany({
    where: { organizationId, archivedAt: null },
    select: { id: true, name: true, revision: true, updatedAt: true, isDefault: true },
    orderBy: { id: "asc" },
    take: KNOWLEDGE_GRAPH_LIMITS.graphsPerOrganization,
  });
};

export const getKnowledgeGraph = async (organizationId: string, graphId: string) => {
  validateInputs([organizationId, ZId], [graphId, ZId]);
  const graph = await prisma.knowledgeGraph.findFirst({
    where: { id: graphId, organizationId, archivedAt: null },
    select: graphSelect,
  });
  return graph ? graphResult(graph) : null;
};

export const getKnowledgeGraphRevision = async (
  organizationId: string,
  graphId: string,
  revision: number
) => {
  validateInputs([organizationId, ZId], [graphId, ZId]);
  const snapshot = await prisma.knowledgeGraphRevision.findFirst({
    where: { graphId, revision, graph: { organizationId, archivedAt: null } },
    select: { graphId: true, revision: true, document: true },
  });
  return snapshot ? { ...snapshot, document: ZStoredKnowledgeGraphDocument.parse(snapshot.document) } : null;
};

export const createKnowledgeGraph = async (organizationId: string, input: unknown) => {
  validateInputs([organizationId, ZId]);
  const parsed = ZCreateKnowledgeGraphInput.safeParse(input);
  if (!parsed.success) throw knowledgeGraphInputError(parsed.error);
  const request = parsed.data;
  const creationHash = createHash("sha256")
    .update(JSON.stringify({ name: request.name, document: request.document }))
    .digest("hex");
  const graph = await prisma.$transaction(async (tx) => {
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const existing = await tx.knowledgeGraph.findUnique({
      where: { organizationId_creationKey: { organizationId, creationKey: request.idempotencyKey } },
    });
    if (existing) {
      if (existing.creationHash !== creationHash || existing.archivedAt) {
        throw new KnowledgeGraphConflictError(
          "Idempotency key belongs to a different request or an archived Knowledge Graph"
        );
      }
      // A create retry identifies the same resource, including after subsequent edits.
      return graphResult(existing);
    }
    const count = await tx.knowledgeGraph.count({ where: { organizationId, archivedAt: null } });
    if (count >= KNOWLEDGE_GRAPH_LIMITS.graphsPerOrganization) {
      throw new KnowledgeGraphLimitError(
        `An organization supports at most ${KNOWLEDGE_GRAPH_LIMITS.graphsPerOrganization} Knowledge Graphs`
      );
    }
    const retained = await tx.knowledgeGraph.count({ where: { organizationId } });
    if (retained >= KNOWLEDGE_GRAPH_LIMITS.retainedGraphsPerOrganization) {
      throw new KnowledgeGraphLimitError("Knowledge Graph retained history storage limit reached");
    }
    if (
      await tx.knowledgeGraph.findFirst({
        where: { organizationId, name: request.name },
        select: { id: true },
      })
    ) {
      throw new KnowledgeGraphConflictError("A Knowledge Graph with that name already exists");
    }
    const created = await tx.knowledgeGraph.create({
      data: {
        organizationId,
        name: request.name,
        document: request.document,
        creationKey: request.idempotencyKey,
        creationHash,
      },
      select: graphSelect,
    });
    return graphResult(created);
  });
  // Creation must be usable immediately when authorization is healthy. Durable source events
  // still repair a failed best-effort projection; no transaction spans the external service.
  await runPostCommitProjection("knowledge_graph_created", () =>
    reconcileKnowledgeGraphRelationships({ graphIds: [graph.id], organizationIds: [organizationId] })
  );
  return graph;
};

export const updateKnowledgeGraph = async (organizationId: string, graphId: string, input: unknown) => {
  validateInputs([organizationId, ZId], [graphId, ZId]);
  const parsed = ZUpdateKnowledgeGraphInput.safeParse(input);
  if (!parsed.success) throw knowledgeGraphInputError(parsed.error);
  const request = parsed.data;
  return prisma.$transaction(async (tx) => {
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "KnowledgeGraph" WHERE "id" = ${graphId} AND "organizationId" = ${organizationId}
        AND "archivedAt" IS NULL FOR UPDATE
    `;
    if (locked.length === 0) throw new ResourceNotFoundError("Knowledge Graph", graphId);
    const stored = await tx.knowledgeGraph.findFirstOrThrow({
      where: { id: graphId, organizationId },
      select: graphSelect,
    });
    const current = graphResult(stored);
    const name = request.name ?? current.name;
    const document = request.document ?? current.document;
    if (name === current.name && JSON.stringify(document) === JSON.stringify(current.document))
      return current;
    if (new Date(request.expectedUpdatedAt).getTime() !== current.updatedAt.getTime()) {
      throw new KnowledgeGraphConflictError("The Knowledge Graph changed; reload its latest version");
    }
    if (
      await tx.knowledgeGraph.findFirst({
        where: { organizationId, name, id: { not: graphId } },
        select: { id: true },
      })
    ) {
      throw new KnowledgeGraphConflictError("A Knowledge Graph with that name already exists");
    }
    const updated = await tx.knowledgeGraph.update({
      where: { id: graphId, organizationId },
      data: {
        name,
        document,
        revision: { increment: 1 },
        updatedAt: nextKnowledgeGraphUpdatedAt(current.updatedAt),
      },
      select: graphSelect,
    });
    return graphResult(updated);
  });
};
