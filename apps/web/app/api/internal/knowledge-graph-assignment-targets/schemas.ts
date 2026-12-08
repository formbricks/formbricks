import { z } from "zod";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";

export const ZKnowledgeGraphAssignmentTargetsQuery = z
  .object({
    organizationId: z.cuid2(),
    type: z.enum(["workspace", "dataset"]),
    search: z.string().trim().max(KNOWLEDGE_GRAPH_LIMITS.selectionSearchCharacters).default(""),
    after: z.cuid2().optional(),
  })
  .strict();

export type TKnowledgeGraphAssignmentTargetsQuery = z.infer<typeof ZKnowledgeGraphAssignmentTargetsQuery>;
