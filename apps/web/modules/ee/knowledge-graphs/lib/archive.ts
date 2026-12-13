import "server-only";
import { createHash } from "node:crypto";
import { zKnowledgeGraphArchiveRequest } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";
import { lockKnowledgeGraphAssignments } from "./assignments";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";
import { KnowledgeGraphConflictError, KnowledgeGraphLimitError } from "./schemas";
import { lockKnowledgeGraphOrganization } from "./service";
import { nextKnowledgeGraphUpdatedAt } from "./update-token";

export const ZArchiveKnowledgeGraph = zKnowledgeGraphArchiveRequest;

const archiveImpact = async (tx: Prisma.TransactionClient, organizationId: string, graphId: string) => {
  const graph = await tx.knowledgeGraph.findFirst({
    where: { id: graphId, organizationId, archivedAt: null },
    select: { id: true, name: true, isDefault: true, updatedAt: true },
  });
  if (!graph) throw new ResourceNotFoundError("Knowledge Graph", graphId);
  const [workspaces, datasets] = await Promise.all([
    tx.workspace.findMany({
      where: { organizationId, knowledgeGraphId: graphId },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
      take: KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers + 1,
    }),
    tx.feedbackDirectory.findMany({
      where: { organizationId, knowledgeGraphId: graphId },
      select: { id: true, name: true },
      orderBy: { id: "asc" },
      take: KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers + 1,
    }),
  ]);
  if (workspaces.length + datasets.length > KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers) {
    throw new KnowledgeGraphLimitError(
      `An archive replacement supports at most ${KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers} workspaces and datasets`
    );
  }
  const workspaceIds = workspaces.map((workspace) => workspace.id);
  const datasetIds = datasets.map((dataset) => dataset.id);
  return {
    graphId,
    name: graph.name,
    isDefault: graph.isDefault,
    workspaceIds,
    datasetIds,
    workspaces,
    datasets,
    hash: createHash("sha256")
      .update(JSON.stringify({ graphId, updatedAt: graph.updatedAt.toISOString(), workspaceIds, datasetIds }))
      .digest("hex"),
  };
};

export const getKnowledgeGraphArchiveImpact = async (organizationId: string, graphId: string) => {
  validateInputs([organizationId, ZId], [graphId, ZId]);
  return prisma.$transaction((tx) => archiveImpact(tx, organizationId, graphId), {
    isolationLevel: "RepeatableRead",
  });
};

export const archiveKnowledgeGraph = async (organizationId: string, graphId: string, input: unknown) => {
  validateInputs([organizationId, ZId], [graphId, ZId]);
  const parsed = ZArchiveKnowledgeGraph.safeParse(input);
  if (!parsed.success)
    throw new InvalidInputError("Invalid Knowledge Graph replacement or affected-reference token");
  const request = parsed.data;
  if (request.replacementKnowledgeGraphId === graphId)
    throw new InvalidInputError("Choose a different replacement Knowledge Graph");
  return prisma.$transaction(async (tx) => {
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const graph = await tx.knowledgeGraph.findFirst({
      where: { id: graphId, organizationId },
      select: { id: true, archivedAt: true, updatedAt: true },
    });
    if (!graph) throw new ResourceNotFoundError("Knowledge Graph", graphId);
    if (graph.archivedAt) return { id: graph.id, archivedAt: graph.archivedAt };
    const preview = await archiveImpact(tx, organizationId, graphId);
    await lockKnowledgeGraphAssignments(tx, organizationId, preview);
    const impact = await archiveImpact(tx, organizationId, graphId);
    if (impact.hash !== request.expectedImpactHash) {
      throw new KnowledgeGraphConflictError(
        "The Knowledge Graph or its affected references changed; review them again"
      );
    }
    if (
      (impact.isDefault || impact.workspaceIds.length > 0 || impact.datasetIds.length > 0) &&
      !request.replacementKnowledgeGraphId
    ) {
      throw new KnowledgeGraphConflictError(
        "Choose an active replacement for the default, workspaces and retained datasets"
      );
    }
    let replacement: { id: string; updatedAt: Date } | null = null;
    if (request.replacementKnowledgeGraphId) {
      const destination = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
        SELECT "id", "updated_at" AS "updatedAt" FROM "KnowledgeGraph" WHERE "id" = ${request.replacementKnowledgeGraphId}
          AND "organizationId" = ${organizationId} AND "archivedAt" IS NULL FOR SHARE
      `;
      if (destination.length === 0)
        throw new ResourceNotFoundError("replacement Knowledge Graph", request.replacementKnowledgeGraphId);
      replacement = destination[0];
      await tx.workspace.updateMany({
        where: { organizationId, id: { in: impact.workspaceIds } },
        data: { knowledgeGraphId: request.replacementKnowledgeGraphId },
      });
      await tx.feedbackDirectory.updateMany({
        where: { organizationId, id: { in: impact.datasetIds } },
        data: { knowledgeGraphId: request.replacementKnowledgeGraphId },
      });
    }
    const archived = await tx.knowledgeGraph.update({
      where: { id: graphId, organizationId },
      data: {
        isDefault: false,
        archivedAt: new Date(),
        updatedAt: nextKnowledgeGraphUpdatedAt(graph.updatedAt),
      },
      select: { id: true, archivedAt: true },
    });
    if (impact.isDefault && replacement) {
      await tx.knowledgeGraph.update({
        where: { id: replacement.id, organizationId },
        data: { isDefault: true, updatedAt: nextKnowledgeGraphUpdatedAt(replacement.updatedAt) },
      });
    }
    return archived;
  });
};
