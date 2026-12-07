import "server-only";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemNotFound,
  problemPayloadTooLarge,
} from "@/app/api/v3/lib/response";
import { KnowledgeGraphConflictError, KnowledgeGraphLimitError } from "./schemas";

/** Only authored diagnostics leave the graph boundary; unexpected errors remain with the API wrapper. */
export const knowledgeGraphOperationError = (
  error: unknown,
  requestId: string,
  instance?: string
): Response => {
  if (error instanceof KnowledgeGraphConflictError)
    return problemConflict(requestId, error.message, instance);
  if (error instanceof KnowledgeGraphLimitError)
    return problemPayloadTooLarge(requestId, error.message, instance);
  if (error instanceof InvalidInputError) return problemBadRequest(requestId, error.message, { instance });
  if (error instanceof OperationNotAllowedError) return problemForbidden(requestId, undefined, instance);
  if (error instanceof ResourceNotFoundError) return problemNotFound(requestId, "Resource", null, instance);
  throw error;
};
