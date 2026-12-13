import "server-only";
import { prisma } from "@formbricks/database";
import { KnowledgeGraphLimitError } from "./schemas";

export type TKnowledgeGraphWorkspace = { id: string; name: string; knowledgeGraphId: string };
export const KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT = 1000;

/** Every workspace of the organization with the Knowledge Graph it uses: each workspace uses exactly one. */
export const getKnowledgeGraphWorkspaces = async (
  organizationId: string
): Promise<TKnowledgeGraphWorkspace[]> => {
  const rows = await prisma.workspace.findMany({
    where: { organizationId },
    select: { id: true, name: true, knowledgeGraphId: true },
    orderBy: { name: "asc" },
    take: KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT + 1,
  });
  if (rows.length > KNOWLEDGE_GRAPH_WORKSPACE_PICKER_LIMIT)
    throw new KnowledgeGraphLimitError(
      "The Knowledge Graph workspace picker supports at most 1000 workspaces"
    );
  return rows;
};

/** The Knowledge Graph a Feedback Dataset's topic tree is built with. */
export const getDatasetKnowledgeGraph = async (
  datasetId: string
): Promise<{ id: string; name: string } | null> => {
  const dataset = await prisma.feedbackDirectory.findUnique({
    where: { id: datasetId },
    select: { knowledgeGraph: { select: { id: true, name: true } } },
  });
  return dataset?.knowledgeGraph ?? null;
};
