import type { NextRequest } from "next/server";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { rateLimitErrorResponse } from "@/app/lib/api/handle-api-error";
import { responses } from "@/app/lib/api/response";
import { ENVOY_RATE_LIMITING_ENABLED } from "@/lib/constants";
import { getRequestPathname } from "@/lib/request-scope/path";
import { getApiKeyHeader } from "@/modules/api/lib/api-key-header";
import {
  type TEnvoyRateLimitAuthType,
  isRouteRateLimitedByEnvoy,
} from "@/modules/core/rate-limit/envoy-rate-limit-coverage";
import { applyIPRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";

export const isRequestRateLimitedByEnvoy = (
  request: NextRequest,
  authType: TEnvoyRateLimitAuthType
): boolean =>
  ENVOY_RATE_LIMITING_ENABLED &&
  // Envoy keys its API-key limits on `x-api-key` alone: a key the app read from `Authorization: Bearer`
  // reached no Envoy counter, so the app counts it.
  (authType !== "apiKey" || getApiKeyHeader(request.headers) !== null) &&
  isRouteRateLimitedByEnvoy({
    pathname: getRequestPathname(request),
    method: request.method,
    authType,
  });

const rateLimitMessage = "Maximum number of requests reached. Please try again later.";
const unexpectedErrorMessage = "Something went wrong. Please try again.";

export const isTooManyRequestsError = (error: unknown): boolean => {
  return (
    error instanceof TooManyRequestsError || (error instanceof Error && error.name === "TooManyRequestsError")
  );
};

export const getRateLimitErrorResponse = ({
  request,
  error,
  cors = true,
}: {
  request: Request;
  error: unknown;
  cors?: boolean;
}): Response => {
  if (isTooManyRequestsError(error)) {
    return rateLimitErrorResponse(error, rateLimitMessage, cors);
  }

  const response = responses.internalServerErrorResponse(unexpectedErrorMessage, cors);
  reportApiError({
    request,
    status: response.status,
    error,
  });
  return response;
};

export const checkClientRateLimit = async (
  request: NextRequest,
  config: TRateLimitConfig = rateLimitConfigs.api.client
): Promise<Response | null> => {
  if (isRequestRateLimitedByEnvoy(request, "none")) return null;

  try {
    await applyIPRateLimit(config);
    return null;
  } catch (error) {
    return getRateLimitErrorResponse({ request, error });
  }
};

/** For public handlers that already handle their own errors and logging. */
export const withClientRateLimit =
  <TContext>(handler: (request: NextRequest, context: TContext) => Promise<Response>) =>
  async (request: NextRequest, context: TContext): Promise<Response> =>
    (await checkClientRateLimit(request)) ?? handler(request, context);
