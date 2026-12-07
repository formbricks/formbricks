import "server-only";
import type { Prisma } from "@formbricks/database/prisma";
import {
  deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit,
  reconcileKnowledgeGraphApiKeyRelationships,
} from "@/lib/authzed/knowledge-graph-api-key";
import {
  deleteKnowledgeGraphMcpRelationshipsBeforeCommit,
  reconcileKnowledgeGraphMcpRelationships,
} from "@/lib/authzed/knowledge-graph-mcp";

export type TGraphCredential =
  | Readonly<{ type: "apiKey"; id: string }>
  | Readonly<{ type: "mcpGrant"; id: string; userId: string }>;

export type TGraphGrant = Readonly<{ graphId: string; permission: "read" | "manage" }>;

/** OAuth connections are user-owned. Organization administration cannot select another user's grant. */
export const findGraphCredential = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential,
  lock: boolean
): Promise<boolean> => {
  if (credential.type === "apiKey") {
    if (lock)
      return (
        (
          await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "ApiKey" WHERE "id"=${credential.id} AND "organizationId"=${organizationId} FOR UPDATE
    `
        ).length > 0
      );
    return (
      (await tx.apiKey.findFirst({ where: { id: credential.id, organizationId }, select: { id: true } })) !==
      null
    );
  }
  if (lock)
    return (
      (
        await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "McpGrant" WHERE "id"=${credential.id} AND "userId"=${credential.userId} FOR UPDATE
  `
      ).length > 0
    );
  return (
    (await tx.mcpGrant.findFirst({
      where: { id: credential.id, userId: credential.userId },
      select: { id: true },
    })) !== null
  );
};

export const readGraphCredentialAccessRow = (
  tx: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential
) =>
  credential.type === "apiKey"
    ? tx.apiKeyKnowledgeGraphAccess.findUnique({
        where: { apiKeyId_organizationId: { apiKeyId: credential.id, organizationId } },
        select: { canCreate: true, updatedAt: true },
      })
    : tx.mcpKnowledgeGraphAccess.findUnique({
        where: { grantId_organizationId: { grantId: credential.id, organizationId } },
        select: { canCreate: true, updatedAt: true },
      });

export const readGraphCredentialGrantPage = (
  tx: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential,
  take: number,
  afterGraphId?: string
) => {
  const page = {
    select: { graphId: true, permission: true },
    orderBy: { graphId: "asc" as const },
    take,
  } as const;
  const scope = { organizationId, ...(afterGraphId ? { graphId: { gt: afterGraphId } } : {}) };
  return credential.type === "apiKey"
    ? tx.apiKeyKnowledgeGraphGrant.findMany({ ...page, where: { ...scope, apiKeyId: credential.id } })
    : tx.mcpKnowledgeGraphGrant.findMany({ ...page, where: { ...scope, grantId: credential.id } });
};

/** Both credential families share the same per-graph budget under the organization's write lock. */
export const countOtherGraphCredentials = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential,
  graphIds: ReadonlyArray<string>
): Promise<ReadonlyArray<number>> => {
  const where = { organizationId, graphId: { in: [...graphIds] } };
  const [keys, mcp] = await Promise.all([
    tx.apiKeyKnowledgeGraphGrant.groupBy({
      by: ["graphId"],
      where: { ...where, ...(credential.type === "apiKey" ? { apiKeyId: { not: credential.id } } : {}) },
      _count: { _all: true },
    }),
    tx.mcpKnowledgeGraphGrant.groupBy({
      by: ["graphId"],
      where: { ...where, ...(credential.type === "mcpGrant" ? { grantId: { not: credential.id } } : {}) },
      _count: { _all: true },
    }),
  ]);
  const totals = new Map<string, number>();
  for (const row of [...keys, ...mcp])
    totals.set(row.graphId, (totals.get(row.graphId) ?? 0) + row._count._all);
  return [...totals.values()];
};

export const writeGraphCredentialAccess = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential,
  canCreate: boolean,
  updatedAt: Date,
  grants?: ReadonlyArray<TGraphGrant>
): Promise<void> => {
  const data = { canCreate, updatedAt };
  if (credential.type === "apiKey") {
    await tx.apiKeyKnowledgeGraphAccess.upsert({
      where: { apiKeyId_organizationId: { apiKeyId: credential.id, organizationId } },
      create: { apiKeyId: credential.id, organizationId, ...data },
      update: data,
    });
    if (grants) {
      await tx.apiKeyKnowledgeGraphGrant.deleteMany({ where: { apiKeyId: credential.id, organizationId } });
      await tx.apiKeyKnowledgeGraphGrant.createMany({
        data: grants.map(({ graphId, permission }) => ({
          apiKeyId: credential.id,
          organizationId,
          graphId,
          permission,
        })),
      });
    }
    return;
  }
  await tx.mcpKnowledgeGraphAccess.upsert({
    where: { grantId_organizationId: { grantId: credential.id, organizationId } },
    create: { grantId: credential.id, organizationId, ...data },
    update: data,
  });
  if (grants) {
    await tx.mcpKnowledgeGraphGrant.deleteMany({ where: { grantId: credential.id, organizationId } });
    await tx.mcpKnowledgeGraphGrant.createMany({
      data: grants.map(({ graphId, permission }) => ({
        grantId: credential.id,
        organizationId,
        graphId,
        permission,
      })),
    });
  }
};

export const narrowGraphCredentialBeforeCommit = (
  tx: Prisma.TransactionClient,
  credential: TGraphCredential
) =>
  credential.type === "apiKey"
    ? deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit(tx, credential.id)
    : deleteKnowledgeGraphMcpRelationshipsBeforeCommit(tx, credential.id);

export const projectGraphCredentialAfterCommit = (credential: TGraphCredential) =>
  credential.type === "apiKey"
    ? reconcileKnowledgeGraphApiKeyRelationships({ apiKeyIds: [credential.id] })
    : reconcileKnowledgeGraphMcpRelationships({ grantIds: [credential.id] });
