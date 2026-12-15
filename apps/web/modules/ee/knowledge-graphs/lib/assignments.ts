import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { zKnowledgeGraphGroupReassignRequest, zKnowledgeGraphGroupTarget } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";
import { KnowledgeGraphConflictError, KnowledgeGraphLimitError } from "./schemas";
import { lockKnowledgeGraphOrganization } from "./service";

export const ZKnowledgeGraphGroupTarget = zKnowledgeGraphGroupTarget;
export type TKnowledgeGraphGroupTarget = z.infer<typeof ZKnowledgeGraphGroupTarget>;
export const ZReassignKnowledgeGraphGroup = zKnowledgeGraphGroupReassignRequest;

type AssignmentSet = { workspaceIds: string[]; datasetIds: string[] };

/** Root ownership is verified before traversal; recursive UNION deduplicates overlapping datasets. */
const loadGroup = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  target: TKnowledgeGraphGroupTarget
) => {
  const root =
    target.type === "workspace"
      ? await tx.workspace.findFirst({ where: { id: target.id, organizationId }, select: { id: true } })
      : await tx.feedbackDirectory.findFirst({
          where: { id: target.id, organizationId },
          select: { id: true },
        });
  if (!root) throw new ResourceNotFoundError(target.type, target.id);
  const nodes = await tx.$queryRaw<{ kind: "workspace" | "dataset"; id: string }[]>`
    WITH RECURSIVE connected(kind, id) AS (
      SELECT ${target.type}::TEXT, ${target.id}::TEXT
      UNION
      SELECT CASE WHEN node.kind = 'workspace' THEN 'dataset' ELSE 'workspace' END,
        CASE WHEN node.kind = 'workspace' THEN link."feedbackDirectoryId" ELSE link."workspaceId" END
      FROM connected node JOIN "FeedbackDirectoryWorkspace" link
        ON (node.kind = 'workspace' AND link."workspaceId" = node.id)
          OR (node.kind = 'dataset' AND link."feedbackDirectoryId" = node.id)
      JOIN "Workspace" workspace ON workspace."id" = link."workspaceId"
      JOIN "FeedbackDirectory" dataset ON dataset."id" = link."feedbackDirectoryId"
      WHERE workspace."organizationId" = ${organizationId} AND dataset."organizationId" = ${organizationId}
    ) SELECT kind, id FROM connected LIMIT ${KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers + 1}
  `;
  if (nodes.length > KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers) {
    throw new KnowledgeGraphLimitError(
      `A reassignment supports at most ${KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers} connected workspaces and datasets`
    );
  }
  const workspaceIds = nodes
    .filter((node) => node.kind === "workspace")
    .map((node) => node.id)
    .sort();
  const datasetIds = nodes
    .filter((node) => node.kind === "dataset")
    .map((node) => node.id)
    .sort();
  const workspaces = await tx.workspace.findMany({
    where: { organizationId, id: { in: workspaceIds } },
    select: { id: true, name: true, knowledgeGraphId: true },
    orderBy: { id: "asc" },
    take: KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers,
  });
  const datasets = await tx.feedbackDirectory.findMany({
    where: { organizationId, id: { in: datasetIds } },
    select: { id: true, name: true, knowledgeGraphId: true },
    orderBy: { id: "asc" },
    take: KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers,
  });
  const graphs = new Set([...workspaces, ...datasets].map((item) => item.knowledgeGraphId));
  if (
    graphs.size !== 1 ||
    workspaces.length !== workspaceIds.length ||
    datasets.length !== datasetIds.length
  ) {
    throw new KnowledgeGraphConflictError(
      "The shared Knowledge Graph assignments changed; reload the affected group"
    );
  }
  const knowledgeGraphId = [...graphs][0];
  return {
    workspaceIds,
    datasetIds,
    workspaces: workspaces.map(({ id, name }) => ({ id, name })),
    datasets: datasets.map(({ id, name }) => ({ id, name })),
    knowledgeGraphId,
    hash: createHash("sha256")
      .update(JSON.stringify({ workspaceIds, datasetIds, knowledgeGraphId }))
      .digest("hex"),
  };
};

/** Preview reads one coherent snapshot; its hash covers identities and existing context, not labels. */
export const getKnowledgeGraphGroup = async (organizationId: string, input: unknown) => {
  validateInputs([organizationId, ZId]);
  const target = ZKnowledgeGraphGroupTarget.safeParse(input);
  if (!target.success) throw new InvalidInputError("Choose a workspace or Feedback Dataset");
  return prisma.$transaction((tx) => loadGroup(tx, organizationId, target.data), {
    isolationLevel: "RepeatableRead",
  });
};

// Shared by group reassignment and archive replacement. Match the deferred database guard's order.
export const lockKnowledgeGraphAssignments = async (
  tx: Prisma.TransactionClient,
  organizationId: string,
  set: AssignmentSet
) => {
  await tx.$queryRaw`
    SELECT "id" FROM "Workspace" WHERE "organizationId" = ${organizationId} AND "id" = ANY(${set.workspaceIds}::TEXT[])
    ORDER BY "id" FOR UPDATE
  `;
  await tx.$queryRaw`
    SELECT "id" FROM "FeedbackDirectory" WHERE "organizationId" = ${organizationId} AND "id" = ANY(${set.datasetIds}::TEXT[])
    ORDER BY "id" FOR UPDATE
  `;
};

export const reassignKnowledgeGraphGroup = async (organizationId: string, input: unknown) => {
  validateInputs([organizationId, ZId]);
  const parsed = ZReassignKnowledgeGraphGroup.safeParse(input);
  if (!parsed.success)
    throw new InvalidInputError("Invalid Knowledge Graph reassignment or affected-group token");
  const request = parsed.data;
  return prisma.$transaction(async (tx) => {
    await lockKnowledgeGraphOrganization(tx, organizationId);
    const preview = await loadGroup(tx, organizationId, request.target);
    await lockKnowledgeGraphAssignments(tx, organizationId, preview);
    const group = await loadGroup(tx, organizationId, request.target);
    const destination = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "KnowledgeGraph" WHERE "id" = ${request.knowledgeGraphId} AND "organizationId" = ${organizationId}
        AND "archivedAt" IS NULL FOR SHARE
    `;
    if (destination.length === 0)
      throw new ResourceNotFoundError("Knowledge Graph", request.knowledgeGraphId);
    if (group.knowledgeGraphId === request.knowledgeGraphId) return group;
    if (group.hash !== request.expectedGroupHash) {
      throw new KnowledgeGraphConflictError(
        "The affected workspace and dataset group changed; review it again"
      );
    }
    await tx.workspace.updateMany({
      where: { organizationId, id: { in: group.workspaceIds } },
      data: { knowledgeGraphId: request.knowledgeGraphId },
    });
    await tx.feedbackDirectory.updateMany({
      where: { organizationId, id: { in: group.datasetIds } },
      data: { knowledgeGraphId: request.knowledgeGraphId },
    });
    return loadGroup(tx, organizationId, request.target);
  });
};
