import "server-only";
import { prisma } from "@formbricks/database";

/** Only authoritative identity and archive facts; the graph evaluates every permission. */
export const getKnowledgeGraphAuthorizationScope = async (id: string) => {
  const graph = await prisma.knowledgeGraph.findUnique({
    where: { id },
    select: { organizationId: true, archivedAt: true },
  });
  return graph && graph.archivedAt === null ? { organizationId: graph.organizationId } : null;
};
