import type { z } from "zod";
import { logger } from "@formbricks/logger";
import { TApiAuditLog } from "@/app/lib/api/with-api-logging";
import { loggableError } from "@/lib/utils/loggable-error";
import { isSensitiveQueryParam } from "@/lib/utils/logger-helpers";
import { responses } from "@/modules/api/v2/lib/response";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { queueAuditEvent } from "@/modules/ee/license-check/lib/audit-logs-api";
import { logApiErrorEdge } from "./utils-edge";

export const handleApiError = (
  request: Request,
  err: ApiErrorResponseV2,
  auditLog?: TApiAuditLog,
  originalError: unknown = err
): Response => {
  logApiError(request, err, auditLog, originalError);

  switch (err.type) {
    case "bad_request":
      return responses.badRequestResponse({ details: err.details });
    case "unauthorized":
      return responses.unauthorizedResponse();
    case "forbidden":
      return responses.forbiddenResponse({ message: err.message });
    case "not_found":
      return responses.notFoundResponse({ details: err.details });
    case "conflict":
      return responses.conflictResponse({ details: err.details });
    case "payload_too_large":
      return responses.payloadTooLargeResponse({ details: err.details });
    case "unprocessable_entity":
      return responses.unprocessableEntityResponse({ details: err.details });
    case "too_many_requests":
      return responses.tooManyRequestsResponse();
    default:
      // Replace with a generic error message, because we don't want to expose internal errors to API users.
      return responses.internalServerErrorResponse({
        details: [
          {
            field: "error",
            issue: "An error occurred while processing your request. Please try again later.",
          },
        ],
      });
  }
};

export const formatZodError = (error: { issues: z.core.$ZodIssue[] }) => {
  return error.issues.map((issue) => {
    const issueParams = issue.code === "custom" ? issue.params : undefined;

    return {
      field: issue.path.join("."),
      issue: issue.message ?? "An error occurred while processing your request. Please try again later.",
      ...(issueParams && { meta: issueParams }),
    };
  });
};

export const logApiRequest = (request: Request, responseStatus: number, auditLog?: TApiAuditLog): void => {
  const method = request.method;
  const url = new URL(request.url);
  const path = url.pathname;
  const correlationId = request.headers.get("x-request-id") ?? "";
  const startTime = request.headers.get("x-start-time") ?? "";
  const queryParams = Object.fromEntries(url.searchParams.entries());

  // The same predicate as `sanitizeUrlForLogging`, so `api_key` or `access_token` is dropped too (ENG-8286).
  const safeQueryParams = Object.fromEntries(
    Object.entries(queryParams).filter(([key]) => !isSensitiveQueryParam(key))
  );

  logger
    .withContext({
      method,
      path,
      responseStatus,
      duration: `${Date.now() - Number.parseInt(startTime, 10)} ms`,
      correlationId,
      queryParams: safeQueryParams,
    })
    .info("API Request Details");

  logAuditLog(request, auditLog);
};

export const logApiError = (
  request: Request,
  error: ApiErrorResponseV2,
  auditLog?: TApiAuditLog,
  originalError: unknown = error
): void => {
  logApiErrorEdge(request, error, originalError);

  logAuditLog(request, auditLog);
};

const logAuditLog = (request: Request, auditLog?: TApiAuditLog): void => {
  // queueAuditEvent decides whether audit logging is enabled
  if (auditLog) {
    const correlationId = request.headers.get("x-request-id") ?? "";
    queueAuditEvent({
      ...auditLog,
      eventId: correlationId,
    }).catch((err) =>
      logger.error({ err: loggableError(err), correlationId }, "Failed to queue audit event from logApiError")
    );
  }
};
