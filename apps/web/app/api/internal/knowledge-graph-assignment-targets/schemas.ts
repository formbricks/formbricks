import { z } from "zod";
import { ZKnowledgeGraphSelectionSearch } from "@/modules/ee/knowledge-graphs/lib/selection-query";

export const ZKnowledgeGraphAssignmentTargetsQuery = z
  .object({
    organizationId: z.cuid2(),
    type: z.enum(["workspace", "dataset"]),
    search: ZKnowledgeGraphSelectionSearch,
    after: z.cuid2().optional(),
  })
  .strict();

export type TKnowledgeGraphAssignmentTargetsQuery = z.infer<typeof ZKnowledgeGraphAssignmentTargetsQuery>;
