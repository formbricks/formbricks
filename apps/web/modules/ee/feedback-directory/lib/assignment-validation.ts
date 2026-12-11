import "server-only";
import type { PrismaClient } from "@formbricks/database/prisma";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import { KnowledgeGraphLimitError } from "@/modules/ee/knowledge-graphs/lib/schemas";

type AssignmentClient = Pick<PrismaClient, "feedbackDirectoryWorkspace" | "workspace" | "feedbackDirectory">;

export const getCommonWorkspaceKnowledgeGraph = async (
  tx: AssignmentClient,
  organizationId: string,
  workspaceIds: string[]
) => {
  if (workspaceIds.length > KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers) {
    throw new KnowledgeGraphLimitError(
      `Assign at most ${KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers} workspaces at once`
    );
  }
  if (workspaceIds.length === 0) return undefined;
  const workspaces = await tx.workspace.findMany({
    where: { organizationId, id: { in: workspaceIds } },
    select: { id: true, knowledgeGraphId: true },
    take: KNOWLEDGE_GRAPH_LIMITS.assignmentGroupMembers,
  });
  if (workspaces.length !== workspaceIds.length)
    throw new InvalidInputError("DIRECTORY_WORKSPACES_INVALID_ORG");
  const graphs = new Set(workspaces.map((workspace) => workspace.knowledgeGraphId));
  if (graphs.size !== 1) throw new InvalidInputError("DIRECTORY_WORKSPACE_KNOWLEDGE_GRAPH_MISMATCH");
  return [...graphs][0];
};

export const assertFeedbackDatasetKnowledgeGraph = async (
  tx: AssignmentClient,
  datasetId: string,
  organizationId: string,
  workspaceIds: string[]
) => {
  const workspaceGraph = await getCommonWorkspaceKnowledgeGraph(tx, organizationId, workspaceIds);
  if (!workspaceGraph) return;
  const dataset = await tx.feedbackDirectory.findFirst({
    where: { id: datasetId, organizationId },
    select: { knowledgeGraphId: true },
  });
  if (!dataset) throw new ResourceNotFoundError("Feedback Dataset", datasetId);
  if (dataset.knowledgeGraphId !== workspaceGraph)
    throw new InvalidInputError("DIRECTORY_WORKSPACE_KNOWLEDGE_GRAPH_MISMATCH");
};

/**
 * Enforces the single-active-FRD-per-workspace invariant. The client UI prevents
 * assigning a workspace to multiple active directories, but the server must also
 * reject such payloads to keep this guarantee under direct API access.
 *
 * Pass `directoryId` when updating an existing directory to exclude it from the
 * conflict check. Omit it on create — every active directory is a conflict.
 */
export const assertWorkspacesNotAssignedElsewhere = async (
  prismaClient: AssignmentClient,
  directoryId: string | undefined,
  workspaceIds: string[]
): Promise<void> => {
  if (workspaceIds.length === 0) return;

  const conflicting = await prismaClient.feedbackDirectoryWorkspace.findFirst({
    where: {
      workspaceId: { in: workspaceIds },
      ...(directoryId === undefined ? {} : { feedbackDirectoryId: { not: directoryId } }),
      feedbackDirectory: { isArchived: false },
    },
    select: { workspaceId: true },
  });

  if (conflicting) {
    throw new InvalidInputError("WORKSPACE_ALREADY_ASSIGNED_TO_DIFFERENT_DIRECTORY");
  }
};
