import { NextRequest } from "next/server";
import { logger } from "@formbricks/logger";
import type { Session, TAuthenticationApiKey } from "@formbricks/types/auth";
import { authenticateRequest } from "@/app/api/v1/auth";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { getRateLimitErrorResponse } from "@/app/lib/api/client-rate-limit";
import { getCrossOriginRefusal } from "@/app/lib/api/origin-check";
import { responses } from "@/app/lib/api/response";
import {
  AuthenticationMethod,
  isClientSideApiRoute,
  isIntegrationRoute,
  isManagementApiRoute,
} from "@/app/middleware/endpoint-validator";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { ENVOY_RATE_LIMITING_ENABLED } from "@/lib/constants";
import { getApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getSession } from "@/modules/auth/lib/session";
import {
  TEnvoyRateLimitAuthType,
  isRouteRateLimitedByEnvoy,
} from "@/modules/core/rate-limit/envoy-rate-limit-coverage";
import { applyIPRateLimit, applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { TAuditAction, TAuditTarget, UNKNOWN_DATA } from "@/modules/ee/audit-logs/types/audit-log";

export type TApiAuditLog = Parameters<typeof queueAuditEvent>[0];
export type TApiV1Authentication = TAuthenticationApiKey | Session | null;
export type TApiKeyAuthentication = TAuthenticationApiKey | null;
export type TSessionAuthentication = Session | null;

// Interface for handler function parameters
export interface THandlerParams<TProps = unknown> {
  req: NextRequest;
  props: TProps;
  auditLog?: TApiAuditLog;
  authentication?: TApiV1Authentication;
}

// Interface for wrapper function parameters
export interface TWithV1ApiWrapperParams<
  TResult extends { response: Response; error?: unknown },
  TProps = unknown,
> {
  handler: (params: THandlerParams<TProps>) => Promise<TResult>;
  action?: TAuditAction;
  targetType?: TAuditTarget;
  customRateLimitConfig?: TRateLimitConfig;
  /**
   * When the route requires auth but the client is unauthenticated, the wrapper normally returns
   * the legacy JSON 401. Use this to return a custom response (e.g. RFC 9457 problem+json for V3).
   */
  unauthenticatedResponse?: (req: NextRequest) => Response;
  /**
   * Most v1 management routes are environment-scoped. Enable this only for routes that explicitly
   * support organization-only API keys.
   */
  allowOrganizationOnlyApiKey?: boolean;
}

enum ApiV1RouteTypeEnum {
  Client = "client",
  General = "general",
  Integration = "integration",
}

/**
 * Apply client-side API rate limiting (IP-based)
 */
const applyClientRateLimit = async (customRateLimitConfig?: TRateLimitConfig): Promise<void> => {
  await applyIPRateLimit(customRateLimitConfig ?? rateLimitConfigs.api.client);
};

const getEnvoyRateLimitAuthType = (
  authentication: TApiV1Authentication
): TEnvoyRateLimitAuthType | "unknown" => {
  if (!authentication) {
    return "none";
  }

  if ("user" in authentication) {
    return "session";
  }

  if ("apiKeyId" in authentication) {
    return "apiKey";
  }

  return "unknown";
};

/**
 * Handle rate limiting based on authentication and API type
 */
const handleRateLimiting = async (
  req: NextRequest,
  authentication: TApiV1Authentication,
  routeType: ApiV1RouteTypeEnum,
  customRateLimitConfig?: TRateLimitConfig
): Promise<Response | null> => {
  const authType = getEnvoyRateLimitAuthType(authentication);

  if (authType === "unknown") {
    logger.error({ authentication }, "Unknown authentication type");
    return responses.internalServerErrorResponse("Invalid authentication configuration");
  }

  // The matcher is static, so it only says "Envoy would limit this" when Envoy is actually deployed.
  const isEnvoyManagedRateLimit =
    ENVOY_RATE_LIMITING_ENABLED &&
    isRouteRateLimitedByEnvoy({
      pathname: req.nextUrl.pathname,
      method: req.method,
      authType,
    });

  try {
    if (authentication && !isEnvoyManagedRateLimit) {
      if ("user" in authentication) {
        // Session-based authentication for integration routes
        await applyRateLimit(customRateLimitConfig ?? rateLimitConfigs.api.v1, authentication.user.id);
      } else if ("apiKeyId" in authentication) {
        // API key authentication for general routes
        await applyRateLimit(customRateLimitConfig ?? rateLimitConfigs.api.v1, authentication.apiKeyId);
      }
    }

    if (routeType === ApiV1RouteTypeEnum.Client && !isEnvoyManagedRateLimit) {
      await applyClientRateLimit(customRateLimitConfig);
    }
  } catch (error) {
    return getRateLimitErrorResponse({
      request: req,
      error,
      cors: routeType === ApiV1RouteTypeEnum.Client,
    });
  }

  return null;
};

/**
 * Execute handler with error handling
 */
const executeHandler = async <TResult extends { response: Response; error?: unknown }, TProps>(
  handler: (params: THandlerParams<TProps>) => Promise<TResult>,
  req: NextRequest,
  props: TProps,
  auditLog: TApiAuditLog | undefined,
  authentication: TApiV1Authentication
): Promise<{ result: TResult; error?: unknown }> => {
  try {
    const result = await handler({ req, props, auditLog, authentication });
    return { result };
  } catch (err) {
    const result = {
      response: responses.internalServerErrorResponse("An unexpected error occurred."),
    } as TResult;
    return { result, error: err };
  }
};

/**
 * Set up audit log with authentication details
 */
const setupAuditLog = (
  authentication: TApiV1Authentication,
  auditLog: TApiAuditLog | undefined,
  routeType: ApiV1RouteTypeEnum
): void => {
  if (
    authentication &&
    auditLog &&
    routeType === ApiV1RouteTypeEnum.General &&
    "apiKeyId" in authentication
  ) {
    auditLog.userId = authentication.apiKeyId;
    auditLog.organizationId = authentication.organizationId;
  }

  if (authentication && auditLog && "user" in authentication) {
    auditLog.userId = authentication.user.id;
  }
};

/**
 * Handle authentication based on method
 */
const handleAuthentication = async (
  authenticationMethod: AuthenticationMethod,
  req: NextRequest,
  allowOrganizationOnlyApiKey = false
): Promise<TApiV1Authentication> => {
  switch (authenticationMethod) {
    case AuthenticationMethod.ApiKey:
      return await authenticateRequest(req, { allowOrganizationOnlyApiKey });
    case AuthenticationMethod.Session:
      return await getSession();
    case AuthenticationMethod.Both: {
      if (getApiKeyFromHeaders(req.headers)) {
        return await authenticateRequest(req, { allowOrganizationOnlyApiKey });
      }

      return await getSession();
    }
    case AuthenticationMethod.None:
      return null;
  }
  throw new Error("Unhandled authentication method", { cause: authenticationMethod satisfies never });
};

/**
 * Log error details to system logger and Sentry
 */
const logErrorDetails = (res: Response, req: NextRequest, error?: unknown): void => {
  reportApiError({
    request: req,
    status: res.status,
    error,
  });
};

/**
 * Handle response processing and logging
 */
const processResponse = async (
  res: Response,
  req: NextRequest,
  auditLog?: TApiAuditLog,
  error?: unknown
): Promise<void> => {
  const correlationId = req.headers.get("x-request-id") ?? "";

  // Handle audit logging
  if (auditLog) {
    if (res.ok) {
      auditLog.status = "success";
    } else {
      auditLog.eventId = correlationId;
    }
  }

  // Handle error logging
  if (!res.ok) {
    logErrorDetails(res, req, error);
  }

  // queueAuditEvent decides whether audit logging is enabled
  if (auditLog) {
    queueAuditEvent(auditLog).catch((queueError) => logger.error(queueError, "Failed to queue audit event"));
  }
};

const getRouteType = (
  req: NextRequest
): { routeType: ApiV1RouteTypeEnum; isRateLimited: boolean; authenticationMethod: AuthenticationMethod } => {
  const pathname = req.nextUrl.pathname;

  const { isClientSideApi, isRateLimited } = isClientSideApiRoute(pathname);
  const { isManagementApi, authenticationMethod } = isManagementApiRoute(pathname);
  const isIntegration = isIntegrationRoute(pathname);

  if (isClientSideApi)
    return {
      routeType: ApiV1RouteTypeEnum.Client,
      isRateLimited,
      authenticationMethod: AuthenticationMethod.None,
    };
  if (isManagementApi)
    return { routeType: ApiV1RouteTypeEnum.General, isRateLimited: true, authenticationMethod };
  if (isIntegration)
    return {
      routeType: ApiV1RouteTypeEnum.Integration,
      isRateLimited: true,
      authenticationMethod: AuthenticationMethod.Session,
    };

  throw new Error(`Unknown route type: ${pathname}`);
};

/**
 * withV1ApiWrapper wraps a V1 API handler to provide unified authentication, rate limiting, and optional audit/system logging.
 *
 * Features:
 * - Performs authentication once and passes result to handler
 * - Applies API key-based rate limiting with differentiated limits for client vs management APIs
 * - Sets userId and organizationId in audit log automatically when audit logging is enabled
 * - System and Sentry logs are always called for non-success responses
 * - Uses function overloads to provide type safety without requiring type guards
 *
 * @param params - Configuration object for the wrapper
 * @param params.handler - The API handler function that processes the request, receives an object with:
 *   - req: The incoming HTTP request object
 *   - props: Optional route parameters (e.g., { params: { id: string } })
 *   - auditLog: Optional audit log object for tracking API actions (only present when action/targetType provided)
 *   - authentication: Authentication result (type determined by route - API key for general, session for integration)
 * @param params.action - Optional audit action type (e.g., "created", "updated", "deleted"). Required for audit logging
 * @param params.targetType - Optional audit target type (e.g., "webhook", "survey", "response"). Required for audit logging
 * @returns Wrapped handler function that returns the final HTTP response
 *
 */
export const withV1ApiWrapper = <TResult extends { response: Response; error?: unknown }, TProps = unknown>(
  params: TWithV1ApiWrapperParams<TResult, TProps>
): ((req: NextRequest, props: TProps) => Promise<Response>) => {
  const {
    handler,
    action,
    targetType,
    customRateLimitConfig,
    unauthenticatedResponse,
    allowOrganizationOnlyApiKey,
  } = params;
  return async (req: NextRequest, props: TProps): Promise<Response> => {
    // === Audit Log Setup ===
    const saveAuditLog = action && targetType;
    const auditLog = saveAuditLog ? buildAuditLogBaseObject(action, targetType, req.url) : undefined;

    let routeType: ApiV1RouteTypeEnum;
    let isRateLimited: boolean;
    let authenticationMethod: AuthenticationMethod;

    // === Route Classification ===
    try {
      ({ routeType, isRateLimited, authenticationMethod } = getRouteType(req));
    } catch (error) {
      logger.error({ error }, "Error getting route type");
      return responses.internalServerErrorResponse("An unexpected error occurred.");
    }

    // === Authentication ===
    const authentication = await handleAuthentication(authenticationMethod, req, allowOrganizationOnlyApiKey);

    if (!authentication && routeType !== ApiV1RouteTypeEnum.Client) {
      if (unauthenticatedResponse) {
        const res = unauthenticatedResponse(req);
        await processResponse(res, req, auditLog);
        return res;
      }
      return responses.notAuthenticatedResponse();
    }

    // === Cross-origin refusal (session cookie only) ===
    // `SameSite=Lax` still attaches the session cookie to a sibling subdomain's POST, and route handlers get
    // no `Origin` check from Next.js. API-key callers send their credential on purpose and are never checked.
    if (authentication && "user" in authentication) {
      const refusal = getCrossOriginRefusal(req);
      if (refusal) {
        logger.warn(
          { refusal, statusCode: 403, method: req.method, path: req.nextUrl.pathname },
          "V1 API cross-origin session request refused"
        );
        return responses.forbiddenResponse("Cross-origin request refused");
      }
    }

    // === Audit Log Enhancement ===
    setupAuditLog(authentication, auditLog, routeType);

    // === Rate Limiting ===
    if (isRateLimited) {
      const rateLimitResponse = await handleRateLimiting(
        req,
        authentication,
        routeType,
        customRateLimitConfig
      );
      if (rateLimitResponse) return rateLimitResponse;
    }

    // === Handler Execution ===
    const execute = () => executeHandler(handler, req, props, auditLog, authentication);
    const { result, error } = authentication
      ? await withAuthorizationSurface("api_v1", execute)
      : await execute();
    const res = result.response;
    const reportedError = result.error ?? error;

    // === Response Processing & Logging ===
    await processResponse(res, req, auditLog, reportedError);

    return res;
  };
};

export const buildAuditLogBaseObject = (
  action: TAuditAction,
  targetType: TAuditTarget,
  apiUrl: string
): TApiAuditLog => {
  return {
    action,
    targetType,
    userId: UNKNOWN_DATA,
    targetId: UNKNOWN_DATA,
    organizationId: UNKNOWN_DATA,
    status: "failure",
    oldObject: undefined,
    newObject: undefined,
    userType: "api",
    apiUrl,
  };
};
