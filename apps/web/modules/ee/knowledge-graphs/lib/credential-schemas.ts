import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";

export const ZKnowledgeGraphCredentialAccessInput = z
  .object({
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable(),
    canCreate: z.boolean().optional(),
    grants: z
      .array(z.object({ graphId: ZId, permission: z.enum(["read", "manage"]) }).strict())
      .max(KNOWLEDGE_GRAPH_LIMITS.credentialSelections)
      .optional(),
  })
  .strict()
  .refine(
    (input) => input.canCreate !== undefined || input.grants !== undefined,
    "Provide a capability or graph grant update"
  )
  .refine(
    (input) =>
      !input.grants || new Set(input.grants.map(({ graphId }) => graphId)).size === input.grants.length,
    "Each Knowledge Graph may be selected once"
  );

export type TKnowledgeGraphCredentialAccessInput = z.infer<typeof ZKnowledgeGraphCredentialAccessInput>;
export type TKnowledgeGraphCredentialGrant = NonNullable<
  TKnowledgeGraphCredentialAccessInput["grants"]
>[number];
