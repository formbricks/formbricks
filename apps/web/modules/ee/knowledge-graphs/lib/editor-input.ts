import type { KnowledgeGraphUpdateRequestZodType } from "@formbricks/api-v3-schemas";
import type { TKnowledgeGraph } from "./api-client";
import { type TKnowledgeGraphDocument, ZKnowledgeGraphDocument, ZKnowledgeGraphName } from "./document";

export const prepareKnowledgeGraphUpdate = (
  baseline: Pick<TKnowledgeGraph, "name" | "document" | "updatedAt">,
  draft: { name: string; document: TKnowledgeGraphDocument }
): KnowledgeGraphUpdateRequestZodType => {
  const update: KnowledgeGraphUpdateRequestZodType = { expectedUpdatedAt: baseline.updatedAt };
  if (draft.name !== baseline.name) update.name = ZKnowledgeGraphName.parse(draft.name);
  if (JSON.stringify(draft.document) !== JSON.stringify(baseline.document)) {
    update.document = ZKnowledgeGraphDocument.parse(draft.document);
  }
  return update;
};
