import type { NextRequest } from "next/server";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { responses } from "@/app/lib/api/response";
import { ENVOY_RATE_LIMITING_ENABLED } from "@/lib/constants";
import {
  type TEnvoyRateLimitAuthType,
  isRouteRateLimitedByEnvoy,
} from "@/modules/core/rate-limit/envoy-rate-limit-coverage";

/**
 * Envoy keys its API-key limits on the `x-api-key` header alone. A key the app read from
 * `Authorization: Bearer` (also when `x-api-key` is blank) reached no Envoy counter, so the app counts it.
 */
const hasEnvoyApiKeyHeader = (request: NextRequest): boolean =>
  Boolean(request.headers.get("x-api-key")?.trim());

export const isRequestRateLimitedByEnvoy = (
  request: NextRequest,
  authType: TEnvoyRateLimitAuthType
): boolean =>
  ENVOY_RATE_LIMITING_ENABLED &&
  (authType !== "apiKey" || hasEnvoyApiKeyHeader(request)) &&
  isRouteRateLimitedByEnvoy({
    pathname: request.nextUrl.pathname,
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
    return responses.tooManyRequestsResponse(rateLimitMessage, cors);
  }

  const response = responses.internalServerErrorResponse(unexpectedErrorMessage, cors);
  reportApiError({
    request,
    status: response.status,
    error,
  });
  return response;
};
