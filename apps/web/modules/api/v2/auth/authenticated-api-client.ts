import { TAuthenticationApiKey } from "@formbricks/types/auth";
import { buildAuditLogBaseObject } from "@/app/lib/api/with-api-logging";
import { handleApiError, logApiRequest } from "@/modules/api/v2/lib/utils";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import type { TAuditAction, TAuditTarget } from "@/modules/ee/license-check/lib/audit-logs-contract";
import { ExtendedSchemas, HandlerFn, ParsedSchemas, apiWrapper } from "./api-wrapper";

export const authenticatedApiClient = async <S extends ExtendedSchemas>({
  request,
  schemas,
  externalParams,
  rateLimit = true,
  handler,
  action,
  targetType,
  bodyTransform,
  allowOrganizationOnlyApiKey = false,
}: {
  request: Request;
  schemas?: S;
  externalParams?: Promise<Record<string, unknown>>;
  rateLimit?: boolean;
  handler: HandlerFn<ParsedSchemas<S>>;
  action?: TAuditAction;
  targetType?: TAuditTarget;
  bodyTransform?: (
    body: Record<string, unknown>,
    auth: TAuthenticationApiKey
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /**
   * Forwarded to {@link apiWrapper}. Set to true on organization-scoped endpoints so API
   * keys with only organization access (no workspace permissions) can authenticate.
   */
  allowOrganizationOnlyApiKey?: boolean;
}): Promise<Response> => {
  try {
    const auditLog =
      action && targetType ? buildAuditLogBaseObject(action, targetType, request.url) : undefined;

    const response = await apiWrapper({
      request,
      schemas,
      externalParams,
      rateLimit,
      handler,
      auditLog,
      bodyTransform,
      allowOrganizationOnlyApiKey,
    });

    if (response.ok) {
      if (auditLog) {
        auditLog.status = "success";
      }
      logApiRequest(request, response.status, auditLog);
    }

    return response;
  } catch (err) {
    if (err !== null && typeof err === "object" && "type" in err) {
      return handleApiError(request, err as ApiErrorResponseV2, undefined, err);
    }

    return handleApiError(
      request,
      {
        type: "internal_server_error",
        details: [
          {
            field: "error",
            issue: "An error occurred while processing your request. Please try again later.",
          },
        ],
      },
      undefined,
      err
    );
  }
};
