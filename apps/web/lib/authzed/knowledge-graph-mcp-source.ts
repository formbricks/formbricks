import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import type { TAuthzedRelationship } from "./client";
import { AuthzedProjectionInvalidSourceError } from "./projection";

/** Flat metadata pages: a connection may span organizations; nested per-org limits would multiply. */
export const readKnowledgeGraphMcpSnapshot = async (tx: Prisma.TransactionClient, grantId: string) => {
  await tx.$queryRaw`SELECT "id" FROM "McpGrant" WHERE "id"=${grantId} FOR SHARE`;
  const grant = await tx.mcpGrant.findUnique({ where: { id: grantId }, select: { id: true, userId: true } });
  if (!grant) return null;
  const [access, grants] = await Promise.all([
    tx.mcpKnowledgeGraphAccess.findMany({
      where: { grantId },
      select: { organizationId: true, canCreate: true },
      orderBy: { organizationId: "asc" },
      take: KNOWLEDGE_GRAPH_LIMITS.projectionGrantsPerCredential + 1,
    }),
    tx.mcpKnowledgeGraphGrant.findMany({
      where: { grantId, graph: { archivedAt: null } },
      select: { organizationId: true, graphId: true, permission: true },
      orderBy: { graphId: "asc" },
      take: KNOWLEDGE_GRAPH_LIMITS.projectionGrantsPerCredential + 1,
    }),
  ]);
  if (
    [access.length, grants.length].some(
      (count) => count > KNOWLEDGE_GRAPH_LIMITS.projectionGrantsPerCredential
    )
  ) {
    throw new AuthzedProjectionInvalidSourceError();
  }
  return { ...grant, access, grants };
};

const relationship = (
  grantId: string,
  objectType: "knowledge_graph" | "knowledge_graph_organization",
  objectId: string,
  relation: string
): TAuthzedRelationship => ({
  resource: { objectType, objectId },
  relation,
  subject: { objectType: "mcp_grant", objectId: grantId },
});

export const expectedKnowledgeGraphMcpRelationships = (
  snapshot: Awaited<ReturnType<typeof readKnowledgeGraphMcpSnapshot>>
): ReadonlyArray<TAuthzedRelationship> => {
  if (!snapshot) return [];
  const readers = new Set(snapshot.grants.map(({ organizationId }) => organizationId));
  for (const row of snapshot.access) if (row.canCreate) readers.add(row.organizationId);
  return [
    ...snapshot.grants.flatMap(({ graphId, permission }) => [
      relationship(snapshot.id, "knowledge_graph", graphId, "mcp_reader"),
      ...(permission === "manage"
        ? [relationship(snapshot.id, "knowledge_graph", graphId, "mcp_manager")]
        : []),
    ]),
    ...[...readers]
      .toSorted()
      .map((id) => relationship(snapshot.id, "knowledge_graph_organization", id, "mcp_reader")),
    ...snapshot.access
      .filter(({ canCreate }) => canCreate)
      .map(({ organizationId }) =>
        relationship(snapshot.id, "knowledge_graph_organization", organizationId, "mcp_creator")
      ),
  ];
};

/** A connection's graph source is read under the same lock as ordinary event reconciliation. */
export const readKnowledgeGraphMcpSource = (grantId: string) =>
  prisma.$transaction(async (tx) =>
    expectedKnowledgeGraphMcpRelationships(await readKnowledgeGraphMcpSnapshot(tx, grantId))
  );
