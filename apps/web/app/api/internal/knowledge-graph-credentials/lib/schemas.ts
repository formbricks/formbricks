import { z } from "zod";
import { ZKnowledgeGraphCredentialAccessInput } from "@/modules/ee/knowledge-graphs/lib/credential-schemas";
import { KNOWLEDGE_GRAPH_LIMITS } from "@/modules/ee/knowledge-graphs/lib/document";
import { ZKnowledgeGraphSelectionSearch } from "@/modules/ee/knowledge-graphs/lib/selection-query";

export const ZGraphCredentialParams = z
  .object({
    credentialType: z.enum(["apiKey", "mcpGrant"]),
    credentialId: z.cuid2(),
  })
  .strict();
export const ZGraphCredentialQuery = z
  .object({
    organizationId: z.cuid2(),
    cursor: z.string().max(KNOWLEDGE_GRAPH_LIMITS.credentialCursorCharacters).optional(),
  })
  .strict();
export const ZGraphCredentialBody = ZKnowledgeGraphCredentialAccessInput;

export const ZGraphCredentialOptionsQuery = z
  .object({
    organizationId: z.cuid2(),
    type: z.enum(["apiKey", "mcpGrant"]),
    search: ZKnowledgeGraphSelectionSearch,
    after: z.cuid2().optional(),
  })
  .strict();
