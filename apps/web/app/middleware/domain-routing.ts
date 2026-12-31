import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { isPublicDomainConfigured, isRequestFromPublicDomain } from "./domain-utils";
import { isRouteAllowedForDomain } from "./endpoint-validator";

/**
 * Whether a path may be answered on the domain the request came to (PUBLIC_URL and WEBAPP_URL). The
 * one gate for both fronts of the application: Proxy, and the API server for the requests it answers
 * itself. A request that is not allowed gets a bare 404.
 *
 * Without PUBLIC_URL every route is allowed on the one domain. A failure of the check refuses the
 * request.
 */
export const isRequestAllowedForDomain = (pathname: string, request: { headers: Headers }): boolean => {
  try {
    if (!isPublicDomainConfigured()) return true;
    return isRouteAllowedForDomain(pathname, isRequestFromPublicDomain(request));
  } catch (error) {
    logger.error(loggableError(error), "Error handling domain-aware routing");
    return false;
  }
};
