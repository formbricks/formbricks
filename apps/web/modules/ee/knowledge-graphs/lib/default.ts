import "server-only";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { KnowledgeGraphConflictError } from "./schemas";
import { lockKnowledgeGraphOrganization } from "./service";
import { nextKnowledgeGraphUpdatedAt } from "./update-token";

/**
 * Makes an active graph the organization's default: the one new workspaces and datasets start on, and
 * where a workspace goes when it is taken off another graph. Nothing moves now. The organization has
 * exactly one default (`KnowledgeGraph_one_default`), so the old one is cleared first, in one
 * transaction, under the organization lock against a concurrent archive, reassignment or switch.
 */
export const setDefaultKnowledgeGraph = async (
  organizationId: string,
  graphId: string,
  expectedUpdatedAt: string
) =>
  prisma.$transaction(async (tx) => {
    // The same organization lock as create, archive and reassign, so an archive can't read "not the
    // default" while this switch commits and then clear the new default.
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const graph = await tx.knowledgeGraph.findFirst({
      where: { id: graphId, organizationId, archivedAt: null },
      select: { id: true, isDefault: true, updatedAt: true },
    });
    if (!graph) throw new ResourceNotFoundError("Knowledge Graph", graphId);
    if (graph.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime())
      throw new KnowledgeGraphConflictError("The Knowledge Graph changed; reload its latest version");
    if (graph.isDefault) return { ...graph, previousDefaultId: graph.id };
    const previous = await tx.knowledgeGraph.findFirst({
      where: { organizationId, isDefault: true },
      select: { id: true, updatedAt: true },
    });
    if (previous)
      await tx.knowledgeGraph.update({
        where: { id: previous.id, organizationId },
        data: { isDefault: false, updatedAt: nextKnowledgeGraphUpdatedAt(previous.updatedAt) },
      });
    const updated = await tx.knowledgeGraph.update({
      where: { id: graphId, organizationId },
      data: { isDefault: true, updatedAt: nextKnowledgeGraphUpdatedAt(graph.updatedAt) },
      select: { id: true, isDefault: true, updatedAt: true },
    });
    return { ...updated, previousDefaultId: previous?.id ?? null };
  });
