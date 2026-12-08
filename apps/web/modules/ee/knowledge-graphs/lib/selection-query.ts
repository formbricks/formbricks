import { z } from "zod";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";

// PostgreSQL text cannot contain NUL; reject it before metadata searches reach Prisma.
export const ZKnowledgeGraphSelectionSearch = z
  .string()
  .trim()
  .max(KNOWLEDGE_GRAPH_LIMITS.selectionSearchCharacters)
  .refine((value) => !value.includes("\u0000"), { message: "Search must not contain NUL characters" })
  .default("");
