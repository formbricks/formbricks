import "server-only";
import { prisma } from "@formbricks/database";
import type { TApiKeyKnowledgeGraphScope, TAuthenticationApiKey } from "@formbricks/types/auth";

/** Scope availability only. Every operation still checks named graph authority in SpiceDB. */
export const getApiKeyKnowledgeGraphScopes = async (
  authentication: Pick<TAuthenticationApiKey, "apiKeyId" | "organizationId">
): Promise<TApiKeyKnowledgeGraphScope[]> => {
  const { apiKeyId, organizationId } = authentication;
  const access = await prisma.apiKeyKnowledgeGraphAccess.findFirst({
    where: { apiKeyId, organizationId },
    select: { canCreate: true },
  });
  if (!access) return [];
  if (access.canCreate) return ["knowledgeGraphs:read", "knowledgeGraphs:write"];

  // Two existence queries retain historical selections without loading or capping their roster.
  const [manager, reader] = await Promise.all(
    (["manage", "read"] as const).map((permission) =>
      prisma.apiKeyKnowledgeGraphGrant.findFirst({
        where: { apiKeyId, organizationId, permission, graph: { archivedAt: null } },
        select: { graphId: true },
      })
    )
  );
  if (manager) return ["knowledgeGraphs:read", "knowledgeGraphs:write"];
  return reader ? ["knowledgeGraphs:read"] : [];
};
