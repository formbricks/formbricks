import "server-only";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { lockKnowledgeGraphOrganization } from "./service";

/**
 * Makes an active graph the organization's default: the one new workspaces and datasets start on, and
 * where a workspace goes when it is taken off another graph. Nothing moves now. The organization has
 * exactly one default (`KnowledgeGraph_one_default`), so the old one is cleared first, in one
 * transaction, under the organization lock against a concurrent archive, reassignment or switch.
 */
export const setDefaultKnowledgeGraph = async (organizationId: string, graphId: string) =>
  prisma.$transaction(async (tx) => {
    // The same organization lock as create, archive and reassign, so an archive can't read "not the
    // default" while this switch commits and then clear the new default.
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const graph = await tx.knowledgeGraph.findFirst({
      where: { id: graphId, organizationId, archivedAt: null },
      select: { id: true, isDefault: true },
    });
    if (!graph) throw new ResourceNotFoundError("Knowledge Graph", graphId);
    if (graph.isDefault) return { id: graph.id, previousDefaultId: graph.id };
    const previous = await tx.knowledgeGraph.findFirst({
      where: { organizationId, isDefault: true },
      select: { id: true },
    });
    await tx.knowledgeGraph.updateMany({
      where: { organizationId, isDefault: true },
      data: { isDefault: false },
    });
    await tx.knowledgeGraph.update({
      where: { id: graphId, organizationId },
      data: { isDefault: true },
    });
    return { id: graph.id, previousDefaultId: previous?.id ?? null };
  });
