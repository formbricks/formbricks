import { z } from "zod";
import { zKnowledgeGraphDocument } from "@formbricks/api-v3-schemas";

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
const unsupportedText = (value: string) => value.includes("\u0000") || /[\uD800-\uDFFF]/u.test(value);
const unsupportedTextMessage = "Text must contain well-formed Unicode without NUL";
// Go's Unicode whitespace check also includes NEL, which ECMAScript trim leaves intact.
const blankName = (value: string) => value.replaceAll("\u0085", "").trim().length === 0;
const generatedSection = zKnowledgeGraphDocument.shape.sections.element;
export const ZKnowledgeGraphName = generatedSection.shape.name
  .trim()
  .min(1)
  .refine((value) => !blankName(value), "Content names must not be empty")
  .refine((value) => !unsupportedText(value), unsupportedTextMessage);
// Generated shapes own structural bounds. These refinements enforce document-wide invariants
// and normalization that OpenAPI cannot express.
export const ZKnowledgeGraphDocument = zKnowledgeGraphDocument
  .transform((document) => ({
    ...document,
    sections: document.sections.map((section) => ({
      ...section,
      name: section.name.trim(),
      items: section.items.map((item) => ({ ...item, name: item.name.trim() })),
    })),
  }))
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
        if (blankName(entry.name))
          context.addIssue({ code: "custom", message: "Content names must not be empty" });
        if ([entry.id, entry.name, entry.description].some(unsupportedText))
          context.addIssue({ code: "custom", message: unsupportedTextMessage });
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
