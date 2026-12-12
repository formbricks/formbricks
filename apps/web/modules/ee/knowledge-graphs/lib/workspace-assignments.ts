import "server-only";
import { prisma } from "@formbricks/database";

export type TKnowledgeGraphWorkspace = { id: string; name: string; knowledgeGraphId: string };

/** Every workspace of the organization with the Knowledge Graph it uses: each workspace uses exactly one. */
export const getKnowledgeGraphWorkspaces = (organizationId: string): Promise<TKnowledgeGraphWorkspace[]> =>
  prisma.workspace.findMany({
    where: { organizationId },
    select: { id: true, name: true, knowledgeGraphId: true },
    orderBy: { name: "asc" },
  });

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
