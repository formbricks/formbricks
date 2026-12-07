import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS,
  deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit,
  reconcileKnowledgeGraphApiKeyRelationships,
} from "@/lib/authzed/knowledge-graph-api-key";
import { validateInputs } from "@/lib/utils/validate";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";
import { KnowledgeGraphConflictError, KnowledgeGraphLimitError, knowledgeGraphInputError } from "./schemas";
import { lockKnowledgeGraphOrganization } from "./service";

const ZCredentialAccess = z
  .object({
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable(),
    canCreate: z.boolean().optional(),
    grants: z
      .array(z.object({ graphId: ZId, permission: z.enum(["read", "manage"]) }).strict())
      .max(KNOWLEDGE_GRAPH_LIMITS.credentialSelections)
      .optional(),
  })
  .strict()
  .refine(
    (input) => input.canCreate !== undefined || input.grants !== undefined,
    "Provide a capability or graph grant update"
  )
  .refine(
    (input) =>
      !input.grants || new Set(input.grants.map(({ graphId }) => graphId)).size === input.grants.length,
    "Each Knowledge Graph may be selected once"
  );

const ZGrantCursor = z
  .object({ organizationId: ZId, apiKeyId: ZId, afterGraphId: ZId, updatedAt: z.string().datetime() })
  .strict();

const readCursor = (cursor: unknown, organizationId: string, apiKeyId: string) => {
  if (cursor === null) return undefined;
  const encoded = z
    .string()
    .max(KNOWLEDGE_GRAPH_LIMITS.credentialCursorCharacters)
    .regex(/^[A-Za-z0-9_-]+$/)
    .safeParse(cursor);
  if (!encoded.success) {
    throw knowledgeGraphInputError(encoded.error, "Invalid Knowledge Graph credential cursor");
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded.data, "base64url").toString("utf8"));
  } catch {
    throw new InvalidInputError("Invalid Knowledge Graph credential cursor");
  }
  const parsed = ZGrantCursor.safeParse(value);
  if (!parsed.success || parsed.data.organizationId !== organizationId || parsed.data.apiKeyId !== apiKeyId) {
    throw new InvalidInputError("Invalid Knowledge Graph credential cursor");
  }
  return parsed.data;
};

const readAccess = async (
  db: Prisma.TransactionClient,
  organizationId: string,
  apiKeyId: string,
  cursor?: z.infer<typeof ZGrantCursor>
) => {
  const row = await db.apiKeyKnowledgeGraphAccess.findUnique({
    where: { apiKeyId_organizationId: { apiKeyId, organizationId } },
    select: { canCreate: true, updatedAt: true },
  });
  if (cursor && cursor.updatedAt !== row?.updatedAt.toISOString()) {
    throw new KnowledgeGraphConflictError("Credential graph access changed; reload its current version");
  }
  const page = row
    ? await db.apiKeyKnowledgeGraphGrant.findMany({
        where: { apiKeyId, organizationId, ...(cursor ? { graphId: { gt: cursor.afterGraphId } } : {}) },
        select: { graphId: true, permission: true },
        orderBy: { graphId: "asc" },
        take: KNOWLEDGE_GRAPH_LIMITS.credentialReadPage + 1,
      })
    : [];
  const grants = page.slice(0, KNOWLEDGE_GRAPH_LIMITS.credentialReadPage);
  const nextCursor =
    page.length > grants.length && row
      ? Buffer.from(
          JSON.stringify({
            organizationId,
            apiKeyId,
            afterGraphId: grants[grants.length - 1].graphId,
            updatedAt: row.updatedAt.toISOString(),
          })
        ).toString("base64url")
      : null;
  return { canCreate: row?.canCreate ?? false, updatedAt: row?.updatedAt ?? null, grants, nextCursor };
};

/** Storage boundary: the session-only operation authorizes the issuer, then every query retains its org scope. */
export const getApiKeyKnowledgeGraphAccess = async (
  organizationId: string,
  apiKeyId: string,
  cursor: unknown = null
) => {
  validateInputs([organizationId, ZId], [apiKeyId, ZId]);
  const decodedCursor = readCursor(cursor, organizationId, apiKeyId);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const key = await tx.apiKey.findFirst({
        where: { id: apiKeyId, organizationId },
        select: { id: true },
      });
      if (!key) throw new ResourceNotFoundError("API key", apiKeyId);
      return readAccess(tx, organizationId, apiKeyId, decodedCursor);
    },
    { isolationLevel: "RepeatableRead" }
  );
};

