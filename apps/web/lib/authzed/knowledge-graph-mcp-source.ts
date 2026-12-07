import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import type { TAuthzedRelationship } from "./client";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import type { TKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";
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

export type TKnowledgeGraphMcpIdPage = Readonly<{ ids: ReadonlyArray<string>; throughId: string | null }>;
export type TKnowledgeGraphMcpIdPageReader = (
  organizationId: string,
  afterId?: string,
  throughId?: string
) => Promise<TKnowledgeGraphMcpIdPage>;

/** A fixed first-page upper bound makes a source audit finite while new selections keep arriving. */
export const readKnowledgeGraphMcpGrantIdPage: TKnowledgeGraphMcpIdPageReader = async (
  organizationId,
  afterId = "",
  throughId
) => {
  const rows = await prisma.$queryRaw<{ id: string; throughId: string }[]>(Prisma.sql`
    WITH boundary AS (
      SELECT COALESCE(${throughId ?? null}, MAX("grantId")) AS "throughId"
      FROM "McpKnowledgeGraphAccess" WHERE "organizationId"=${organizationId}
    )
    SELECT "grantId" AS id, boundary."throughId"
    FROM "McpKnowledgeGraphAccess", boundary
    WHERE "organizationId"=${organizationId} AND "grantId">${afterId} AND "grantId"<=boundary."throughId"
    ORDER BY "grantId" LIMIT ${AUTHZED_TARGET_CHUNK_SIZE}
  `);
  return { ids: rows.map(({ id }) => id), throughId: rows[0]?.throughId ?? throughId ?? null };
};

/** The enclosing source classifier supplies bounded pages; a failed query must never imply absence. */
export const findMissingKnowledgeGraphMcpRefs = async (
  refs: ReadonlyArray<TKnowledgeGraphMcpRef>
): Promise<ReadonlyArray<TKnowledgeGraphMcpRef>> => {
  const graphRefs = refs.filter((ref) => ref.kind === "knowledgeGraphMcpGrant");
  const organizationRefs = refs.filter((ref) => ref.kind === "knowledgeGraphMcpOrganization");
  const [grants, access] = await Promise.all([
    graphRefs.length
      ? prisma.mcpKnowledgeGraphGrant.findMany({
          where: {
            OR: graphRefs.map(({ grantId, graphId }) => ({ grantId, graphId })),
            graph: { archivedAt: null },
          },
          select: { grantId: true, graphId: true, permission: true },
        })
      : [],
    organizationRefs.length
      ? prisma.mcpKnowledgeGraphAccess.findMany({
          where: { OR: organizationRefs.map(({ grantId, organizationId }) => ({ grantId, organizationId })) },
          select: {
            grantId: true,
            organizationId: true,
            canCreate: true,
            grants: { where: { graph: { archivedAt: null } }, take: 1, select: { graphId: true } },
          },
        })
      : [],
  ]);
  const permissions = new Map(
    grants.map(({ grantId, graphId, permission }) => [JSON.stringify([grantId, graphId]), permission])
  );
  const accessByPair = new Map(access.map((row) => [JSON.stringify([row.grantId, row.organizationId]), row]));
  return refs.filter((ref) => {
    if (ref.kind === "knowledgeGraphMcpGrant") {
      const permission = permissions.get(JSON.stringify([ref.grantId, ref.graphId]));
      return !permission || (ref.permission === "manage" && permission !== "manage");
    }
    const row = accessByPair.get(JSON.stringify([ref.grantId, ref.organizationId]));
    return !row || (ref.permission === "create" ? !row.canCreate : !row.canCreate && row.grants.length === 0);
  });
};
