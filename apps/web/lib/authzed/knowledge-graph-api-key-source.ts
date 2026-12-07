import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import type { TAuthzedRelationship } from "./client";
import type { TKnowledgeGraphCredentialRef } from "./knowledge-graph-credential-ref";
import { AuthzedProjectionInvalidSourceError } from "./projection";

export const readKnowledgeGraphApiKeySnapshot = async (tx: Prisma.TransactionClient, apiKeyId: string) => {
  await tx.$queryRaw`SELECT "id" FROM "ApiKey" WHERE "id"=${apiKeyId} FOR SHARE`;
  const key = await tx.apiKey.findUnique({
    where: { id: apiKeyId },
    select: {
      id: true,
      organizationId: true,
      knowledgeGraphAccess: {
        select: {
          canCreate: true,
          grants: {
            where: { graph: { archivedAt: null } },
            select: { graphId: true, permission: true },
            orderBy: { graphId: "asc" },
            take: KNOWLEDGE_GRAPH_LIMITS.projectionGrantsPerCredential + 1,
          },
        },
      },
    },
  });
  if (
    (key?.knowledgeGraphAccess?.grants.length ?? 0) > KNOWLEDGE_GRAPH_LIMITS.projectionGrantsPerCredential
  ) {
    throw new AuthzedProjectionInvalidSourceError();
  }
  return key;
};

type TSnapshot = Awaited<ReturnType<typeof readKnowledgeGraphApiKeySnapshot>>;

const relationship = (
  apiKeyId: string,
  objectType: "knowledge_graph" | "knowledge_graph_organization",
  objectId: string,
  relation: string
): TAuthzedRelationship => ({
  resource: { objectType, objectId },
  relation,
  subject: { objectType: "api_key", objectId: apiKeyId },
});

export const expectedKnowledgeGraphApiKeyRelationships = (
  snapshot: TSnapshot
): ReadonlyArray<TAuthzedRelationship> => {
  if (!snapshot?.knowledgeGraphAccess) return [];
  const { canCreate, grants } = snapshot.knowledgeGraphAccess;
  return [
    // Keep read independently represented when manage narrows to read before commit.
    ...grants.flatMap(({ graphId, permission }) => [
      relationship(snapshot.id, "knowledge_graph", graphId, "api_key_reader"),
      ...(permission === "manage"
        ? [relationship(snapshot.id, "knowledge_graph", graphId, "api_key_manager")]
        : []),
    ]),
    ...(canCreate || grants.length > 0
      ? [relationship(snapshot.id, "knowledge_graph_organization", snapshot.organizationId, "api_key_reader")]
      : []),
    ...(canCreate
      ? [
          relationship(
            snapshot.id,
            "knowledge_graph_organization",
            snapshot.organizationId,
            "api_key_creator"
          ),
        ]
      : []),
  ];
};

/** Metadata only; each credential is audited separately, never aggregated into an organization. */
export const readKnowledgeGraphApiKeySource = (apiKeyId: string) =>
  prisma.$transaction(async (tx) =>
    expectedKnowledgeGraphApiKeyRelationships(await readKnowledgeGraphApiKeySnapshot(tx, apiKeyId))
  );

/** Called only with one bounded observation page; errors propagate and must never imply absence. */
export const findMissingKnowledgeGraphCredentialRefs = async (
  refs: ReadonlyArray<TKnowledgeGraphCredentialRef>
): Promise<ReadonlyArray<TKnowledgeGraphCredentialRef>> => {
  const graphRefs = refs.filter((ref) => ref.kind === "knowledgeGraphApiKeyGrant");
  const organizationRefs = refs.filter((ref) => ref.kind === "knowledgeGraphApiKeyOrganization");
  const [grants, access] = await Promise.all([
    graphRefs.length
      ? prisma.apiKeyKnowledgeGraphGrant.findMany({
          where: {
            OR: graphRefs.map(({ apiKeyId, graphId }) => ({ apiKeyId, graphId })),
            graph: { archivedAt: null },
          },
          select: { apiKeyId: true, graphId: true, permission: true },
        })
      : [],
    organizationRefs.length
      ? prisma.apiKeyKnowledgeGraphAccess.findMany({
          where: { apiKeyId: { in: organizationRefs.map(({ apiKeyId }) => apiKeyId) } },
          select: {
            apiKeyId: true,
            organizationId: true,
            canCreate: true,
            grants: {
              where: { graph: { archivedAt: null } },
              take: 1,
              select: { graphId: true },
            },
          },
        })
      : [],
  ]);
  const grantsByPair = new Map(
    grants.map((row) => [JSON.stringify([row.apiKeyId, row.graphId]), row.permission])
  );
  const accessByKey = new Map(access.map((row) => [row.apiKeyId, row]));
  return refs.filter((ref) => {
    if (ref.kind === "knowledgeGraphApiKeyGrant") {
      const permission = grantsByPair.get(JSON.stringify([ref.apiKeyId, ref.graphId]));
      return !permission || (ref.permission === "manage" && permission !== "manage");
    }
    const row = accessByKey.get(ref.apiKeyId);
    return (
      !row ||
      row.organizationId !== ref.organizationId ||
      (ref.permission === "create" ? !row.canCreate : !row.canCreate && row.grants.length === 0)
    );
  });
};
