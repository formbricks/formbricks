import type { TFunction } from "i18next";
import { z } from "zod";
import { KNOWLEDGE_GRAPH_LIMITS, type TKnowledgeGraphDocument, isBlankKnowledgeGraphName } from "./document";

/** What the Knowledge Graph dialog edits. */
export type TKnowledgeGraphFormData = {
  name: string;
  workspaceIds: string[];
  document: TKnowledgeGraphDocument;
};

/**
 * The dialog's field rules, each with a message for the field it belongs to. The stricter content rules
 * (well-formed Unicode, unique IDs, total size) stay in `ZKnowledgeGraphDocument`, checked on save.
 */
export const getKnowledgeGraphFormSchema = (t: TFunction) => {
  const nameField = (required: string) =>
    z
      .string()
      .refine((value) => !isBlankKnowledgeGraphName(value), required)
      .refine(
        (value) => value.trim().length <= KNOWLEDGE_GRAPH_LIMITS.nameCharacters,
        t("knowledge_graphs.error_too_long", { max: KNOWLEDGE_GRAPH_LIMITS.nameCharacters })
      );
  const description = z
    .string()
    .max(
      KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters,
      t("knowledge_graphs.error_too_long", { max: KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters })
    );
  const item = z.object({
    id: z.string(),
    name: nameField(t("knowledge_graphs.error_item_name_required")),
    description,
  });
  const section = z.object({
    id: z.string(),
    name: nameField(t("knowledge_graphs.error_section_name_required")),
    description,
    items: z.array(item),
  });
  return z.object({
    name: nameField(t("knowledge_graphs.error_name_required")),
    workspaceIds: z.array(z.string()),
    document: z
      .object({ schemaVersion: z.literal(1), sections: z.array(section) })
      .superRefine((document, context) => {
        const total = document.sections.reduce((count, entry) => count + entry.items.length, 0);
        if (total > KNOWLEDGE_GRAPH_LIMITS.totalItems)
          context.addIssue({
            code: "custom",
            path: ["sections"],
            message: t("knowledge_graphs.error_too_many_items", { max: KNOWLEDGE_GRAPH_LIMITS.totalItems }),
          });
      }),
  });
};
