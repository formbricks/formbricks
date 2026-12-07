import { z } from "zod";

export const KNOWLEDGE_GRAPH_LIMITS = {
  sections: 100,
  itemsPerSection: 100,
  totalItems: 2000,
  nameCharacters: 200,
  descriptionCharacters: 8000,
  documentBytes: 262144,
  graphsPerOrganization: 100,
  assignmentGroupMembers: 10000,
  credentialSelections: 100,
  credentialsPerGraph: 10000,
  credentialReadPage: 250,
  credentialCursorCharacters: 512,
  projectionGraphsPerOrganization: 10_000,
  projectionGrantsPerCredential: 10_000,
} as const;

// The content format intentionally has no graph, workspace or credential identity.
const storedItem = z.object({ id: z.string(), name: z.string(), description: z.string() }).strict();
export const ZStoredKnowledgeGraphDocument = z
  .object({
    schemaVersion: z.literal(1),
    sections: z.array(storedItem.extend({ items: z.array(storedItem) })),
  })
  .strict();
const text = (characters: number) =>
  z
    .string()
    .max(characters)
    .refine((value) => !value.includes("\u0000"), "NUL text is not supported");
export const ZKnowledgeGraphName = text(KNOWLEDGE_GRAPH_LIMITS.nameCharacters).trim().min(1);
const item = storedItem
  .extend({
    id: text(100).min(1),
    name: ZKnowledgeGraphName,
    description: text(KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters),
  })
  .strict();
export const ZKnowledgeGraphDocument = z
  .object({
    schemaVersion: z.literal(1),
    sections: z
      .array(item.extend({ items: z.array(item).max(KNOWLEDGE_GRAPH_LIMITS.itemsPerSection) }))
      .max(KNOWLEDGE_GRAPH_LIMITS.sections),
  })
  .strict()
  .superRefine((document, context) => {
    if (
      document.sections.reduce((count, section) => count + section.items.length, 0) >
      KNOWLEDGE_GRAPH_LIMITS.totalItems
    ) {
      context.addIssue({
        code: "custom",
        message: `Knowledge Graphs support at most ${KNOWLEDGE_GRAPH_LIMITS.totalItems} items`,
      });
      return;
    }
    const ids = new Set<string>();
    for (const section of document.sections) {
      for (const entry of [section, ...section.items]) {
        if (ids.has(entry.id)) context.addIssue({ code: "custom", message: "Content IDs must be unique" });
        ids.add(entry.id);
      }
    }
    if (
      new TextEncoder().encode(JSON.stringify(document)).byteLength > KNOWLEDGE_GRAPH_LIMITS.documentBytes
    ) {
      context.addIssue({
        code: "custom",
        message: `Knowledge Graph content must not exceed ${KNOWLEDGE_GRAPH_LIMITS.documentBytes} bytes`,
      });
    }
  });

export type TKnowledgeGraphDocument = z.infer<typeof ZKnowledgeGraphDocument>;
export const EMPTY_KNOWLEDGE_GRAPH_DOCUMENT: TKnowledgeGraphDocument = { schemaVersion: 1, sections: [] };
