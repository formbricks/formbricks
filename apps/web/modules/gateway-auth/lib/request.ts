import "server-only";
import { NextRequest } from "next/server";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TAuthenticationApiKey } from "@formbricks/types/auth";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { authenticateApiKeyFromHeaders, getApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { getProxySession } from "@/modules/auth/lib/proxy-session";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

export type TGatewayOriginalRequest = {
  method: string;
  url: URL;
};

export type TGatewayAuthenticatedPrincipal =
  | {
      type: "apiKey";
      authentication: TAuthenticationApiKey;
    }
  | {
      type: "user";
      userId: string;
      source: "session" | "jwt";
    };

export type TGatewayTokenHandler = {
  getTokenFromHeaders: (headers: Headers) => string | null;
  verifyToken: (token: string) => { userId: string };
};

export type TGatewayAuthenticationResult =
  | { status: "authenticated"; principal: TGatewayAuthenticatedPrincipal }
  | { status: "invalid" }
  | { status: "missing" };

export type TGatewayAuthorizationDecision = { status: "allow" } | { status: "deny"; response: Response };

export type TGatewayRequestAuthorizer = {
  matches: (originalRequest: TGatewayOriginalRequest) => boolean;
  gatewayToken?: TGatewayTokenHandler;
  authorize: (params: {
    request: NextRequest;
    originalRequest: TGatewayOriginalRequest;
    principal: TGatewayAuthenticatedPrincipal;
    requestId: string;
  }) => Promise<TGatewayAuthorizationDecision>;
};

export const buildGatewayStatusResponse = (status: number, message: string): Response =>
  new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });

export const allowGatewayRequest = (): TGatewayAuthorizationDecision => ({ status: "allow" });

/** The same principal choice the v3 wrapper makes: the API key, or the user behind a session or token. */
const getGatewayRateLimitIdentifier = (principal: TGatewayAuthenticatedPrincipal): string =>
  principal.type === "apiKey" ? principal.authentication.apiKeyId : principal.userId;

/**
 * Counts an authenticated request against the principal's shared v3 budget before the authorizer
 * resolves the tenant, checks entitlements and checks permissions. Without this a caller holding any
 * valid credential can drive those queries without bound by failing the last check each time.
 *
 * The refusal is `text/plain`, matching the other gateway statuses. Only the limiter's own rejection
 * becomes a 429; any other error is a real fault and is left to propagate.
 */
const limitAuthenticatedPrincipal = async (
  principal: TGatewayAuthenticatedPrincipal,
  requestId: string
): Promise<Response | null> => {
  try {
    await applyRateLimit(rateLimitConfigs.api.v3, getGatewayRateLimitIdentifier(principal));
    return null;
  } catch (error) {
    if (!(error instanceof TooManyRequestsError)) {
      throw error;
    }

    const response = buildGatewayStatusResponse(429, "Too Many Requests");
    if (error.retryAfter !== undefined) {
      response.headers.set("Retry-After", String(error.retryAfter));
    }
    logger.warn(
      { namespace: rateLimitConfigs.api.v3.namespace, requestId, statusCode: 429 },
      "Gateway request rate limit exceeded"
    );
    return response;
  }
};

export const authenticateGatewayRequest = async (
  request: NextRequest,
  gatewayToken?: TGatewayTokenHandler
): Promise<TGatewayAuthenticationResult> => {
  if (getApiKeyFromHeaders(request.headers)) {
    const apiKeyAuthentication = await authenticateApiKeyFromHeaders(request.headers);
    if (!apiKeyAuthentication) {
      logger.warn({ hasApiKey: true, reason: "invalid_api_key" }, "Gateway authentication failed");
      return { status: "invalid" };
    }

    return {
      status: "authenticated",
      principal: {
        type: "apiKey",
        authentication: apiKeyAuthentication,
      },
    };
  }

  if (gatewayToken) {
    const token = gatewayToken.getTokenFromHeaders(request.headers);
    if (token) {
      let userId: string;

      try {
        ({ userId } = gatewayToken.verifyToken(token));
      } catch (error) {
        logger.warn(
          { error, hasToken: true, reason: "token_verification_failed" },
          "Gateway authentication failed"
        );
        return { status: "invalid" };
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, isActive: true },
      });

      if (!user || user.isActive === false) {
        logger.warn(
          {
            hasToken: true,
            reason: "user_missing_or_inactive",
            userId,
            userFound: Boolean(user),
            isActive: user?.isActive ?? null,
          },
          "Gateway authentication failed"
        );
        return { status: "invalid" };
      }

      return {
        status: "authenticated",
        principal: {
          type: "user",
          userId: user.id,
          source: "jwt",
        },
      };
    }
  }

  const proxySession = await getProxySession(request);
  if (!proxySession) {
    return { status: "missing" };
  }

  return {
    status: "authenticated",
    principal: {
      type: "user",
      userId: proxySession.userId,
      source: "session",
    },
  };
};

export const authorizeGatewayRequest = async ({
  request,
  originalRequest,
  authorizers,
  requestId,
  buildAllowResponse,
  unsupportedRouteMessage,
}: {
  request: NextRequest;
  originalRequest: TGatewayOriginalRequest;
  authorizers: TGatewayRequestAuthorizer[];
  requestId: string;
  buildAllowResponse: () => Response;
  unsupportedRouteMessage: string;
}): Promise<Response> => {
  const authorizer = authorizers.find((candidate) => candidate.matches(originalRequest));
  if (!authorizer) {
    return buildGatewayStatusResponse(400, unsupportedRouteMessage);
  }

  const authenticationResult = await authenticateGatewayRequest(request, authorizer.gatewayToken);
  if (authenticationResult.status === "missing" || authenticationResult.status === "invalid") {
    return buildGatewayStatusResponse(401, "Unauthorized");
  }

  const rateLimitResponse = await limitAuthenticatedPrincipal(authenticationResult.principal, requestId);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const authorizationDecision = await authorizer.authorize({
    request,
    originalRequest,
    principal: authenticationResult.principal,
    requestId,
  });

  return authorizationDecision.status === "allow" ? buildAllowResponse() : authorizationDecision.response;
};
