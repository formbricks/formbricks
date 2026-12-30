import type { NextRequest } from "next/server";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { reportApiError } from "@/app/lib/api/api-error-reporter";
import { rateLimitErrorResponse } from "@/app/lib/api/handle-api-error";
import { responses } from "@/app/lib/api/response";
import { ENVOY_RATE_LIMITING_ENABLED } from "@/lib/constants";
import { getApiKeyHeader } from "@/modules/api/lib/api-key-header";
import {
  type TEnvoyRateLimitAuthType,
  isRouteRateLimitedByEnvoy,
} from "@/modules/core/rate-limit/envoy-rate-limit-coverage";

/**
 * Envoy keys its API-key limits on the raw `x-api-key` value. It has counted this key only when the key the app
 * reads is that whole value: not when it came from `Authorization: Bearer`, nor when the app trimmed it, as
 * Envoy counts a padded key on its own or, if the padding is not valid UTF-8, not at all.
 */
const isApiKeyCountedByEnvoy = (headers: NextRequest["headers"]): boolean => {
  const apiKey = getApiKeyHeader(headers);
  return apiKey !== null && apiKey === headers.get("x-api-key");
};

export const isRequestRateLimitedByEnvoy = (
  request: NextRequest,
  authType: TEnvoyRateLimitAuthType
): boolean =>
  ENVOY_RATE_LIMITING_ENABLED &&
  (authType !== "apiKey" || isApiKeyCountedByEnvoy(request.headers)) &&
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