export const setApiKeyKnowledgeGraphAccess = async (
  organizationId: string,
  apiKeyId: string,
  input: unknown
) => {
  validateInputs([organizationId, ZId], [apiKeyId, ZId]);
  const parsed = ZCredentialAccess.safeParse(input);
  if (!parsed.success)
    throw knowledgeGraphInputError(parsed.error, "Invalid Knowledge Graph credential grants or update token");
  const requestedGrants = parsed.data.grants?.toSorted((a, b) => {
    if (a.graphId === b.graphId) return 0;
    return a.graphId < b.graphId ? -1 : 1;
  });
  const result = await prisma.$transaction(
    async (tx) => {
      await lockKnowledgeGraphOrganization(tx, organizationId);
      const keys = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "ApiKey" WHERE "id"=${apiKeyId} AND "organizationId"=${organizationId} FOR UPDATE
    `;
      if (keys.length === 0) throw new ResourceNotFoundError("API key", apiKeyId);
      const current = await readAccess(tx, organizationId, apiKeyId);
      const canCreate = parsed.data.canCreate ?? current.canCreate;
      const sameGrants =
        requestedGrants === undefined ||
        (current.nextCursor === null &&
          current.grants.length === requestedGrants.length &&
          current.grants.every(
            (grant, index) =>
              grant.graphId === requestedGrants[index].graphId &&
              grant.permission === requestedGrants[index].permission
          ));
      if (current.canCreate === canCreate && sameGrants) {
        await deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit(tx, apiKeyId);
        return current;
      }
      if (
        current.updatedAt?.getTime() !==
        (parsed.data.expectedUpdatedAt ? new Date(parsed.data.expectedUpdatedAt).getTime() : undefined)
      ) {
        throw new KnowledgeGraphConflictError("Credential graph access changed; reload its current version");
      }
      const graphIds = requestedGrants?.map(({ graphId }) => graphId) ?? [];
      const graphs = await tx.knowledgeGraph.findMany({
        where: { id: { in: graphIds }, organizationId, archivedAt: null },
        select: { id: true },
        take: graphIds.length,
      });
      if (graphs.length !== graphIds.length) {
        throw new OperationNotAllowedError(
          "Every selected Knowledge Graph must be active and belong to this organization"
        );
      }
      const counts = await tx.apiKeyKnowledgeGraphGrant.groupBy({
        by: ["graphId"],
        where: { organizationId, graphId: { in: graphIds }, apiKeyId: { not: apiKeyId } },
        _count: { _all: true },
      });
      if (counts.some((count) => count._count._all >= KNOWLEDGE_GRAPH_LIMITS.credentialsPerGraph)) {
        throw new KnowledgeGraphLimitError(
          `A Knowledge Graph supports at most ${KNOWLEDGE_GRAPH_LIMITS.credentialsPerGraph} credential grants`
        );
      }
      const updatedAt = new Date(Math.max(Date.now(), (current.updatedAt?.getTime() ?? 0) + 1));
      await tx.apiKeyKnowledgeGraphAccess.upsert({
        where: { apiKeyId_organizationId: { apiKeyId, organizationId } },
        create: { apiKeyId, organizationId, canCreate, updatedAt },
        update: { canCreate, updatedAt },
      });
      if (requestedGrants) {
        await tx.apiKeyKnowledgeGraphGrant.deleteMany({ where: { apiKeyId, organizationId } });
        await tx.apiKeyKnowledgeGraphGrant.createMany({
          data: requestedGrants.map(({ graphId, permission }) => ({
            apiKeyId,
            organizationId,
            graphId,
            permission,
          })),
        });
      }
      await deleteKnowledgeGraphApiKeyRelationshipsBeforeCommit(tx, apiKeyId);
      return readAccess(tx, organizationId, apiKeyId);
    },
    { timeout: KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS }
  );
  await reconcileKnowledgeGraphApiKeyRelationships({ apiKeyIds: [apiKeyId] });
  return result;
};
