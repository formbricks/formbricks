import { z } from "zod";
import { zKnowledgeGraphCreateRequest, zKnowledgeGraphUpdateRequest } from "@formbricks/api-v3-schemas";
import { InvalidInputError } from "@formbricks/types/errors";
import { EMPTY_KNOWLEDGE_GRAPH_DOCUMENT, ZKnowledgeGraphDocument, ZKnowledgeGraphName } from "./document";

export const ZCreateKnowledgeGraphInput = zKnowledgeGraphCreateRequest.extend({
  name: ZKnowledgeGraphName,
  document: ZKnowledgeGraphDocument.default(EMPTY_KNOWLEDGE_GRAPH_DOCUMENT),
});

export const ZSetDefaultKnowledgeGraphInput = z.strictObject({ expectedUpdatedAt: z.iso.datetime() });

export const ZUpdateKnowledgeGraphInput = zKnowledgeGraphUpdateRequest
  .extend({
    name: ZKnowledgeGraphName.optional(),
    document: ZKnowledgeGraphDocument.optional(),
  })
  .refine(
    (input) => input.name !== undefined || input.document !== undefined,
    "Provide a name or context document"
  );

export class KnowledgeGraphConflictError extends Error {
  override name = "KnowledgeGraphConflictError";
}

export class KnowledgeGraphLimitError extends Error {
  override name = "KnowledgeGraphLimitError";
}

/** Only schema-authored diagnostics leave this boundary; document values are never logged. */
export const knowledgeGraphInputError = (
  error: z.ZodError,
  invalidMessage = "Invalid Knowledge Graph name, content format or update token"
): Error => {
  const limit = error.issues.find(
    (issue) =>
      issue.code === "too_big" ||
      (issue.code === "custom" && (issue.message.includes("bytes") || issue.message.includes("at most")))
  );
  if (limit?.code === "too_big") {
    const field = limit.path.join(".") || "Knowledge Graph content";
    return new KnowledgeGraphLimitError(
      `${field} must not exceed ${limit.maximum} ${limit.origin === "array" ? "entries" : "characters"}`
    );
  }
  if (limit) return new KnowledgeGraphLimitError(limit.message);
  return new InvalidInputError(invalidMessage);
};
